const { prisma } = require('../prisma');
const { pool } = require('../db');

const COUPLE_ROLES = ['BRIDE', 'GROOM', 'COUPLE'];
const PRIVILEGED_ROLES = ['BRIDE', 'GROOM', 'COUPLE', 'ADMIN', 'UNIVERSAL_ADMIN'];

/**
 * Checks whether a token payload, CircleUser ID, or email belongs to a Universal Admin.
 */
async function checkIsUniversalAdmin({ decoded, userId, email, guest, circleUser } = {}) {
  if (
    decoded?.isUniversalAdmin ||
    decoded?.role === 'admin' ||
    (Array.isArray(decoded?.roles) && decoded.roles.includes('admin'))
  ) {
    return true;
  }

  const guestRole = (guest?.displayRole || '').toString().trim().toUpperCase();
  if (['ADMIN', 'UNIVERSAL_ADMIN'].includes(guestRole)) {
    return true;
  }

  const candidateUserId = Number(circleUser?.id || userId || decoded?.userId || 0);
  if (candidateUserId > 0) {
    const record = await prisma.universalAdmin.findUnique({
      where: { userId: candidateUserId }
    }).catch(() => null);
    if (record) return true;
  }

  const checkEmail = (guest?.email || circleUser?.email || email || decoded?.email || '').trim().toLowerCase();
  if (checkEmail) {
    const cu = circleUser || await prisma.circleUser.findUnique({ where: { email: checkEmail } }).catch(() => null);
    if (cu) {
      const record = await prisma.universalAdmin.findUnique({
        where: { userId: Number(cu.id) }
      }).catch(() => null);
      if (record) return true;
    }
  }

  return false;
}

/**
 * Resolves unified gallery access context (Universal Admin, Bride/Groom/Couple, and full access).
 */
async function resolveGalleryAccessContext({ eventId, decoded, guest, circleUser, candidateCoupleGuests } = {}) {
  const isUniversalAdmin = await checkIsUniversalAdmin({ decoded, guest, circleUser });

  let resolvedDisplayRole = (guest?.displayRole || decoded?.displayRole || '').toString().trim().toUpperCase() || null;

  if (!isUniversalAdmin && (!resolvedDisplayRole || !COUPLE_ROLES.includes(resolvedDisplayRole)) && eventId && guest) {
    const cleanEmail = (guest.email || decoded?.email || '').trim().toLowerCase();
    const cleanPhone = (guest.phoneNumber || circleUser?.phoneNumber || '').replace(/\D/g, '');

    if (cleanEmail || cleanPhone.length >= 10) {
      const candidates = candidateCoupleGuests || await prisma.guest.findMany({
        where: { eventId, displayRole: { in: COUPLE_ROLES } }
      }).catch(() => []);

      const found = candidates.find((c) => {
        if (c.eventId && c.eventId !== eventId) return false;
        const cgEmail = (c.email || '').trim().toLowerCase();
        const cgPhone = (c.phoneNumber || '').replace(/\D/g, '');
        if (cleanEmail && cgEmail && cleanEmail === cgEmail) return true;
        if (cleanPhone.length >= 10 && cgPhone.length >= 10 && cleanPhone === cgPhone) return true;
        return false;
      });

      if (found) {
        resolvedDisplayRole = found.displayRole.trim().toUpperCase();
      }
    }
  }

  if (isUniversalAdmin && (!resolvedDisplayRole || resolvedDisplayRole === 'GUEST')) {
    resolvedDisplayRole = 'ADMIN';
  }
  if (!resolvedDisplayRole) {
    resolvedDisplayRole = 'GUEST';
  }

  const isBrideOrGroom = Boolean(isUniversalAdmin || PRIVILEGED_ROLES.includes(resolvedDisplayRole));
  const hasFullAccess = Boolean(isUniversalAdmin || isBrideOrGroom || guest?.hasFullAccess);

  return {
    isUniversalAdmin,
    displayRole: resolvedDisplayRole,
    isBrideOrGroom,
    hasFullAccess,
  };
}

