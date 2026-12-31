// Nexuzy PMS Cloud outbound agent.
//
// The hotel PMS starts every connection. It polls the cloud for remote staff
// and guest requests, carries them out against the local server (where the
// normal permissions and stay checks still apply) and returns the result.
// No router port forwarding or public exposure of the PMS is needed.

const os = require('os');
const http = require('http');
const https = require('https');
const crypto = require('crypto');
const pkg = require('../../../package.json');
const db = require('../../config/database');
const network = require('../../modules/network/service');
const configStore = require('./config');
const { signRequest } = require('./crypto');
const { trustedRelayHeader } = require('./relay-trust');

const HEARTBEAT_MS = 30000;
const POLL_MS = 2000;
const runtime = new Map();
let localBaseOverride = null;
let started = false;

function localBase() {
  if (localBaseOverride) return localBaseOverride.replace(/\/+$/, '');
  if (process.env.NEXUZY_CLOUD_LOCAL_BASE) return process.env.NEXUZY_CLOUD_LOCAL_BASE.replace(/\/+$/, '');
  const port = network.getPort() || Number(process.env.PORT) || 5056;
  return `http://127.0.0.1:${port}`;
}

function cloudError(message, status, code) {
  const err = new Error(message);
  err.cloudStatus = status;
  err.code = code;
  return err;
}

async function cloudFetch(config, method, path, bodyObject, timeoutMs = 15000) {
  const body = bodyObject === undefined || bodyObject === null ? '' : JSON.stringify(bodyObject);
  const headers = signRequest({
    deviceId: config.device_id,
    secret: config._device_secret,
    method,
    path,
    body
  });
  const url = `${config.cloud_url}${path}`;
  let response;
  try {
    response = await fetch(url, {
      method,
      headers: { ...headers, 'content-type': 'application/json', accept: 'application/json' },
      body: body || undefined,
      signal: AbortSignal.timeout(timeoutMs)
    });
  } catch (err) {
    throw cloudError(`Cloud is not reachable: ${err.message}`, 'offline', 'OFFLINE');
  }
  const raw = await response.text();
  let parsed = {};
  if (raw) {
    try { parsed = JSON.parse(raw); } catch (err) { parsed = { success: false, error: raw.slice(0, 200) }; }
  }
  if (!response.ok) {
    throw cloudError(String(parsed.error || `Cloud returned HTTP ${response.status}`), response.status, parsed.code || null);
  }
  return parsed;
}

async function markCloudError(propertyId, err) {
  try {
    if (err && err.cloudStatus === 401 && /device|revoked|rotated/i.test(String(err.code || err.message || ''))) {
      await configStore.saveConfig(propertyId, { status: 'revoked', last_error: err.message });
      stopRuntime(propertyId);
      return;
    }
    if (err && (err.cloudStatus === 403 || err.cloudStatus === 401)) {
      await configStore.saveConfig(propertyId, { status: 'error', last_error: err.message });
      return;
    }
    await configStore.saveConfig(propertyId, { status: 'offline', last_error: err.message });
  } catch (inner) { /* status save is optional */ }
}

async function heartbeatOnce(propertyId) {
  const config = await configStore.getConfig(propertyId);
  if (!config.enabled || !config.device_id || !config._device_secret) {
    throw new Error('Cloud is not connected. Save the connection details and connect first.');
  }
  try {
    const result = await cloudFetch(config, 'POST', '/api/pms/heartbeat', { agent_version: pkg.version });
    await configStore.saveConfig(propertyId, {
      status: 'connected',
      last_heartbeat: new Date().toISOString(),
      last_error: null,
      guest_base_url: result.guest_base_url || config.guest_base_url || null,
      active_clients: Array.isArray(result.active_clients) ? result.active_clients : []
    });
    // A connected cloud hotel gets missing room QR tokens automatically, so
    // room posters can be printed without a manual Generate All step. Existing
    // tokens and manually disabled room QR settings are respected.
    await autoConfigureCloudFeatures(propertyId, { force: false });
    return result;
  } catch (err) {
    await markCloudError(propertyId, err);
    throw err;
  }
}

