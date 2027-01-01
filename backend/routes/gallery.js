const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { Readable } = require('stream');
const sharp = require('sharp');
const { PHOTO_UPLOAD_DIR, getImageContentType } = require('./gallery/galleryCommon');
const { isR2Enabled, getObjectStream } = require('../utils/r2');
const { createRateLimiter, getClientIp } = require('../utils/rateLimiter');
const { verifyMediaToken, MEDIA_COOKIE_NAME } = require('../utils/mediaToken');

const ALLOWED_RESIZE_HOSTS = new Set(
  [
    'gallery.mistyvisuals.com',
    'mycircle.mistyvisuals.com',
    'www.mistyvisuals.com',
    'mistyvisuals.com',
    ...(process.env.R2_PUBLIC_DOMAIN_URL
      ? [process.env.R2_PUBLIC_DOMAIN_URL.replace(/^https?:\/\//, '').split('/')[0].toLowerCase()]
      : []),
    ...(process.env.NODE_ENV !== 'production' ? ['localhost', '127.0.0.1'] : []),
  ].filter(Boolean)
);

function isAllowedImageUrl(rawUrl) {
  if (!rawUrl || typeof rawUrl !== 'string') return false;
  if (!rawUrl.startsWith('http://') && !rawUrl.startsWith('https://')) {
    // Relative local keys are validated against PHOTO_UPLOAD_DIR below
    return !rawUrl.includes('..');
  }
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return false;
    return ALLOWED_RESIZE_HOSTS.has(parsed.hostname.toLowerCase());
  } catch {
    return false;
  }
}

function verifySignedResizeToken(imageUrl, exp, sig) {
  const secret = process.env.RESIZE_SIGNING_SECRET || process.env.JWT_SECRET;
  if (!secret || !exp || !sig) return false;
  const expNum = Number(exp);
  if (!Number.isFinite(expNum) || expNum < Math.floor(Date.now() / 1000)) return false;
  const expected = crypto
    .createHmac('sha256', secret)
    .update(`${imageUrl}|${expNum}`)
    .digest('hex');
  try {
    return crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected));
  } catch {
    return false;
  }
}

const adminGalleryRoutes = require('./gallery/adminGallery');
const publicGalleryRoutes = require('./gallery/publicGallery');
const guestAuthMatchingRoutes = require('./gallery/guestAuthMatching');
const familyRoutes = require('./gallery/familyRoutes');
const downloadRoutes = require('./gallery/downloadRoutes');

// 120 resize requests/min/user — generous enough for fast browsing through older
// unbackfilled galleries while protecting against abusive scrapers and infinite loops.
// Keyed by IP + Token snippet so multiple guests on the same venue Wi-Fi don't block each other.
const resizeRateLimiter = createRateLimiter({
  name: 'resize',
  timeWindowMs: 60 * 1000,
  max: 120,
  keyGenerator: (req) => {
    const ip = getClientIp(req);
    const auth = req.headers.authorization || req.headers['x-guest-token'] || '';
    const tokenPart = auth.length > 20 ? auth.slice(-16) : '';
    return tokenPart ? `${ip}:${tokenPart}` : ip;
  },
  errorMessage: 'Too many image resize requests. Please slow down.',
  onRateLimit: (req, reply) => {
    const imageUrl = req.query?.url;
    if (imageUrl && (imageUrl.startsWith('http://') || imageUrl.startsWith('https://'))) {
      return reply.redirect(encodeURI(imageUrl));
    }
    return reply.code(429).send({ error: 'Too many image resize requests. Please slow down.' });
  }
});

