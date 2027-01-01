const crypto = require('crypto');

const MAX_MEDIA_TOKEN_TTL_SECONDS = 300;
const DEFAULT_MEDIA_TOKEN_TTL_SECONDS = 300;
const CLOCK_SKEW_SECONDS = 30;
const MEDIA_COOKIE_NAME = 'mv_media';

function getSigningSecret() {
  const secret =
    process.env.MEDIA_SIGNING_SECRET ||
    process.env.AUTH_SECRET ||
    process.env.JWT_SECRET;
  if (!secret || typeof secret !== 'string' || !secret.trim()) {
    throw new Error('MEDIA_SIGNING_SECRET (or AUTH_SECRET/JWT_SECRET) is required for media tokens.');
  }
  return secret;
}

function base64UrlEncode(input) {
  return Buffer.from(input)
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/g, '');
}

function base64UrlDecode(input) {
  if (!input || typeof input !== 'string') return null;
  let normalized = input.replace(/-/g, '+').replace(/_/g, '/');
  while (normalized.length % 4) normalized += '=';
  return Buffer.from(normalized, 'base64').toString('utf8');
}

function computeSignature(payloadB64, secret) {
  return crypto
    .createHmac('sha256', secret)
    .update(payloadB64)
    .digest('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/g, '');
}

function normalizePath(rawPath) {
  if (!rawPath || typeof rawPath !== 'string') return null;
  const clean = rawPath.trim().replace(/^\/+/, '');
  if (!clean || clean.includes('..') || clean.includes('\\')) return null;
  return clean;
}

/**
 * Mints a short-lived event-scoped HMAC-SHA256 media authorization token.
 * Hard maximum TTL is strictly 300 seconds (5 minutes).
 */
function mintMediaToken({
  eventId,
  eventSlug,
  guestId = null,
  userId = null,
  role = 'guest',
  displayRole = 'GUEST',
  hasFullAccess = false,
  canViewPrivate = false,
  path = null,
  ttlSeconds = DEFAULT_MEDIA_TOKEN_TTL_SECONDS,
}) {
  if (!eventId || !eventSlug) {
    throw new Error('eventId and eventSlug are required to mint a media token.');
  }

  const ttl = Number(ttlSeconds);
  if (!Number.isInteger(ttl) || ttl <= 0 || ttl > MAX_MEDIA_TOKEN_TTL_SECONDS) {
    throw new Error(`mediaToken TTL must be an integer between 1 and ${MAX_MEDIA_TOKEN_TTL_SECONDS} seconds.`);
  }

  const secret = getSigningSecret();
  const iat = Math.floor(Date.now() / 1000);
  const exp = iat + ttl;
  const cleanPath = path != null ? normalizePath(path) : null;

  const payload = {
    eid: Number(eventId),
    slug: String(eventSlug).trim().toLowerCase(),
    gid: guestId != null ? Number(guestId) : null,
    uid: userId != null ? Number(userId) : null,
    role: String(role || 'guest').toLowerCase(),
    dRole: String(displayRole || 'GUEST').toUpperCase(),
    full: Boolean(hasFullAccess),
    priv: Boolean(canViewPrivate),
    ...(cleanPath ? { path: cleanPath } : {}),
    iat,
    exp,
  };

  const payloadB64 = base64UrlEncode(JSON.stringify(payload));
  const sig = computeSignature(payloadB64, secret);
  return {
    token: `${payloadB64}.${sig}`,
    iat,
    exp,
    ttlSeconds: ttl,
  };
}

/**
 * Verifies a media token's HMAC signature, expiry, max TTL, and optional scoping claims.
 */
function verifyMediaToken(token, expected = {}) {
  if (!token || typeof token !== 'string') {
    return { valid: false, reason: 'missing_token' };
  }

  const parts = token.split('.');
  if (parts.length !== 2 || !parts[0] || !parts[1]) {
    return { valid: false, reason: 'malformed_token' };
  }

  let secret;
  try {
    secret = getSigningSecret();
  } catch {
    return { valid: false, reason: 'missing_secret' };
  }

  const [payloadB64, providedSig] = parts;
  const expectedSig = computeSignature(payloadB64, secret);
  const providedBuf = Buffer.from(providedSig);
  const expectedBuf = Buffer.from(expectedSig);
  if (
    providedBuf.length !== expectedBuf.length ||
    !crypto.timingSafeEqual(providedBuf, expectedBuf)
  ) {
    return { valid: false, reason: 'invalid_signature' };
  }

  let claims;
  try {
    const decoded = base64UrlDecode(payloadB64);
    claims = JSON.parse(decoded);
  } catch {
    return { valid: false, reason: 'invalid_payload' };
  }

  if (!claims || typeof claims !== 'object') {
    return { valid: false, reason: 'invalid_payload' };
  }

  const { eid, slug, gid, uid, iat, exp, priv, path: claimPath } = claims;
  if (!eid || !slug || !Number.isInteger(iat) || !Number.isInteger(exp)) {
    return { valid: false, reason: 'missing_claims' };
  }

  if (exp <= iat || exp - iat > MAX_MEDIA_TOKEN_TTL_SECONDS) {
    return { valid: false, reason: 'invalid_lifetime' };
  }

  const now = Math.floor(Date.now() / 1000);
  if (iat > now + CLOCK_SKEW_SECONDS) {
    return { valid: false, reason: 'issued_in_future' };
  }
  if (exp <= now) {
    return { valid: false, reason: 'expired' };
  }

  if (expected.eventId != null && Number(eid) !== Number(expected.eventId)) {
    return { valid: false, reason: 'wrong_event' };
  }
  if (expected.eventSlug && String(slug).toLowerCase() !== String(expected.eventSlug).trim().toLowerCase()) {
    return { valid: false, reason: 'wrong_event_slug' };
  }
  if (expected.guestId != null && Number(gid) !== Number(expected.guestId)) {
    return { valid: false, reason: 'wrong_guest' };
  }
  if (expected.userId != null && Number(uid) !== Number(expected.userId)) {
    return { valid: false, reason: 'wrong_user' };
  }
  if (expected.requirePrivate && !priv) {
    return { valid: false, reason: 'private_access_denied' };
  }

  if (expected.path) {
    const cleanTarget = normalizePath(expected.path);
    if (!cleanTarget) {
      return { valid: false, reason: 'invalid_path' };
    }
    if (claimPath && cleanTarget !== claimPath) {
      return { valid: false, reason: 'path_mismatch' };
    }
    const lowerTarget = cleanTarget.toLowerCase();
    // Enforce strict fail-closed namespace scoping (case-insensitive prefix matching)
    if (lowerTarget.startsWith('events/')) {
      const eventPrefix = `events/${String(slug).toLowerCase()}/`;
      if (!lowerTarget.startsWith(eventPrefix)) {
        return { valid: false, reason: 'cross_event_path' };
      }
    } else if (lowerTarget.startsWith('moodboard/events/')) {
      const mbPrefix = `moodboard/events/${Number(eid)}/`;
      if (!lowerTarget.startsWith(mbPrefix)) {
        return { valid: false, reason: 'cross_event_path' };
      }
    } else if (lowerTarget.startsWith('users/selfies/')) {
      return { valid: false, reason: 'selfie_requires_user_auth' };
    } else {
      return { valid: false, reason: 'unsupported_path_prefix' };
    }
  }

  return { valid: true, claims };
}

function setMediaCookie(reply, token, ttlSeconds = DEFAULT_MEDIA_TOKEN_TTL_SECONDS) {
  if (!reply || typeof reply.header !== 'function' || !token) return;
  const isProd = process.env.NODE_ENV === 'production';
  const attrs = [
    `${MEDIA_COOKIE_NAME}=${encodeURIComponent(token)}`,
    'Path=/',
    `Max-Age=${ttlSeconds}`,
    'HttpOnly',
    'SameSite=Lax',
  ];
  if (isProd) {
    attrs.push('Secure');
    attrs.push('Domain=.mistyvisuals.com');
  }
  reply.header('Set-Cookie', attrs.join('; '));
}

function issueMediaTokenForReply(reply, params) {
  const minted = mintMediaToken(params);
  setMediaCookie(reply, minted.token, minted.ttlSeconds);
  return {
    mediaToken: minted.token,
    mediaTokenExp: minted.exp,
  };
}

module.exports = {
  MAX_MEDIA_TOKEN_TTL_SECONDS,
  DEFAULT_MEDIA_TOKEN_TTL_SECONDS,
  MEDIA_COOKIE_NAME,
  mintMediaToken,
  verifyMediaToken,
  setMediaCookie,
  issueMediaTokenForReply,
};