// Local defence in depth: even a cloud request may only reach the supported
// staff or guest APIs. Settings, backup, system, cloud config and network
// administration are never reachable through the relay.
const RELAY_BLOCKED = [
  '/api/v1/cloud', '/api/v1/settings', '/api/v1/backup', '/api/v1/system', '/api/v1/setup',
  '/api/v1/network', '/api/v1/dns', '/api/v1/website', '/api/v1/accounting', '/api/v1/gst',
  '/api/v1/properties', '/api/v1/auth/users', '/api/v1/auth/staff'
];
const RELAY_ALLOWED_EXACT = ['/api/v1/auth/login', '/api/v1/auth/me', '/api/v1/auth/logout', '/api/v1/notifications', '/api/v1/notifications/read-all'];
const RELAY_ALLOWED_PREFIXES = [
  '/api/v1/rooms', '/api/v1/reservations', '/api/v1/groups', '/api/v1/stays', '/api/v1/folios',
  '/api/v1/restaurant', '/api/v1/housekeeping', '/api/v1/maintenance', '/api/v1/guest-requests', '/api/v1/guest'
];

function relayPathAllowed(rawPath, method) {
  const lower = String(rawPath || '').split('?')[0].toLowerCase();
  if (lower.startsWith('/api/v1/guest-room/')) {
    return ['GET', 'POST'].includes(String(method || 'GET').toUpperCase());
  }
  if (RELAY_BLOCKED.some((prefix) => lower === prefix || lower.startsWith(`${prefix}/`))) return false;
  if (RELAY_ALLOWED_EXACT.includes(lower)) return true;
  return RELAY_ALLOWED_PREFIXES.some((prefix) => lower === prefix || lower.startsWith(`${prefix}/`));
}

const LOCAL_RELAY_HOSTS = new Set(['127.0.0.1', 'localhost', '::1']);
const RELAY_METHODS = new Set(['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD']);

function parseLocalRelayBase() {
  const base = new URL(localBase());
  const hostname = base.hostname.replace(/^\[|\]$/g, '');
  if (!['http:', 'https:'].includes(base.protocol) || !LOCAL_RELAY_HOSTS.has(hostname) || base.username || base.password) {
    throw new Error('Local relay base must be a loopback HTTP address.');
  }
  if (base.pathname && base.pathname !== '/') {
    throw new Error('Local relay base must not include a path.');
  }
  return { base, hostname };
}

function localRelayRequest(method, path, headers, body, timeoutMs = 15000) {
  const { base, hostname } = parseLocalRelayBase();
  const target = new URL(path, base.origin);
  if (target.origin !== base.origin || target.protocol !== base.protocol) {
    return Promise.reject(new Error('Relay target is outside the local PMS.'));
  }
  const safePath = `${target.pathname}${target.search}`;
  if (!safePath.startsWith('/api/v1/')) {
    return Promise.reject(new Error('Relay target is outside the local PMS API.'));
  }
  return new Promise((resolve, reject) => {
    const client = base.protocol === 'https:' ? https : http;
    const req = client.request({
      protocol: base.protocol,
      hostname,
      port: base.port || undefined,
      path: safePath,
      method,
      headers,
      timeout: timeoutMs
    }, (res) => {
      let text = '';
      res.setEncoding('utf8');
      res.on('data', chunk => { text += chunk; });
      res.on('end', () => resolve({
        status: res.statusCode || 502,
        text,
        contentType: String(res.headers['content-type'] || 'application/json')
      }));
      res.on('error', reject);
    });
    req.on('timeout', () => req.destroy(new Error('Local PMS relay timed out.')));
    req.on('error', reject);
    if (body !== undefined && !['GET', 'HEAD'].includes(method)) req.write(body);
    req.end();
  });
}

async function executeRelayRequest(relayRequest) {
  const path = String((relayRequest && relayRequest.path) || '');
  if (!path.startsWith('/api/v1/') || path.includes('..') || path.includes('\\') || /[\u0000-\u001f\u007f]/.test(path)) {
    return { request_id: relayRequest.id, status: 400, body: { success: false, error: 'Invalid relay path' }, headers: { 'content-type': 'application/json' } };
  }
  const method = String(relayRequest.method || 'GET').toUpperCase();
  if (!RELAY_METHODS.has(method)) {
    return { request_id: relayRequest.id, status: 400, body: { success: false, error: 'Invalid relay method' }, headers: { 'content-type': 'application/json' } };
  }
  if (!relayPathAllowed(path, method)) {
    return { request_id: relayRequest.id, status: 403, body: { success: false, error: 'This area is not available through remote access.' }, headers: { 'content-type': 'application/json' } };
  }
  const headers = { accept: 'application/json' };
  const incoming = relayRequest.headers || {};
  for (const name of ['authorization', 'content-type', 'idempotency-key', 'x-guest-session']) {
    if (incoming[name]) headers[name] = String(incoming[name]);
  }
  // Internal trust marker: a request relayed by this process may serve the
  // internet guest portal even when the local-only guest listener is off.
  headers['x-nexuzy-cloud-relay'] = trustedRelayHeader();
  const body = relayRequest.body === undefined || relayRequest.body === null ? undefined : JSON.stringify(relayRequest.body);
  if (body !== undefined && !headers['content-type']) headers['content-type'] = 'application/json';
  try {
    const response = await localRelayRequest(method, path, headers, body);
    const text = response.text;
    let parsed = text;
    try { parsed = text ? JSON.parse(text) : null; } catch (err) { parsed = text; }
    return {
      request_id: relayRequest.id,
      status: response.status,
      body: parsed,
      headers: { 'content-type': response.contentType || 'application/json' }
    };
  } catch (err) {
    return {
      request_id: relayRequest.id,
      status: 502,
      body: { success: false, error: 'The local Nexuzy PMS did not answer the relayed request.' },
      headers: { 'content-type': 'application/json' }
    };
  }
}

