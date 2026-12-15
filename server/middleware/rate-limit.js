// Rate limits for the HTTP API and pages. A hotel has few devices, so these
// limits are high enough for normal front-desk, restaurant and guest use, while
// a broken client or an attacker cannot flood the server, the database or a
// password check. Keyed per client address (Express trust proxy is not enabled,
// so a forwarded header cannot be used to dodge the limit).
const { rateLimit } = require('express-rate-limit');

function buildLimiter(windowMs, limit, options = {}) {
  return rateLimit({
    windowMs,
    limit,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    skipSuccessfulRequests: Boolean(options.skipSuccessfulRequests),
    handler: (req, res) => {
      res.status(429).json({
        success: false,
        error: 'Too many requests. Please wait a moment and try again.'
      });
    }
  });
}

module.exports = {
  // Web pages, logos, uploads and the room poster route: 20,000 per minute.
  pageLimiter: buildLimiter(60 * 1000, 20000),
  // General API limit: 5,000 requests per client per minute.
  apiLimiter: buildLimiter(60 * 1000, 5000),
  // Sign-in: 100 failed attempts per 15 minutes. A successful sign-in is not counted.
  loginLimiter: buildLimiter(15 * 60 * 1000, 100, { skipSuccessfulRequests: true }),
  // First-time setup and update/backup operations: 100 requests per 15 minutes.
  setupLimiter: buildLimiter(15 * 60 * 1000, 100),
  // Guest portal: 600 requests per guest device per minute.
  guestLimiter: buildLimiter(60 * 1000, 600),
  // Guest portal pages, logo and uploads.
  guestPageLimiter: buildLimiter(60 * 1000, 5000)
};