// Middleware helper to verify guest JWT token
async function verifyGuestAuth(req, reply) {
  try {
    let token = null;
    const authHeader = req.headers.authorization;
    if (authHeader && authHeader.startsWith('Bearer ')) {
      token = authHeader.split(' ')[1];
    } else if (req.query && req.query.token) {
      token = req.query.token;
    }

    if (!token) {
      return reply.code(401).send({ error: 'Missing or invalid token' });
    }

    // Access fastify instance via req.server
    const decoded = req.server.jwt.verify(token);
    let isAdminPreview = false;
    let isUniversalAdmin = Boolean(
      decoded.isUniversalAdmin ||
      decoded.role === 'admin' ||
      (decoded.roles && decoded.roles.includes('admin'))
    );
    if (decoded.role !== 'guest' && decoded.role !== 'family' && !isUniversalAdmin) {
      if (decoded.isAdminPreview && req.params.slug && decoded.slug.toLowerCase().trim() === req.params.slug.toLowerCase().trim()) {
        isAdminPreview = true;
      } else {
        return reply.code(403).send({ error: 'Access denied' });
      }
    }

    let event = null;
    // Validate JWT eventId matches the URL slug to prevent cross-event access
    if (req.params.slug) {
      event = await prisma.galleryEvent.findUnique({
        where: { slug: req.params.slug.toLowerCase().trim() }
      });
      if (!event) {
        return reply.code(404).send({ error: 'Event not found' });
      }
      if (!isAdminPreview && decoded.role === 'guest' && decoded.eventId && event.id !== decoded.eventId) {
        return reply.code(403).send({ error: 'Token does not match this event' });
      }
      if (!event.active && !isAdminPreview) {
        return reply.code(403).send({ error: 'Gallery is inactive' });
      }
      req.event = event; // Cache the event for downstream handlers
    }

    let guestId = decoded.guestId;
    if (isUniversalAdmin && event) {
      const adminEmail = (decoded.email || 'admin@mistyvisuals.com').trim().toLowerCase();
      let adminGuest = await prisma.guest.findFirst({
        where: { eventId: event.id, email: adminEmail }
      });
      if (!adminGuest) {
        adminGuest = await prisma.guest.create({
          data: {
            eventId: event.id,
            email: adminEmail,
            name: decoded.name || 'Universal Admin',
            provider: 'system',
            providerId: 'universal-admin',
            displayRole: 'ADMIN',
            hasFullAccess: true
          }
        });
      }
      guestId = adminGuest.id;
    } else if (isAdminPreview && event) {
      // Find or create the Admin Preview guest
      let adminGuest = await prisma.guest.findFirst({
        where: { eventId: event.id, email: 'admin@mistyvisuals.com' }
      });
      if (!adminGuest) {
        adminGuest = await prisma.guest.create({
          data: {
            eventId: event.id,
            email: 'admin@mistyvisuals.com',
            name: 'Admin Preview',
            provider: 'system',
            providerId: 'admin-preview',
            hasFullAccess: true
          }
        });
      }
      guestId = adminGuest.id;
    } else if (decoded.role === 'family' && event && decoded.email) {
      const email = (decoded.email || '').trim().toLowerCase();
      let familyGuest = await prisma.guest.findFirst({
        where: { eventId: event.id, email }
      });
      if (!familyGuest) {
        const user = await prisma.circleUser.findUnique({ where: { email } });
        familyGuest = await prisma.guest.create({
          data: {
            eventId: event.id,
            email,
            name: user ? user.name : (decoded.name || 'Family Guest'),
            phoneNumber: user ? user.phoneNumber : null,
            provider: user ? user.provider : 'circle',
            providerId: user ? user.providerId : 'circle',
            hasFullAccess: !event.fullCode && !event.partialCode
          }
        });
      }
      guestId = familyGuest.id;
    }

    // Fetch guest status from database to get the real-time access level
    const dbGuest = guestId ? await prisma.guest.findUnique({
      where: { id: guestId }
    }) : null;

    if (!isAdminPreview && !isUniversalAdmin) {
      if (!dbGuest) {
        return reply.code(403).send({ error: 'Access denied: Participant removed from gallery' });
      }
      if (dbGuest.isBlocked) {
        return reply.code(403).send({ error: 'Access denied: Participant is blocked' });
      }
      // Automatically reactivate guest ONLY if they were marked as 'LEFT'
      if (dbGuest.status === 'LEFT') {
        await prisma.$executeRaw`UPDATE guests SET status = 'ACTIVE', updated_at = NOW() WHERE id = ${dbGuest.id} AND status = 'LEFT'`.catch(() => {});
      }
    }

    // Verify session sid is still active in circle_user_sessions (if token is associated with a session)
    if (decoded.sid) {
      const activeSess = await pool.query(
        `SELECT id FROM circle_user_sessions WHERE id = $1 AND logout_at IS NULL`,
        [decoded.sid]
      ).catch(() => ({ rows: [] }));
      if (!activeSess.rows || activeSess.rows.length === 0) {
        return reply.code(401).send({ error: 'Session terminated (logged in on another device)', code: 'ERR_SESSION_REVOKED' });
      }
    }

    const resolvedUserId = decoded.userId || (dbGuest ? dbGuest.id : 0);
    const access = await resolveGalleryAccessContext({
      eventId: event ? event.id : decoded.eventId,
      decoded: { ...decoded, isUniversalAdmin },
      guest: dbGuest
    });
    isUniversalAdmin = access.isUniversalAdmin;

    req.guest = {
      ...decoded,
      guestId,
      userId: resolvedUserId,
      eventId: event ? event.id : decoded.eventId,
      role: isUniversalAdmin ? 'admin' : (decoded.role || 'guest'),
      displayRole: access.displayRole,
      hasFullAccess: access.hasFullAccess,
      isBrideOrGroom: access.isBrideOrGroom,
      isUniversalAdmin,
      isPreviewMode: isAdminPreview
    };
  } catch (err) {
    if (err.statusCode === 401) return reply.code(401).send(err.response || err);
    const errMessage = (err.message || '').toLowerCase();
    if (errMessage.includes('expired') || errMessage.includes('jwt expired')) {
      return reply.code(401).send({ error: 'Token expired', code: 'ERR_TOKEN_EXPIRED' });
    }
    return reply.code(401).send({ error: 'Unauthorized session', code: 'ERR_INVALID_TOKEN' });
  }
}

