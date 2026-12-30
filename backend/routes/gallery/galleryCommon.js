const fs = require('fs');
const path = require('path');
const { prisma } = require('../../prisma');

const PHOTO_UPLOAD_DIR = path.join(__dirname, '..', '..', 'uploads', 'photos');

function getImageContentType(filename) {
  const ext = path.extname(filename || '').toLowerCase();
  switch (ext) {
    case '.jpg':
    case '.jpeg':
      return 'image/jpeg';
    case '.png':
      return 'image/png';
    case '.webp':
      return 'image/webp';
    case '.gif':
      return 'image/gif';
    default:
      return 'application/octet-stream';
  }
}

function getDerivedThumbnail(thumbnailUrl, r2Url) {
  const isVideo = (url) => {
    if (!url || typeof url !== 'string') return false;
    const clean = url.split('?')[0].toLowerCase();
    return clean.endsWith('.mp4') || clean.endsWith('.mov') || clean.endsWith('.m4v') || clean.endsWith('.webm');
  };

  // 1. If a valid image thumbnail already exists, use it directly (Priority 1)
  if (thumbnailUrl && !isVideo(thumbnailUrl)) {
    return thumbnailUrl;
  }

  // If r2Url is a video, check if standard thumbnail path exists
  if (isVideo(r2Url)) {
    if (r2Url && typeof r2Url === 'string') {
      const clean = r2Url.split('?')[0];
      const fn = clean.substring(clean.lastIndexOf('/') + 1);
      const base = fn.replace(/\.[^/.]+$/, '');
      if (clean.includes('/videos/')) {
        return clean.replace('/videos/' + fn, `/thumbnails/thumb_${base}.jpg`);
      }
      if (clean.includes('/photos/')) {
        return clean.replace('/photos/' + fn, `/thumbnails/thumb_${base}.jpg`);
      }
    }
    return null;
  }

  // 2. Derive direct pre-generated R2 thumbnail from standard /photos/ path (Priority 1)
  if (r2Url && typeof r2Url === 'string' && r2Url.includes('/photos/')) {
    const clean = r2Url.split('?')[0];
    const fn = clean.substring(clean.lastIndexOf('/') + 1);
    return clean.replace('/photos/' + fn, `/thumbnails/thumb_${fn}`);
  }

  // 3. Fallback: On-the-fly resize (Priority 2) for photos without pre-generated CDN thumbs
  const source = r2Url || thumbnailUrl;
  if (!source) return null;
  return `/api/gallery/resize?url=${encodeURIComponent(source)}&w=400&q=75`;
}

function getArchiver() {
  const arch = require('archiver');
  if (typeof arch === 'function') {
    return arch;
  }
  if (arch && typeof arch.default === 'function') {
    return arch.default;
  }
  return function(format, options) {
    if (format === 'zip') {
      return new arch.ZipArchive(options);
    }
    if (format === 'tar') {
      return new arch.TarArchive(options);
    }
    return new arch.Archiver(format, options);
  };
}

function checkPreviewToken(fastify, req) {
  try {
    const token = req.query.previewToken || req.headers['x-preview-token'] || (req.headers.authorization && req.headers.authorization.startsWith('Bearer ') && req.headers.authorization.split(' ')[1]);
    if (!token) return null;
    const decoded = fastify.jwt.verify(token);
    if (decoded.isAdminPreview && req.params.slug && decoded.slug.toLowerCase().trim() === req.params.slug.toLowerCase().trim()) {
      return decoded;
    }
  } catch (e) {
    // invalid/expired token
  }
  return null;
}

function isMobileAppRequest(req) {
  const appVer = req.headers['x-app-version'];
  if (appVer) return true;
  const ua = (req.headers['user-agent'] || '').toLowerCase();
  return ua.includes('okhttp') || ua.includes('cfnetwork') || ua.includes('expo') || ua.includes('mycircle') || ua.includes('darwin') || ua.includes('reactnative') || !ua.includes('mozilla');
}

