// Nexuzy PMS v1.4.6 — Nexuzy PMS Cloud native integration tests.
//
// Starts a small cloud simulator that speaks the documented signed protocol,
// then proves: cloud off by default, local operation unchanged, enrolment,
// remote staff relay with native permissions, internet Room QR guest relay
// (including with local LAN sharing off), checkout invalidation, live
// notifications, outage queue, reconnect, and custom cloud guest address.

const fs = require('fs');
const path = require('path');
const http = require('http');
const assert = require('assert');
process.env.NODE_ENV = 'test';
process.env.DB_PATH = process.env.DB_PATH || path.join(__dirname, '..', 'data', 'test-cloud.db');
process.env.NEXUZY_ALLOW_LOOPBACK_GUEST_URL = '1';

const app = require('../server/app');
const db = require('../server/config/database');
const runSeed = require('../server/db/seed');
const cloudConfig = require('../server/services/cloud/config');
const cloudAgent = require('../server/services/cloud/agent');
const roomqr = require('../server/services/roomqr');

let server;
let baseUrl;
let adminToken = '';
let mockServer;
let mockUrl;

const CONNECTION_ID = 'nxh_testhotel';
const ENROLL_SECRET = 'nxes_test_secret_once';
const DEVICE_ID = 'nxd_testdevice';
const DEVICE_SECRET = 'nxds_testsecret';
const GUEST_BASE = 'https://guest.nexuzy.in/g/nxh_testhotel';

const mock = {
  heal: false,
  enrolls: 0,
  heartbeats: 0,
  events: [],
  invalidations: [],
  queue: [],
  responses: new Map(),
  failAll: false
};

function request(method, urlPath, body = null, token = adminToken, extraHeaders = {}) {
  return new Promise((resolve, reject) => {
    const url = new URL(urlPath, baseUrl);
    const headers = { 'Content-Type': 'application/json', ...extraHeaders };
    if (token) headers.Authorization = `Bearer ${token}`;
    const req = http.request(url, { method, headers }, (res) => {
      let data = '';
      res.on('data', chunk => { data += chunk; });
      res.on('end', () => {
        try { resolve({ status: res.statusCode, body: JSON.parse(data) }); }
        catch (err) { resolve({ status: res.statusCode, body: data }); }
      });
    });
    req.on('error', reject);
    if (body) req.write(JSON.stringify(body));
    req.end();
  });
}

function startMockCloud() {
  return new Promise((resolve) => {
    mockServer = http.createServer((req, res) => {
      let raw = '';
      req.on('data', chunk => { raw += chunk; });
      req.on('end', () => {
        const send = (status, payload) => {
          res.writeHead(status, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify(payload));
        };
        if (mock.failAll) return send(503, { success: false, error: 'Simulated cloud outage' });
        const url = new URL(req.url, 'http://localhost');
        let body = {};
        try { body = raw ? JSON.parse(raw) : {}; } catch (err) { body = {}; }
        if (url.pathname === '/api/health') return send(200, { status: 'healthy', product: 'Nexuzy PMS Cloud' });
        if (url.pathname === '/api/pms/enroll') {
          if (body.connection_id !== CONNECTION_ID || body.enrollment_secret !== ENROLL_SECRET) {
            return send(401, { success: false, error: 'Enrollment credentials are not valid.' });
          }
          mock.enrolls += 1;
          return send(200, {
            success: true,
            connection_id: CONNECTION_ID,
            device_id: DEVICE_ID,
            device_secret: DEVICE_SECRET,
            hotel_name: 'Grand Nexuzy',
            guest_base_url: GUEST_BASE,
            cloud_api_base: mockUrl,
            heartbeat_seconds: 30,
            poll_seconds: 2
          });
        }
        if (!req.headers['x-nxp-device-id'] || !req.headers['x-nxp-signature']) {
          return send(401, { success: false, error: 'Device signature headers are missing.', code: 'DEVICE_AUTH_REQUIRED' });
        }
        if (req.headers['x-nxp-device-id'] !== DEVICE_ID) {
          return send(401, { success: false, error: 'Device is not registered.', code: 'DEVICE_UNKNOWN' });
        }
        if (url.pathname === '/api/pms/heartbeat') {
          mock.heartbeats += 1;
          return send(200, {
            success: true,
            connection_status: 'active',
            guest_base_url: GUEST_BASE,
            active_clients: [{ id: 'stf_1', username: 'reception', display_name: 'Reception Staff', role: 'front_desk' }],
            health: { status: 'active', online: true, devices_active: 1 }
          });
        }
        if (url.pathname === '/api/pms/poll') {
          const pending = mock.queue.filter(item => !mock.responses.has(item.id));
          return send(200, {
            success: true,
            requests: pending,
            directives: { guest_base_url: GUEST_BASE, active_clients: [{ id: 'stf_1', username: 'reception', display_name: 'Reception Staff', role: 'front_desk' }] }
          });
        }
        if (url.pathname === '/api/pms/respond') {
          mock.responses.set(body.request_id, body);
          return send(200, { success: true });
        }
        if (url.pathname === '/api/pms/events') {
          for (const event of body.events || []) mock.events.push(event);
          return send(200, { success: true, accepted: (body.events || []).length });
        }
        if (url.pathname === '/api/pms/invalidate') {
          for (const stayId of body.stay_ids || []) mock.invalidations.push({ stayId, reason: body.reason });
          return send(200, { success: true, invalidated: (body.stay_ids || []).length });
        }
        return send(404, { success: false, error: 'Not found' });
      });
    });
    mockServer.listen(0, '127.0.0.1', () => {
      mockUrl = `http://127.0.0.1:${mockServer.address().port}`;
      resolve();
    });
  });
}

