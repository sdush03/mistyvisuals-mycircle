const fs = require('fs');
const path = require('path');
const { prisma } = require('../../prisma');
const qdrant = require('../../utils/qdrant');
const faceRecManager = require('../../utils/faceRecManager');
const { createRateLimiter, getClientIp } = require('../../utils/rateLimiter');
const {
  guestAnchors,
  resolveAnchorVector,
  getArchiver,
  verifyGuestAuth,
  resolveGalleryAccessContext,
} = require('./galleryCommon');

const zipDownloadRateLimiter = createRateLimiter({
  name: 'zip_download',
  timeWindowMs: 15 * 60 * 1000,
  max: 5,
  keyGenerator: (req) => `${getClientIp(req)}:${req.params.slug || ''}`,
  errorMessage: 'Too many ZIP archive download requests. Please wait 15 minutes before requesting another.'
});

const bulkPinRateLimiter = createRateLimiter({
  name: 'bulk_pin',
  timeWindowMs: 15 * 60 * 1000,
  max: 5,
  keyGenerator: (req) => `${getClientIp(req)}:${req.params.slug || ''}`,
  errorMessage: 'Too many bulk PIN attempts. Please wait 15 minutes.'
});

module.exports = async function downloadRoutes(fastify, opts) {

  // Stream matched photos of the guest as a ZIP file
  fastify.get('/api/gallery/public/events/:slug/download-my-photos', { preHandler: [verifyGuestAuth, zipDownloadRateLimiter] }, async (req, reply) => {
    const eventId = req.guest.eventId;
    const guestKey = `${req.guest.email}_${eventId}`;
    const userId = req.guest.userId;
    const guestId = req.guest.guestId;

    try {
      const event = req.event || await prisma.galleryEvent.findUnique({ where: { id: eventId } });
      if (!event) return reply.code(404).send({ error: 'Event not found' });

      if (event.allowDownloads === false && !req.guest?.isUniversalAdmin && !req.guest?.isPreviewMode) {
        return reply.code(403).send({ error: 'Downloads are disabled for this gallery' });
      }

      let anchorVector = guestAnchors[guestKey]?.anchorVector;

      if (!anchorVector) {
        anchorVector = await resolveAnchorVector({
          userId,
          email: req.guest.email,
          guestId
        });

        if (anchorVector) {
          guestAnchors[guestKey] = { anchorVector, extraVectors: [] };
        }
      }

      if (!anchorVector) {
        return reply.code(400).send({ error: 'No selfie captured yet' });
      }

      const extraVectors = guestAnchors[guestKey]?.extraVectors || [];

      const validPhotos = await prisma.photo.findMany({
        where: { eventId },
        select: { id: true }
      });
      const validPhotoIds = new Set(validPhotos.map(p => p.id));

      let photoIds = [];
      if (qdrant.isMock) {
        let dbVectors = qdrant.mockCache
          .filter(item => item.eventId === eventId && validPhotoIds.has(item.photoId))
          .map(item => ({
            photoId: item.photoId,
            faceId: item.faceId,
            vector: item.vector
          }));

        if (dbVectors.length > 0) {
          try {
            const res = await faceRecManager.matchSelfie(anchorVector, dbVectors, extraVectors);
            if (res.matches) {
              photoIds = res.matches.map(m => m.photoId);
            }
          } catch (matchErr) {
            req.log.error('Match execution failed for saved selfie:', matchErr.message);
          }
        }
      } else {
        const mainMatches = await qdrant.searchVectors(eventId, anchorVector, 100000, 0.35);
        const photoIdsSet = new Set(mainMatches.map(m => m.photo_id));
        
        for (const extraVec of extraVectors) {
          const extraMatches = await qdrant.searchVectors(eventId, extraVec, 100000, 0.35);
          extraMatches.forEach(m => photoIdsSet.add(m.photo_id));
        }
        photoIds = Array.from(photoIdsSet);
      }

      if (photoIds.length === 0 && (process.env.NODE_ENV === 'development' || process.env.MOCK_AI === 'true')) {
        const fallbackPhotos = await prisma.photo.findMany({
          where: { eventId },
          take: 3
        });
        photoIds = fallbackPhotos.map(p => p.id);
      }

      const photos = await prisma.photo.findMany({
        where: {
          id: { in: photoIds },
          eventId,
          ...(!req.guest?.isBrideOrGroom && !req.guest?.isUniversalAdmin ? { isPrivate: false } : {})
        }
      });

      if (photos.length === 0) {
        return reply.code(400).send({ error: 'No matched photos found' });
      }

      try {
        await prisma.guest.update({
          where: { id: guestId },
          data: { downloadCount: { increment: photos.length } }
        });
      } catch (dbErr) {
        req.log.error('Failed to update guest downloadCount in download-my-photos:', dbErr.message);
      }

      const archiver = getArchiver();
      const { getObjectStream } = require('../../utils/r2');

      reply.header('Content-Type', 'application/zip');
      const formattedTitle = event.title.replace(/\s+/g, '_');
      const guestName = (req.guest.name || 'guest').replace(/\s+/g, '_');
      reply.header('Content-Disposition', `attachment; filename="${formattedTitle}_${guestName}_matched_photos.zip"`);

      const archive = archiver('zip', {
        store: true
      });

      (async () => {
        try {
          for (const photo of photos) {
            let key = '';
            try {
              const parsed = new URL(photo.r2Url);
              key = decodeURIComponent(parsed.pathname.substring(1));
            } catch (e) {
              key = decodeURIComponent(photo.r2Url.replace(/^\/?api\/photos\/file\//, ''));
            }

            if (key) {
              try {
                const fileStream = await getObjectStream(key);
                const folderName = photo.tabName ? `${photo.tabName}/` : '';
                archive.append(fileStream, { name: `${folderName}${photo.filename || path.basename(key)}` });
              } catch (err) {
                req.log.error(`Failed to append file ${key} to zip:`, err);
              }
            }
          }
          await archive.finalize();
        } catch (archiveErr) {
          req.log.error('Error during archive generation:', archiveErr);
          archive.destroy(archiveErr);
        }
      })();

      reply.send(archive);
      return reply;
    } catch (err) {
      req.log.error(err);
      reply.header('Content-Type', 'application/json');
      return reply.code(500).send({ error: 'Failed to generate matched photos archive' });
    }
  });

  // Proxy endpoint to force download files (requires authenticated event member or Universal Admin)
  fastify.get('/api/gallery/public/download-proxy', async (req, reply) => {
    const { url, filename } = req.query;
    if (!url) return reply.code(400).send({ error: 'URL is required' });
    try {
      let guestToken = req.query.token;
      if (!guestToken && req.headers.authorization && req.headers.authorization.startsWith('Bearer ')) {
        guestToken = req.headers.authorization.split(' ')[1];
      }
      if (!guestToken) {
        return reply.code(401).send({ error: 'Authentication required', code: 'ERR_UNAUTHORIZED' });
      }

      let decoded;
      try {
        decoded = fastify.jwt.verify(guestToken);
      } catch (_) {
        return reply.code(401).send({ error: 'Invalid or expired token', code: 'ERR_INVALID_TOKEN' });
      }

      // Match strictly by exact r2Url to prevent cross-event filename collisions
      const filenameFromUrl = url.split('/').pop() || '';
      const photo = await prisma.photo.findFirst({
        where: { r2Url: url },
        include: { galleryEvent: true }
      });

      if (!photo) {
        return reply.code(404).send({ error: 'Photo not found' });
      }

      let dbGuest = null;
      if (decoded.guestId) {
        dbGuest = await prisma.guest.findFirst({
          where: { id: decoded.guestId, eventId: photo.eventId }
        }).catch(() => null);
      }
      if (!dbGuest && decoded.email) {
        dbGuest = await prisma.guest.findFirst({
          where: { email: decoded.email.trim().toLowerCase(), eventId: photo.eventId }
        }).catch(() => null);
      }

      const access = await resolveGalleryAccessContext({
        eventId: photo.eventId,
        decoded,
        guest: dbGuest
      });
      const tokenIsUniversalAdmin = access.isUniversalAdmin;
      const tokenIsBrideOrGroom = access.isBrideOrGroom;

      if (!tokenIsUniversalAdmin) {
        if (!dbGuest) {
          return reply.code(403).send({ error: 'Passcode required to access this gallery', code: 'EVENT_JOIN_REQUIRED' });
        }
        if (dbGuest.isBlocked) {
          return reply.code(403).send({ error: 'Access denied: Participant is blocked' });
        }
        if (dbGuest.status === 'LEFT') {
          return reply.code(403).send({ error: 'Passcode required to rejoin this gallery', code: 'EVENT_JOIN_REQUIRED' });
        }
      }

      if (photo.galleryEvent && photo.galleryEvent.allowDownloads === false && !tokenIsUniversalAdmin) {
        return reply.code(403).send({ error: 'Downloads are disabled for this gallery' });
      }

      if (photo.isPrivate && !tokenIsBrideOrGroom) {
        return reply.code(403).send({ error: 'Only Bride, Groom, or Admin can download locked photos' });
      }

      // Determine true image target URL
      let targetImageUrl = photo.r2Url;
      if (targetImageUrl.startsWith('/')) {
        const host = req.headers.host || 'localhost:5001';
        const protocol = req.protocol || 'http';
        targetImageUrl = `${protocol}://${host}${targetImageUrl}`;
      }

      // --- SSRF Protection: Domain Allowlist (not blocklist) ---
      // Only allow fetching from our configured R2 CDN domain or localhost in dev mode.
      // This prevents SSRF to internal networks, cloud metadata, DNS rebinding, 
      // IPv6 bypasses, decimal/octal/hex IP encoding, and redirect-chain attacks.
      const parsedUrl = new URL(targetImageUrl);
      const hostname = parsedUrl.hostname.toLowerCase();
      const protocol = parsedUrl.protocol;

      // Only allow http: and https: protocols
      if (protocol !== 'http:' && protocol !== 'https:') {
        req.log.warn(`Blocked download-proxy request with disallowed protocol: ${protocol}`);
        return reply.code(400).send({ error: 'Invalid URL protocol' });
      }

      // Build the set of allowed hostnames
      const allowedHosts = new Set();
      if (process.env.R2_PUBLIC_DOMAIN_URL) {
        let r2Domain = process.env.R2_PUBLIC_DOMAIN_URL.trim();
        if (r2Domain.startsWith('http://')) r2Domain = r2Domain.substring(7);
        if (r2Domain.startsWith('https://')) r2Domain = r2Domain.substring(8);
        // Remove any trailing slashes or paths
        r2Domain = r2Domain.split('/')[0].toLowerCase();
        allowedHosts.add(r2Domain);
      }

      const isDev = process.env.NODE_ENV === 'development';
      if (isDev) {
        allowedHosts.add('localhost');
        allowedHosts.add('127.0.0.1');
        allowedHosts.add('0.0.0.0');
        allowedHosts.add('::1');
      }

      if (!allowedHosts.has(hostname)) {
        req.log.warn(`Blocked download-proxy request to disallowed host: ${hostname} (target: ${targetImageUrl})`);
        return reply.code(400).send({ error: 'Invalid URL target' });
      }

      // Fetch with redirect disabled to prevent redirect-chain SSRF bypasses
      const response = await fetch(targetImageUrl, {
        redirect: 'error',
        headers: {
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36'
        }
      });

      if (!response.ok) throw new Error(`Failed to fetch file: ${response.status} ${response.statusText}`);

      const contentType = response.headers.get('content-type') || 'image/jpeg';
      const arrayBuffer = await response.arrayBuffer();
      const buffer = Buffer.from(arrayBuffer);

      reply.header('Content-Type', contentType);
      reply.header('Content-Disposition', `attachment; filename="${filename || filenameFromUrl || 'download.jpg'}"`);
      reply.header('Access-Control-Allow-Origin', '*');

      try {
        let guestToken = req.query.token;
        if (!guestToken && req.headers.authorization && req.headers.authorization.startsWith('Bearer ')) {
          guestToken = req.headers.authorization.split(' ')[1];
        }
        if (guestToken) {
          const decoded = fastify.jwt.verify(guestToken);
          if (decoded && decoded.guestId) {
            await prisma.guest.update({
              where: { id: decoded.guestId },
              data: { downloadCount: { increment: 1 } }
            });
          }
        }
      } catch (tokenErr) {
        // Silent error
      }

      return reply.send(buffer);
    } catch (err) {
      req.log.error(`[Download Proxy Error] ${err.message}`, err);
      return reply.code(500).send({ error: 'Failed to download file' });
    }
  });

  // Verify bulk download PIN route
  fastify.post('/api/gallery/public/events/:slug/verify-bulk-pin', { preHandler: bulkPinRateLimiter }, async (req, reply) => {
    const slug = req.params.slug.toLowerCase().trim();
    const { pin } = req.body || {};

    try {
      const event = await prisma.galleryEvent.findUnique({
        where: { slug },
        select: {
          active: true,
          allowBulkDownloads: true,
          bulkDownloadPin: true
        }
      });

      if (!event || !event.active) {
        return reply.code(404).send({ error: 'Gallery not found' });
      }

      if (!event.allowBulkDownloads) {
        return reply.code(403).send({ error: 'Bulk downloads are disabled for this gallery' });
      }

      if (event.bulkDownloadPin && event.bulkDownloadPin !== pin) {
        return reply.code(401).send({ error: 'Invalid bulk download PIN' });
      }

      return { success: true };
    } catch (err) {
      req.log.error(err);
      return reply.code(500).send({ error: 'Server error verifying PIN' });
    }
  });

  // Bulk download streaming ZIP endpoint
  fastify.get('/api/gallery/public/events/:slug/bulk-download', { preHandler: zipDownloadRateLimiter }, async (req, reply) => {
    const slug = req.params.slug.toLowerCase().trim();
    const { pin, token: queryToken } = req.query;

    try {
      const event = await prisma.galleryEvent.findUnique({
        where: { slug },
        select: {
          id: true,
          title: true,
          active: true,
          allowBulkDownloads: true,
          bulkDownloadPin: true
        }
      });

      if (!event || !event.active) {
        return reply.code(404).send({ error: 'Gallery not found' });
      }

      let isPrivilegedRole = false;
      const authHeader = req.headers.authorization;
      const rawToken = queryToken || (authHeader && authHeader.startsWith('Bearer ') ? authHeader.split(' ')[1] : null);
      if (rawToken) {
        try {
          const decoded = fastify.jwt.verify(rawToken);
          let dbGuest = null;
          if (decoded.guestId) {
            dbGuest = await prisma.guest.findFirst({ where: { id: decoded.guestId, eventId: event.id } }).catch(() => null);
          } else if (decoded.email) {
            dbGuest = await prisma.guest.findFirst({ where: { email: decoded.email.trim().toLowerCase(), eventId: event.id } }).catch(() => null);
          }
          const access = await resolveGalleryAccessContext({
            eventId: event.id,
            decoded,
            guest: dbGuest
          });
          isPrivilegedRole = access.isBrideOrGroom || access.isUniversalAdmin;
        } catch (_) {}
      }

      if (!isPrivilegedRole) {
        if (!event.allowBulkDownloads) {
          return reply.code(403).send({ error: 'Bulk downloads are disabled for this gallery' });
        }

        if (event.bulkDownloadPin && event.bulkDownloadPin !== pin) {
          return reply.code(401).send({ error: 'Invalid bulk download PIN' });
        }
      }

      const photos = await prisma.photo.findMany({
        where: {
          eventId: event.id,
          ...(!isPrivilegedRole ? { isPrivate: false } : {})
        }
      });

      if (photos.length === 0) {
        return reply.code(400).send({ error: 'No photos found in this gallery' });
      }

      const archiver = getArchiver();
      const { getObjectStream } = require('../../utils/r2');

      reply.header('Content-Type', 'application/zip');
      reply.header('Content-Disposition', `attachment; filename="${event.title.replace(/\s+/g, '_')}_photos.zip"`);

      const archive = archiver('zip', {
        store: true
      });

      (async () => {
        try {
          for (const photo of photos) {
            let key = '';
            try {
              const parsed = new URL(photo.r2Url);
              key = decodeURIComponent(parsed.pathname.substring(1));
            } catch (e) {
              key = decodeURIComponent(photo.r2Url.replace(/^\/?api\/photos\/file\//, ''));
            }

            if (key) {
              try {
                const fileStream = await getObjectStream(key);
                const folderName = photo.tabName ? `${photo.tabName}/` : 'General/';
                archive.append(fileStream, { name: `${folderName}${photo.filename || path.basename(key)}` });
              } catch (err) {
                req.log.error(`Failed to append file ${key} to zip:`, err);
              }
            }
          }
          await archive.finalize();
        } catch (archiveErr) {
          req.log.error('Error during bulk archive generation:', archiveErr);
          archive.destroy(archiveErr);
        }
      })();

      reply.send(archive);
      return reply;
    } catch (err) {
      req.log.error(err);
      reply.header('Content-Type', 'application/json');
      return reply.code(500).send({ error: 'Failed to generate bulk download archive' });
    }
  });
};