async function flushOutbox(propertyId, config) {
  const rows = await db.all(
    `SELECT * FROM cloud_outbox WHERE property_id = ? ORDER BY created_at ASC LIMIT 25`,
    [propertyId]
  ).catch(() => []);
  if (!rows.length) return;
  for (const row of rows) {
    if (row.expires_at && new Date(String(row.expires_at).replace(' ', 'T') + 'Z').getTime() < Date.now()) {
      await db.run('DELETE FROM cloud_outbox WHERE id = ?', [row.id]).catch(() => {});
      continue;
    }
    let payload = null;
    try { payload = JSON.parse(row.payload); } catch (err) { payload = null; }
    if (!payload) {
      await db.run('DELETE FROM cloud_outbox WHERE id = ?', [row.id]).catch(() => {});
      continue;
    }
    try {
      if (row.kind === 'event') {
        await cloudFetch(config, 'POST', '/api/pms/events', payload);
      } else if (row.kind === 'invalidate') {
        await cloudFetch(config, 'POST', '/api/pms/invalidate', payload);
      }
      await db.run('DELETE FROM cloud_outbox WHERE id = ?', [row.id]);
    } catch (err) {
      await db.run('UPDATE cloud_outbox SET attempts = COALESCE(attempts, 0) + 1 WHERE id = ?', [row.id]).catch(() => {});
      // Stop the batch on network failure; the next poll tries again.
      return;
    }
  }
}

async function queueOutbox(propertyId, kind, payload) {
  try {
    await configStore.ensureSchema();
    const expires = new Date(Date.now() + 7 * 24 * 3600 * 1000).toISOString().slice(0, 19).replace('T', ' ');
    await db.run(
      `INSERT INTO cloud_outbox (id, property_id, kind, payload, expires_at) VALUES (?, ?, ?, ?, ?)`,
      [crypto.randomUUID(), propertyId, kind, JSON.stringify(payload), expires]
    );
  } catch (err) {
    // Queue failure must never break local hotel work.
  }
}

function stopRuntime(propertyId) {
  const entry = runtime.get(propertyId);
  if (!entry) return;
  clearInterval(entry.pollTimer);
  clearInterval(entry.heartbeatTimer);
  runtime.delete(propertyId);
}

function stopAll() {
  for (const id of [...runtime.keys()]) stopRuntime(id);
  started = false;
}

function startRuntime(propertyId) {
  if (runtime.has(propertyId)) return;
  const entry = { busy: false, tickCount: 0, pollTimer: null, heartbeatTimer: null };
  entry.pollTimer = setInterval(async () => {
    if (entry.busy) return;
    entry.busy = true;
    try {
      const config = await configStore.getConfig(propertyId);
      if (!config.enabled || !config.device_id || !config._device_secret) {
        stopRuntime(propertyId);
        return;
      }
      const polled = await cloudFetch(config, 'POST', '/api/pms/poll', {});
      const directives = polled.directives || {};
      const updates = {};
      if (directives.guest_base_url && directives.guest_base_url !== config.guest_base_url) updates.guest_base_url = directives.guest_base_url;
      const clientsJson = JSON.stringify(Array.isArray(directives.active_clients) ? directives.active_clients : []);
      if (clientsJson !== JSON.stringify(config.active_clients || [])) updates.active_clients = directives.active_clients || [];
      if (Object.keys(updates).length) await configStore.saveConfig(propertyId, updates);
      const pending = Array.isArray(polled.requests) ? polled.requests : [];
      for (const request of pending) {
        const result = await executeRelayRequest(request);
        await cloudFetch(config, 'POST', '/api/pms/respond', result).catch(() => {});
      }
      entry.tickCount += 1;
      if (entry.tickCount % 3 === 0) await flushOutbox(propertyId, config);
      if (config.status !== 'connected' || config.last_error) {
        await configStore.saveConfig(propertyId, { status: 'connected', last_error: null });
      }
    } catch (err) {
      await markCloudError(propertyId, err);
      if (err && (err.cloudStatus === 401 || err.cloudStatus === 403)) stopRuntime(propertyId);
    } finally {
      entry.busy = false;
    }
  }, POLL_MS);
  entry.heartbeatTimer = setInterval(async () => {
    try {
      const config = await configStore.getConfig(propertyId);
      if (!config.enabled || !config.device_id) return;
      await heartbeatOnce(propertyId);
    } catch (err) {
      if (err && (err.cloudStatus === 401 || err.cloudStatus === 403)) stopRuntime(propertyId);
    }
  }, HEARTBEAT_MS);
  if (entry.pollTimer.unref) entry.pollTimer.unref();
  if (entry.heartbeatTimer.unref) entry.heartbeatTimer.unref();
  runtime.set(propertyId, entry);
}

