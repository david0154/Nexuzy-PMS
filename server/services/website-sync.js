/**
 * Nexuzy Booking website synchronisation.
 *
 * The PMS always initiates the outbound HTTPS connection to the hotel's own
 * booking website. No router port is opened, SQLite is never exposed and the
 * PMS administrative interface stays on the local network.
 *
 * Security:
 *  - Per-website HMAC-SHA256 credentials generated here, shown once.
 *  - Every request signed with timestamp + nonce + SHA-256 of the raw body.
 *  - The secret is stored encrypted (AES-256-GCM) with a SHA-256 fingerprint,
 *    because the PMS must sign every outbound request.
 *  - Durable, idempotent event handling: the website assigns event ids and the
 *    PMS records the resulting reservation against the website booking id.
 *
 * The PMS remains authoritative for inventory, allocation and confirmation.
 */

const crypto = require('crypto');
const https = require('https');
const http = require('http');
const path = require('path');
const { URL } = require('url');
const { v4: uuidv4 } = require('uuid');
const db = require('../config/database');
const allocation = require('./allocation');
const pricing = require('./pricing');
const bookingTypes = require('./booking-types');
const demandPricing = require('./demand-pricing');
const notifications = require('./notifications');
const loyalty = require('./loyalty');

const PERMISSIONS = [
  'hotel.profile',
  'roomtype.sync',
  'availability.sync',
  'reservation.sync',
  'payment.sync',
  'cancellation.sync',
  'review.sync'
];

const ACTIVE_RESERVATION_STATUSES = (allocation && allocation.ACTIVE_RESERVATION_STATUSES) || [
  'tentative', 'awaiting_advance', 'confirmed', 'partially_paid', 'fully_prepaid', 'checked_in'
];

// One SQL expression for the cooling a physical room can sell: its capability
// when set, else its legacy ac_type. A Both room is one inventory unit but it
// appears in the AC list and the Non-AC list, because it can serve either.
const ROOM_CAPABILITY_SQL = `CASE
    WHEN lower(COALESCE(cooling_capability, '')) IN ('ac', 'non_ac', 'both') THEN lower(cooling_capability)
    WHEN lower(COALESCE(ac_type, 'ac')) = 'non_ac' THEN 'non_ac'
    ELSE 'ac'
  END`;

/**
 * Physical room counts for every category of one property.
 *
 * A room set to Both appears in the AC list and in the Non-AC list, because it
 * can be sold either way. It is still one physical room, so `physical` removes
 * it from the second list. The website must show this number, never the sum of
 * the two lists, or a Both room is counted twice.
 */
async function roomCountsByType(propertyId, conn = db, { sellableOnly = false } = {}) {
  const statusFilter = sellableOnly
    ? "AND COALESCE(operational_status, 'available') NOT IN ('out_of_order','out_of_service','blocked')"
    : '';
  const rows = await conn.all(
    `SELECT room_type_id, ${ROOM_CAPABILITY_SQL} AS capability, COUNT(*) AS total
     FROM rooms WHERE property_id = ? ${statusFilter}
     GROUP BY room_type_id, ${ROOM_CAPABILITY_SQL}`,
    [propertyId]
  );
  const map = new Map();
  for (const row of rows || []) {
    const capability = String(row.capability).toLowerCase();
    const total = Number(row.total) || 0;
    const entry = map.get(row.room_type_id) || { ac: 0, non_ac: 0, both: 0, total: 0, physical: 0 };
    entry.total += total;
    if (capability === 'both') {
      entry.ac += total;
      entry.non_ac += total;
      entry.both += total;
    } else if (capability === 'non_ac') {
      entry.non_ac += total;
    } else {
      entry.ac += total;
    }
    map.set(row.room_type_id, entry);
  }
  for (const entry of map.values()) {
    // ac and non_ac both contain the Both rooms, so remove them once.
    entry.physical = entry.ac + entry.non_ac - entry.both;
  }
  return map;
}

// --------------------------------------------------------------------------
// Credential storage
// --------------------------------------------------------------------------

// The key used to ship as a fallback string that is published in this source
// file, so on a normal installer setup (no JWT_SECRET in .env) anyone holding a
// copy of the database or a backup could decrypt every stored website secret.
// The key is now derived from the per-installation secret that auth.js generates
// and keeps in data/jwt-secret.key. The old value is only a decryption fallback
// for rows written before this change; migrateStoredSecrets() re-encrypts them.
const LEGACY_PUBLIC_KEY = 'nexuzy-pms-secret-key-2026';

function installationSecret() {
  // Required lazily: auth.js owns the generated secret file and is already
  // loaded by the time any credential is read or written.
  try {
    const auth = require('../middleware/auth');
    if (auth && typeof auth.installationSecret === 'function') {
      const secret = auth.installationSecret();
      if (secret) return String(secret);
    }
  } catch (err) {
    console.warn('Installation secret unavailable, using the configured JWT_SECRET:', err.message);
  }
  return String(process.env.JWT_SECRET || '').trim() || LEGACY_PUBLIC_KEY;
}

function deriveKey(base) {
  return crypto.createHash('sha256').update('nexuzy-booking-integration:' + base).digest();
}

// Primary key first; the rest only decrypt values written by an older build.
function encryptionKeys() {
  const bases = [
    process.env.NXB_INTEGRATION_KEY || installationSecret(),
    process.env.NXB_INTEGRATION_KEY,
    process.env.JWT_SECRET,
    LEGACY_PUBLIC_KEY
  ];
  const keys = [];
  for (const candidate of bases) {
    const base = String(candidate || '').trim();
    if (!base) continue;
    const key = deriveKey(base);
    if (!keys.some(existing => existing.equals(key))) keys.push(key);
  }
  return keys;
}

function encryptionKey() {
  return encryptionKeys()[0];
}

