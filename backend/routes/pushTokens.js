/**
 * Push Token Registration Routes
 * Allows mobile devices to register their Expo Push Tokens,
 * associate them with authenticated users/guests, and toggle preferences.
 */

const { prisma } = require('../prisma');

module.exports = async function pushTokenRoutes(fastify, opts) {

  // Helper to extract authenticated user info if token is present
  function tryExtractAuth(req) {
    const authHeader = req.headers.authorization;
    if (authHeader && authHeader.startsWith('Bearer ')) {
      try {
        const token = authHeader.split(' ')[1];
        const decoded = fastify.jwt.verify(token);
        return {
          userId: decoded.userId || null,
          guestId: decoded.guestId || null,
          email: decoded.email || null,
        };
      } catch (_) {}
    }
    return { userId: null, guestId: null, email: null };
  }

  // ── Register / Upsert Device Push Token ──
  fastify.post('/api/user/push-token', async (req, reply) => {
    const { token, platform, isActive } = req.body || {};

    if (!token || typeof token !== 'string') {
      return reply.code(400).send({ error: 'Push token is required' });
    }

    const auth = tryExtractAuth(req);
    const hasAuthenticatedIdentity = Boolean(auth.userId || auth.guestId || auth.email);

    try {
      let record;
      if (hasAuthenticatedIdentity) {
        // Authenticated registration: explicitly replace all ownership fields
        // so stale userId/guestId/email from a previous account cannot remain attached.
        record = await prisma.userPushToken.upsert({
          where: { token },
          update: {
            userId: auth.userId ?? null,
            guestId: auth.guestId ?? null,
            email: auth.email ?? null,
            ...(platform ? { platform: String(platform).toLowerCase() } : {}),
            isActive: isActive !== false,
            updatedAt: new Date(),
          },
          create: {
            token,
            userId: auth.userId ?? null,
            guestId: auth.guestId ?? null,
            email: auth.email ?? null,
            platform: platform ? String(platform).toLowerCase() : null,
            isActive: isActive !== false,
          },
        });
      } else {
        // Unauthenticated cold boot: never overwrite or erase an existing account's binding.
        const existing = await prisma.userPushToken.findUnique({ where: { token } });
        if (existing) {
          record = existing;
        } else {
          record = await prisma.userPushToken.create({
            data: {
              token,
              userId: null,
              guestId: null,
              email: null,
              platform: platform ? String(platform).toLowerCase() : null,
              isActive: isActive !== false,
            },
          });
        }
      }

      return { status: 'success', id: record.id };
    } catch (err) {
      req.log.error(err);
      return reply.code(500).send({ error: 'Failed to save push token' });
    }
  });

  function hasIdentity(auth) {
    return Boolean(auth && (auth.userId || auth.guestId || auth.email));
  }

  function doesTokenBelongToAuth(record, auth) {
    if (!record || !hasIdentity(auth)) return false;
    if (auth.userId != null && record.userId != null && Number(auth.userId) === Number(record.userId)) {
      return true;
    }
    if (auth.guestId != null && record.guestId != null && Number(auth.guestId) === Number(record.guestId)) {
      return true;
    }
    if (
      auth.email &&
      record.email &&
      String(auth.email).trim().toLowerCase() === String(record.email).trim().toLowerCase()
    ) {
      return true;
    }
    return false;
  }

  // ── Deactivate / Unregister Push Token (Logout) ──
  fastify.delete('/api/user/push-token', async (req, reply) => {
    const auth = tryExtractAuth(req);
    if (!hasIdentity(auth)) {
      return reply.code(401).send({ error: 'Authentication required' });
    }

    const { token } = req.body || {};
    if (!token || typeof token !== 'string') {
      return reply.code(400).send({ error: 'Token is required' });
    }

    try {
      const existing = await prisma.userPushToken.findUnique({ where: { token } });
      if (!existing) {
        return { status: 'success' };
      }
      if (!doesTokenBelongToAuth(existing, auth)) {
        return reply.code(403).send({ error: 'Not authorized to deactivate this push token' });
      }
      await prisma.userPushToken.updateMany({
        where: { token },
        data: { isActive: false, updatedAt: new Date() },
      });
      return { status: 'success' };
    } catch (err) {
      req.log.error(err);
      return reply.code(500).send({ error: 'Failed to deactivate token' });
    }
  });

  // ── Update Notification Preferences Toggle ──
  fastify.patch('/api/user/push-preferences', async (req, reply) => {
    const auth = tryExtractAuth(req);
    if (!hasIdentity(auth)) {
      return reply.code(401).send({ error: 'Authentication required' });
    }

    const { token, isActive } = req.body || {};
    if (!token || typeof token !== 'string' || typeof isActive !== 'boolean') {
      return reply.code(400).send({ error: 'Token and isActive boolean are required' });
    }

    try {
      const existing = await prisma.userPushToken.findUnique({ where: { token } });
      if (!existing) {
        return reply.code(404).send({ error: 'Push token not found' });
      }
      if (!doesTokenBelongToAuth(existing, auth)) {
        return reply.code(403).send({ error: 'Not authorized to update preferences for this push token' });
      }
      await prisma.userPushToken.updateMany({
        where: { token },
        data: { isActive, updatedAt: new Date() },
      });
      return { status: 'success' };
    } catch (err) {
      req.log.error(err);
      return reply.code(500).send({ error: 'Failed to update preferences' });
    }
  });

  // ── Developer / Admin Test Push (Admin Only) ──
  const { requireAdmin } = opts || {};
  fastify.post('/api/user/push-test', async (req, reply) => {
    if (typeof requireAdmin === 'function') {
      const adminAuth = requireAdmin(req, reply);
      if (!adminAuth) return;
    } else {
      return reply.code(403).send({ error: 'Admin authentication required' });
    }

    const { token, title, body, data } = req.body || {};
    if (!token) return reply.code(400).send({ error: 'Token is required' });

    const { sendExpoPushNotifications } = require('../services/pushNotificationService');
    const result = await sendExpoPushNotifications([
      {
        to: token,
        title: title || 'Test Celebration Alert ✨',
        body: body || 'This is a test notification from MyCircle.',
        data: data || { test: true },
        sound: 'default',
      },
    ]);

    return { status: 'success', result };
  });
};