// Turn on the PMS features that cloud remote staff and internet room QR need:
// local room QR + guest portal flags and missing room QR tokens. Called with
// force=true only when cloud is newly connected, so a later manual turn-off is
// never overridden by a heartbeat.
async function autoConfigureCloudFeatures(propertyId, options = {}) {
  try {
    if (options.force) {
      await db.run('UPDATE properties SET room_qr_enabled = 1, guest_portal_enabled = 1 WHERE id = ?', [propertyId]);
    }
    const roomqr = require('../roomqr');
    const result = await roomqr.autoConfigureCloudRoomQr(propertyId, {
      forceFeature: Boolean(options.force),
      userId: options.userId || null
    });
    if (result && result.created > 0) {
      console.log(`  Cloud auto-config: ${result.created} room QR code(s) generated for property ${propertyId}`);
    }
    return result || { created: 0 };
  } catch (err) {
    console.warn(`Cloud auto-config skipped: ${err.message}`);
    return { created: 0, error: err.message };
  }
}

async function connect(propertyId) {
  const config = await configStore.getConfig(propertyId);
  if (!config.connection_id) throw new Error('Enter the hotel connection ID from Nexuzy PMS Cloud.');
  if (!config._device_secret && !config._enrollment_secret) {
    throw new Error('Enter the one-time enrollment secret from Nexuzy PMS Cloud.');
  }
  if (!config._device_secret || !config.device_id) {
    const body = JSON.stringify({
      connection_id: config.connection_id,
      enrollment_secret: config._enrollment_secret,
      device_name: os.hostname(),
      agent_version: pkg.version
    });
    let response;
    try {
      response = await fetch(`${config.cloud_url}/api/pms/enroll`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json' },
        body,
        signal: AbortSignal.timeout(15000)
      });
    } catch (err) {
      await configStore.saveConfig(propertyId, { status: 'offline', last_error: `Cloud is not reachable: ${err.message}` });
      throw new Error(`Cloud is not reachable: ${err.message}`);
    }
    const raw = await response.text();
    let parsed = {};
    try { parsed = JSON.parse(raw); } catch (err) { parsed = {}; }
    if (!response.ok || !parsed.success || !parsed.device_id || !parsed.device_secret) {
      const message = String(parsed.error || `Cloud enrollment failed (HTTP ${response.status}).`);
      await configStore.saveConfig(propertyId, { status: 'error', last_error: message });
      throw new Error(message);
    }
    await configStore.saveConfig(propertyId, {
      enabled: 1,
      remote_staff_enabled: 1,
      internet_room_qr_enabled: 1,
      device_id: parsed.device_id,
      device_secret: parsed.device_secret,
      enrollment_secret: '',
      guest_base_url: parsed.guest_base_url || null,
      status: 'connected',
      last_error: null,
      enrolled_at: new Date().toISOString()
    });
  } else {
    await configStore.saveConfig(propertyId, {
      enabled: 1, remote_staff_enabled: 1, internet_room_qr_enabled: 1,
      status: 'connected', last_error: null
    });
  }
  // Cloud is configured: remote staff and internet Room QR switches plus the
  // room QR/guest portal feature flags turn on automatically. Staff can turn
  // either cloud switch off later without it being forced back on.
  await autoConfigureCloudFeatures(propertyId, { force: true });
  startRuntime(propertyId);
  await heartbeatOnce(propertyId);
  await autoConfigureCloudFeatures(propertyId, { force: false });
  return configStore.publicConfig(await configStore.getConfig(propertyId));
}

async function disconnect(propertyId) {
  stopRuntime(propertyId);
  await configStore.saveConfig(propertyId, { enabled: 0, status: 'disconnected', last_error: null });
  return configStore.publicConfig(await configStore.getConfig(propertyId));
}

