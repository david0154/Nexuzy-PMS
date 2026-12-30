// Local configuration for the optional Nexuzy PMS Cloud connection.
// Cloud is disabled by default. All hotel business data stays in local SQLite.

const db = require('../../config/database');
const secretBox = require('../secret-box');

const DEFAULTS = {
  enabled: 0,
  cloud_url: 'https://apipms.nexuzy.in',
  connection_id: '',
  enrollment_secret_enc: '',
  device_id: '',
  device_secret_enc: '',
  remote_staff_enabled: 0,
  internet_room_qr_enabled: 0,
  status: 'disabled',
  last_heartbeat: null,
  last_error: null,
  guest_base_url: null,
  active_clients: '[]',
  enrolled_at: null
};

let schemaReady = null;

async function ensureSchema() {
  if (schemaReady) return schemaReady;
  schemaReady = (async () => {
    await db.exec(`CREATE TABLE IF NOT EXISTS cloud_connection (
      property_id TEXT PRIMARY KEY,
      enabled INTEGER DEFAULT 0,
      cloud_url TEXT DEFAULT 'https://apipms.nexuzy.in',
      connection_id TEXT DEFAULT '',
      enrollment_secret_enc TEXT DEFAULT '',
      device_id TEXT DEFAULT '',
      device_secret_enc TEXT DEFAULT '',
      remote_staff_enabled INTEGER DEFAULT 0,
      internet_room_qr_enabled INTEGER DEFAULT 0,
      status TEXT DEFAULT 'disabled',
      last_heartbeat DATETIME,
      last_error TEXT,
      guest_base_url TEXT,
      active_clients TEXT DEFAULT '[]',
      enrolled_at DATETIME,
      updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
    )`);
    await db.exec(`CREATE TABLE IF NOT EXISTS cloud_outbox (
      id TEXT PRIMARY KEY,
      property_id TEXT NOT NULL,
      kind TEXT NOT NULL,
      payload TEXT NOT NULL,
      attempts INTEGER DEFAULT 0,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      expires_at DATETIME
    )`);
  })().catch((err) => {
    schemaReady = null;
    throw err;
  });
  return schemaReady;
}

function normalizeUrl(value) {
  let text = String(value || '').trim();
  if (!text) return DEFAULTS.cloud_url;
  while (text.endsWith('/')) text = text.slice(0, -1);
  let parsed;
  try { parsed = new URL(text); } catch (err) { throw new Error('Cloud API domain must be a valid URL such as https://apipms.nexuzy.in.'); }
  const isLocal = parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1' || parsed.hostname === '::1';
  if (parsed.protocol !== 'https:' && !(parsed.protocol === 'http:' && isLocal)) {
    throw new Error('Cloud API domain must use HTTPS.');
  }
  if (parsed.pathname && parsed.pathname !== '/') {
    throw new Error('Cloud API domain must be the base address, without an extra path.');
  }
  return `${parsed.protocol}//${parsed.host}`;
}

function normalize(row) {
  const out = { ...DEFAULTS, ...(row || {}) };
  out.enabled = Number(out.enabled) === 1;
  out.remote_staff_enabled = Number(out.remote_staff_enabled) === 1;
  out.internet_room_qr_enabled = Number(out.internet_room_qr_enabled) === 1;
  out.cloud_url = out.cloud_url || DEFAULTS.cloud_url;
  try { out.active_clients = JSON.parse(out.active_clients || '[]'); } catch (err) { out.active_clients = []; }
  return out;
}

async function ensureRow(propertyId) {
  await ensureSchema();
  let row = await db.get('SELECT * FROM cloud_connection WHERE property_id = ?', [propertyId]);
  if (!row) {
    await db.run('INSERT OR IGNORE INTO cloud_connection (property_id) VALUES (?)', [propertyId]);
    row = await db.get('SELECT * FROM cloud_connection WHERE property_id = ?', [propertyId]);
  }
  return row;
}