function encryptSecret(plain) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', encryptionKey(), iv);
  const encrypted = Buffer.concat([cipher.update(String(plain), 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return ['v1', iv.toString('base64'), tag.toString('base64'), encrypted.toString('base64')].join(':');
}

function decryptSecretWithKey(stored, key) {
  const parts = String(stored).split(':');
  if (parts.length !== 4 || parts[0] !== 'v1') return null;
  try {
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(parts[1], 'base64'));
    decipher.setAuthTag(Buffer.from(parts[2], 'base64'));
    return Buffer.concat([decipher.update(Buffer.from(parts[3], 'base64')), decipher.final()]).toString('utf8');
  } catch (err) {
    return null;
  }
}

function decryptSecret(stored) {
  if (!stored) return null;
  for (const key of encryptionKeys()) {
    const plain = decryptSecretWithKey(stored, key);
    if (plain !== null) return plain;
  }
  console.error('Website secret could not be decrypted with any known key.');
  return null;
}

// Rewrite credentials saved with an older key so only the installation key is
// needed from now on. Failure here must not break the integration: the legacy
// fallback in decryptSecret() still reads those rows.
async function migrateStoredSecrets() {
  const primary = encryptionKey();
  const rows = await db.all(
    "SELECT property_id, secret_enc FROM website_integration WHERE secret_enc IS NOT NULL AND secret_enc <> ''"
  );
  let moved = 0;
  for (const row of rows) {
    if (decryptSecretWithKey(row.secret_enc, primary) !== null) continue;
    const plain = decryptSecret(row.secret_enc);
    if (plain === null) {
      console.warn(`Website credential for property ${row.property_id} could not be decrypted with any known key.`);
      continue;
    }
    await db.run(
      'UPDATE website_integration SET secret_enc = ?, updated_at = CURRENT_TIMESTAMP WHERE property_id = ?',
      [encryptSecret(plain), row.property_id]
    );
    moved += 1;
  }
  if (moved) console.log(`Re-encrypted ${moved} website credential(s) with this installation's key.`);
  return moved;
}

function hashSecret(secret) {
  return crypto.createHash('sha256').update(String(secret)).digest('hex');
}

// Shown instead of a raw crypto failure when a row was restored from another
// installation: the key that encrypted it lives in that installation's
// data/jwt-secret.key, which a database backup does not carry.
const CREDENTIALS_UNREADABLE = 'These website credentials were saved on another computer and cannot be read here. Reconnect Nexuzy Booking to issue new credentials.';

function credentialReadable(row) {
  if (!row || !row.secret_enc) return false;
  return decryptSecret(row.secret_enc) !== null;
}

// Used after a restore so the screen can say the link needs reconnecting
// instead of leaving a silent, permanently failing integration behind.
async function credentialsUnreadableProperties() {
  const rows = await db.all(
    "SELECT property_id, secret_enc FROM website_integration WHERE secret_enc IS NOT NULL AND secret_enc <> ''"
  );
  return rows.filter(row => !credentialReadable(row)).map(row => row.property_id);
}

function maskUrl(value) {
  return String(value || '').replace(/\/+$/, '');
}

// --------------------------------------------------------------------------
// Configuration access
// --------------------------------------------------------------------------

// The integration tables are normally created by the startup migrations. An
// installation that was upgraded from a build without them (or that opened a
// database the migration run never reached) would otherwise make every read
// fail, which is what showed the panel as "Unavailable" with blank settings.
// Creating them lazily makes the panel recover by itself.
let schemaReady = null;
function ensureSchema() {
  if (!schemaReady) {
    schemaReady = (async () => {
      await db.exec(`CREATE TABLE IF NOT EXISTS website_integration (
        property_id TEXT PRIMARY KEY,
        is_enabled INTEGER DEFAULT 0,
        base_url TEXT,
        key_id TEXT,
        secret_enc TEXT,
        secret_hash TEXT,
        secret_hint TEXT,
        permissions TEXT,
        sync_interval INTEGER DEFAULT 10,
        availability_days INTEGER DEFAULT 90,
        availability_enabled INTEGER DEFAULT 1,
        reservation_enabled INTEGER DEFAULT 1,
        payment_enabled INTEGER DEFAULT 1,
        review_qr_enabled INTEGER DEFAULT 1,
        review_token TEXT,
        review_token_generated_at DATETIME,
        review_synced_at DATETIME,
        last_success_at DATETIME,
        last_error TEXT,
        last_error_at DATETIME,
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
        updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
      )`);
      await db.exec(`CREATE TABLE IF NOT EXISTS website_sync_log (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        property_id TEXT NOT NULL,
        direction TEXT NOT NULL,
        event_type TEXT NOT NULL,
        event_id TEXT,
        status TEXT NOT NULL DEFAULT 'ok',
        detail TEXT,
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP
      )`);
      await db.run('CREATE INDEX IF NOT EXISTS idx_website_sync_log_property ON website_sync_log(property_id, created_at)');

      // Credential history: every API key issued for this hotel is kept so the
      // panel can show the previous keys, revoke a leaked one and delete a key
      // that is no longer needed. Rotating used to overwrite the only row, which
      // made the earlier keys impossible to see or invalidate.
      await db.exec(`CREATE TABLE IF NOT EXISTS website_api_keys (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        property_id TEXT NOT NULL,
        key_id TEXT NOT NULL,
        secret_hint TEXT,
        status TEXT NOT NULL DEFAULT 'active',
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
        revoked_at DATETIME
      )`);
      await db.run('CREATE UNIQUE INDEX IF NOT EXISTS idx_website_api_keys_key ON website_api_keys(property_id, key_id)');

      // A website booking for two rooms must reach the PMS as two rooms. That
      // needs reservations.room_count, which an installation whose migration
      // run was skipped does not have. Add it here so the count is never lost
      // and a multi-room insert cannot fail.
      try {
        const columns = await db.all('PRAGMA table_info(reservations)');
        if (columns.length && !columns.some((column) => column.name === 'room_count')) {
          await db.run('ALTER TABLE reservations ADD COLUMN room_count INTEGER DEFAULT 1');
        }
      } catch (err) {
        console.warn('reservations.room_count could not be ensured:', err.message);
      }

      // Review QR columns on installations upgraded from older builds.
      try {
        const columns = await db.all('PRAGMA table_info(website_integration)');
        if (columns.length) {
          for (const [name, definition] of [
            ['review_qr_enabled', 'INTEGER DEFAULT 1'],
            ['review_token', 'TEXT'],
            ['review_token_generated_at', 'DATETIME'],
            ['review_synced_at', 'DATETIME']
          ]) {
            if (!columns.some((column) => column.name === name)) {
              await db.run(`ALTER TABLE website_integration ADD COLUMN ${name} ${definition}`);
            }
          }
        }
      } catch (err) {
        console.warn('website_integration review columns could not be ensured:', err.message);
      }

      // Credentials written before the key was derived from this installation's
      // secret still use the old published key; move them over now.
      try {
        await migrateStoredSecrets();
      } catch (err) {
        console.warn('Stored website credentials could not be re-encrypted:', err.message);
      }
    })().catch((err) => {
      schemaReady = null;
      throw err;
    });
  }
  return schemaReady;
}

async function getConfig(propertyId) {
  await ensureSchema();
  const row = await db.get('SELECT * FROM website_integration WHERE property_id = ?', [propertyId]);
  return row || null;
}

async function ensureConfig(propertyId) {
  await ensureSchema();
  const existing = await getConfig(propertyId);
  if (existing) return existing;
  await db.run('INSERT INTO website_integration (property_id) VALUES (?)', [propertyId]);
  return getConfig(propertyId);
}

async function saveConfig(propertyId, patch) {
  await ensureConfig(propertyId);
  const allowed = [
    'is_enabled', 'integration_name', 'base_url', 'key_id', 'secret_enc', 'secret_hash', 'secret_hint',
    'permissions', 'sync_interval', 'availability_days', 'availability_enabled',
    'reservation_enabled', 'payment_enabled', 'review_qr_enabled', 'review_token',
    'review_token_generated_at', 'review_synced_at', 'last_success_at', 'last_error', 'last_error_at'
  ];
  const fields = [];
  const params = [];
  for (const [key, value] of Object.entries(patch)) {
    if (!allowed.includes(key)) continue;
    fields.push(`${key} = ?`);
    params.push(value);
  }
  if (!fields.length) return getConfig(propertyId);
  fields.push('updated_at = CURRENT_TIMESTAMP');
  params.push(propertyId);
  await db.run(`UPDATE website_integration SET ${fields.join(', ')} WHERE property_id = ?`, params);
  return getConfig(propertyId);
}

async function publicConfig(propertyId) {
  const row = await getConfig(propertyId);
  if (!row) {
    return {
      enabled: false,
      connected: false,
      integration_name: '',
      base_url: '',
      key_id: '',
      secret_hint: '',
      permissions: PERMISSIONS,
      sync_interval: 10,
      availability_days: 90,
      availability_enabled: true,
      reservation_enabled: true,
      payment_enabled: true,
      review_qr_enabled: true,
      review_synced_at: null,
      last_success_at: null,
      last_error: null
    };
  }
  return {
    enabled: Boolean(row.is_enabled),
    connected: Boolean(row.key_id && row.secret_enc),
    integration_name: row.integration_name || '',
    base_url: row.base_url || '',
    key_id: row.key_id || '',
    secret_hint: row.secret_hint ? `••••${row.secret_hint}` : '',
    permissions: safeJson(row.permissions, PERMISSIONS),
    sync_interval: row.sync_interval || 10,
    availability_days: row.availability_days || 90,
    availability_enabled: Boolean(row.availability_enabled),
    reservation_enabled: Boolean(row.reservation_enabled),
    payment_enabled: Boolean(row.payment_enabled),
    review_qr_enabled: row.review_qr_enabled === undefined ? true : Boolean(row.review_qr_enabled),
    review_synced_at: row.review_synced_at || null,
    last_success_at: row.last_success_at || null,
    last_error: row.last_error || null,
    last_error_at: row.last_error_at || null,
    // Shown in the panel so staff can see the settings really are saved, and
    // compare the database path across restarts when they appear to vanish.
    saved_at: row.updated_at || null,
    created_at: row.created_at || null,
    // A backup restored on another computer brings this row but not the key
    // that decrypts it, so the panel must ask for a reconnect rather than
    // showing a healthy connection that can never sign a request.
    credentials_readable: credentialReadable(row),
    reconnect_required: Boolean(row.key_id && row.secret_enc) && !credentialReadable(row)
  };
}

function safeJson(value, fallback) {
  if (!value) return fallback;
  try {
    const parsed = JSON.parse(value);
    return parsed || fallback;
  } catch (err) {
    return fallback;
  }
}

async function generateCredentials(propertyId, { rotate = false } = {}) {
  const existing = await ensureConfig(propertyId);
  if (existing.key_id && existing.secret_enc && !rotate) {
    throw new Error('A website connection already exists. Regenerate to rotate the secret.');
  }
  const secret = crypto.randomBytes(24).toString('base64url');
  const keyId = 'nxb_' + crypto.randomBytes(12).toString('hex');
  await saveConfig(propertyId, {
    key_id: keyId,
    secret_enc: encryptSecret(secret),
    secret_hash: hashSecret(secret),
    secret_hint: secret.slice(-4),
    permissions: JSON.stringify(PERMISSIONS),
    is_enabled: 1,
    last_error: null
  });
  await recordKey(propertyId, keyId, secret.slice(-4));
  await logSync(propertyId, 'outbound', 'credentials.generated', 'ok', rotate ? 'Secret rotated' : 'Credentials created');
  // The plaintext secret is returned exactly once and never stored.
  return { key_id: keyId, secret, permissions: PERMISSIONS };
}

/**
 * Connects using credentials generated by Nexuzy Booking (the normal flow).
 * The administrator pastes the website URL, API key and secret shown in the
 * booking admin panel; the PMS stores them, verifies the signed handshake and
 * then pushes the hotel profile, room types and availability immediately.
 */
async function connectWithCredentials(propertyId, { base_url, key_id, secret } = {}) {
  let url = String(base_url || '').trim();
  while (url.endsWith('/')) url = url.slice(0, -1);
  const key = String(key_id || '').trim();
  const sec = String(secret || '').trim();

  if (!url) throw new Error('Enter the website URL shown in Nexuzy Booking.');
  let parsed;
  try {
    parsed = new URL(url);
  } catch (err) {
    throw new Error('Enter the full website URL, including https://');
  }
  const loopback = ['localhost', '127.0.0.1', '::1'].includes(parsed.hostname);
  if (parsed.protocol !== 'https:' && !(parsed.protocol === 'http:' && loopback)) {
    throw new Error('The website URL must use HTTPS.');
  }
  if (!/^nxb_[A-Za-z0-9]+$/.test(key)) {
    throw new Error('The API key should start with nxb_ — copy it from Nexuzy Booking.');
  }
  if (sec.length < 24) {
    throw new Error('The API secret looks too short. Copy the full secret from Nexuzy Booking.');
  }

  await saveConfig(propertyId, {
    base_url: url,
    key_id: key,
    secret_enc: encryptSecret(sec),
    secret_hash: hashSecret(sec),
    secret_hint: sec.slice(-4),
    permissions: JSON.stringify(PERMISSIONS),
    is_enabled: 1,
    last_error: null
  });
  await recordKey(propertyId, key, sec.slice(-4));
  await logSync(propertyId, 'outbound', 'credentials.connected', 'ok', `Connected to ${url}`);

  const test = await testConnection(propertyId);
  if (!test.ok) {
    return { ok: false, error: test.error || 'The website did not accept the credentials.', website: test.data || null };
  }

  // Pull the hotel's own data into the website straight away.
  const sync = await syncNow(propertyId, 'all');
  return { ok: true, website: test.data || null, result: sync };
}

async function revokeCredentials(propertyId) {
  const row = await getConfig(propertyId);
  if (row) {
    await saveConfig(propertyId, {
      is_enabled: 0,
      key_id: row.key_id,
      secret_enc: null,
      secret_hash: null,
      secret_hint: null
    });
  }
  await db.run(
    "UPDATE website_api_keys SET status = 'revoked', revoked_at = CURRENT_TIMESTAMP WHERE property_id = ? AND status = 'active'",
    [propertyId]
  );
  await logSync(propertyId, 'outbound', 'credentials.revoked', 'ok', 'Integration revoked');
}

/**
 * Records an issued key in the history and retires the previous one. Only the
 * key the hotel is currently using stays active.
 */
async function recordKey(propertyId, keyId, secretHint) {
  await ensureSchema();
  if (!keyId) return;
  await db.run(
    "UPDATE website_api_keys SET status = 'revoked', revoked_at = CURRENT_TIMESTAMP\n     WHERE property_id = ? AND key_id <> ? AND status = 'active'",
    [propertyId, keyId]
  );
  const existing = await db.get(
    'SELECT id FROM website_api_keys WHERE property_id = ? AND key_id = ?',
    [propertyId, keyId]
  );
  if (existing) {
    await db.run(
      "UPDATE website_api_keys SET status = 'active', secret_hint = ?, revoked_at = NULL WHERE id = ?",
      [secretHint || null, existing.id]
    );
    return;
  }
  await db.run(
    "INSERT INTO website_api_keys (property_id, key_id, secret_hint, status) VALUES (?, ?, ?, 'active')",
    [propertyId, keyId, secretHint || null]
  );
}

/**
 * Every API key ever issued for this hotel, newest first. The key currently
 * stored in the configuration is flagged so the panel can mark it.
 */
async function listKeys(propertyId) {
  await ensureSchema();
  const config = await getConfig(propertyId);
  if (config && config.key_id) {
    const known = await db.get(
      'SELECT id FROM website_api_keys WHERE property_id = ? AND key_id = ?',
      [propertyId, config.key_id]
    );
    if (!known) {
      // Installations that were already connected before history existed get
      // their current key added on first read, so the list is never empty.
      await db.run(
        'INSERT OR IGNORE INTO website_api_keys (property_id, key_id, secret_hint, status, created_at) VALUES (?, ?, ?, ?, ?)',
        [
          propertyId,
          config.key_id,
          config.secret_hint || null,
          config.secret_enc ? 'active' : 'revoked',
          config.created_at || new Date().toISOString()
        ]
      );
    }
  }
  const rows = await db.all(
    'SELECT * FROM website_api_keys WHERE property_id = ? ORDER BY id DESC',
    [propertyId]
  );
  return rows.map((row) => ({
    key_id: row.key_id,
    secret_hint: row.secret_hint ? `••••${row.secret_hint}` : '',
    status: row.status || 'active',
    current: Boolean(config && config.key_id === row.key_id && config.secret_enc),
    created_at: row.created_at || null,
    revoked_at: row.revoked_at || null
  }));
}

/** Deactivates one key. Revoking the key in use disconnects the website. */
async function revokeKey(propertyId, keyId) {
  await ensureSchema();
  const key = String(keyId || '').trim();
  if (!/^nxb_[A-Za-z0-9]{4,64}$/.test(key)) throw new Error('Unknown API key.');
  const config = await getConfig(propertyId);
  await db.run(
    "UPDATE website_api_keys SET status = 'revoked', revoked_at = CURRENT_TIMESTAMP\n     WHERE property_id = ? AND key_id = ? AND status = 'active'",
    [propertyId, key]
  );
  if (config && config.key_id === key && config.secret_enc) {
    await saveConfig(propertyId, { is_enabled: 0, secret_enc: null, secret_hash: null });
  }
  await logSync(propertyId, 'outbound', 'credentials.revoked', 'ok', `API key ${key} revoked`);
}

/** Removes a key from the history. The key in use is disconnected first. */
async function deleteKey(propertyId, keyId) {
  await ensureSchema();
  const key = String(keyId || '').trim();
  if (!/^nxb_[A-Za-z0-9]{4,64}$/.test(key)) throw new Error('Unknown API key.');
  const config = await getConfig(propertyId);
  if (config && config.key_id === key) {
    await saveConfig(propertyId, {
      is_enabled: 0,
      key_id: null,
      secret_enc: null,
      secret_hash: null,
      secret_hint: null
    });
  }
  await db.run('DELETE FROM website_api_keys WHERE property_id = ? AND key_id = ?', [propertyId, key]);
  await logSync(propertyId, 'outbound', 'credentials.deleted', 'ok', `API key ${key} deleted`);
}

// --------------------------------------------------------------------------
// HTTP + HMAC
// --------------------------------------------------------------------------

function signature(secret, timestamp, nonce, body) {
  const bodyHash = crypto.createHash('sha256').update(body).digest('hex');
  return crypto.createHmac('sha256', secret).update(`${timestamp}\n${nonce}\n${bodyHash}`).digest('hex');
}

function endpointUrl(baseUrl, endpoint) {
  const base = maskUrl(baseUrl);
  return `${base}/api/pms/${endpoint}`;
}

function postJson(baseUrl, endpoint, payload, secret, keyId) {
  return new Promise((resolve) => {
    let url;
    try {
      url = new URL(endpointUrl(baseUrl, endpoint));
    } catch (err) {
      resolve({ ok: false, error: 'invalid_base_url' });
      return;
    }
    const isLoopback = ['localhost', '127.0.0.1', '::1'].includes(url.hostname);
    if (url.protocol !== 'https:' && !(url.protocol === 'http:' && isLoopback)) {
      resolve({ ok: false, error: 'https_required' });
      return;
    }

    const body = JSON.stringify(payload || {});
    const timestamp = String(Math.floor(Date.now() / 1000));
    const nonce = crypto.randomBytes(16).toString('hex');
    const transport = url.protocol === 'https:' ? https : http;

    const req = transport.request(
      {
        protocol: url.protocol,
        hostname: url.hostname,
        port: url.port || (url.protocol === 'https:' ? 443 : 80),
        path: url.pathname + url.search,
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(body),
          Accept: 'application/json',
          'User-Agent': 'Nexuzy-PMS-WebsiteSync/1.0',
          'x-nxb-key': keyId,
          'x-nxb-timestamp': timestamp,
          'x-nxb-nonce': nonce,
          'x-nxb-signature': signature(secret, timestamp, nonce, body)
        }
      },
      (res) => {
        let raw = '';
        res.setEncoding('utf8');
        res.on('data', (chunk) => {
          raw += chunk;
          if (raw.length > 5 * 1024 * 1024) req.destroy();
        });
        res.on('end', () => {
          let data = null;
          try {
            data = raw ? JSON.parse(raw) : null;
          } catch (err) {
            data = null;
          }
          const ok = res.statusCode >= 200 && res.statusCode < 300;
          resolve({
            ok,
            status: res.statusCode,
            data,
            error: ok ? null : ((data && (data.error || data.message)) || `HTTP ${res.statusCode}`)
          });
        });
      }
    );

    req.setTimeout(20000, () => req.destroy(new Error('timeout')));
    req.on('error', (err) => resolve({ ok: false, error: err.message }));
    req.write(body);
    req.end();
  });
}