async function reconnect(propertyId) {
  const config = await configStore.getConfig(propertyId);
  if (!config.device_id || !config._device_secret) throw new Error('Connect this PMS first.');
  const recoverSwitches = !config.enabled;
  const updates = { enabled: 1, status: 'connected', last_error: null };
  if (recoverSwitches) {
    updates.remote_staff_enabled = 1;
    updates.internet_room_qr_enabled = 1;
  }
  await configStore.saveConfig(propertyId, updates);
  await autoConfigureCloudFeatures(propertyId, { force: recoverSwitches });
  startRuntime(propertyId);
  await heartbeatOnce(propertyId);
  await autoConfigureCloudFeatures(propertyId, { force: false });
  return configStore.publicConfig(await configStore.getConfig(propertyId));
}

async function testConnection(propertyId) {
  const config = await configStore.getConfig(propertyId);
  let healthResponse;
  try {
    healthResponse = await fetch(`${config.cloud_url}/api/health`, {
      headers: { accept: 'application/json' },
      signal: AbortSignal.timeout(10000)
    });
  } catch (err) {
    throw new Error(`Cloud is not reachable: ${err.message}`);
  }
  if (!healthResponse.ok) throw new Error(`Cloud health check failed (HTTP ${healthResponse.status}).`);
  if (config.device_id && config._device_secret) {
    const result = await heartbeatOnce(propertyId);
    return { reachable: true, authenticated: true, connection_status: result.connection_status || 'active', health: result.health || null };
  }
  return { reachable: true, authenticated: false, message: 'Cloud is reachable. Save the connection details and click Connect to enroll this hotel.' };
}

async function publishNotification(propertyId, notification) {
  try {
    const config = await configStore.getConfig(propertyId);
    if (!config.enabled || !config.remote_staff_enabled || !config.device_id || !config._device_secret) return;
    const event = {
      type: 'notification',
      type_id: notification.type,
      title: notification.title,
      message: notification.message || '',
      severity: notification.severity || 'info',
      entity_type: notification.entityType || null,
      entity_id: notification.entityId || null,
      link: notification.link || null,
      sound: true,
      created_at: new Date().toISOString()
    };
    const payload = { events: [event] };
    try {
      await cloudFetch(config, 'POST', '/api/pms/events', payload, 8000);
    } catch (err) {
      await queueOutbox(propertyId, 'event', payload);
    }
  } catch (err) {
    // Live notifications are optional and must never block local work.
  }
}

async function notifyCheckout(propertyId, stayIds, reason = 'checked_out') {
  try {
    const ids = (Array.isArray(stayIds) ? stayIds : [stayIds]).map(String).filter(Boolean);
    if (!ids.length) return;
    const config = await configStore.getConfig(propertyId);
    if (!config.enabled || !config.internet_room_qr_enabled || !config.device_id || !config._device_secret) return;
    const payload = { stay_ids: ids, reason };
    try {
      await cloudFetch(config, 'POST', '/api/pms/invalidate', payload, 8000);
    } catch (err) {
      await queueOutbox(propertyId, 'invalidate', payload);
    }
  } catch (err) {
    // Local checkout already revoked local guest sessions. Cloud push is retried.
  }
}

async function getStatus(propertyId) {
  const config = await configStore.getConfig(propertyId);
  const publicData = configStore.publicConfig(config);
  const last = config.last_heartbeat ? new Date(config.last_heartbeat).getTime() : 0;
  return {
    ...publicData,
    online: Boolean(config.enabled && last && Date.now() - last < 90000),
    active_clients: config.active_clients || []
  };
}

async function start(options = {}) {
  if (options.localBase) localBaseOverride = String(options.localBase);
  started = true;
  try {
    const configs = await configStore.listEnabledConfigs();
    for (const config of configs) {
      if (config.device_id && config._device_secret) {
        startRuntime(config.property_id);
        await autoConfigureCloudFeatures(config.property_id, { force: false });
      }
    }
  } catch (err) {
    console.warn(`Nexuzy PMS Cloud agent did not start: ${err.message}`);
  }
  return { started: true, connections: runtime.size };
}

module.exports = {
  start,
  stop: stopAll,
  connect,
  disconnect,
  reconnect,
  testConnection,
  heartbeatOnce,
  getStatus,
  executeRelayRequest,
  publishNotification,
  notifyCheckout,
  queueOutbox,
  flushOutbox,
  startRuntime,
  stopRuntime,
  autoConfigureCloudFeatures,
  isStarted: () => started
};