async function getConfig(propertyId) {
  if (!propertyId) return normalize(null);
  const row = await ensureRow(propertyId);
  const config = normalize(row);
  // Internal values (plain secrets) are only for the cloud agent and never
  // leave the server through an API response.
  config._device_secret = secretBox.open(row.device_secret_enc || '');
  config._enrollment_secret = secretBox.open(row.enrollment_secret_enc || '');
  return config;
}

function publicConfig(config) {
  if (!config) return { ...DEFAULTS, active_clients: [] };
  const { _device_secret, _enrollment_secret, enrollment_secret_enc, device_secret_enc, ...rest } = config;
  return {
    ...rest,
    has_enrollment_secret: Boolean(_enrollment_secret),
    has_device_credentials: Boolean(_device_secret && config.device_id),
    enrollment_secret: undefined,
    device_secret: undefined
  };
}

async function saveConfig(propertyId, updates = {}) {
  await ensureRow(propertyId);
  const fields = [];
  const params = [];
  const set = (column, value) => { fields.push(`${column} = ?`); params.push(value); };
  if (updates.enabled !== undefined) set('enabled', updates.enabled ? 1 : 0);
  if (updates.cloud_url !== undefined) set('cloud_url', normalizeUrl(updates.cloud_url));
  if (updates.connection_id !== undefined) set('connection_id', String(updates.connection_id || '').trim().slice(0, 80));
  if (updates.enrollment_secret !== undefined) {
    const raw = String(updates.enrollment_secret || '').trim();
    set('enrollment_secret_enc', raw ? secretBox.seal(raw) : '');
  }
  if (updates.remote_staff_enabled !== undefined) set('remote_staff_enabled', updates.remote_staff_enabled ? 1 : 0);
  if (updates.internet_room_qr_enabled !== undefined) set('internet_room_qr_enabled', updates.internet_room_qr_enabled ? 1 : 0);
  if (updates.status !== undefined) set('status', String(updates.status || 'disabled').slice(0, 40));
  if (updates.last_heartbeat !== undefined) set('last_heartbeat', updates.last_heartbeat);
  if (updates.last_error !== undefined) set('last_error', updates.last_error ? String(updates.last_error).slice(0, 500) : null);
  if (updates.guest_base_url !== undefined) set('guest_base_url', updates.guest_base_url || null);
  if (updates.active_clients !== undefined) set('active_clients', JSON.stringify(updates.active_clients || []));
  if (updates.enrolled_at !== undefined) set('enrolled_at', updates.enrolled_at);
  if (updates.device_id !== undefined) set('device_id', updates.device_id || '');
  if (updates.device_secret !== undefined) set('device_secret_enc', updates.device_secret ? secretBox.seal(updates.device_secret) : '');
  if (fields.length) {
    params.push(propertyId);
    await db.run(`UPDATE cloud_connection SET ${fields.join(', ')}, updated_at = CURRENT_TIMESTAMP WHERE property_id = ?`, params);
  }
  return getConfig(propertyId);
}

async function listEnabledConfigs() {
  await ensureSchema();
  const rows = await db.all('SELECT property_id FROM cloud_connection WHERE enabled = 1');
  const out = [];
  for (const row of rows) out.push(await getConfig(row.property_id));
  return out;
}

async function getCloudGuestBase(propertyId) {
  if (!propertyId) return null;
  try {
    const config = await getConfig(propertyId);
    if (!config.enabled || !config.internet_room_qr_enabled || !config.device_id || !config.guest_base_url) return null;
    return String(config.guest_base_url).replace(/\/+$/, '');
  } catch (err) {
    return null;
  }
}

module.exports = {
  DEFAULTS,
  ensureSchema,
  normalizeUrl,
  getConfig,
  publicConfig,
  saveConfig,
  listEnabledConfigs,
  getCloudGuestBase
};