function queueRelay(method, relayPath, headers, body) {
  const id = `rel_${Math.random().toString(16).slice(2)}`;
  mock.queue.push({ id, connectionId: CONNECTION_ID, kind: relayPath.includes('guest-room') ? 'guest' : 'staff', method, path: relayPath, headers: headers || {}, body: body === undefined ? null : body });
  return id;
}

async function waitFor(check, timeoutMs = 8000, label = 'condition') {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = await check();
    if (value) return value;
    await new Promise(resolve => setTimeout(resolve, 80));
  }
  throw new Error(`Timed out waiting for ${label}`);
}

function pass(label) {
  console.log(`✔ ${label}`);
}

async function main() {
  console.log('========================================================');
  console.log('  Nexuzy PMS Cloud — Native Integration Tests');
  console.log('========================================================\n');

  // Static wiring checks.
  const indexHtml = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
  const cloudUi = fs.readFileSync(path.join(__dirname, '..', 'public', 'cloud-ui.js'), 'utf8');
  assert.ok(indexHtml.includes('cloud-ui.js'), 'cloud settings UI script is loaded');
  assert.ok(indexHtml.includes('cloud-settings-card') && indexHtml.includes('guest-branding-card'), 'cloud and guest branding cards exist');
  assert.ok(cloudUi.includes("api('/cloud'"), 'cloud UI talks to the cloud settings API');
  const cloudProjectDir = path.join(__dirname, '..', 'cloud');
  if (fs.existsSync(cloudProjectDir)) {
    const vercel = JSON.parse(fs.readFileSync(path.join(cloudProjectDir, 'vercel.json'), 'utf8'));
    assert.equal(vercel.framework, 'nextjs', 'cloud has its own Vercel configuration');
    const cloudPkg = JSON.parse(fs.readFileSync(path.join(cloudProjectDir, 'package.json'), 'utf8'));
    assert.equal(cloudPkg.name, 'nexuzy-pms-cloud', 'cloud is a separate project');
    assert.ok(fs.existsSync(path.join(cloudProjectDir, 'app', 'api', 'pms', 'enroll', 'route.ts')), 'cloud enrolment API exists');
    pass('cloud project, Vercel configuration and native cloud settings UI are wired');
  } else {
    pass('native cloud settings UI is wired; cloud project file checks skipped (separate cloud repository not present)');
  }
  const rejectedRelay = await cloudAgent.executeRelayRequest({ id: 'ssrf-check', path: '//evil.example/api/v1/rooms', method: 'GET' });
  assert.strictEqual(rejectedRelay.status, 400, 'relay refuses paths that do not stay on the local PMS API');

  await runSeed({ force: true });
  server = app.listen(0);
  await new Promise(resolve => server.once('listening', resolve));
  baseUrl = `http://localhost:${server.address().port}`;
  await cloudAgent.start({ localBase: baseUrl });
  const login = await request('POST', '/api/v1/auth/login', { username: 'admin', password: 'admin123' }, '');
  assert.strictEqual(login.status, 200);
  adminToken = login.body.token;
  await startMockCloud();

  try {
    const propId = 'prop-nexuzy-01';
    // ---- Default: disabled, local operations work normally ----------------
    const initial = await request('GET', '/api/v1/cloud');
    assert.strictEqual(initial.status, 200, JSON.stringify(initial.body));
    assert.strictEqual(initial.body.config.enabled, false, 'cloud is disabled by default');
    assert.strictEqual(initial.body.config.remote_staff_enabled, false);
    assert.strictEqual(initial.body.config.internet_room_qr_enabled, false);
    const gen = await request('POST', '/api/v1/room-qr/generate', { room_ids: ['room-101'] });
    assert.strictEqual(gen.status, 200, JSON.stringify(gen.body));
    const qrRow = await db.get('SELECT qr_token FROM room_qr_codes WHERE property_id = ? AND room_id = ?', [propId, 'room-101']);
    const qrToken = qrRow.qr_token;
    const localResolve = await request('POST', '/api/v1/guest-room/resolve', { qr_token: qrToken }, '');
    assert.strictEqual(localResolve.status, 200, JSON.stringify(localResolve.body));
    assert.ok(localResolve.body.stay.stay_id, 'resolve returns the internal stay binding for the cloud');
    assert.ok(localResolve.body.branding && localResolve.body.branding.hotel.name, 'resolve returns guest branding');
    assert.strictEqual(mock.enrolls, 0, 'no cloud call happens while cloud is off');
    pass('cloud is off by default and local Room QR works without internet');

    // ---- Guest Portal branding settings ----------------------------------
    const brandingSave = await request('PATCH', '/api/v1/settings/property', {
      guest_brand_tagline: 'Sea breeze comfort',
      guest_brand_primary_color: '#0f766e',
      guest_brand_accent_color: '#c6a15b',
      guest_brand_banner_url: 'https://cdn.example.com/hotel-banner.jpg'
    });
    assert.strictEqual(brandingSave.status, 200, JSON.stringify(brandingSave.body));
    assert.strictEqual(brandingSave.body.property.guest_brand_tagline, 'Sea breeze comfort');
    const badColor = await request('PATCH', '/api/v1/settings/property', { guest_brand_primary_color: 'red' });
    assert.strictEqual(badColor.status, 400, 'invalid hex colour is refused');
    const brandedResolve = await request('POST', '/api/v1/guest-room/resolve', { qr_token: qrToken }, '');
    assert.strictEqual(brandedResolve.body.branding.hotel.tagline, 'Sea breeze comfort');
    assert.strictEqual(brandedResolve.body.branding.hotel.primary_color, '#0f766e');
    pass('guest portal branding saves and reaches the guest resolve payload');

    // ---- Save connection settings, secret stays hidden -------------------
    const save = await request('PATCH', '/api/v1/cloud', {
      cloud_url: mockUrl,
      connection_id: CONNECTION_ID,
      enrollment_secret: ENROLL_SECRET,
      enabled: true,
      remote_staff_enabled: true,
      internet_room_qr_enabled: true
    });
    assert.strictEqual(save.status, 200, JSON.stringify(save.body));
    assert.strictEqual(save.body.config.has_enrollment_secret, true);
    assert.strictEqual(save.body.config.enrollment_secret, undefined, 'raw secret is never returned');
    const stored = await db.get('SELECT enrollment_secret_enc FROM cloud_connection WHERE property_id = ?', [propId]);
    assert.ok(String(stored.enrollment_secret_enc).startsWith('enc:v1:'), 'enrollment secret is sealed at rest');
    pass('cloud settings save, keep secrets hidden and encrypt them at rest');

    // ---- Connect / enroll -------------------------------------------------
    const connect = await request('POST', '/api/v1/cloud/connect', {});
    assert.strictEqual(connect.status, 200, JSON.stringify(connect.body));
    assert.strictEqual(mock.enrolls, 1, 'one-time enrollment secret enrolled one device');
    assert.strictEqual(connect.body.status.status, 'connected');
    assert.ok(connect.body.status.has_device_credentials, 'device credentials are saved');
    assert.ok(mock.heartbeats >= 1, 'heartbeat ran after enrolment');
    const cloudBase = await cloudConfig.getCloudGuestBase(propId);
    assert.strictEqual(cloudBase, GUEST_BASE, 'verified cloud guest address is saved from heartbeat');
    const portalInfo = await roomqr.guestPortalInfo({ id: propId, lan_guest_url: 'http://127.0.0.1:3030' }, {});
    assert.strictEqual(portalInfo.base_url, GUEST_BASE, 'Room QR uses the internet cloud address when enabled');
    assert.strictEqual(portalInfo.cloud, true);
    pass('connect enrolls one device, heartbeats, and Room QR uses the cloud guest address');

    // ---- Remote staff relay with native permissions ----------------------
    const staffReqId = queueRelay('GET', '/api/v1/rooms', { authorization: `Bearer ${adminToken}`, accept: 'application/json' }, null);
    const staffResp = await waitFor(() => mock.responses.get(staffReqId), 9000, 'staff relay response');
    assert.strictEqual(staffResp.status, 200, JSON.stringify(staffResp.body));
    assert.strictEqual(staffResp.body.success, true);
    assert.ok(Array.isArray(staffResp.body.rooms), 'native rooms API answered through the relay');
    // Native permissions still apply: an invalid token is refused locally.
    const deniedReqId = queueRelay('GET', '/api/v1/stays/in-house', { authorization: 'Bearer invalid-token' }, null);
    const deniedResp = await waitFor(() => mock.responses.get(deniedReqId), 9000, 'denied staff relay response');
    assert.ok([401, 403].includes(deniedResp.status), 'native auth still rejects an invalid token through the relay');
    assert.notStrictEqual(deniedResp.body.success, true, 'invalid-token relay returns no protected data');
    // Native defence in depth: cloud cannot reach blocked settings/system APIs.
    const blockedReqId = queueRelay('GET', '/api/v1/settings', { authorization: `Bearer ${adminToken}` }, null);
    const blockedResp = await waitFor(() => mock.responses.get(blockedReqId), 9000, 'blocked relay response');
    assert.strictEqual(blockedResp.status, 403, 'settings API is blocked in the native relay');
    pass('remote staff relay preserves native authorization and blocks admin-only areas');

    // ---- Internet Room QR relay works even with local LAN sharing off -----
    const lanOff = await request('PATCH', '/api/v1/network/config', { enabled: false });
    assert.strictEqual(lanOff.status, 200, JSON.stringify(lanOff.body));
    const localBlocked = await request('POST', '/api/v1/guest-room/resolve', { qr_token: qrToken }, '');
    assert.strictEqual(localBlocked.status, 403, 'LAN off still blocks local guest access');
    const resolveReqId = queueRelay('POST', '/api/v1/guest-room/resolve', { 'content-type': 'application/json' }, { qr_token: qrToken });
    const resolveResp = await waitFor(() => mock.responses.get(resolveReqId), 9000, 'guest resolve relay');
    assert.strictEqual(resolveResp.status, 200, JSON.stringify(resolveResp.body));
    assert.ok(resolveResp.body.session_token, 'internet Room QR resolve created a stay-bound session');
    assert.strictEqual(resolveResp.body.branding.hotel.tagline, 'Sea breeze comfort');
    const guestToken = resolveResp.body.session_token;
    const menuReqId = queueRelay('GET', '/api/v1/guest-room/menu', { 'x-guest-session': guestToken }, null);
    const menuResp = await waitFor(() => mock.responses.get(menuReqId), 9000, 'guest menu relay');
    assert.strictEqual(menuResp.status, 200, JSON.stringify(menuResp.body));
    assert.ok(Array.isArray(menuResp.body.items), 'guest menu answered through the trusted relay');
    // Cloud guest path is still subject to the internet Room QR switch.
    await request('PATCH', '/api/v1/cloud', { internet_room_qr_enabled: false });
    const offReqId = queueRelay('POST', '/api/v1/guest-room/resolve', { 'content-type': 'application/json' }, { qr_token: qrToken });
    const offResp = await waitFor(() => mock.responses.get(offReqId), 9000, 'internet QR off relay');
    assert.strictEqual(offResp.status, 403, `turning Internet Room QR off blocks the cloud resolve path: ${JSON.stringify(offResp.body)}`);
    await request('PATCH', '/api/v1/cloud', { internet_room_qr_enabled: true });
    await request('PATCH', '/api/v1/network/config', { enabled: true });
    pass('internet Room QR works through the cloud relay while local LAN is off, and follows its own switch');

    // ---- Live notifications and checkout invalidation ---------------------
    const notifications = require('../server/services/notifications');
    await notifications.create(propId, {
      type: 'guest.request',
      title: 'Room 101 · Housekeeping',
      message: 'Fresh towels requested',
      severity: 'info',
      entityType: 'guest_request',
      entityId: 'gr-1'
    });
    await waitFor(() => mock.events.some(event => event.type === 'notification'), 5000, 'notification event');
    const live = mock.events.find(event => event.type === 'notification');
    assert.strictEqual(live.title, 'Room 101 · Housekeeping');
    assert.strictEqual(live.sound, true, 'live alert asks for sound on remote staff browsers');
    await cloudAgent.notifyCheckout(propId, ['stay-test-1'], 'checked_out');
    await waitFor(() => mock.invalidations.some(item => item.stayId === 'stay-test-1'), 5000, 'checkout invalidation');
    pass('live notifications and checkout invalidation reach Nexuzy PMS Cloud');

    // ---- Outage queue and reconnect --------------------------------------
    mock.failAll = true;
    await cloudAgent.notifyCheckout(propId, ['stay-offline-2'], 'checked_out');
    const queued = await db.get("SELECT * FROM cloud_outbox WHERE property_id = ? AND kind = 'invalidate'", [propId]);
    assert.ok(queued, 'checkout invalidation waits in the local retry queue while offline');
    await waitFor(async () => (await request('GET', '/api/v1/cloud')).body.status.status === 'offline', 8000, 'offline status');
    mock.failAll = false;
    const cfgNow = await cloudConfig.getConfig(propId);
    await cloudAgent.flushOutbox(propId, cfgNow);
    assert.ok(mock.invalidations.some(item => item.stayId === 'stay-offline-2'), 'queued invalidation sends after reconnect');
    const left = await db.get("SELECT COUNT(*) AS n FROM cloud_outbox WHERE property_id = ?", [propId]);
    assert.strictEqual(Number(left.n), 0, 'retry queue is empty after reconnect');
    const recovered = await waitFor(async () => (await request('GET', '/api/v1/cloud')).body.status.status === 'connected', 8000, 'connected status after reconnect');
    assert.ok(recovered);
    pass('offline changes queue locally and send after reconnection');

    // ---- Disconnect keeps local operation and local QR -------------------
    const disconnect = await request('POST', '/api/v1/cloud/disconnect', {});
    assert.strictEqual(disconnect.status, 200, JSON.stringify(disconnect.body));
    assert.strictEqual(disconnect.body.status.enabled, false);
    assert.strictEqual(disconnect.body.status.status, 'disconnected');
    assert.strictEqual(await cloudConfig.getCloudGuestBase(propId), null, 'internet QR stops using the cloud address after disconnect');
    const localAgain = await request('POST', '/api/v1/guest-room/resolve', { qr_token: qrToken }, '');
    assert.strictEqual(localAgain.status, 200, 'local guest portal still works after disconnect');
    const clients = await request('GET', '/api/v1/cloud/clients');
    assert.strictEqual(clients.status, 200);
    assert.ok(Array.isArray(clients.body.clients));
    pass('disconnect stops cloud access and local PMS and Room QR stay usable');

    console.log('\nAll Nexuzy PMS Cloud native integration tests passed.');
  } finally {
    cloudAgent.stop();
    if (mockServer) await new Promise(resolve => mockServer.close(resolve));
    await new Promise(resolve => server.close(resolve));
    await db.close();
  }
}

main().catch((err) => {
  console.error('\n✖ Test failed:', err.message);
  console.error(err.stack);
  process.exit(1);
});