// Middleware helper to verify global family JWT token
async function verifyFamilyAuth(req, reply) {
  try {
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      return reply.code(401).send({ error: 'Missing or invalid token', code: 'ERR_UNAUTHORIZED' });
    }
    const token = authHeader.split(' ')[1];
    const decoded = req.server.jwt.verify(token);
    if (decoded.role !== 'family' && decoded.role !== 'guest' && decoded.role !== 'admin' && !decoded.isUniversalAdmin) {
      return reply.code(403).send({ error: 'Access denied' });
    }
    if (!decoded.email) {
      return reply.code(403).send({ error: 'Access denied: Email missing' });
    }

    // Require active session sid in circle_user_sessions
    if (!decoded.sid) {
      return reply.code(401).send({ error: 'Session expired. Please log in again.', code: 'ERR_SESSION_EXPIRED' });
    }

    const activeSess = await pool.query(
      `SELECT id FROM circle_user_sessions WHERE id = $1 AND logout_at IS NULL`,
      [decoded.sid]
    ).catch(() => ({ rows: [] }));
    if (!activeSess.rows || activeSess.rows.length === 0) {
      return reply.code(401).send({ error: 'Session terminated (logged in on another device)', code: 'ERR_SESSION_REVOKED' });
    }

    const userRecord = await prisma.circleUser.findUnique({
      where: { email: decoded.email.trim().toLowerCase() }
    }).catch(() => null);

    const universalAdminRecord = userRecord ? await prisma.universalAdmin.findUnique({
      where: { userId: userRecord.id }
    }).catch(() => null) : null;

    const isUniversalAdmin = Boolean(universalAdminRecord);

    req.family = {
      ...decoded,
      userId: userRecord ? userRecord.id : decoded.userId,
      isUniversalAdmin,
      role: isUniversalAdmin ? 'admin' : decoded.role
    };
  } catch (err) {
    if (err.statusCode === 401) return reply.code(401).send(err.response || err);
    const errMessage = (err.message || '').toLowerCase();
    if (errMessage.includes('expired') || errMessage.includes('jwt expired')) {
      return reply.code(401).send({ error: 'Token expired', code: 'ERR_TOKEN_EXPIRED' });
    }
    return reply.code(401).send({ error: 'Unauthorized session', code: 'ERR_INVALID_TOKEN' });
  }
}

// Check whether a session ID is still active in circle_user_sessions
async function validateCircleSession(sid) {
  if (!sid) return true;
  try {
    const activeSess = await pool.query(
      `SELECT id FROM circle_user_sessions WHERE id = $1 AND logout_at IS NULL`,
      [sid]
    );
    return Boolean(activeSess.rows && activeSess.rows.length > 0);
  } catch (_) {
    return false;
  }
}

module.exports = {
  verifyGuestAuth,
  verifyFamilyAuth,
  validateCircleSession,
  checkIsUniversalAdmin,
  resolveGalleryAccessContext,
};