function compareSemver(a, b) {
  const cleanA = String(a || '').split('-')[0].trim();
  const cleanB = String(b || '').split('-')[0].trim();
  if (!cleanA || !cleanB) return 0;

  const partsA = cleanA.split('.').map(n => parseInt(n, 10));
  const partsB = cleanB.split('.').map(n => parseInt(n, 10));
  if (partsA.some(Number.isNaN) || partsB.some(Number.isNaN)) return 0;

  const len = Math.max(partsA.length, partsB.length);
  for (let i = 0; i < len; i++) {
    const numA = partsA[i] ?? 0;
    const numB = partsB[i] ?? 0;
    if (numA < numB) return -1;
    if (numA > numB) return 1;
  }
  return 0;
}

/**
 * Returns true when an app request explicitly identifies a version <= maxVersion
 * (e.g. <= '1.2.3'), allowing legacy mobile builds without MY PHOTOS pagination
 * to receive all matched photos in one payload without affecting web or >= 1.2.4.
 */
function isLegacyAppVersionAtMost(req, maxVersion = '1.2.3') {
  const rawVer = req?.headers?.['x-app-version'] || req?.headers?.['x-client-version'];
  if (!rawVer || typeof rawVer !== 'string') return false;
  const trimmed = rawVer.trim();
  if (!trimmed || !/^\d+(\.\d+)*(-.*)?$/.test(trimmed)) return false;
  return compareSemver(trimmed, maxVersion) <= 0;
}

/**
 * Resolves offset/limit for matched-photo endpoints:
 * - Explicit `limit` query param always paginates (clamped 1..120).
 * - Legacy app builds <= 1.2.3 calling without `limit`/`offset` get all items (`limit: undefined`).
 * - Web browsers and >= 1.2.4 default to 60 per page.
 */
function resolveMatchedPaginationQuery(req) {
  const query = req?.query || {};
  const isLegacyUnpaginatedClient =
    query.limit === undefined &&
    query.offset === undefined &&
    isLegacyAppVersionAtMost(req, '1.2.3');
  const offset = Math.max(0, parseInt(query.offset, 10) || 0);
  const limit = query.limit !== undefined
    ? Math.min(120, Math.max(1, parseInt(query.limit, 10) || 60))
    : ((query.all === 'true' || isLegacyUnpaginatedClient) ? undefined : 60);
  return { offset, limit };
}

const guestAnchors = {};

const checkUserSelfie = async (userId, guestId) => {
  if (!userId && !guestId) return false;
  try {
    if (userId) {
      const user = await prisma.circleUser.findUnique({
        where: { id: userId },
        select: { selfieUrl: true, selfieVector: true }
      });
      if (user?.selfieUrl || user?.selfieVector) return true;
    }

    if (guestId) {
      const guest = await prisma.guest.findUnique({
        where: { id: guestId },
        select: { selfieUrl: true }
      });
      if (guest?.selfieUrl) return true;
    }

    const selfiesDir = path.join(__dirname, '..', '..', 'uploads', 'photos', 'selfies');
    const ids = [userId, guestId].filter(Boolean);
    for (const id of ids) {
      if (
        fs.existsSync(path.join(selfiesDir, `user_${id}.jpg`)) ||
        fs.existsSync(path.join(selfiesDir, `user_${id}.json`)) ||
        fs.existsSync(path.join(selfiesDir, `guest_${id}.jpg`)) ||
        fs.existsSync(path.join(selfiesDir, `guest_${id}.json`))
      ) {
        return true;
      }
    }
    return false;
  } catch (e) {
    return false;
  }
};