module.exports = async function galleryRoutes(fastify, opts) {
  // On-The-Fly Image Resizing with Cloudflare Edge Cache Support
  // GET /api/gallery/resize?url=...&w=400&q=75
  // NOTE: This is a CPU-intensive fallback for OLD photos without pre-generated R2 thumbs.
  // New uploads serve thumbnails directly from R2 — this route should rarely be called.
  let activeResizeJobs = 0;

  fastify.get('/api/gallery/resize', async (req, reply) => {
    activeResizeJobs++;
    const tResizeStart = Date.now();
    try {
      const imageUrl = req.query.url;

      // Circuit breaker: Protect single vCPU / low RAM droplet from OOM crashes and CPU freezing.
      // If 2 or more resize jobs are active concurrently, immediately 302 redirect to CDN image URL.
      if (activeResizeJobs > 2 && imageUrl && (imageUrl.startsWith('http://') || imageUrl.startsWith('https://'))) {
        return reply.redirect(encodeURI(imageUrl));
      }

      await resizeRateLimiter(req, reply);
      if (reply.sent) return;

      const width = Math.min(Math.max(parseInt(req.query.w, 10) || 400, 50), 2000);
      const quality = Math.min(Math.max(parseInt(req.query.q, 10) || 75, 20), 100);

      if (!imageUrl || typeof imageUrl !== 'string') {
        return reply.code(400).send({ error: 'Missing url parameter' });
      }

      // Allowlist host/path validation to prevent arbitrary URL proxying / SSRF
      if (!isAllowedImageUrl(imageUrl)) {
        return reply.code(403).send({ error: 'Image host not allowed' });
      }

      // Optional strict auth enforcement via ENFORCE_RESIZE_AUTH=true (enabled after signed-URL client rollout)
      // Accepts event-scoped media token (X-Media-Token header, mv_media cookie, or ?mt=),
      // legacy HMAC-signed expiring token (?exp=&sig=), or valid Bearer JWT.
      const mediaTokenHeader = req.headers['x-media-token'] || req.cookies?.[MEDIA_COOKIE_NAME] || req.query?.mt || null;
      let targetPath = null;
      try {
        targetPath = imageUrl.startsWith('http://') || imageUrl.startsWith('https://')
          ? decodeURIComponent(new URL(imageUrl).pathname.replace(/^\/+/, ''))
          : decodeURIComponent(imageUrl.replace(/^\/?api\/photos\/file\//, '').replace(/^\/+/, ''));
      } catch (_) {}

      const mediaTokenCheck = mediaTokenHeader
        ? (targetPath
            ? verifyMediaToken(String(mediaTokenHeader), { path: targetPath })
            : { valid: false, reason: 'invalid_path' })
        : { valid: false };
      if (process.env.ENFORCE_RESIZE_AUTH === 'true' && mediaTokenHeader && !targetPath) {
        return reply.code(403).send({ error: 'Invalid or unresolvable media path' });
      }
      const hasValidSig = verifySignedResizeToken(imageUrl, req.query.exp, req.query.sig);
      let hasValidJwt = false;
      const authHeader = req.headers.authorization;
      if (!mediaTokenCheck.valid && !hasValidSig && authHeader && authHeader.startsWith('Bearer ')) {
        try {
          fastify.jwt.verify(authHeader.split(' ')[1]);
          hasValidJwt = true;
        } catch (_) {}
      }
      if (process.env.ENFORCE_RESIZE_AUTH === 'true' && !mediaTokenCheck.valid && !hasValidSig && !hasValidJwt) {
        return reply.code(403).send({ error: 'Signed or authenticated image request required' });
      }

      if (imageUrl.includes('banner.svg') || imageUrl.toLowerCase().split('?')[0].endsWith('.svg')) {
        return reply.redirect(encodeURI(imageUrl));
      }

      let key = '';

      if (imageUrl.startsWith('http://') || imageUrl.startsWith('https://')) {
        try {
          const parsed = new URL(imageUrl);
          key = decodeURIComponent(parsed.pathname.replace(/^\/+/, ''));
        } catch (e) {
          key = decodeURIComponent(imageUrl.replace(/^\/+/, ''));
        }
      } else {
        key = decodeURIComponent(imageUrl.replace(/^\/?api\/photos\/file\//, '').replace(/^\/+/, ''));
      }

      let inputBuffer = null;

      // 1. Try reading directly from Cloudflare R2 or local disk using key
      if (key) {
        try {
          if (isR2Enabled) {
            const r2Body = await getObjectStream(key);
            if (r2Body) {
              if (typeof r2Body.transformToByteArray === 'function') {
                const bytes = await r2Body.transformToByteArray();
                inputBuffer = Buffer.from(bytes);
              } else if (typeof r2Body.pipe === 'function') {
                const chunks = [];
                for await (const chunk of r2Body) {
                  chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : chunk);
                }
                inputBuffer = Buffer.concat(chunks);
              } else if (Buffer.isBuffer(r2Body) || r2Body instanceof Uint8Array) {
                inputBuffer = Buffer.from(r2Body);
              }
            }
          } else {
            const localPath = path.normalize(path.join(PHOTO_UPLOAD_DIR, key));
            if (fs.existsSync(localPath) && localPath.startsWith(PHOTO_UPLOAD_DIR)) {
              inputBuffer = await fs.promises.readFile(localPath);
            }
          }
        } catch (r2Err) {
          fastify.log.warn(`[Resize] Direct R2/disk lookup failed for key "${key}": ${r2Err.message}`);
        }
      }

      // 2. If direct key lookup didn't succeed, fetch over HTTP as fallback
      if (!inputBuffer && (imageUrl.startsWith('http://') || imageUrl.startsWith('https://'))) {
        try {
          const fetchRes = await fetch(encodeURI(imageUrl));
          if (fetchRes.ok) {
            const arrayBuf = await fetchRes.arrayBuffer();
            inputBuffer = Buffer.from(arrayBuf);
          }
        } catch (fetchErr) {
          fastify.log.warn(`[Resize] HTTP fetch fallback failed for "${imageUrl}": ${fetchErr.message}`);
        }
      }

      if (!inputBuffer || inputBuffer.length === 0) {
        if (imageUrl.startsWith('http://') || imageUrl.startsWith('https://')) {
          return reply.redirect(encodeURI(imageUrl));
        }
        return reply.code(404).send({ error: 'Image source not found' });
      }

      const outputBuffer = await sharp(inputBuffer)
        .rotate()
        .resize({
          width,
          withoutEnlargement: true,
        })
        .jpeg({
          quality,
        })
        .toBuffer();

      const durationMs = Date.now() - tResizeStart;
      fastify.log.info(`[PERF ⏱️ /api/gallery/resize] ${durationMs}ms | in: ${(inputBuffer.length / 1024).toFixed(0)}KB -> out: ${(outputBuffer.length / 1024).toFixed(0)}KB | concurrent active: ${activeResizeJobs} | key: ${key || imageUrl.slice(-30)}`);

      reply.type('image/jpeg');
      // Avoid 1-year public immutable caching at the edge so revoked media expires promptly
      reply.header(
        'Cache-Control',
        process.env.ENFORCE_RESIZE_AUTH === 'true'
          ? 'private, max-age=300'
          : 'private, max-age=3600'
      );
      return reply.send(outputBuffer);
    } catch (err) {
      fastify.log.warn(`[Resize Error] Failed to resize ${imageUrl} (${Date.now() - tResizeStart}ms): ${err.message}`);
      if (imageUrl.startsWith('http://') || imageUrl.startsWith('https://')) {
        return reply.redirect(encodeURI(imageUrl));
      }
      return reply.code(500).send({ error: 'Image resize processing failed' });
    } finally {
      activeResizeJobs--;
    }
  });

  // File serving endpoint for gallery cover photos and matched event images
  fastify.get('/api/photos/file/*', async (req, reply) => {
    const relativePath = req.params['*'];
    if (!relativePath) return reply.code(404).send({ error: 'Not found' });
    const filePath = path.normalize(path.join(PHOTO_UPLOAD_DIR, relativePath));
    if (!filePath.startsWith(PHOTO_UPLOAD_DIR)) {
      return reply.code(403).send({ error: 'Forbidden' });
    }
    try {
      await fs.promises.stat(filePath);
      reply.type(getImageContentType(path.basename(filePath)));
      return reply.send(fs.createReadStream(filePath));
    } catch (err) {
      const { isR2Enabled } = require('../utils/r2');
      if (isR2Enabled && process.env.R2_PUBLIC_DOMAIN_URL) {
        let publicDomain = process.env.R2_PUBLIC_DOMAIN_URL.trim();
        if (publicDomain.startsWith('http://')) publicDomain = publicDomain.substring(7);
        if (publicDomain.startsWith('https://')) publicDomain = publicDomain.substring(8);
        const encodedPath = relativePath.split('/').map(encodeURIComponent).join('/');
        return reply.redirect(`https://${publicDomain}/${encodedPath}`);
      }
      return reply.code(404).send({ error: 'Not found' });
    }
  });

  // Register modular gallery sub-routers
  fastify.register(adminGalleryRoutes, opts);
  fastify.register(publicGalleryRoutes, opts);
  fastify.register(guestAuthMatchingRoutes, opts);
  fastify.register(familyRoutes, opts);
  fastify.register(downloadRoutes, opts);
};