/**
 * Sends one signed request, retrying once on a clock-skew rejection.
 */
async function callWebsite(row, endpoint, payload) {
  const secret = decryptSecret(row.secret_enc);
  if (!secret) return { ok: false, error: CREDENTIALS_UNREADABLE };
  if (!row.base_url) return { ok: false, error: 'base_url_missing' };
  if (!row.key_id) return { ok: false, error: 'key_missing' };

  let result = await postJson(row.base_url, endpoint, payload, secret, row.key_id);
  if (!result.ok && (result.status === 409 || result.error === 'stale_timestamp')) {
    result = await postJson(row.base_url, endpoint, payload, secret, row.key_id);
  }
  return result;
}

// --------------------------------------------------------------------------
// Log
// --------------------------------------------------------------------------

async function logSync(propertyId, direction, eventType, status, detail, eventId = null) {
  try {
    await db.run(
      'INSERT INTO website_sync_log (property_id, direction, event_type, event_id, status, detail) VALUES (?, ?, ?, ?, ?, ?)',
      [propertyId, direction, eventType, eventId, status, detail ? String(detail).slice(0, 500) : null]
    );
    await db.run(
      'DELETE FROM website_sync_log WHERE property_id = ? AND id NOT IN (SELECT id FROM website_sync_log WHERE property_id = ? ORDER BY id DESC LIMIT 400)',
      [propertyId, propertyId]
    );
  } catch (err) {
    console.error('Website sync log error:', err.message);
  }
}

async function listLog(propertyId, limit = 100) {
  await ensureSchema();
  return db.all(
    'SELECT * FROM website_sync_log WHERE property_id = ? ORDER BY id DESC LIMIT ?',
    [propertyId, Math.max(1, Math.min(200, Number(limit) || 100))]
  );
}

async function markSuccess(propertyId) {
  await db.run(
    'UPDATE website_integration SET last_success_at = CURRENT_TIMESTAMP, last_error = NULL, last_error_at = NULL WHERE property_id = ?',
    [propertyId]
  );
}

async function markError(propertyId, message) {
  await db.run(
    'UPDATE website_integration SET last_error = ?, last_error_at = CURRENT_TIMESTAMP WHERE property_id = ?',
    [String(message || 'unknown error').slice(0, 500), propertyId]
  );
}

// --------------------------------------------------------------------------
// Publishing: hotel profile, room types, availability
// --------------------------------------------------------------------------

function isoDay(offset = 0) {
  const d = new Date();
  d.setUTCHours(0, 0, 0, 0);
  d.setUTCDate(d.getUTCDate() + offset);
  return d.toISOString().slice(0, 10);
}

async function pushHotelProfile(propertyId) {
  const row = await getConfig(propertyId);
  if (!row) return { ok: false, error: 'not_configured' };
  const property = await db.get('SELECT * FROM properties WHERE id = ?', [propertyId]);
  if (!property) return { ok: false, error: 'property_missing' };

  const payload = {
    name: property.name,
    tagline: property.tagline || null,
    description: property.description || null,
    address_line1: property.address || null,
    city: property.city || null,
    state: property.state || null,
    pincode: property.pincode || null,
    phone: property.phone || null,
    email: property.email || null,
    gstin: property.gstin || null,
    checkin_time: property.checkin_time || '14:00',
    checkout_time: property.checkout_time || '11:00',
    currency: property.currency || 'INR',
    currency_symbol: property.currency_symbol || '₹',
    timezone: property.timezone || 'Asia/Kolkata',
    // The website uses the same loyalty policy and tiers for its preview and
    // checkout quote. The PMS still recalculates the final price on booking.
    loyalty: await loyalty.getSettings(propertyId),
    loyalty_tiers: await loyalty.listTiers(propertyId)
  };

  const result = await callWebsite(row, 'push', [{
    event_id: uuidv4(),
    type: 'hotel.profile',
    payload
  }]);
  await logSync(propertyId, 'outbound', 'hotel.profile', result.ok ? 'ok' : 'failed', result.error);
  return result;
}

async function pushRoomTypes(propertyId) {
  const row = await getConfig(propertyId);
  if (!row) return { ok: false, error: 'not_configured' };
  const types = await db.all('SELECT * FROM room_types WHERE property_id = ?', [propertyId]);
  // AC and Non-AC counts travel with each room type, so the website can show
  // the real choice the hotel sells instead of guessing. A room set to Both is
  // listed in both, but it is one physical room.
  const acCounts = await roomCountsByType(propertyId);
  // Sellable rooms leave out rooms that are out of order, out of service or
  // blocked. The website hides a category with zero sellable rooms, so an
  // out-of-order room never appears as a bookable category online.
  const sellableCounts = await roomCountsByType(propertyId, db, { sellableOnly: true });

  const variantEnabled = pricing.variantPricingEnabled.bind(pricing);
  const roomTypes = types.map((type) => {
    const allRooms = acCounts.get(type.id) || { ac: 0, non_ac: 0, both: 0, total: 0, physical: 0 };
    const ac = sellableCounts.get(type.id) || { ac: 0, non_ac: 0, both: 0, total: 0, physical: 0 };
    const acTypes = [];
    if (ac.ac > 0) acTypes.push('ac');
    if (ac.non_ac > 0) acTypes.push('non_ac');
    return {
      pms_room_type_id: type.id,
      name: type.name,
      code: type.code,
      base_rate: Number(type.base_rate) || 0,
      // Independent variant prices. An older website ignores the extra keys and
      // keeps using base_rate, so the connection stays compatible.
      ac_pricing_enabled: variantEnabled(type) ? 1 : 0,
      ac_sale_mode: pricing.saleMode(type),
      ac_base_rate: pricing.baseRateFor(type, 'ac'),
      non_ac_base_rate: pricing.baseRateFor(type, 'non_ac'),
      ac_rate: pricing.baseRateFor(type, 'ac'),
      non_ac_rate: pricing.baseRateFor(type, 'non_ac'),
      max_occupancy: Number(type.max_occupancy) || 2,
      adult_capacity: Number(type.max_occupancy) || 2,
      child_capacity: 1,
      extra_adult_rate: Number(type.extra_adult_rate) || 0,
      tax_rate: Number(type.tax_rate) || 0,
      // Physical rooms. Never ac + non_ac: that counts a Both room twice.
      total_rooms: allRooms.physical,
      physical_rooms: allRooms.physical,
      // Rooms the website may sell now. Zero means every room in this
      // category is out of order, out of service or blocked.
      sellable_rooms: ac.physical,
      description: type.description || null,
      amenities: safeJson(type.amenities, []),
      ac_types: acTypes,
      ac_type: acTypes.length === 1 ? acTypes[0] : (acTypes.length > 1 ? 'mixed' : null),
      has_ac: ac.ac > 0,
      has_non_ac: ac.non_ac > 0,
      ac_room_counts: { ac: ac.ac, non_ac: ac.non_ac, both: ac.both || 0 }
    };
  });

  const result = await callWebsite(row, 'push', [{
    event_id: uuidv4(),
    type: 'roomtype.sync',
    payload: {
      room_types: roomTypes,
      // Older website versions ignore these fields; newer ones can show an
      // AC / Non-AC filter without a second request.
      ac_options: ['ac', 'non_ac'].filter(option => roomTypes.some(type => type.ac_types.includes(option)))
    }
  }]);
  await logSync(propertyId, 'outbound', 'roomtype.sync', result.ok ? 'ok' : 'failed', `${roomTypes.length} categories`);
  return result;
}

