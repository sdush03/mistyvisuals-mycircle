const fs = require('fs');
const path = require('path');
const { prisma } = require('../../prisma');
const { pool } = require('../../db');
const qdrant = require('../../utils/qdrant');
const faceRecManager = require('../../utils/faceRecManager');
const { uploadAssetWithRetry } = require('../../utils/r2');
const { verifyAppleToken } = require('../../utils/appleAuth');
const { createRateLimiter, getClientIp } = require('../../utils/rateLimiter');
const { issueMediaTokenForReply } = require('../../utils/mediaToken');
const {
  guestAnchors,
  checkUserSelfie,
  ensureUserSelfieMigrated,
  resolveAnchorVector,
  getDerivedThumbnail,
  verifyGuestAuth,
  isMobileAppRequest,
  resolveMatchedPaginationQuery,
  validateCircleSession,
  checkIsUniversalAdmin,
  resolveGalleryAccessContext,
} = require('./galleryCommon');

const passcodeRateLimiter = createRateLimiter({
  name: 'guest_auth',
  timeWindowMs: 15 * 60 * 1000,
  max: 10,
  keyGenerator: (req) => `${getClientIp(req)}:${req.params.slug || ''}`,
  errorMessage: 'Too many authentication attempts. Please wait 15 minutes.'
});

const aiSelfieRateLimiter = createRateLimiter({
  name: 'ai_selfie',
  timeWindowMs: 10 * 60 * 1000,
  max: 10,
  keyGenerator: (req) => `${getClientIp(req)}:${req.params.slug || 'validate'}`,
  errorMessage: 'Selfie processing limit reached. Please wait 10 minutes before retrying.'
});

