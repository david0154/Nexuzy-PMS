// Encryption at rest for secrets stored in system_settings (SMTP password,
// Google Drive private key). Uses AES-256-GCM with a key derived from the
// per-installation secret in data/jwt-secret.key. Values written by an older
// build stay readable: open() returns a legacy plaintext value unchanged.
const crypto = require('crypto');

const PREFIX = 'enc:v1:';

function installationBase() {
  try {
    const auth = require('../middleware/auth');
    if (auth && typeof auth.installationSecret === 'function') {
      const secret = String(auth.installationSecret() || '').trim();
      if (secret) return secret;
    }
  } catch (err) { /* fall back to JWT_SECRET */ }
  return String(process.env.JWT_SECRET || '').trim() || 'nexuzy-pms-local-secret';
}

function key() {
  return crypto.createHash('sha256').update(`nexuzy-pms-secret-store:${installationBase()}`).digest();
}

function isSealed(value) {
  return typeof value === 'string' && value.startsWith(PREFIX);
}

function seal(plain) {
  if (plain === undefined || plain === null || plain === '') return '';
  if (isSealed(plain)) return plain;
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key(), iv);
  const encrypted = Buffer.concat([cipher.update(String(plain), 'utf8'), cipher.final()]);
  return `${PREFIX}${iv.toString('base64')}:${cipher.getAuthTag().toString('base64')}:${encrypted.toString('base64')}`;
}

function open(value) {
  if (!isSealed(value)) return value;
  const parts = String(value).slice(PREFIX.length).split(':');
  if (parts.length !== 3) return '';
  try {
    const decipher = crypto.createDecipheriv('aes-256-gcm', key(), Buffer.from(parts[0], 'base64'));
    decipher.setAuthTag(Buffer.from(parts[1], 'base64'));
    return Buffer.concat([decipher.update(Buffer.from(parts[2], 'base64')), decipher.final()]).toString('utf8');
  } catch (err) {
    return '';
  }
}

module.exports = { isSealed, seal, open };
