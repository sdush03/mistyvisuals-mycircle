/**
 * In-Memory Sliding Window Rate Limiter Utility for Fastify
 * High-performance, zero-dependency protection against brute force, DoS, and bot abuse.
 */

const net = require('net');

const memoryStore = new Map();

const TRUSTED_LOOPBACK_PROXIES = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);

function isTrustedProxyPeer(addr) {
  if (!addr || typeof addr !== 'string') return false;
  return TRUSTED_LOOPBACK_PROXIES.has(addr.trim());
}

function normalizeValidIp(candidate) {
  if (!candidate || typeof candidate !== 'string') return null;
  const trimmed = candidate.trim();
  if (!trimmed) return null;
  return net.isIP(trimmed) ? trimmed : null;
}

// Cleanup expired records every 60 seconds to avoid memory accumulation
const cleanupTimer = setInterval(() => {
  const now = Date.now();
  for (const [key, record] of memoryStore.entries()) {
    if (now > record.resetTime) {
      memoryStore.delete(key);
    }
  }
}, 60000);
if (cleanupTimer.unref) cleanupTimer.unref();

function getClientIp(req) {
  const socketIp = normalizeValidIp(req.raw?.socket?.remoteAddress);

  // Only inspect forwarding headers when the direct TCP connection comes from our trusted local reverse proxy (nginx).
  // Untrusted direct clients cannot spoof X-Forwarded-For or X-Real-IP.
  if (isTrustedProxyPeer(socketIp)) {
    // 1. Prefer X-Real-IP, which nginx overwrites unconditionally with $remote_addr.
    const realIp = normalizeValidIp(
      typeof req.headers?.['x-real-ip'] === 'string' ? req.headers['x-real-ip'] : null
    );
    if (realIp) return realIp;

    // 2. Otherwise read the RIGHTMOST valid entry of X-Forwarded-For (appended by nginx),
    //    never index [0] which is attacker-controlled when using $proxy_add_x_forwarded_for.
    const forwarded = req.headers?.['x-forwarded-for'];
    if (typeof forwarded === 'string') {
      const parts = forwarded.split(',');
      for (let i = parts.length - 1; i >= 0; i--) {
        const candidate = normalizeValidIp(parts[i]);
        if (candidate) return candidate;
      }
    }

    const fastifyIp = normalizeValidIp(req.ip);
    if (fastifyIp) return fastifyIp;
  }

  return socketIp || normalizeValidIp(req.ip) || '127.0.0.1';
}

/**
 * Creates a Fastify preHandler rate limit hook.
 * @param {Object} options
 * @param {string} options.name - Identifier for the rate limiter bucket
 * @param {number} options.timeWindowMs - Window size in milliseconds
 * @param {number} options.max - Maximum requests per window
 * @param {Function} [options.keyGenerator] - Custom key generator function
 * @param {string} [options.errorMessage] - User-facing error message
 */
function createRateLimiter(options) {
  const name = options.name || 'default';
  const timeWindowMs = options.timeWindowMs || 60000; // default 1 min
  const max = options.max || 100;
  const errorMessage = options.errorMessage || 'Too many requests. Please try again later.';
  const keyGenerator = options.keyGenerator || (req => getClientIp(req));

  return async function rateLimitHook(req, reply) {
    const rawKey = keyGenerator(req);
    const key = `${name}:${rawKey}`;
    const now = Date.now();

    let record = memoryStore.get(key);

    if (!record || now > record.resetTime) {
      record = {
        count: 1,
        resetTime: now + timeWindowMs,
      };
      memoryStore.set(key, record);
    } else {
      record.count += 1;
    }

    const remaining = Math.max(0, max - record.count);
    const retryAfterSec = Math.ceil((record.resetTime - now) / 1000);

    reply.header('X-RateLimit-Limit', max);
    reply.header('X-RateLimit-Remaining', remaining);
    reply.header('X-RateLimit-Reset', Math.ceil(record.resetTime / 1000));

    if (record.count > max) {
      reply.header('Retry-After', retryAfterSec);
      if (typeof options.onRateLimit === 'function') {
        return options.onRateLimit(req, reply, retryAfterSec);
      }
      return reply.code(429).send({
        error: errorMessage,
        retryAfterSeconds: retryAfterSec,
      });
    }
  };
}

module.exports = {
  createRateLimiter,
  getClientIp,
};