module.exports = async function guestAuthMatchingRoutes(fastify, opts) {

  // Verify OAuth tokens (Google/Apple) and register guest
  fastify.post('/api/gallery/public/events/:slug/auth', { preHandler: passcodeRateLimiter }, async (req, reply) => {
    const slug = req.params.slug.toLowerCase().trim();
    const { provider, token, name, email, code } = req.body;

    if (!provider || !token) {
      return reply.code(400).send({ error: 'Provider and token are required' });
    }

    try {
      const event = await prisma.galleryEvent.findUnique({ where: { slug } });
      if (!event || !event.active) return reply.code(404).send({ error: 'Event not found or inactive' });

      let verifiedEmail = null;
      let verifiedName = null;
      let providerId = null;

      if (provider === 'google') {
        const verifyResponse = await fetch(`https://oauth2.googleapis.com/tokeninfo?id_token=${token}`);
        if (!verifyResponse.ok) {
          return reply.code(400).send({ error: 'Invalid Google token' });
        }
        const ticket = await verifyResponse.json();
        verifiedEmail = ticket.email;
        verifiedName = ticket.name || ticket.given_name;
        providerId = ticket.sub;
      } else if (provider === 'apple') {
        const appleClaims = await verifyAppleToken(token);

        if (!appleClaims) {
          return reply.code(400).send({ error: 'Invalid Apple identity token' });
        }

        const stableId = appleClaims.sub;
        verifiedEmail = appleClaims.email || email || `apple_${stableId}@privaterelay.appleid.com`;
        verifiedName = name || 'Apple User';
        providerId = stableId;
      } else {
        return reply.code(400).send({ error: 'Unsupported authentication provider' });
      }

      const dbPasscode = event.fullCode;
      const dbPartialPasscode = event.partialCode;

      let guest = await prisma.guest.findFirst({
        where: { eventId: event.id, email: verifiedEmail }
      });

      let user = await prisma.circleUser.findUnique({
        where: { email: verifiedEmail }
      });
      if (!user) {
        user = await prisma.circleUser.create({
          data: {
            email: verifiedEmail,
            name: verifiedName,
            provider,
            providerId
          }
        });
      }

      const isUniversalAdmin = await checkIsUniversalAdmin({ circleUser: user, email: verifiedEmail });
      let isCodeValid = isUniversalAdmin;
      let passcodeVerified = isUniversalAdmin;

      if (guest && guest.isBlocked && !isUniversalAdmin) {
        return reply.code(403).send({ error: 'Access denied: Participant is blocked' });
      }

      const needsPasscode = !guest || guest.status === 'LEFT';

      if (!isUniversalAdmin) {
        if (!code) {
          if (needsPasscode) {
            return reply.code(400).send({ error: 'Passcode is required to access this gallery', code: 'PASSCODE_REQUIRED' });
          }
        } else {
          const cleanCode = code.trim().toUpperCase();
          const cleanFull = dbPasscode ? dbPasscode.trim().toUpperCase() : null;
          const cleanPartial = dbPartialPasscode ? dbPartialPasscode.trim().toUpperCase() : null;

          if (cleanFull && cleanCode === cleanFull) {
            isCodeValid = true;
            passcodeVerified = true;
          } else if (cleanPartial && cleanCode === cleanPartial) {
            isCodeValid = false;
            passcodeVerified = true;
          } else {
            return reply.code(400).send({ error: 'Invalid passcode' });
          }
        }
      }

      if (!guest) {
        guest = await prisma.guest.create({
          data: {
            eventId: event.id,
            email: verifiedEmail,
            name: user.name,
            phoneNumber: user.phoneNumber,
            provider,
            providerId,
            displayRole: isUniversalAdmin ? 'ADMIN' : undefined,
            hasFullAccess: isCodeValid
          }
        });
      } else if (guest.status === 'LEFT') {
        if (!passcodeVerified) {
          return reply.code(403).send({ error: 'Passcode required to rejoin this gallery', code: 'EVENT_JOIN_REQUIRED' });
        }
        guest = await prisma.guest.update({
          where: { id: guest.id },
          data: { hasFullAccess: isCodeValid }
        });
        await prisma.$executeRaw`UPDATE guests SET status = 'ACTIVE', updated_at = NOW() WHERE id = ${guest.id} AND status = 'LEFT'`;
      } else {
        if (isCodeValid && !guest.hasFullAccess) {
          guest = await prisma.guest.update({
            where: { id: guest.id },
            data: { hasFullAccess: true }
          });
        }
      }

      await ensureUserSelfieMigrated(fastify, user.id, verifiedEmail);
      const hasSelfie = await checkUserSelfie(user.id, guest.id);

      const access = await resolveGalleryAccessContext({
        eventId: event.id,
        decoded: { userId: user.id, email: verifiedEmail, isUniversalAdmin },
        guest,
        circleUser: user
      });

      const isApp = req.headers['x-client-type'] === 'app' || isMobileAppRequest(req);
      const clientKind = isApp ? 'app' : 'desktop';

      await pool.query(
        `UPDATE circle_user_sessions
         SET logout_at = NOW()
         WHERE user_id = $1 AND client_kind = $2 AND logout_at IS NULL`,
        [user.id, clientKind]
      ).catch(() => {});

      const newSess = await pool.query(
        `INSERT INTO circle_user_sessions (user_id, client_kind, device_type, user_agent, login_at)
         VALUES ($1, $2, $3, $4, NOW())
         RETURNING id`,
        [user.id, clientKind, isApp ? 'mobile' : 'desktop', req.headers['user-agent'] || '']
      ).catch(() => ({ rows: [] }));
      const sessionId = Number(newSess.rows?.[0]?.id || 0);

      const sessionToken = fastify.jwt.sign({
        guestId: guest.id,
        userId: user.id,
        eventId: event.id,
        email: guest.email,
        role: access.isUniversalAdmin ? 'admin' : 'guest',
        displayRole: access.displayRole,
        hasFullAccess: access.hasFullAccess,
        isUniversalAdmin: access.isUniversalAdmin,
        sid: sessionId || undefined,
        clientKind
      }, { expiresIn: '365d' });

      const mediaAuth = issueMediaTokenForReply(reply, {
        eventId: event.id,
        eventSlug: slug,
        guestId: guest.id,
        userId: user.id,
        role: access.isUniversalAdmin ? 'admin' : 'guest',
        displayRole: access.displayRole,
        hasFullAccess: access.hasFullAccess,
        canViewPrivate: Boolean(access.isBrideOrGroom || access.isUniversalAdmin),
      });

      return {
        token: sessionToken,
        ...mediaAuth,
        guest: {
          id: guest.id,
          name: user.name || guest.name,
          email: guest.email,
          phoneNumber: user.phoneNumber,
          hasFullAccess: access.hasFullAccess,
          displayRole: access.displayRole,
          isUniversalAdmin: access.isUniversalAdmin,
          isBrideOrGroom: access.isBrideOrGroom,
          hasSelfie,
          selfieUrl: user.selfieUrl || null,
          selfieGuestId: user.id
        }
      };
    } catch (err) {
      req.log.error(err);
      return reply.code(500).send({ error: 'Authentication failed' });
    }
  });

  // Exchange a global Circle/family session token for a wedding-specific guest session token (Seamless SSO)
  fastify.post('/api/gallery/public/events/:slug/auth-from-family', async (req, reply) => {
    const slug = req.params.slug.toLowerCase().trim();
    const authHeader = req.headers.authorization;

    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      return reply.code(400).send({ error: 'Circle Authorization token is required' });
    }

    const circleToken = authHeader.split(' ')[1];
    const { code } = req.body || {};

    try {
      let decoded;
      try {
        decoded = fastify.jwt.verify(circleToken);
      } catch (jwtErr) {
        return reply.code(401).send({ error: 'Invalid or expired Circle session' });
      }

      if (decoded.sid) {
        const isSessionActive = await validateCircleSession(decoded.sid);
        if (!isSessionActive) {
          return reply.code(401).send({ error: 'Session terminated (logged in on another device)', code: 'SESSION_TERMINATED' });
        }
      }

      if ((decoded.role !== 'family' && decoded.role !== 'guest' && decoded.role !== 'admin' && !decoded.isUniversalAdmin) || !decoded.email) {
        return reply.code(403).send({ error: 'Access denied: Invalid session role' });
      }

      const event = await prisma.galleryEvent.findUnique({ where: { slug } });
      if (!event || !event.active) return reply.code(404).send({ error: 'Event not found or inactive' });

      const dbPasscode = event.fullCode;
      const dbPartialPasscode = event.partialCode;

      const email = (decoded.email || '').trim().toLowerCase();
      const user = await prisma.circleUser.findUnique({
        where: { email }
      });
      if (!user && decoded.role === 'family') {
        return reply.code(404).send({ error: 'User profile not found' });
      }

      let guest = await prisma.guest.findFirst({
        where: { eventId: event.id, email }
      });

      const isUniversalAdmin = await checkIsUniversalAdmin({ decoded, circleUser: user, email });
      let isCodeValid = isUniversalAdmin;
      let passcodeVerified = isUniversalAdmin;

      if (guest && guest.isBlocked && !isUniversalAdmin) {
        return reply.code(403).send({ error: 'Access denied: Participant is blocked' });
      }

      const needsPasscode = !guest || guest.status === 'LEFT';

      if (!isUniversalAdmin) {
        if (!code) {
          if (needsPasscode) {
            return reply.code(400).send({ error: 'Passcode is required to access this gallery', code: 'PASSCODE_REQUIRED' });
          }
        } else {
          const cleanCode = code.trim().toUpperCase();
          const cleanFull = dbPasscode ? dbPasscode.trim().toUpperCase() : null;
          const cleanPartial = dbPartialPasscode ? dbPartialPasscode.trim().toUpperCase() : null;

          if (cleanFull && cleanCode === cleanFull) {
            isCodeValid = true;
            passcodeVerified = true;
          } else if (cleanPartial && cleanCode === cleanPartial) {
            isCodeValid = false;
            passcodeVerified = true;
          } else {
            return reply.code(400).send({ error: 'Invalid passcode' });
          }
        }
      }

      const userName = user ? user.name : (guest ? guest.name : 'Guest');
      const userPhone = user ? user.phoneNumber : (guest ? guest.phoneNumber : null);
      const userProvider = user ? user.provider : (guest ? guest.provider : 'circle');
      const userProviderId = user ? user.providerId : (guest ? guest.providerId : 'circle');
      const userId = user ? user.id : (decoded.userId || guest?.id || 0);

      if (!guest) {
        guest = await prisma.guest.create({
          data: {
            eventId: event.id,
            email,
            name: userName,
            phoneNumber: userPhone,
            provider: userProvider,
            providerId: userProviderId,
            displayRole: isUniversalAdmin ? 'ADMIN' : undefined,
            hasFullAccess: isCodeValid
          }
        });
      } else if (guest.status === 'LEFT') {
        if (!passcodeVerified) {
          return reply.code(403).send({ error: 'Passcode required to rejoin this gallery', code: 'EVENT_JOIN_REQUIRED' });
        }
        guest = await prisma.guest.update({
          where: { id: guest.id },
          data: { hasFullAccess: isCodeValid }
        });
        await prisma.$executeRaw`UPDATE guests SET status = 'ACTIVE', updated_at = NOW() WHERE id = ${guest.id} AND status = 'LEFT'`;
      } else {
        if (isCodeValid && !guest.hasFullAccess) {
          guest = await prisma.guest.update({
            where: { id: guest.id },
            data: { hasFullAccess: true }
          });
        }
      }

      if (user) {
        await ensureUserSelfieMigrated(fastify, user.id, email);
      }
      const hasSelfie = await checkUserSelfie(user?.id, guest?.id);

      const access = await resolveGalleryAccessContext({
        eventId: event.id,
        decoded: { ...decoded, isUniversalAdmin },
        guest,
        circleUser: user
      });

      const sessionToken = fastify.jwt.sign({
        guestId: guest.id,
        userId: userId,
        eventId: event.id,
        email: guest.email,
        role: access.isUniversalAdmin ? 'admin' : 'guest',
        displayRole: access.displayRole,
        hasFullAccess: access.hasFullAccess,
        isUniversalAdmin: access.isUniversalAdmin,
        sid: decoded?.sid,
        clientKind: decoded?.clientKind
      }, { expiresIn: '365d' });

      const mediaAuth = issueMediaTokenForReply(reply, {
        eventId: event.id,
        eventSlug: slug,
        guestId: guest.id,
        userId: userId,
        role: access.isUniversalAdmin ? 'admin' : 'guest',
        displayRole: access.displayRole,
        hasFullAccess: access.hasFullAccess,
        canViewPrivate: Boolean(access.isBrideOrGroom || access.isUniversalAdmin),
      });

      return {
        token: sessionToken,
        ...mediaAuth,
        guest: {
          id: guest.id,
          name: userName || guest.name,
          email: guest.email,
          phoneNumber: userPhone,
          hasFullAccess: access.hasFullAccess,
          displayRole: access.displayRole,
          isUniversalAdmin: access.isUniversalAdmin,
          isBrideOrGroom: access.isBrideOrGroom,
          hasSelfie,
          selfieUrl: user?.selfieUrl || null,
          selfieGuestId: user?.id || null
        }
      };
    } catch (err) {
      req.log.error(err);
      return reply.code(500).send({ error: 'SSO transition failed' });
    }
  });

  // Upgrade guest session to Full Access by providing a valid passcode
  fastify.post('/api/gallery/public/events/:slug/upgrade', { preHandler: [verifyGuestAuth, passcodeRateLimiter] }, async (req, reply) => {
    const slug = req.params.slug.toLowerCase().trim();
    const { code } = req.body;

    if (!code) {
      return reply.code(400).send({ error: 'Passcode is required' });
    }

    try {
      const event = req.event || await prisma.galleryEvent.findUnique({ where: { slug } });
      if (!event) return reply.code(404).send({ error: 'Event not found' });

      const isCodeValid = event.fullCode && code.trim().toUpperCase() === event.fullCode.trim().toUpperCase();

      if (!isCodeValid) {
        return reply.code(400).send({ error: 'Invalid passcode' });
      }

      const guestId = req.guest.guestId;
      const updatedGuest = await prisma.guest.update({
        where: { id: guestId },
        data: { hasFullAccess: true }
      });

      // Automatically reset status from LEFT to ACTIVE when guest upgrades / enters passcode
      await prisma.$executeRaw`UPDATE guests SET status = 'ACTIVE', updated_at = NOW() WHERE id = ${guestId} AND status = 'LEFT'`.catch(() => {});

      const access = await resolveGalleryAccessContext({
        eventId: event.id,
        decoded: req.guest,
        guest: updatedGuest
      });

      const sessionToken = fastify.jwt.sign({
        guestId: updatedGuest.id,
        userId: req.guest.userId,
        eventId: event.id,
        email: updatedGuest.email,
        role: access.isUniversalAdmin ? 'admin' : 'guest',
        displayRole: access.displayRole,
        hasFullAccess: true,
        isUniversalAdmin: access.isUniversalAdmin,
        sid: req.guest?.sid,
        clientKind: req.guest?.clientKind
      }, { expiresIn: '365d' });

      return {
        success: true,
        token: sessionToken,
        guest: {
          id: updatedGuest.id,
          name: updatedGuest.name,
          email: updatedGuest.email,
          phoneNumber: updatedGuest.phoneNumber,
          hasFullAccess: true,
          displayRole: access.displayRole,
          isUniversalAdmin: access.isUniversalAdmin,
          isBrideOrGroom: access.isBrideOrGroom,
          hasSelfie: await checkUserSelfie(req.guest.userId, req.guest.guestId)
        }
      };
    } catch (err) {
      req.log.error(err);
      return reply.code(500).send({ error: 'Failed to upgrade access level' });
    }
  });

  // Store/update guest phone number
  fastify.post('/api/gallery/public/events/:slug/phone', { preHandler: verifyGuestAuth }, async (req, reply) => {
    const { phoneNumber } = req.body;
    if (!phoneNumber) return reply.code(400).send({ error: 'Phone number is required' });

    try {
      const existingUser = await prisma.circleUser.findFirst({
        where: {
          phoneNumber,
          NOT: { email: req.guest.email }
        }
      });
      if (existingUser) {
        return reply.code(400).send({ error: 'This phone number is already registered with another account.' });
      }

      await prisma.circleUser.update({
        where: { email: req.guest.email },
        data: { phoneNumber }
      });
      await prisma.guest.update({
        where: { id: req.guest.guestId },
        data: { phoneNumber }
      });
      return { status: 'success' };
    } catch (err) {
      req.log.error(err);
      return reply.code(500).send({ error: 'Failed to update phone number' });
    }
  });

  // Guest upload and verify selfie
  fastify.post('/api/gallery/public/events/:slug/selfie', { preHandler: [verifyGuestAuth, aiSelfieRateLimiter], bodyLimit: 10 * 1024 * 1024 }, async (req, reply) => {
    const eventId = req.guest.eventId;
    const guestKey = `${req.guest.email}_${eventId}`;
    const userId = req.guest.userId;

    const selfiesDir = path.join(__dirname, '..', '..', 'uploads', 'photos', 'selfies');
    fs.mkdirSync(selfiesDir, { recursive: true });
    const tempPath = path.join(selfiesDir, `temp_selfie_${userId}_${Date.now()}.jpg`);

    try {
      const data = await req.file();
      if (!data) return reply.code(400).send({ error: 'No image uploaded' });

      const buffer = await data.toBuffer();

      fs.writeFileSync(tempPath, buffer);

      const res = await faceRecManager.validateSelfie(tempPath);

      if (!res.success || !res.vector) {
        return reply.code(400).send({ error: res.error || 'Failed to validate face on selfie' });
      }

      const selfieFilename = `user_${userId}_${Date.now()}.jpg`;
      const selfieUrl = await uploadAssetWithRetry(buffer, selfieFilename, `users/selfies`, 'image/jpeg');

      if (userId) {
        await prisma.circleUser.update({
          where: { id: userId },
          data: { selfieVector: res.vector, selfieUrl }
        }).catch(err => req.log.warn('CircleUser selfie save failed:', err.message));

        const userRecord = await prisma.circleUser.findUnique({ where: { id: userId }, select: { email: true } });
        if (userRecord?.email) {
          const guestProfiles = await prisma.guest.findMany({ where: { email: userRecord.email } });
          for (const g of guestProfiles) {
            const key = `${userRecord.email}_${g.eventId}`;
            guestAnchors[key] = { anchorVector: res.vector, extraVectors: [] };
          }
        }
      } else {
        guestAnchors[guestKey] = { anchorVector: res.vector, extraVectors: [] };
      }

      // Check if existing photos already match this newly registered selfie (Scenario 7)
      setImmediate(async () => {
        try {
          const matchRes = await qdrant.searchVectors(eventId, res.vector, 100, 0.35);
          const uniqueMatchCount = new Set((matchRes || []).map(m => Number(m.photo_id ?? m.photoId)).filter(Boolean)).size;
          if (uniqueMatchCount > 0) {
            const guestEmail = req.guest.email || '';
            const emailVariants = [guestEmail, guestEmail.toLowerCase()].filter(Boolean);
            const pushTokens = await prisma.userPushToken.findMany({
              where: {
                OR: [
                  { email: { in: emailVariants } },
                  ...(req.guest.id ? [{ guestId: req.guest.id }] : []),
                  ...(userId ? [{ userId }] : []),
                ],
                isActive: true,
              },
              select: { token: true }
            });
            if (pushTokens.length > 0) {
              const pushService = require('../../services/pushNotificationService');
              const eventRecord = await prisma.galleryEvent.findUnique({ where: { id: eventId } });
              const couple = pushService.formatCoupleNames(eventRecord?.title);
              for (const pt of pushTokens) {
                await pushService.notifyInstantFaceMatches({
                  token: pt.token,
                  count: uniqueMatchCount,
                  slug: req.params.slug,
                  coupleNames: couple
                });
              }
            }
          }
        } catch (notifErr) {
          req.log.warn('Instant match push notification error:', notifErr?.message || notifErr);
        }
      });

      return { status: 'success', selfieUrl };
    } catch (err) {
      req.log.error('Selfie upload failed:', err.message);
      return reply.code(500).send({ error: err.message || 'Failed to upload selfie' });
    } finally {
      if (tempPath && fs.existsSync(tempPath)) {
        try { fs.unlinkSync(tempPath); } catch (_) {}
      }
    }
  });

  // Get matched photos of the guest using their saved selfie vector
  fastify.get('/api/gallery/public/events/:slug/matched-photos', { preHandler: verifyGuestAuth }, async (req, reply) => {
    const tStart = Date.now();
    let qdrantMs = 0;
    let dbMs = 0;
    const eventId = req.guest.eventId;
    const guestKey = `${req.guest.email}_${eventId}`;
    const userId = req.guest.userId;
    const guestId = req.guest.guestId;

    try {
      const event = req.event || await prisma.galleryEvent.findUnique({ where: { id: eventId } });
      if (!event) return reply.code(404).send({ error: 'Event not found' });

      if (event.allowDownloads === false && !req.guest?.isPreviewMode && !req.guest?.isUniversalAdmin && !isMobileAppRequest(req)) {
        return reply.code(403).send({
          error: 'This gallery has download protection enabled and can only be viewed in the Misty Visuals mobile app.',
          code: 'APP_ONLY_GALLERY'
        });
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
        return { photos: [] };
      }

      const extraVectors = guestAnchors[guestKey].extraVectors || [];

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
        const tQdrantStart = Date.now();
        const mainMatches = await qdrant.searchVectors(eventId, anchorVector, 100000, 0.35);
        const photoIdsSet = new Set(mainMatches.map(m => m.photo_id));
        
        for (const extraVec of extraVectors) {
          const extraMatches = await qdrant.searchVectors(eventId, extraVec, 100000, 0.35);
          extraMatches.forEach(m => photoIdsSet.add(m.photo_id));
        }
        photoIds = Array.from(photoIdsSet);
        qdrantMs = Date.now() - tQdrantStart;
      }

      if (photoIds.length === 0 && (process.env.NODE_ENV === 'development' || process.env.MOCK_AI === 'true')) {
        const fallbackPhotos = await prisma.photo.findMany({
          where: { eventId },
          take: 3
        });
        photoIds = fallbackPhotos.map(p => p.id);
      }

      const { offset, limit } = resolveMatchedPaginationQuery(req);

      const isUniversalAdmin = Boolean(req.guest?.isUniversalAdmin || req.guest?.role === 'admin');
      const guestRole = (req.guest?.displayRole || '').toString().trim().toUpperCase();
      const isBrideOrGroom = isUniversalAdmin || ['BRIDE', 'GROOM', 'COUPLE', 'ADMIN', 'UNIVERSAL_ADMIN'].includes(guestRole);

      const matchedWhere = {
        id: { in: photoIds },
        eventId,
        isPrivate: false
      };

      const tDbStart = Date.now();
      const photos = photoIds.length > 0
        ? await prisma.photo.findMany({
            where: matchedWhere,
            select: {
              id: true,
              r2Url: true,
              thumbnailUrl: true,
              filename: true,
              originalFileSize: true,
              tabName: true,
              createdAt: true,
              capturedAt: true,
              width: true,
              height: true,
              isPrivate: true,
              _count: {
                select: {
                  likes: true
                }
              },
              likes: {
                where: { guestId },
                select: { id: true }
              }
            },
            orderBy: [
              { capturedAt: { sort: 'asc', nulls: 'last' } },
              { id: 'asc' }
            ],
            skip: offset,
            ...(limit ? { take: limit } : {})
          })
        : [];
      dbMs = Date.now() - tDbStart;

      const mappedPhotos = photos.map(p => ({
        id: p.id,
        r2Url: p.r2Url,
        thumbnailUrl: getDerivedThumbnail(p.thumbnailUrl, p.r2Url),
        filename: p.filename,
        originalSize: p.originalFileSize,
        tabName: p.tabName,
        createdAt: p.createdAt,
        capturedAt: p.capturedAt,
        width: p.width,
        height: p.height,
        likeCount: p._count?.likes || 0,
        isLiked: p.likes && p.likes.length > 0,
        isPrivate: isBrideOrGroom ? (p.isPrivate || false) : undefined,
        isLocked: isBrideOrGroom ? (p.isPrivate || false) : undefined
      }));

      const totalMatched = (!limit && offset === 0) || (limit && offset === 0 && mappedPhotos.length < limit)
        ? mappedPhotos.length
        : (photoIds.length > 0 ? await prisma.photo.count({ where: matchedWhere }) : 0);

      try {
        await prisma.guest.update({
          where: { id: guestId },
          data: { matchCount: totalMatched }
        });
      } catch (err) {
        req.log.warn('Failed to save matchCount for guest:', err.message);
      }

      const totalMs = Date.now() - tStart;
      req.log.info({ eventId, guestId, matches: mappedPhotos.length, totalMatched, qdrantMs, dbMs, totalMs }, `[PERF ⏱️ /matched-photos] ${totalMs}ms | Qdrant: ${qdrantMs}ms | DB: ${dbMs}ms | returning: ${mappedPhotos.length}/${totalMatched}`);

      return {
        photos: mappedPhotos,
        total: totalMatched,
        hasMore: limit ? (offset + mappedPhotos.length) < totalMatched : false,
        offset,
        limit: limit || mappedPhotos.length
      };
    } catch (err) {
      req.log.error(err);
      return reply.code(500).send({ error: 'Failed to retrieve matched photos' });
    }
  });

  // Dynamic live search on uploaded selfie vector (Option B)
  fastify.post('/api/gallery/public/events/:slug/search', { preHandler: verifyGuestAuth }, async (req, reply) => {
    const eventId = req.guest.eventId;
    const guestKey = `${req.guest.email}_${eventId}`;
    const guestId = req.guest.guestId;
    const userId = req.guest.userId;

    let tempPath = null;

    try {
      const event = req.event || await prisma.galleryEvent.findUnique({ where: { id: eventId } });
      if (event && event.allowDownloads === false && !req.guest?.isPreviewMode && !req.guest?.isUniversalAdmin && !isMobileAppRequest(req)) {
        return reply.code(403).send({
          error: 'This gallery has download protection enabled and can only be viewed in the Misty Visuals mobile app.',
          code: 'APP_ONLY_GALLERY'
        });
      }

      const data = await req.file();
      if (!data) return reply.code(400).send({ error: 'No selfie image provided' });

      const buffer = await data.toBuffer();
      const tempDir = path.join(__dirname, '..', '..', 'uploads', 'temp');
      fs.mkdirSync(tempDir, { recursive: true });
      tempPath = path.join(tempDir, `search_${Date.now()}_${Math.random().toString(36).substr(2, 9)}.jpg`);
      fs.writeFileSync(tempPath, buffer);

      const res = await faceRecManager.validateSelfie(tempPath);

      if (!res.success || !res.vector) {
        return reply.code(400).send({ error: res.error || 'Failed to detect face on image' });
      }

      if (!guestAnchors[guestKey]) {
        const anchorVector = await resolveAnchorVector({
          userId,
          email: req.guest.email,
          guestId
        });
        guestAnchors[guestKey] = { anchorVector: anchorVector || null, extraVectors: [] };
      }

      guestAnchors[guestKey].extraVectors.push(res.vector);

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
          const anchorVector = guestAnchors[guestKey].anchorVector || res.vector;
          const matchRes = await faceRecManager.matchSelfie(anchorVector, dbVectors, guestAnchors[guestKey].extraVectors);
          if (matchRes.matches) {
            photoIds = matchRes.matches.map(m => m.photoId);
          }
        }
      } else {
        const mainVector = guestAnchors[guestKey].anchorVector || res.vector;
        const mainMatches = await qdrant.searchVectors(eventId, mainVector, 100000, 0.35);
        const photoIdsSet = new Set(mainMatches.map(m => m.photo_id));

        for (const extraVec of guestAnchors[guestKey].extraVectors) {
          const extraMatches = await qdrant.searchVectors(eventId, extraVec, 100000, 0.35);
          extraMatches.forEach(m => photoIdsSet.add(m.photo_id));
        }
        photoIds = Array.from(photoIdsSet);
      }

      const isUniversalAdmin = Boolean(req.guest?.isUniversalAdmin || req.guest?.role === 'admin');
      const guestRole = (req.guest?.displayRole || '').toString().trim().toUpperCase();
      const isBrideOrGroom = isUniversalAdmin || ['BRIDE', 'GROOM', 'COUPLE', 'ADMIN', 'UNIVERSAL_ADMIN'].includes(guestRole);

      const searchWhere = {
        id: { in: photoIds },
        eventId,
        isPrivate: false
      };

      const totalMatched = photoIds.length > 0 ? await prisma.photo.count({ where: searchWhere }) : 0;
      const { offset, limit } = resolveMatchedPaginationQuery(req);

      const photos = await prisma.photo.findMany({
        where: searchWhere,
        select: {
          id: true,
          r2Url: true,
          thumbnailUrl: true,
          filename: true,
          originalFileSize: true,
          tabName: true,
          capturedAt: true,
          width: true,
          height: true,
          isPrivate: true,
          _count: {
            select: {
              likes: true
            }
          },
          likes: {
            where: { guestId },
            select: { id: true }
          }
        },
        orderBy: [
          { capturedAt: { sort: 'asc', nulls: 'last' } },
          { id: 'asc' }
        ],
        skip: offset,
        ...(limit ? { take: limit } : {})
      });

      const mappedPhotos = photos.map(p => ({
        id: p.id,
        r2Url: p.r2Url,
        thumbnailUrl: getDerivedThumbnail(p.thumbnailUrl, p.r2Url),
        filename: p.filename,
        originalSize: p.originalFileSize,
        tabName: p.tabName,
        capturedAt: p.capturedAt,
        width: p.width,
        height: p.height,
        likeCount: p._count?.likes || 0,
        isLiked: p.likes && p.likes.length > 0,
        isPrivate: isBrideOrGroom ? (p.isPrivate || false) : undefined,
        isLocked: isBrideOrGroom ? (p.isPrivate || false) : undefined
      }));

      return {
        photos: mappedPhotos,
        total: totalMatched,
        hasMore: limit ? (offset + mappedPhotos.length) < totalMatched : false,
        offset,
        limit: limit || mappedPhotos.length
      };
    } catch (err) {
      req.log.error('Option B live face search failed:', err.message);
      return reply.code(500).send({ error: 'Search failed' });
    } finally {
      if (tempPath && fs.existsSync(tempPath)) {
        try { fs.unlinkSync(tempPath); } catch (_) {}
      }
    }
  });

  // Verify anchor vector and add extra face features (Option B)
  fastify.post('/api/gallery/public/events/:slug/verify-anchor', { preHandler: verifyGuestAuth }, async (req, reply) => {
    const eventId = req.guest.eventId;
    const guestKey = `${req.guest.email}_${eventId}`;
    const { action } = req.body;

    if (!guestAnchors[guestKey] || !guestAnchors[guestKey].extraVectors || guestAnchors[guestKey].extraVectors.length === 0) {
      return { status: 'ok', message: 'No extra vectors to verify' };
    }

    if (action === 'accept') {
      guestAnchors[guestKey].extraVectors = [];
      return { status: 'accepted', message: 'Anchor vector verified and retained' };
    } else {
      guestAnchors[guestKey].extraVectors.pop();
      return { status: 'rejected', message: 'Last search face vector discarded' };
    }
  });

  // Mint or refresh a short-lived event-scoped media authorization token (max 300s)
  fastify.post('/api/gallery/public/events/:slug/media-token', { preHandler: verifyGuestAuth }, async (req, reply) => {
    try {
      const slug = req.params.slug.toLowerCase().trim();
      const event = req.event || await prisma.galleryEvent.findUnique({ where: { slug } });
      if (!event || !event.active) {
        return reply.code(404).send({ error: 'Event not found or inactive' });
      }

      const isUniversalAdmin = Boolean(req.guest?.isUniversalAdmin);
      const isBrideOrGroom = Boolean(req.guest?.isBrideOrGroom);
      const canViewPrivate = isUniversalAdmin || isBrideOrGroom;

      let scopedPath = null;
      const rawPath = req.body && typeof req.body === 'object' ? req.body.path : null;
      if (rawPath != null) {
        if (typeof rawPath !== 'string') {
          return reply.code(400).send({ error: 'Invalid media path' });
        }
        let decodedPath;
        try {
          decodedPath = decodeURIComponent(rawPath);
        } catch {
          return reply.code(400).send({ error: 'Invalid media path encoding' });
        }
        // Reject double-encoded sequences (e.g. %252e%252e -> %2e%2e)
        if (decodedPath.includes('%')) {
          let redecoded = decodedPath;
          try { redecoded = decodeURIComponent(decodedPath); } catch {}
          if (redecoded !== decodedPath) {
            return reply.code(400).send({ error: 'Invalid media path encoding' });
          }
        }
        const cleaned = decodedPath.trim().replace(/^\/+/, '');
        if (!cleaned || cleaned.includes('..') || cleaned.includes('\\') || cleaned.includes('\0')) {
          return reply.code(400).send({ error: 'Invalid media path' });
        }
        const lower = cleaned.toLowerCase();
        const allowedEventPrefix = `events/${slug}/`;
        const allowedMoodboardPrefix = `moodboard/events/${event.id}/`;
        if (!lower.startsWith(allowedEventPrefix) && !lower.startsWith(allowedMoodboardPrefix)) {
          return reply.code(403).send({ error: 'Media path does not belong to this event' });
        }
        scopedPath = cleaned;
      }

      const mediaAuth = issueMediaTokenForReply(reply, {
        eventId: event.id,
        eventSlug: slug,
        guestId: req.guest?.guestId ?? null,
        userId: req.guest?.userId ?? null,
        role: isUniversalAdmin ? 'admin' : 'guest',
        displayRole: req.guest?.displayRole || (isUniversalAdmin ? 'ADMIN' : 'GUEST'),
        hasFullAccess: Boolean(req.guest?.hasFullAccess || isUniversalAdmin),
        canViewPrivate,
        path: scopedPath,
      });

      return {
        success: true,
        ...mediaAuth,
        eventSlug: slug,
        canViewPrivate,
      };
    } catch (err) {
      req.log.error(err);
      return reply.code(500).send({ error: 'Failed to issue media token' });
    }
  });
};