const ensureUserSelfieMigrated = async (fastify, userId, email) => {
  if (!userId || !email) return false;
  const newJpgPath = path.join(__dirname, '..', '..', 'uploads', 'photos', 'selfies', `user_${userId}.jpg`);
  if (fs.existsSync(newJpgPath)) return true;

  try {
    const guests = await prisma.guest.findMany({ where: { email } });
    for (const guest of guests) {
      const oldJpgPath = path.join(__dirname, '..', '..', 'uploads', 'photos', 'selfies', `guest_${guest.id}.jpg`);
      const oldJsonPath = path.join(__dirname, '..', '..', 'uploads', 'photos', 'selfies', `guest_${guest.id}.json`);
      
      if (fs.existsSync(oldJpgPath)) {
        const newJsonPath = path.join(__dirname, '..', '..', 'uploads', 'photos', 'selfies', `user_${userId}.json`);
        fs.copyFileSync(oldJpgPath, newJpgPath);
        if (fs.existsSync(oldJsonPath)) {
          fs.copyFileSync(oldJsonPath, newJsonPath);
        }
        fastify.log.info(`[Selfie On-The-Fly Migration] Migrated guest_${guest.id} -> user_${userId} for ${email}`);
        return true;
      }
    }
  } catch (err) {
    fastify.log.error('On-the-fly selfie migration failed:', err);
  }
  return false;
};

function logTelemetry(entry) {
  const telemetryPath = path.join(__dirname, '..', '..', 'db', 'telemetry.json');
  let data = [];
  try {
    if (fs.existsSync(telemetryPath)) {
      data = JSON.parse(fs.readFileSync(telemetryPath, 'utf8'));
    }
  } catch (err) {
    // Ignore
  }
  data.push({
    timestamp: new Date().toISOString(),
    ...entry
  });
  try {
    const dir = path.dirname(telemetryPath);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(telemetryPath, JSON.stringify(data, null, 2), 'utf8');
  } catch (err) {
    // Ignore
  }
}

const resolveAnchorVector = async ({ userId, email, guestId } = {}) => {
  let circleUser = null;
  if (userId) {
    circleUser = await prisma.circleUser.findUnique({
      where: { id: userId },
      select: { id: true, selfieVector: true, email: true }
    }).catch(() => null);
  }
  if (!circleUser && email) {
    circleUser = await prisma.circleUser.findUnique({
      where: { email },
      select: { id: true, selfieVector: true, email: true }
    }).catch(() => null);
  }

  if (circleUser?.selfieVector) {
    return circleUser.selfieVector;
  }

  const selfiesDir = path.join(__dirname, '..', '..', 'uploads', 'photos', 'selfies');
  const candidateIds = [circleUser?.id, userId, guestId].filter(Boolean);
  for (const cid of candidateIds) {
    const userVecFile = path.join(selfiesDir, `user_${cid}.json`);
    if (fs.existsSync(userVecFile)) {
      try {
        const v = JSON.parse(fs.readFileSync(userVecFile, 'utf8'));
        if (v && Array.isArray(v)) return v;
      } catch (_) {}
    }
    const guestVecFile = path.join(selfiesDir, `guest_${cid}.json`);
    if (fs.existsSync(guestVecFile)) {
      try {
        const v = JSON.parse(fs.readFileSync(guestVecFile, 'utf8'));
        if (v && Array.isArray(v)) return v;
      } catch (_) {}
    }
  }

  if (email) {
    try {
      const guests = await prisma.guest.findMany({ where: { email }, select: { id: true } });
      for (const g of guests) {
        const gVec = path.join(selfiesDir, `guest_${g.id}.json`);
        if (fs.existsSync(gVec)) {
          try {
            const v = JSON.parse(fs.readFileSync(gVec, 'utf8'));
            if (v && Array.isArray(v)) return v;
          } catch (_) {}
        }
      }
    } catch (_) {}
  }

  return null;
};

const {
  verifyGuestAuth,
  verifyFamilyAuth,
  validateCircleSession,
  checkIsUniversalAdmin,
  resolveGalleryAccessContext,
} = require('../../utils/galleryAuth');

module.exports = {
  PHOTO_UPLOAD_DIR,
  getImageContentType,
  getDerivedThumbnail,
  getArchiver,
  checkPreviewToken,
  isMobileAppRequest,
  isLegacyAppVersionAtMost,
  resolveMatchedPaginationQuery,
  guestAnchors,
  checkUserSelfie,
  ensureUserSelfieMigrated,
  resolveAnchorVector,
  logTelemetry,
  verifyGuestAuth,
  verifyFamilyAuth,
  validateCircleSession,
  checkIsUniversalAdmin,
  resolveGalleryAccessContext,
};

