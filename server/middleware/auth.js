const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const jwt = require('jsonwebtoken');
const db = require('../config/database');

const MIN_SECRET_LENGTH = 32;
// Values that ship in .env.example / docker-compose.yml are public. Treating
// them as a real secret would let anyone who reads the repository sign tokens.
const PLACEHOLDER_PATTERNS = [/change-this/i, /change-me/i, /super-secret/i, /^nexuzy-pms-secret-key/i];

function looksLikePlaceholder(secret) {
  return PLACEHOLDER_PATTERNS.some(pattern => pattern.test(secret));
}

function secretFilePath() {
  const dir = process.env.DB_PATH
    ? path.dirname(process.env.DB_PATH)
    : path.join(__dirname, '..', '..', 'data');
  return path.join(dir, 'jwt-secret.key');
}

// One random secret per installation, stored beside the database. Without this
// every Nexuzy PMS on every LAN shared the same published signing key.
function loadJwtSecret() {
  const fromEnv = String(process.env.JWT_SECRET || '').trim();
  if (fromEnv.length >= MIN_SECRET_LENGTH && !looksLikePlaceholder(fromEnv)) return fromEnv;

  const file = secretFilePath();
  try {
    const saved = fs.readFileSync(file, 'utf8').trim();
    if (saved.length >= MIN_SECRET_LENGTH) return saved;
  } catch (err) {
    // First run on this computer.
  }

  const generated = crypto.randomBytes(48).toString('hex');
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    // 'wx' means another process cannot overwrite a secret that already exists.
    fs.writeFileSync(file, generated, { mode: 0o600, flag: 'wx' });
    return generated;
  } catch (err) {
    if (err.code === 'EEXIST') {
      const existing = fs.readFileSync(file, 'utf8').trim();
      if (existing.length >= MIN_SECRET_LENGTH) return existing;
    }
    console.warn(`Nexuzy PMS could not save its JWT secret (${err.message}); sessions will reset when the app restarts.`);
    return generated;
  }
}

const JWT_SECRET = loadJwtSecret();

function authenticateToken(req, res, next) {
  const authHeader = req.headers['authorization'];
  const token = authHeader && authHeader.startsWith('Bearer ') ? authHeader.split(' ')[1] : null;

  if (!token) {
    return res.status(401).json({ success: false, error: 'Authentication required' });
  }

  jwt.verify(token, JWT_SECRET, async (err, user) => {
    if (err) {
      return res.status(403).json({ success: false, error: 'Invalid or expired token' });
    }

    // Per-device sessions can be revoked by an administrator. A revoked token
    // stops working immediately instead of lasting until JWT expiry.
    if (user.sid) {
      try {
        const session = await db.get('SELECT * FROM lan_sessions WHERE id = ?', [user.sid]);
        if (!session || !session.is_active || session.revoked_at) {
          return res.status(401).json({ success: false, error: 'Session revoked. Please sign in again.' });
        }
        req.sessionId = user.sid;
        db.run(
          `UPDATE lan_sessions SET last_seen_at = CURRENT_TIMESTAMP
           WHERE id = ? AND (last_seen_at IS NULL OR last_seen_at < datetime('now', '-1 minute'))`,
          [user.sid]
        ).catch(() => {});
      } catch (sessionError) {
        return res.status(503).json({ success: false, error: 'Session store unavailable' });
      }
    }

    req.user = user;
    next();
  });
}

// Role-based permission guard
function requireRoles(...roles) {
  return (req, res, next) => {
    if (!req.user) {
      return res.status(401).json({ success: false, error: 'Unauthorized' });
    }

    if (req.user.role === 'admin') {
      return next(); // Admin always has full access
    }

    if (!roles.includes(req.user.role)) {
      return res.status(403).json({
        success: false,
        error: `Access denied. Requires one of roles: ${roles.join(', ')}`
      });
    }

    next();
  };
}

module.exports = {
  authenticateToken,
  requireRoles,
  JWT_SECRET,
  // The resolved per-installation secret (env var, or the generated file). Used
  // by the website integration to derive its credential-encryption key, so a
  // copied database alone is not enough to read the stored website secrets.
  installationSecret: () => JWT_SECRET,
  secretFilePath
};