async function pushAvailability(propertyId) {
  const row = await getConfig(propertyId);
  if (!row) return { ok: false, error: 'not_configured' };
  if (!row.availability_enabled) return { ok: true, skipped: true };

  const days = Math.max(14, Math.min(365, Number(row.availability_days) || 90));
  const types = await db.all(
    `SELECT id, base_rate, ac_pricing_enabled, ac_sale_mode, ac_base_rate, non_ac_base_rate
     FROM room_types WHERE property_id = ?`,
    [propertyId]
  );
  const totals = await roomCountsByType(propertyId, db, { sellableOnly: true });
  const rules = await pricing.loadRateRules(db, propertyId);

  const placeholders = ACTIVE_RESERVATION_STATUSES.map(() => '?').join(', ');
  const snapshot = [];
  for (let offset = 0; offset < days; offset += 1) {
    const date = isoDay(offset);
    const used = await db.all(
      `SELECT room_type_id, ac_preference,
              COALESCE(SUM(CASE WHEN COALESCE(room_count, 1) < 1 THEN 1 ELSE room_count END), 0) AS used
       FROM reservations
       WHERE property_id = ? AND check_in_date <= ? AND check_out_date > ?
         AND status IN (${placeholders})
       GROUP BY room_type_id, ac_preference`,
      [propertyId, date, date, ...ACTIVE_RESERVATION_STATUSES]
    );
    const usedMap = new Map();
    for (const r of used) {
      const key = pricing.normalizeAcType(r.ac_preference) || 'ac';
      const current = usedMap.get(r.room_type_id) || { ac: 0, non_ac: 0 };
      current[key] += Number(r.used) || 0;
      usedMap.set(r.room_type_id, current);
    }
    const usedGroups = await db.all(
      `SELECT gr.room_type_id, COALESCE(gr.ac_type, 'ac') AS ac_type, COUNT(*) AS used
       FROM group_room_reservations gr JOIN group_reservations g ON gr.group_id = g.id
       WHERE g.property_id = ? AND gr.status IN ('reserved', 'checked_in')
         AND date(gr.planned_check_in) <= date(?) AND date(gr.planned_check_out) > date(?)
       GROUP BY gr.room_type_id, COALESCE(gr.ac_type, 'ac')`,
      [propertyId, date, date]
    );
    for (const r of usedGroups) {
      const key = String(r.ac_type).toLowerCase() === 'non_ac' ? 'non_ac' : 'ac';
      const current = usedMap.get(r.room_type_id) || { ac: 0, non_ac: 0 };
      current[key] += Number(r.used) || 0;
      usedMap.set(r.room_type_id, current);
    }
    snapshot.push({
      date,
      rooms: types.map((type) => {
        const total = totals.get(type.id) || { ac: 0, non_ac: 0, both: 0, total: 0, physical: 0 };
        const taken = usedMap.get(type.id) || { ac: 0, non_ac: 0 };
        // A Both room is one physical unit. It can serve either cooling choice,
        // so it counts once: ac + non_ac - both. Adding both as well made the
        // website show 25 rooms for a 17-room hotel.
        const physical = total.physical;
        const takenTotal = Math.min(physical, (Number(taken.ac) || 0) + (Number(taken.non_ac) || 0));
        return {
          pms_room_type_id: type.id,
          total_rooms: physical,
          physical_rooms: physical,
          available: Math.max(0, physical - takenTotal),
          rate: Number(type.base_rate) || 0,
          ac_available: Math.max(0, total.ac - taken.ac),
          non_ac_available: Math.max(0, total.non_ac - taken.non_ac),
          ac_rate: pricing.nightlyRate(type, 'ac', date, rules).rate,
          non_ac_rate: pricing.nightlyRate(type, 'non_ac', date, rules).rate
        };
      })
    });
  }

  const result = await callWebsite(row, 'push', [{
    event_id: uuidv4(),
    type: 'availability.snapshot',
    payload: { days: snapshot }
  }]);
  await logSync(propertyId, 'outbound', 'availability.snapshot', result.ok ? 'ok' : 'failed', `${days} day(s)`);
  return result;
}

// A room status change must reach the website right away. The polling loop
// still sends the regular updates, but an out-of-order room cannot stay on
// sale until the next pass.
function notifyRoomInventory(propertyId) {
  try {
    if (!propertyId) return;
    setImmediate(() => {
      (async () => {
        try {
          const row = await getConfig(propertyId);
          if (!row || !row.is_enabled || !row.key_id || !row.secret_enc) return;
          await pushRoomTypes(propertyId);
          await pushAvailability(propertyId);
        } catch (err) { /* website sync is optional */ }
      })();
    });
  } catch (err) { /* ignore */ }
}

// --------------------------------------------------------------------------
// Reservations
// --------------------------------------------------------------------------

function splitName(fullName) {
  const parts = String(fullName || '').trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return { first: 'Website', last: 'Guest' };
  if (parts.length === 1) return { first: parts[0], last: null };
  return { first: parts[0], last: parts.slice(1).join(' ') };
}

function guestNameKey(first, last) {
  return `${String(first || '').trim()} ${String(last || '').trim()}`
    .replace(/\s+/g, ' ').trim().toLowerCase();
}

async function findOrCreateGuest(propertyId, guest) {
  const email = guest && guest.email ? loyalty.normalizeEmail(guest.email) : '';
  const phoneRaw = guest && guest.phone ? String(guest.phone).trim() : '';
  const phone = phoneRaw ? loyalty.normalizePhone(phoneRaw) : '';
  const { first, last } = splitName(guest && guest.name);
  const fullName = `${first || ''} ${last || ''}`.trim();

  // Use the shared identity resolver. A record is reused only when the name
  // AND the phone or email match (strong match). A shared family mobile or
  // email with a different name always gets its own new guest record.
  const identity = await loyalty.searchGuestIdentity(propertyId, {
    name: fullName, phone: phoneRaw, email
  });
  const strong = identity.candidates.filter(candidate => candidate.match_type === 'strong');
  let existing = strong.length === 1 ? strong[0].guest : null;
  // A website booking may include the exact guest_id only when the website
  // received it from a verified previous booking; such an id is still checked
  // for property ownership.
  if (!existing && guest && guest.pms_guest_id) {
    existing = await db.get('SELECT * FROM guests WHERE id = ? AND property_id = ?', [String(guest.pms_guest_id), propertyId]);
  }

  if (existing) {
    const updates = {};
    if (phone && (!existing.phone || existing.phone === 'Not provided')) updates.phone = phone;
    if (email && !existing.email) updates.email = email;
    if (guest && guest.address && !existing.address) updates.address = String(guest.address);
    if (guest && guest.city && !existing.city) updates.city = String(guest.city);
    if (guest && guest.gstin && !existing.gstin) updates.gstin = String(guest.gstin);
    if (Object.keys(updates).length) {
      const columns = Object.keys(updates);
      await db.run(
        `UPDATE guests SET ${columns.map(column => `${column} = ?`).join(', ')} WHERE id = ? AND property_id = ?`,
        [...columns.map(column => updates[column]), existing.id, propertyId]
      );
      return db.get('SELECT * FROM guests WHERE id = ? AND property_id = ?', [existing.id, propertyId]);
    }
    return existing;
  }

  const id = uuidv4();
  await db.run(
    `INSERT INTO guests (id, property_id, first_name, last_name, phone, email, address, city, country, gstin, notes)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      id, propertyId, first || 'Website', last || null,
      phoneRaw || 'Not provided',
      email || null,
      guest && guest.address ? String(guest.address) : null,
      guest && guest.city ? String(guest.city) : null,
      (guest && guest.country) || 'India',
      guest && guest.gstin ? String(guest.gstin) : null,
      'Created by a Nexuzy Booking website reservation.'
    ]
  );
  return db.get('SELECT * FROM guests WHERE id = ?', [id]);
}

async function findReservation(propertyId, payload) {
  if (payload && payload.website_booking_id) {
    const byId = await db.get(
      'SELECT * FROM reservations WHERE property_id = ? AND website_booking_id = ?',
      [propertyId, String(payload.website_booking_id)]
    );
    if (byId) return byId;
  }
  const references = [payload && payload.booking_number, payload && payload.request_reference]
    .filter(Boolean)
    .map(String);
  for (const reference of references) {
    const row = await db.get(
      'SELECT * FROM reservations WHERE property_id = ? AND booking_reference = ?',
      [propertyId, reference]
    );
    if (row) return row;
  }
  if (payload && payload.pms_reservation_id) {
    return db.get('SELECT * FROM reservations WHERE property_id = ? AND id = ?', [propertyId, String(payload.pms_reservation_id)]);
  }
  return null;
}

async function nightsBetween(checkIn, checkOut) {
  const from = Date.parse(`${checkIn}T00:00:00Z`);
  const to = Date.parse(`${checkOut}T00:00:00Z`);
  if (Number.isNaN(from) || Number.isNaN(to) || to <= from) return 0;
  return Math.round((to - from) / 86400000);
}

// The website sends the complete price breakdown for its own booking, including
// any website-only date price adjustment. Use it when present so the PMS
// reservation and bill show the same room rent, GST and total. Older payloads
// without a breakdown return null and keep the old PMS re-pricing path.
function parseWebsitePrice(payload, bookingNights, bookingRooms) {
  const round2 = pricing.round2;
  const data = payload || {};
  const total = round2(Number(data.total_amount) || 0);
  const roomTotal = round2(Number(data.room_total) || 0);
  if (!(total > 0 && roomTotal > 0)) return null;
  const discountRaw = data.discount_total !== undefined ? data.discount_total : data.discount;
  const discount = Math.max(0, round2(Number(discountRaw) || 0));
  if (total + 0.004 < round2(roomTotal - discount)) return null;
  const nights = Math.max(1, Number(bookingNights) || Number(data.nights) || 1);
  const rooms = Math.max(1, Number(bookingRooms) || Number(data.rooms) || 1);
  const taxRate = Number.isFinite(Number(data.tax_rate)) ? Number(data.tax_rate) : 0;
  const hasTax = data.tax_total !== undefined && data.tax_total !== null && Number.isFinite(Number(data.tax_total));
  const taxTotal = hasTax
    ? Math.max(0, round2(Number(data.tax_total)))
    : round2(Math.max(0, roomTotal - discount) * (taxRate / 100));
  const hasOriginal = data.original_room_total !== undefined && data.original_room_total !== null
    && Number.isFinite(Number(data.original_room_total));
  const hasAdjustment = data.website_price_adjustment !== undefined && data.website_price_adjustment !== null
    && Number.isFinite(Number(data.website_price_adjustment));
  return {
    total,
    room_total: roomTotal,
    discount,
    tax_total: taxTotal,
    tax_rate: taxRate,
    original_room_total: hasOriginal ? round2(Number(data.original_room_total)) : null,
    website_price_adjustment: hasAdjustment ? round2(Number(data.website_price_adjustment)) : null,
    rate_per_night: round2(roomTotal / (nights * rooms))
  };
}

// Updates an existing website reservation with the price breakdown that the
// website now sends. Used when the website re-sends a booking or records a
// payment, so an older PMS reservation gets the same room rent, GST and total
// as the website. It never changes checked-out, cancelled or no-show bookings.
async function applyWebsitePriceUpdate(propertyId, reservation, payload) {
  if (!reservation || ['cancelled', 'checked_out', 'no_show'].includes(reservation.status)) return reservation;
  const nights = await nightsBetween(reservation.check_in_date, reservation.check_out_date);
  const repair = parseWebsitePrice(payload, nights, Math.max(1, Number(reservation.room_count) || 1));
  if (!repair) return reservation;
  let oldSnapshot = {};
  try { oldSnapshot = JSON.parse(reservation.tax_snapshot || '{}') || {}; } catch (err) { oldSnapshot = {}; }
  const snapshot = {
    ...oldSnapshot,
    captured_at: new Date().toISOString(),
    source: 'website',
    room_total: repair.room_total,
    original_room_total: repair.original_room_total,
    website_price_adjustment: repair.website_price_adjustment,
    discount: repair.discount,
    gst_amount: repair.tax_total,
    gst: repair.tax_total,
    tax_rate: repair.tax_rate || oldSnapshot.tax_rate || null,
    base_total: pricing.round2(Math.max(0, repair.room_total - repair.discount) + repair.tax_total),
    rate_per_night: repair.rate_per_night,
    loyalty: oldSnapshot.loyalty ? { ...oldSnapshot.loyalty, discount_amount: 0 } : oldSnapshot.loyalty,
    total: repair.total
  };
  delete snapshot.loyalty_discount;
  delete snapshot.promotion_discount;
  const paidNow = Number(reservation.deposit_paid) || 0;
  const payStatus = paidNow <= 0 ? 'unpaid' : (paidNow + 0.009 >= repair.total ? 'fully_prepaid' : 'partially_paid');
  const advanceRequired = Math.min(repair.total, Math.max(0, Number(payload.advance_amount) || 0));
  await db.run(
    `UPDATE reservations SET rate_per_night = ?, total_amount = ?, advance_required = ?, payment_status = ?, tax_snapshot = ?, updated_at = CURRENT_TIMESTAMP
     WHERE id = ? AND property_id = ?`,
    [repair.rate_per_night, repair.total, advanceRequired, payStatus, JSON.stringify(snapshot), reservation.id, propertyId]
  );
  return db.get('SELECT * FROM reservations WHERE id = ?', [reservation.id]);
}

async function handleReservationRequest(propertyId, payload) {
  const config = await getConfig(propertyId);
  if (!config || !config.reservation_enabled) {
    return { accepted: false, error: 'reservations_disabled' };
  }

  let existing = await findReservation(propertyId, payload);
  if (existing) {
    // Idempotent: acknowledge the same request without duplicating the stay.
    // The website re-sends a booking on every sync, so this is also the moment
    // to point an older reservation at the guest record that matches the name
    // on its own booking. Reservations that once shared another guest's record
    // are repaired the next time the website sends them.
    if (payload.guest && payload.guest.name) {
      const guest = await findOrCreateGuest(propertyId, payload.guest);
      const current = existing.guest_id
        ? await db.get('SELECT first_name, last_name FROM guests WHERE id = ?', [existing.guest_id])
        : null;
      const { first, last } = splitName(payload.guest.name);
      const nameMatches = guestNameKey(current && current.first_name, current && current.last_name)
        === guestNameKey(first, last);
      if (guest && guest.id !== existing.guest_id && !nameMatches) {
        await db.run(
          'UPDATE reservations SET guest_id = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ? AND property_id = ?',
          [guest.id, existing.id, propertyId]
        );
        existing.guest_id = guest.id;
      }
    }
    // A website re-send carries the current website price breakdown. Repair an
    // older reservation whose price was recalculated by the PMS from the
    // standard rate, so the PMS bill matches the website again. Checked-out,
    // cancelled and no-show bookings keep their historical values.
    existing = await applyWebsitePriceUpdate(propertyId, existing, payload);
    await pushBookingEvent(propertyId, 'booking.confirmed', existing, 'Already recorded');
    return { accepted: true, duplicate: true, reservationId: existing.id };
  }

  let bookingType;
  try {
    bookingType = bookingTypes.normalizeType(payload.booking_type || payload.bookingType, 'overnight');
  } catch (typeErr) {
    return { accepted: false, error: 'invalid_booking_type' };
  }
  const isNonOvernight = bookingType !== 'overnight';
  let checkIn = String(payload.check_in || '');
  let checkOut = String(payload.check_out || '');
  const nights = isNonOvernight ? 1 : await nightsBetween(checkIn, checkOut);
  if (!isNonOvernight && !nights) {
    return { accepted: false, error: 'invalid_dates' };
  }

  let roomType = null;
  if (payload.pms_room_type_id) {
    roomType = await db.get(
      'SELECT * FROM room_types WHERE property_id = ? AND id = ?',
      [propertyId, String(payload.pms_room_type_id)]
    );
  }
  if (!roomType && payload.room_type_name) {
    roomType = await db.get(
      'SELECT * FROM room_types WHERE property_id = ? AND lower(name) = lower(?)',
      [propertyId, String(payload.room_type_name)]
    );
  }
  if (!roomType) {
    return { accepted: false, error: 'unknown_room_type' };
  }

  // Availability is re-checked here, inside the PMS, before anything is written.
  const property = await db.get('SELECT * FROM properties WHERE id = ?', [propertyId]);
  if (!property) return { accepted: false, error: 'property_missing' };

  // The PMS enforces the property feature toggles. The website cannot bypass
  // them, and it must never set hourly or same-day prices on its own.
  let nonOvernight = null;
  let checkInAt = null;
  let checkOutAt = null;
  let hourlyHours = null;
  let normalizedRateRow = null;
  if (isNonOvernight) {
    if (!bookingTypes.isFeatureEnabled(property, bookingType)) {
      return { accepted: false, error: 'feature_disabled' };
    }
    const day = bookingTypes.validDate(payload.check_in)
      || (payload.check_in_at ? bookingTypes.dateOf(payload.check_in_at) : null);
    let startInput = payload.check_in_at || null;
    if (!startInput && day) {
      const startTime = payload.check_in_time
        || (bookingType === 'same_day' ? (property.same_day_checkin_time || '09:00') : '12:00');
      startInput = bookingTypes.combineDateTime(day, startTime);
    }
    let endInput = payload.check_out_at || null;
    if (!endInput && bookingType === 'same_day' && day) {
      endInput = bookingTypes.combineDateTime(day, payload.check_out_time || property.same_day_checkout_time || '18:00');
    }
    try {
      nonOvernight = bookingTypes.normalizeNonOvernightRequest(property, roomType, {
        booking_type: bookingType,
        check_in_at: startInput,
        check_out_at: bookingType === 'same_day' ? endInput : undefined,
        hours: payload.hourly_hours !== undefined ? payload.hourly_hours : payload.hours
      });
    } catch (typeErr) {
      return { accepted: false, error: typeErr.message || 'invalid_booking_time' };
    }
    normalizedRateRow = nonOvernight.charge;
    checkInAt = nonOvernight.start_at;
    checkOutAt = nonOvernight.end_at;
    checkIn = nonOvernight.check_in_date;
    checkOut = nonOvernight.check_out_date;
    hourlyHours = bookingType === 'hourly' ? nonOvernight.hours : null;
  }

  const requestedAc = pricing.normalizeAcType(payload.ac_preference);
  if (pricing.requiresAcChoice(roomType) && !requestedAc) {
    return { accepted: false, error: 'ac_choice_required' };
  }
  const effectiveAc = pricing.resolveAcType(roomType, requestedAc, property.default_ac_preference);
  let serverQuote;
  if (nonOvernight) {
    serverQuote = {
      rate_per_night: normalizedRateRow.room_amount,
      base_nightly_rate: normalizedRateRow.room_amount,
      room_total: normalizedRateRow.room_amount,
      nightly_rates: [{ date: checkIn, rate: normalizedRateRow.room_amount }],
      gst: normalizedRateRow.gst_amount,
      total: normalizedRateRow.total
    };
  } else {
    const rateRules = await pricing.loadRateRules(db, propertyId, roomType.id);
    const demand = await demandPricing.quoteContext(propertyId, roomType, effectiveAc, checkIn, checkOut);
    serverQuote = pricing.quote(roomType, {
      acType: effectiveAc,
      checkIn,
      checkOut,
      rooms: Math.max(1, Number(payload.rooms ?? payload.room_count) || 1),
      adults: Math.max(1, Number(payload.adults) || 0) || 1,
      children: Math.max(0, Number(payload.children) || 0),
      rules: rateRules,
      demand
    });
    if (serverQuote.stop_sell) {
      return { accepted: false, error: 'stop_sell' };
    }
  }

  const acFilter = effectiveAc;
  // A room set to Both serves either cooling choice, so it counts for both.
  const roomsTotal = await db.get(
    `SELECT COUNT(*) AS total FROM rooms
     WHERE property_id = ? AND room_type_id = ? AND ${ROOM_CAPABILITY_SQL} IN (?, 'both')
       AND COALESCE(operational_status, 'available') NOT IN ('out_of_order','out_of_service','blocked')`,
    [propertyId, roomType.id, acFilter]
  );
  const placeholders = ACTIVE_RESERVATION_STATUSES.map(() => '?').join(', ');
  const reqStartTs = nonOvernight ? checkInAt : `${checkIn} 00:00:00`;
  const reqEndTs = nonOvernight ? checkOutAt : `${checkOut} 00:00:00`;
  const booked = await db.get(
    `SELECT COALESCE(SUM(CASE WHEN COALESCE(room_count, 1) < 1 THEN 1 ELSE room_count END), 0) AS used FROM reservations
     WHERE property_id = ? AND room_type_id = ?
       AND COALESCE(check_in_at, check_in_date || ' 00:00:00') < ?
       AND COALESCE(check_out_at, check_out_date || ' 00:00:00') > ?
       AND COALESCE(ac_preference, 'any') IN (?, 'any')
       AND status IN (${placeholders})`,
    [propertyId, roomType.id, reqEndTs, reqStartTs, acFilter, ...ACTIVE_RESERVATION_STATUSES]
  );
  const roomsRequested = Math.max(1, Number(payload.rooms ?? payload.room_count) || 1);
  const available = Math.max(0, (Number(roomsTotal?.total) || 0) - (Number(booked?.used) || 0));
  if (available < roomsRequested) {
    await pushBookingEvent(propertyId, 'booking.rejected', {
      id: null,
      booking_reference: payload.booking_number || payload.request_reference || null,
      website_booking_id: payload.website_booking_id || null,
      pms_reservation_id: null,
      pms_assigned_room: null
    }, 'No rooms available for the requested dates');
    await notifications.create(propertyId, {
      type: notifications.TYPES.BOOKING_WEBSITE_REJECTED,
      title: `Website booking rejected - ${payload.booking_number || payload.request_reference || 'no reference'}`,
      message: `No ${roomType.name} room was available for ${checkIn} → ${checkOut}. The website has been told the request was rejected.`,
      severity: 'critical',
      entityType: 'reservation',
      metadata: {
        source: 'website',
        booking_reference: payload.booking_number || payload.request_reference || null,
        website_booking_id: payload.website_booking_id || null,
        check_in: checkIn,
        check_out: checkOut,
        room_type: roomType.name
      }
    });
    await logSync(propertyId, 'inbound', 'reservation.request', 'rejected', `No availability for ${roomType.name}`, null);
    return { accepted: false, error: 'no_availability' };
  }

  const guest = await findOrCreateGuest(propertyId, payload.guest || {});
  const reservationId = uuidv4();
  const mode = String(payload.mode || 'guest');
  const paid = Number(payload.paid_amount) || 0;

  // Loyalty discount for a verified website guest. Identity is confirmed by the
  // website (logged-in account or verified checkout contact) before the flag is
  // set; private stay history is never sent back to the website.
  const guestVerified = Boolean(payload.guest_verified || (payload.guest && payload.guest.verified) || payload.customer_id);
  const bookingNights = Math.max(1, await nightsBetween(checkIn, checkOut));
  const bookingRooms = Math.max(1, Number(payload.rooms ?? payload.room_count) || 1);
  let websiteLoyalty = { eligible: false, discount_amount: 0, loyalty_tier: null, reason: 'not_verified' };
  let websiteLoyaltyDiscount = 0;
  let websiteProfile = null;
  if (guestVerified && guest) {
    websiteProfile = await loyalty.getGuestLoyaltyProfile(propertyId, guest.id);
    if (websiteProfile && websiteProfile.settings.enabled) {
      websiteLoyalty = loyalty.calculateDiscount(websiteProfile, websiteProfile.settings, {
        roomTotal: serverQuote.room_total, nights: bookingNights, rooms: bookingRooms,
        roomTypeId: roomType.id, channel: 'website', checkIn
      });
      websiteLoyaltyDiscount = websiteLoyalty.discount_amount || 0;
    } else if (websiteProfile) {
      websiteLoyalty = { ...websiteLoyalty, reason: 'loyalty_disabled' };
    }
  }

  // Website date price adjustments (rules, coupons and loyalty) are calculated
  // on the website and sent with the booking. When the full breakdown is
  // present, the PMS uses it so the reservation, bill and website show the same
  // room rent, GST, total, paid and balance. Older payloads without a
  // breakdown keep the existing PMS re-pricing behaviour.
  const websitePrice = parseWebsitePrice(payload, bookingNights, bookingRooms);
  const websiteTotal = Number(payload.total_amount) || 0;
  let total;
  let rate;
  let taxSnapshot;
  if (websitePrice) {
    total = websitePrice.total;
    rate = websitePrice.rate_per_night;
    taxSnapshot = {
      captured_at: new Date().toISOString(),
      source: 'website',
      ac_type: effectiveAc,
      nightly_rates: serverQuote ? serverQuote.nightly_rates : undefined,
      base_nightly_rate: serverQuote ? serverQuote.base_nightly_rate : undefined,
      room_total: websitePrice.room_total,
      original_room_total: websitePrice.original_room_total,
      website_price_adjustment: websitePrice.website_price_adjustment,
      discount: websitePrice.discount,
      gst_amount: websitePrice.tax_total,
      gst: websitePrice.tax_total,
      tax_rate: websitePrice.tax_rate,
      base_total: pricing.round2(Math.max(0, websitePrice.room_total - websitePrice.discount) + websitePrice.tax_total),
      rate_per_night: rate,
      loyalty: { ...websiteLoyalty, discount_amount: 0 },
      total
    };
  } else {
    const serverTotalAfterLoyalty = pricing.round2(Math.max(0, serverQuote.total - websiteLoyaltyDiscount));
    total = websiteLoyaltyDiscount > 0
      ? serverTotalAfterLoyalty
      : (pricing.variantPricingEnabled(roomType) ? serverQuote.total : (websiteTotal || serverQuote.total));
    rate = websiteLoyaltyDiscount > 0
      ? pricing.round2(Math.max(0, serverQuote.room_total - websiteLoyaltyDiscount) / (bookingNights * bookingRooms))
      : (pricing.variantPricingEnabled(roomType)
        ? serverQuote.rate_per_night
        : (Number(payload.rate_per_night) || serverQuote.rate_per_night));
    taxSnapshot = {
      captured_at: new Date().toISOString(),
      source: 'website',
      ac_type: effectiveAc,
      nightly_rates: serverQuote.nightly_rates,
      base_nightly_rate: serverQuote.base_nightly_rate,
      room_total: serverQuote.room_total,
      gst: serverQuote.gst,
      base_total: serverQuote.total,
      loyalty: websiteLoyalty,
      loyalty_discount: websiteLoyaltyDiscount,
      total
    };
  }
  const advance = Number(payload.advance_amount) || 0;
  const confirmed = mode === 'staff_confirm' || paid > 0;
  const status = confirmed ? 'confirmed' : 'tentative';
  const paymentStatus = paid <= 0 ? 'unpaid' : (paid + 0.009 >= total ? 'fully_prepaid' : 'partially_paid');
  const reference = String(payload.booking_number || payload.request_reference || `WEB-${Date.now()}`);

  const collision = await db.get('SELECT id FROM reservations WHERE booking_reference = ?', [reference]);
  const bookingReference = collision ? `${reference}-WEB` : reference;

  const note = [
    'ONLINE WEBSITE BOOKING',
    `Website booking: ${payload.booking_number || '(request only)'}`,
    `Website reference: ${payload.request_reference || '—'}`,
    `Website booking id: ${payload.website_booking_id || '—'}`,
    `Method: ${payload.booking_method || 'reserve'}`,
    payload.hold_until ? `Temporary hold until: ${payload.hold_until}` : null,
    payload.special_requests ? `Guest requests: ${payload.special_requests}` : null
  ].filter(Boolean).join('\n');

  await db.run(
    `INSERT INTO reservations (
      id, booking_reference, property_id, guest_id, check_in_date, check_out_date,
      room_type_id, adult_count, child_count, rate_per_night, deposit_required, deposit_paid,
      status, booking_source, special_requests, room_count, internal_notes,
      total_amount, advance_required, payment_status, confirmed_at, confirmed_by,
      ac_preference, tax_snapshot,
      website_booking_id, website_reference, website_method, website_sync_status,
      booking_type, check_in_at, check_out_at, hourly_hours, hourly_rate, same_day_rate, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)`,
    [
      reservationId, bookingReference, propertyId, guest.id, checkIn, checkOut,
      roomType.id,
      Math.max(1, Number(payload.adults) || 1),
      Math.max(0, Number(payload.children) || 0),
      rate,
      advance, paid,
      status, 'website',
      payload.special_requests ? String(payload.special_requests).slice(0, 1000) : null,
      roomsRequested, note,
      total, advance, paymentStatus,
      confirmed ? new Date().toISOString().slice(0, 19).replace('T', ' ') : null,
      confirmed ? 'website-sync' : null,
      effectiveAc,
      JSON.stringify(taxSnapshot),
      payload.website_booking_id ? String(payload.website_booking_id) : null,
      payload.request_reference ? String(payload.request_reference) : null,
      payload.booking_method || 'reserve',
      'synced',
      bookingType,
      nonOvernight ? checkInAt : null,
      nonOvernight ? checkOutAt : null,
      hourlyHours,
      nonOvernight && bookingType === 'hourly' ? nonOvernight.hourly_rate : null,
      nonOvernight && bookingType === 'same_day' ? nonOvernight.same_day_rate : null
    ]
  );

  // Record any payments already verified by the website.
  const payments = Array.isArray(payload.payments) ? payload.payments : [];
  for (const payment of payments) {
    await recordWebsitePayment(propertyId, reservationId, payment, payload);
  }

  // Online bookings are allocated automatically. The allocation engine splits
  // the guests over the booked rooms, keeps the same category and prefers one
  // floor, and places every requested room — a 2- or 3-room booking used to
  // receive only a single room. A booking is never rejected when no suitable
  // set exists: it stays unassigned for reception to place.
  let assignedRoom = null;
  try {
    if (payload.auto_assign !== false) {
      const assigned = await allocation.assignReservationRoom(db, {
        propertyId,
        reservationId,
        userId: null,
        mode: 'auto',
        reason: `Automatic allocation for online website booking (${roomsRequested} room(s))`
      });
      const assignedRooms = assigned.rooms || (assigned.room ? [assigned.room] : []);
      assignedRoom = assignedRooms.map(room => room.room_number).filter(Boolean).join(', ') || null;
    }
  } catch (err) {
    // Allocation is an optimisation; a booking is never rejected because the
    // front desk must choose the room manually.
    await logSync(propertyId, 'inbound', 'reservation.request', 'warning', `Auto-allocation skipped: ${err.message}`);
  }

  const reservation = await db.get('SELECT * FROM reservations WHERE id = ?', [reservationId]);

  if (!assignedRoom) {
    // Reception must place the rooms by hand; say so instead of leaving the
    // booking silently unassigned in the allocation screen.
    await notifications.create(propertyId, {
      type: notifications.TYPES.BOOKING_WEBSITE,
      title: `Assign room — ${bookingReference}`,
      message: [
        `Website ref: ${payload.request_reference || payload.website_booking_id || '—'}`,
        `${roomType.name} · ${roomsRequested} room(s) · ${checkIn} → ${checkOut}`,
        'No room could be allocated automatically. Open Room Allocation to place the room(s).'
      ].join('\n'),
      severity: 'warning',
      entityType: 'reservation',
      entityId: reservationId,
      link: `/api/v1/reservations/${reservationId}`,
      metadata: {
        source: 'website',
        booking_reference: bookingReference,
        website_reference: payload.request_reference || null,
        website_booking_id: payload.website_booking_id || null,
        room_type: roomType.name,
        room_count: roomsRequested,
        check_in: checkIn,
        check_out: checkOut
      }
    });
  }

  // Every online request lands in the staff notification inbox, paid or not,
  // so reception can approve an unpaid "pending hotel confirmation" booking
  // without waiting for someone to open the reservations screen.
  await notifications.bookingCreated(propertyId, {
    ...reservation,
    guest_name: [guest.first_name, guest.last_name].filter(Boolean).join(' ')
  }, { source: 'website', unpaid: paymentStatus === 'unpaid' });

  if (confirmed) {
    await pushBookingEvent(propertyId, 'booking.confirmed', reservation, 'Website reservation confirmed', assignedRoom);
  } else {
    await pushBookingEvent(propertyId, 'booking.held', reservation, 'Website request held pending hotel approval', assignedRoom);
  }
  await logSync(propertyId, 'inbound', 'reservation.request', 'ok', `${bookingReference} · ${roomType.name} · ${nights} night(s)`);
  return { accepted: true, reservationId, bookingReference, status };
}

async function pushBookingEvent(propertyId, type, reservation, reason, assignedRoom = null, extra = {}) {
  const row = await getConfig(propertyId);
  if (!row) return { ok: false, error: 'not_configured' };
  let assignedRoomNumbers = assignedRoom;
  if (reservation && reservation.id && !assignedRoomNumbers) {
    const allocations = await db.all(
      `SELECT r.room_number FROM room_allocations ra
       JOIN rooms r ON r.id = ra.room_id
       WHERE ra.reservation_id = ? AND ra.allocation_status IN ('assigned', 'checked_in')
       ORDER BY r.room_number COLLATE NOCASE`,
      [reservation.id]
    );
    if (allocations.length) assignedRoomNumbers = allocations.map(row => row.room_number).join(', ');
    else if (reservation.assigned_room_id) {
      const room = await db.get('SELECT room_number FROM rooms WHERE id = ?', [reservation.assigned_room_id]);
      assignedRoomNumbers = room ? room.room_number : assignedRoomNumbers;
    }
  }
  // The website must know how the advance was actually taken. It used to record
  // every PMS-reported advance as cash, so a UPI or card deposit showed up as
  // cash in the guest's booking. Look for any advance-style payment first and
  // fall back to the earliest posted payment on the reservation, so a booking
  // created with an upfront deposit is still reported with its real method.
  let advancePayment = null;
  if (reservation && reservation.id) {
    advancePayment = await db.get(
      `SELECT payment_method, transaction_ref, receipt_number FROM payments
       WHERE reservation_id = ? AND payment_type IN ('advance_deposit', 'advance', 'deposit')
         AND COALESCE(status, 'posted') = 'posted'
       ORDER BY created_at DESC, id DESC LIMIT 1`,
      [reservation.id]
    );
    if (!advancePayment) {
      advancePayment = await db.get(
        `SELECT payment_method, transaction_ref, receipt_number FROM payments
         WHERE reservation_id = ? AND COALESCE(status, 'posted') = 'posted'
         ORDER BY created_at ASC, id ASC LIMIT 1`,
        [reservation.id]
      );
    }
  }

  const payload = {
    ...extra,
    website_booking_id: reservation && reservation.website_booking_id ? reservation.website_booking_id : null,
    request_reference: reservation && reservation.website_reference ? reservation.website_reference : null,
    booking_number: reservation ? reservation.booking_reference : null,
    pms_reservation_id: reservation ? reservation.id : null,
    pms_booking_reference: reservation ? reservation.booking_reference : null,
    pms_assigned_room: assignedRoomNumbers,
    assigned_room_number: assignedRoomNumbers,
    room_count: Number(reservation && reservation.room_count) || Number(extra.room_count) || 1,
    rooms: Number(reservation && reservation.room_count) || Number(extra.room_count) || 1,
    total_amount: Number(reservation && reservation.total_amount) || 0,
    advance_received: Number(reservation && reservation.deposit_paid) || 0,
    advance_method: advancePayment ? advancePayment.payment_method : null,
    advance_reference: advancePayment ? (advancePayment.transaction_ref || advancePayment.receipt_number) : null,
    balance_amount: Math.max(0, (Number(reservation && reservation.total_amount) || 0) - (Number(reservation && reservation.deposit_paid) || 0)),
    reason: reason || null
  };
  const result = await callWebsite(row, 'push', [{ event_id: uuidv4(), type, payload }]);
  await logSync(propertyId, 'outbound', type, result.ok ? 'ok' : 'failed', reason);
  return result;
}

async function nextReceiptNumber(propertyId) {
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const candidate = `WEB-${Date.now().toString(36).toUpperCase()}${attempt ? '-' + attempt : ''}`;
    const existing = await db.get('SELECT id FROM payments WHERE receipt_number = ?', [candidate]);
    if (!existing) return candidate;
  }
  return `WEB-${uuidv4().slice(0, 12).toUpperCase()}`;
}

async function recordWebsitePayment(propertyId, reservationId, payment, payload) {
  const amount = Number(payment.amount) || 0;
  if (amount <= 0) return null;
  const reference = payment.reference ? String(payment.reference) : null;
  const idempotencyKey = reference
    ? `website-payment:${reservationId}:${reference}`
    : `website-payment:${reservationId}:${amount}:${payment.paid_at || ''}`;

  const existing = await db.get(
    'SELECT * FROM payments WHERE idempotency_key = ? AND property_id = ?',
    [idempotencyKey, propertyId]
  );
  if (existing) return existing;

  const methodRaw = String(payment.method || payment.gateway || 'other').toLowerCase();
  const method = ['cash', 'card', 'upi', 'bank_transfer'].includes(methodRaw)
    ? methodRaw
    : (methodRaw === 'netbanking' ? 'bank_transfer' : (methodRaw === 'razorpay' ? 'upi' : 'other'));

  const receipt = await nextReceiptNumber(propertyId);
  const id = uuidv4();
  await db.run(
    `INSERT INTO payments (id, receipt_number, property_id, reservation_id, amount, payment_method,
      payment_type, transaction_ref, notes, status, idempotency_key, device, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'posted', ?, 'website', ?)`,
    [
      id, receipt, propertyId, reservationId, amount, method, 'advance_deposit',
      reference,
      `Verified online payment from the hotel website${payload && payload.booking_number ? ` (${payload.booking_number})` : ''}`,
      idempotencyKey,
      (payment.paid_at ? String(payment.paid_at).slice(0, 19).replace('T', ' ') : new Date().toISOString().slice(0, 19).replace('T', ' '))
    ]
  );
  return db.get('SELECT * FROM payments WHERE id = ?', [id]);
}

async function handlePaymentRecord(propertyId, payload) {
  const config = await getConfig(propertyId);
  if (!config || !config.payment_enabled) return { accepted: false, error: 'payments_disabled' };

  const reservation = await findReservation(propertyId, payload);
  if (!reservation) return { accepted: false, error: 'reservation_not_found' };

  const payment = await recordWebsitePayment(propertyId, reservation.id, {
    amount: payload.amount,
    method: payload.method,
    reference: payload.reference,
    gateway: 'website',
    paid_at: payload.paid_at
  }, payload);

  if (payment) {
    const priced = await applyWebsitePriceUpdate(propertyId, reservation, payload);
    const paid = Number(payload.paid_amount) || Number(priced.deposit_paid) || 0;
    const total = Number(payload.total_amount) || Number(priced.total_amount) || 0;
    const paymentStatus = total > 0 && paid + 0.009 >= total
      ? 'fully_prepaid'
      : (paid > 0 ? 'partially_paid' : 'unpaid');
    const nextStatus = ['tentative', 'awaiting_advance'].includes(reservation.status) && paid > 0
      ? 'confirmed'
      : reservation.status;
    await db.run(
      'UPDATE reservations SET deposit_paid = ?, payment_status = ?, status = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?',
      [paid, paymentStatus, nextStatus, reservation.id]
    );
    await pushBookingEvent(propertyId, 'payment.recorded', reservation, 'Payment recorded from the website', null, {
      amount: Number(payload.amount) || 0,
      method: payment.payment_method,
      gateway: 'website',
      reference: payment.transaction_ref || payment.receipt_number,
      receipt_number: payment.receipt_number,
      paid_at: payment.created_at,
      paid_amount: paid,
      total_amount: total,
      balance_amount: Math.max(0, total - paid)
    });
    await logSync(propertyId, 'inbound', 'payment.record', 'ok', `${payment.receipt_number} · ${formatAmount(payload.amount)}`);
  }
  return { accepted: true, paymentId: payment ? payment.id : null };
}

function formatAmount(value) {
  return `₹${(Number(value) || 0).toFixed(2)}`;
}

async function handleCancellation(propertyId, payload) {
  const reservation = await findReservation(propertyId, payload);
  if (!reservation) return { accepted: false, error: 'reservation_not_found' };
  if (['cancelled', 'checked_out', 'no_show'].includes(reservation.status)) {
    return { accepted: true, duplicate: true };
  }
  const reason = payload.reason ? String(payload.reason).slice(0, 500) : 'Cancelled on the hotel website';
  await db.run(
    `UPDATE reservations SET status = 'cancelled', cancellation_reason = ?, cancelled_at = CURRENT_TIMESTAMP,
       cancelled_by = 'website', website_sync_status = 'cancelled', updated_at = CURRENT_TIMESTAMP
     WHERE id = ?`,
    [reason, reservation.id]
  );
  try {
    await allocation.closeActiveAllocation(db, {
      propertyId,
      reservationId: reservation.id,
      userId: null,
      status: 'released',
      reason: 'Website cancellation'
    });
  } catch (err) {
    // No allocation to release.
  }
  await pushBookingEvent(propertyId, 'booking.cancelled', reservation, reason);
  await logSync(propertyId, 'inbound', 'booking.cancel', 'ok', reason);
  return { accepted: true };
}

async function handleEvent(propertyId, event) {
  const type = String(event.type || '');
  const payload = event.payload || {};
  switch (type) {
    case 'reservation.request':
      return handleReservationRequest(propertyId, payload);
    case 'booking.cancel':
      return handleCancellation(propertyId, payload);
    case 'payment.record':
      return handlePaymentRecord(propertyId, payload);
    case 'sync.request': {
      const scope = String(payload.scope || 'all');
      if (scope === 'availability' || scope === 'all') await pushAvailability(propertyId);
      if (scope === 'room_types' || scope === 'all') await pushRoomTypes(propertyId);
      if (scope === 'all' || scope === 'profile') await pushHotelProfile(propertyId);
      return { accepted: true };
    }
    case 'review.submitted':
    case 'review.updated': {
      const saved = await require('./review-qr').saveIncomingReview(propertyId, payload);
      await logSync(propertyId, 'inbound', type, saved ? 'ok' : 'failed', `${payload.guest_name || 'Guest'} · ${payload.status || 'pending'}`, event.event_id);
      return { accepted: saved };
    }
    default:
      await logSync(propertyId, 'inbound', type || 'unknown', 'failed', 'Unsupported event type', event.event_id);
      return { accepted: false, error: 'unsupported_event' };
  }
}

// --------------------------------------------------------------------------
// Polling worker
// --------------------------------------------------------------------------

const runtime = {
  timer: null,
  started: false,
  running: false,
  runStartedAt: 0,
  lastAttemptAt: null,
  failures: new Map(),
  lastAvailability: new Map(),
  lastCatalogue: new Map(),
  // Properties whose saved connection has been verified since this app opened.
  handshaked: new Set()
};

/**
 * Verifies the saved credentials with the website once per app run. This is the
 * step staff used to have to trigger with "Test connection" after every
 * restart: without it the first pull could fail with a stale key and nothing
 * retried in a useful way. A successful verification also drops the catalogue
 * caches, so the hotel profile, room categories and availability are published
 * again on the same tick.
 */
async function verifyConnection(row) {
  const propertyId = row.property_id;
  if (runtime.handshaked.has(propertyId)) return true;
  const result = await callWebsite(row, 'handshake', {});
  if (!result.ok) {
    await markError(propertyId, result.error || 'Connection could not be verified');
    await logSync(propertyId, 'outbound', 'handshake', 'failed', result.error);
    return false;
  }
  runtime.handshaked.add(propertyId);
  runtime.lastCatalogue.delete(propertyId);
  runtime.lastAvailability.delete(propertyId);
  await markSuccess(propertyId);
  await logSync(propertyId, 'outbound', 'handshake', 'ok', 'Connection verified automatically');
  return true;
}

async function processProperty(row) {
  const propertyId = row.property_id;
  const failures = runtime.failures.get(propertyId) || 0;
  const interval = Math.max(5, Math.min(60, Number(row.sync_interval) || 10)) * 1000;
  const backoffUntil = runtime.lastAvailability.get(`${propertyId}:backoff`) || 0;
  if (Date.now() < backoffUntil) return;

  // Automatic "test connection" on the first pass after the app opens, and
  // again after a failure, instead of waiting for the administrator to click.
  if (!(await verifyConnection(row))) {
    runtime.lastAvailability.set(`${propertyId}:backoff`, Date.now() + 20000);
    return;
  }

  const pull = await callWebsite(row, 'pull', { limit: 25 });
  if (!pull.ok) {
    runtime.failures.set(propertyId, Math.min(failures + 1, 5));
    // Force a fresh handshake before the next attempt: a restarted website, a
    // rotated key or a dropped session is fixed by verifying first.
    runtime.handshaked.delete(propertyId);
    const wait = Math.min(300, Math.pow(2, failures + 1) * 10) * 1000;
    runtime.lastAvailability.set(`${propertyId}:backoff`, Date.now() + wait);
    await markError(propertyId, pull.error || 'Pull failed');
    await logSync(propertyId, 'outbound', 'pull', 'failed', pull.error);
    return;
  }

  await markSuccess(propertyId);
  runtime.failures.set(propertyId, 0);

  const events = (pull.data && Array.isArray(pull.data.events)) ? pull.data.events : [];
  const accepted = [];
  for (const event of events) {
    try {
      const result = await handleEvent(propertyId, event);
      if (result && result.accepted) accepted.push(event.event_id);
      else if (event && event.event_id) {
        // A permanently invalid event is acknowledged so it cannot spin forever;
        // the failure is preserved in the sync log.
        accepted.push(event.event_id);
      }
    } catch (err) {
      await markError(propertyId, err.message);
      await logSync(propertyId, 'inbound', event.type || 'unknown', 'failed', err.message, event.event_id);
    }
  }

  if (accepted.length) {
    const ack = await callWebsite(row, 'ack', { event_ids: accepted });
    if (!ack.ok) await logSync(propertyId, 'outbound', 'ack', 'failed', ack.error);
  }

  const now = Date.now();
  if (now - (runtime.lastCatalogue.get(propertyId) || 0) > 10 * 60 * 1000) {
    runtime.lastCatalogue.set(propertyId, now);
    await pushHotelProfile(propertyId);
    await pushRoomTypes(propertyId);
    // Keep the front-desk review QR in step with the connected website.
    try {
      await require('./review-qr').pushReviewQr(propertyId);
    } catch (err) { /* review QR is optional until the website is upgraded */ }
  }
  if (now - (runtime.lastAvailability.get(propertyId) || 0) > Math.max(60000, interval)) {
    runtime.lastAvailability.set(propertyId, now);
    await pushAvailability(propertyId);
  }
}

async function tick() {
  if (runtime.running) {
    // One slow request must not switch automatic synchronisation off until the
    // next restart: every network call already times out after 20 s, so a pass
    // still running after three minutes has died somewhere and is replaced.
    if (Date.now() - runtime.runStartedAt < 180000) return;
    console.warn('Website sync pass overran its time budget; starting a new pass.');
    runtime.running = false;
  }
  runtime.running = true;
  runtime.runStartedAt = Date.now();
  runtime.lastAttemptAt = new Date().toISOString();
  try {
    await ensureSchema();
    const rows = await db.all('SELECT * FROM website_integration WHERE is_enabled = 1');
    for (const row of rows) {
      if (!row.key_id || !row.secret_enc) continue;
      if (!credentialReadable(row)) {
        if (row.last_error !== CREDENTIALS_UNREADABLE) await markError(row.property_id, CREDENTIALS_UNREADABLE);
        continue;
      }
      try {
        await processProperty(row);
      } catch (err) {
        console.error('Website sync error:', err.message);
        await markError(row.property_id, err.message);
      }
    }
  } catch (err) {
    // The database may still be starting; the next tick retries.
  } finally {
    runtime.running = false;
  }
}

function schedule(delay = 10000) {
  if (runtime.timer) return;
  runtime.timer = setTimeout(() => {
    runtime.timer = null;
    // Always queue the next pass, even if this one throws: a single unexpected
    // error must not stop website synchronisation until the next restart.
    Promise.resolve()
      .then(() => tick())
      .catch((err) => console.error('Website sync tick error:', err.message))
      .then(() => schedule());
  }, delay);
  if (runtime.timer.unref) runtime.timer.unref();
}

function start() {
  if (process.env.NXB_DISABLE_WEBSITE_SYNC === '1') {
    console.warn('Website synchronisation is disabled by NXB_DISABLE_WEBSITE_SYNC=1.');
    return;
  }
  runtime.started = true;
  // One pass shortly after boot, so a connected hotel starts receiving website
  // bookings and publishing availability by itself when the app opens.
  schedule(1500);
  console.log('Website synchronisation scheduler started; first automatic check in 1.5 s.');
}

function stop() {
  runtime.started = false;
  if (runtime.timer) {
    clearTimeout(runtime.timer);
    runtime.timer = null;
  }
}

// What the Integrations panel shows, so "is automatic sync really running?" is
// answered by the process itself instead of by a stored error from yesterday.
function status() {
  return {
    started: runtime.started,
    running: runtime.running,
    disabled: process.env.NXB_DISABLE_WEBSITE_SYNC === '1',
    last_attempt_at: runtime.lastAttemptAt,
    verified_properties: Array.from(runtime.handshaked)
  };
}

async function testConnection(propertyId) {
  const row = await getConfig(propertyId);
  if (!row || !row.key_id || !row.secret_enc) {
    return { ok: false, error: 'Generate the integration credentials first.' };
  }
  const result = await callWebsite(row, 'handshake', {});
  if (result.ok) {
    await markSuccess(propertyId);
    await logSync(propertyId, 'outbound', 'handshake', 'ok', 'Connection verified');
  } else {
    await markError(propertyId, result.error);
    await logSync(propertyId, 'outbound', 'handshake', 'failed', result.error);
  }
  return result;
}

async function syncNow(propertyId, scope = 'all') {
  const row = await getConfig(propertyId);
  if (!row || !row.key_id || !row.secret_enc) {
    return { ok: false, error: 'not_configured' };
  }
  const results = {};
  if (scope === 'all' || scope === 'profile') results.profile = await pushHotelProfile(propertyId);
  if (scope === 'all' || scope === 'room_types') results.room_types = await pushRoomTypes(propertyId);
  if (scope === 'all' || scope === 'availability') results.availability = await pushAvailability(propertyId);
  if (scope === 'all' || scope === 'review') {
    try {
      const reviewQr = require('./review-qr');
      results.review_qr = await reviewQr.pushReviewQr(propertyId);
      results.room_reviews = await reviewQr.pushRoomQrReviews(propertyId);
    } catch (err) {
      results.review_qr = { ok: false, error: err.message };
    }
  }
  if (scope === 'all') {
    const pull = await callWebsite(row, 'pull', { limit: 25 });
    results.pull = { ok: pull.ok, error: pull.error || null, events: pull.data && pull.data.events ? pull.data.events.length : 0 };
  }
  return { ok: Object.values(results).every((r) => r.ok), results };
}

function databasePath() {
  // Report the file the running process really opened. When a restart or an
  // update points the app at a different database, the path in the panel
  // changes and that is the signal the settings live somewhere else.
  return process.env.DB_PATH || db.path || path.join(__dirname, '..', '..', 'data', 'nexuzy.db');
}

async function counts(propertyId) {
  await ensureSchema();
  const row = await getConfig(propertyId);
  const connected = Boolean(row && row.key_id && row.secret_enc && row.is_enabled);
  const pendingWebsite = await db.get(
    "SELECT COUNT(*) AS total FROM reservations WHERE property_id = ? AND booking_source = 'website' AND status IN ('tentative','awaiting_advance')",
    [propertyId]
  );
  const failed = await db.get(
    "SELECT COUNT(*) AS total FROM website_sync_log WHERE property_id = ? AND status = 'failed' AND created_at > datetime('now','-1 day')",
    [propertyId]
  );
  return {
    connected,
    pending_bookings: Number(pendingWebsite?.total) || 0,
    failed_events: Number(failed?.total) || 0
  };
}

module.exports = {
  PERMISSIONS,
  callWebsite,
  logSync,
  markSuccess,
  markError,
  databasePath,
  ensureSchema,
  migrateStoredSecrets,
  credentialsUnreadableProperties,
  CREDENTIALS_UNREADABLE,
  getConfig,
  ensureConfig,
  saveConfig,
  publicConfig,
  generateCredentials,
  connectWithCredentials,
  revokeCredentials,
  listKeys,
  revokeKey,
  deleteKey,
  listLog,
  testConnection,
  syncNow,
  counts,
  pushHotelProfile,
  pushRoomTypes,
  pushAvailability,
  notifyRoomInventory,
  roomCountsByType,
  pushBookingStatus: (propertyId, reservation, type, reason = null, assignedRoom = null, extra = {}) =>
    pushBookingEvent(propertyId, type, reservation, reason, assignedRoom, extra),
  handleEvent,
  receiveReservation: handleReservationRequest,
  start,
  stop,
  status,
  tick
};
