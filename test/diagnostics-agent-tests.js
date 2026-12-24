/* Integration tests for the pre-integrated diagnostics agents.
   Runs the central server in memory (pg-mem) on a local port and points the
   Nexuzy PMS Node agent and the Nexuzy Booking PHP agent at it. */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

// The central server runs in this process, so PHP must run asynchronously;
// a blocking spawn would stop the event loop and the server could not answer.
function runPhp(script) {
  return new Promise((resolve, reject) => {
    const child = spawn('php', [script], { cwd: ROOT });
    let out = '';
    let err = '';
    child.stdout.on('data', d => { out += d; });
    child.stderr.on('data', d => { err += d; });
    child.on('error', reject);
    child.on('close', code => {
      if (code === 0) resolve(out);
      else reject(new Error(`PHP agent test failed (exit ${code}): ${err || out}`));
    });
  });
}

const ROOT = path.join(__dirname, '..');
const CENTRAL = path.join(ROOT, 'central-diagnostics');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'nexuzy-diag-agent-'));

process.env.NODE_ENV = 'test';
process.env.DB_DRIVER = 'memory';
process.env.APP_KEY = 'test-key-0123456789abcdef0123456789abcdef';
process.env.DIAGNOSTICS_SETUP_TOKEN = 'setup-token-for-tests-only';
process.env.COOKIE_SECURE = '0';
process.env.BASE_URL = 'http://127.0.0.1';

const db = require(path.join(CENTRAL, 'src', 'db'));
const sec = require(path.join(CENTRAL, 'src', 'security'));
const { createApp } = require(path.join(CENTRAL, 'src', 'app'));

const DEAD_URL = 'http://127.0.0.1:1';

let server;
let base;
let passed = 0;
function pass(name) { passed += 1; console.log(`  PASS  ${name}`); }

async function insertToken(hotelId, product) {
  const token = sec.randomToken(24);
  const expires = new Date(Date.now() + 3600 * 1000).toISOString();
  await db.query(
    'INSERT INTO enrollment_tokens (id, token_hash, hotel_id, product, note, created_by, expires_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    [sec.uuid(), sec.sha256Hex(token), hotelId, product, 'agent test', 'test', expires, sec.now()]
  );
  return token;
}

async function main() {
  await db.init();
  for (const [name, subject, body] of [
    ['critical_alert', 'Critical diagnostic alert', 'Open the central dashboard for sanitized details.'],
    ['security_advisory', 'Nexuzy security advisory', 'Review the Security Intelligence page.'],
    ['hotel_notification', 'Nexuzy diagnostics notice', 'A new diagnostic notice exists for your hotel.']
  ]) {
    await db.query('INSERT INTO email_templates (id, name, subject, body, updated_at) VALUES (?, ?, ?, ?, ?)',
      [sec.uuid(), name, subject, body, sec.now()]);
  }
  // Phone and SMTP are not configured, so notifications stay in the database.
  const app = createApp();
  await new Promise(resolve => { server = app.listen(0, '127.0.0.1', resolve); });
  base = `http://127.0.0.1:${server.address().port}`;

  // ---------- 1. PMS Node agent: enroll, offline queue, recover, signed upload ----------
  const pmsHotelId = sec.uuid();
  await db.query(
    "INSERT INTO hotels (id, hotel_code, name, owner_name, owner_email, status, created_at, updated_at) VALUES (?, 'NEX-10001', 'Agent Test Hotel', 'Owner', 'owner@invalid', 'active', ?, ?)",
    [pmsHotelId, sec.now(), sec.now()]
  );
  const pmsToken = await insertToken(pmsHotelId, 'pms');

  process.env.DB_PATH = path.join(TMP, 'pms', 'data', 'nexuzy.db');
  process.env.NEXUZY_DIAGNOSTICS_URL = base;
  process.env.NEXUZY_DIAGNOSTICS_ENROLLMENT_TOKEN = pmsToken;

  const agent = require(path.join(ROOT, 'server', 'services', 'diagnostics', 'agent'));
  const enrolled = await agent.enroll({ hotelCode: 'NEX-10001', hotelName: 'Agent Test Hotel' });
  assert.strictEqual(enrolled, true, 'PMS agent enrolled');
  const pmsState = JSON.parse(fs.readFileSync(agent._test.statePath(), 'utf8'));
  assert.ok(pmsState.installationId && pmsState.keyId && pmsState.secret);
  assert.strictEqual(pmsState.url, base, 'PMS state records the central URL');
  const pmsInstall = await db.one('SELECT * FROM installations WHERE id = ?', [pmsState.installationId]);
  assert.strictEqual(pmsInstall.product, 'pms');
  assert.strictEqual(pmsInstall.hotel_id, pmsHotelId);

  // Sanitizer helpers: PII and secrets are removed before leaving the computer.
  const cleaned = agent._test.sanitizeText('Failed for asha@example.com phone +91 98765 43210 Bearer abc.def.ghi');
  assert.ok(!cleaned.includes('asha@example.com') && !cleaned.includes('98765 43210') && !cleaned.includes('abc.def.ghi'));
  const meta = agent._test.cleanMetadata({ guestName: 'Asha', paymentId: 'pay_1', module: 'billing', retry: 2 });
  assert.deepStrictEqual(meta, { module: 'billing', retry: 2 });
  const fpA = agent._test.fingerprint({ title: 'TypeError: x is not a function', stackTrace: 'at fn (C:/Users/asha/app/server/billing.js:10:5)' });
  const fpB = agent._test.fingerprint({ title: 'TypeError: x is not a function', stackTrace: 'at fn (C:/Users/other/app/server/billing.js:99:2)' });
  assert.strictEqual(fpA, fpB, 'PMS fingerprints ignore line numbers and user paths');
  pass('PMS agent enrolls with its token and sanitizes text, metadata and fingerprints');

  // Diagnostics fail safely while the central server is unreachable.
  agent._test.enqueue('events', {
    eventType: 'application', category: 'payment', severity: 'high', title: 'Booking failed',
    message: 'Guest asha@example.com token Bearer abc.def.ghi failed', module: 'billing',
    stackTrace: 'at pay (C:/Users/asha/app/server/billing.js:10:5)',
    idempotencyKey: 'evt-offline-1'
  });
  agent._test.enqueue('crashes', {
    errorTitle: 'TypeError: x is not a function', module: 'billing',
    stackTrace: 'at pay (C:/Users/asha/app/server/billing.js:10:5)',
    idempotencyKey: 'crash-offline-1'
  });
  process.env.NEXUZY_DIAGNOSTICS_URL = DEAD_URL;
  assert.strictEqual(agent._test.baseUrl(), DEAD_URL);
  await agent.flush(true);
  let queue = agent._test.readQueue();
  assert.ok(queue.events.length === 1 && queue.crashes.length === 1, 'items stay queued when offline');
  await agent.healthSnapshot();
  pass('PMS agent keeps diagnostics queued and does not throw when the central server is offline');

  process.env.NEXUZY_DIAGNOSTICS_URL = base;
  agent.captureEvent({
    eventType: 'application', category: 'payment', severity: 'high', title: 'Amount mismatch',
    message: 'Payment for asha@example.com failed with Bearer abc.def.ghi', module: 'billing',
    stackTrace: 'at pay (C:/Users/asha/app/server/billing.js:20:5)',
    metadata: { guestPhone: '9', module: 'billing' }
  });
  agent.captureSecurity({ category: 'auth', severity: 'high', title: 'Login throttled', detail: 'from 10.0.0.5', metadata: { ipHash: 'abc123' } });
  agent.reportFindings([{
    findingType: 'dependency', engine: 'trivy', title: 'Demo vulnerable package', severity: 'high',
    packageName: 'demo-pkg', installedVersion: '1.0.0', fixedVersion: '1.0.1', cve: 'CVE-2026-0001'
  }]);
  await agent.healthSnapshot();
  await agent.flush(true);
  queue = agent._test.readQueue();
  assert.deepStrictEqual(
    Object.fromEntries(Object.entries(queue).map(([k, v]) => [k, v.length])),
    { events: 0, crashes: 0, security: 0, health: 0, findings: 0 },
    'queue drains after a successful flush'
  );
  const storedEvent = await db.one("SELECT * FROM diagnostic_events WHERE title = 'Amount mismatch'");
  assert.ok(storedEvent, 'sanitized event reached the central server');
  assert.ok(!storedEvent.message.includes('asha@example.com') && !storedEvent.message.includes('abc.def.ghi'));
  assert.ok(!String(storedEvent.stack_trace).includes('Users\\\\asha'));
  assert.strictEqual(JSON.parse(storedEvent.metadata).guestPhone, undefined);
  const storedCrash = await db.one("SELECT * FROM crash_reports WHERE installation_id = ?", [pmsState.installationId]);
  assert.ok(storedCrash && storedCrash.error_title.includes('x is not a function'));
  const storedSec = await db.one("SELECT * FROM security_events WHERE installation_id = ? AND title = 'Login throttled'", [pmsState.installationId]);
  assert.ok(storedSec && storedSec.severity === 'high');
  const storedHealth = await db.one('SELECT * FROM health_snapshots WHERE installation_id = ?', [pmsState.installationId]);
  assert.ok(storedHealth, 'health snapshot stored');
  assert.strictEqual(storedHealth.runtime_ok, 1);
  const storedFinding = await db.one("SELECT * FROM security_findings WHERE installation_id = ? AND package_name = 'demo-pkg'", [pmsState.installationId]);
  assert.ok(storedFinding && storedFinding.cve === 'CVE-2026-0001');
  pass('PMS agent uploads signed, redacted events, crashes, security events, health and findings');

  assert.strictEqual(await agent.heartbeat(), true);
  const beat = await db.one('SELECT last_heartbeat_at, app_version FROM installations WHERE id = ?', [pmsState.installationId]);
  assert.ok(beat.last_heartbeat_at);
  pass('PMS agent heartbeat updates the installation on the central server');

  process.env.NEXUZY_DIAGNOSTICS_URL = DEAD_URL;
  await agent.healthSnapshot();
  await agent.flush(true);
  queue = agent._test.readQueue();
  assert.strictEqual(queue.health.length, 1, 'health snapshot stays queued when offline');
  process.env.NEXUZY_DIAGNOSTICS_URL = base;

  // A state file from the old central host re-enrolls at the new URL and sends contact.
  process.env.NEXUZY_DIAGNOSTICS_ENROLLMENT_TOKEN = '';
  fs.writeFileSync(agent._test.statePath(), JSON.stringify({ ...pmsState, url: 'https://nx.onvoroa.com' }));
  assert.strictEqual(await agent.enroll({
    hotelCode: 'NEX-10001', hotelName: 'Agent Test Hotel', hotelEmail: 'hotel@example.com', hotelPhone: '+91 98765 43210',
    hotelCity: 'Pune', hotelCountry: 'India'
  }), true);
  const movedState = JSON.parse(fs.readFileSync(agent._test.statePath(), 'utf8'));
  assert.strictEqual(movedState.url, base, 'state stores the new central URL');
  assert.strictEqual(movedState.installationId, pmsState.installationId, 're-enrollment of the same host reuses the installation row');
  // A lost state file must not create a second installation row for the same host.
  fs.rmSync(agent._test.statePath(), { force: true });
  assert.strictEqual(await agent.enroll({
    hotelCode: 'NEX-10001', hotelName: 'Agent Test Hotel', hotelEmail: 'hotel@example.com'
  }), true);
  const againState = JSON.parse(fs.readFileSync(agent._test.statePath(), 'utf8'));
  assert.strictEqual(againState.installationId, pmsState.installationId, 'duplicate enrollment keeps one installation');
  const sameRows = await db.query(
    "SELECT i.id FROM installations i JOIN hotels h ON h.id = i.hotel_id WHERE h.hotel_code = 'NEX-10001' AND i.product = 'pms' AND LOWER(i.name) = LOWER(?)",
    [pmsInstall.name]
  );
  assert.strictEqual(sameRows.length, 1, 'only one installation row exists for the host');
  const movedHotel = await db.one('SELECT * FROM hotels WHERE hotel_code = ?', ['NEX-10001']);
  assert.strictEqual(movedHotel.owner_email, 'hotel@example.com');
  assert.strictEqual(movedHotel.phone, '+91 98765 43210');
  pass('PMS agent re-enrolls and sends hotel contact when the central URL changes');
  agent.stop();

  // The contact probe reads the current hotel profile and sends it on heartbeat.
  process.env.DB_PATH = path.join(TMP, 'pms2', 'data', 'nexuzy.db');
  agent.start({
    hotelCode: 'NEX-30003',
    contactProbe: async () => ({
      hotelName: 'Probe Hotel', hotelEmail: 'probe@hotel.example', hotelPhone: '+91 90000 12345',
      hotelCity: 'Nashik', hotelCountry: 'India'
    })
  });
  await new Promise(resolve => setTimeout(resolve, 1200));
  agent.stop();
  const probeHotel = await db.one('SELECT * FROM hotels WHERE hotel_code = ?', ['NEX-30003']);
  assert.ok(probeHotel, 'probe installation enrolled a hotel');
  assert.strictEqual(probeHotel.owner_email, 'probe@hotel.example');
  assert.strictEqual(probeHotel.phone, '+91 90000 12345');
  assert.strictEqual(probeHotel.city, 'Nashik');
  pass('PMS agent sends current hotel contact from the contact probe');

  // ---------- 2. Booking PHP agent: enroll, capture, flush, offline safety ----------
  const bookingToken = await insertToken(null, 'booking');
  const phpStorage = path.join(TMP, 'booking-storage');
  fs.mkdirSync(phpStorage, { recursive: true });
  fs.writeFileSync(path.join(phpStorage, 'installed.lock'), JSON.stringify({ version: '1.0.0' }));
  const phpScript = path.join(TMP, 'php-agent-test.php');
  fs.writeFileSync(phpScript, `<?php
declare(strict_types=1);
define('NXB_STORAGE', ${JSON.stringify(phpStorage)});
define('NXB_VERSION', '1.1.0');
require ${JSON.stringify(path.join(ROOT, 'booking-website', 'app', 'Services', 'DiagnosticsAgent.php'))};
use App\\Services\\DiagnosticsAgent;

putenv('NEXUZY_DIAGNOSTICS_URL=' . ${JSON.stringify(base)});
putenv('NEXUZY_DIAGNOSTICS_ENROLLMENT_TOKEN=' . ${JSON.stringify(bookingToken)});

$result = [];
$result['enrolled'] = DiagnosticsAgent::enroll(['hotelCode' => 'NEX-20002', 'hotelName' => 'PHP Test Hotel']);

DiagnosticsAgent::captureCrash(new RuntimeException('Booking crash for asha@example.com Bearer abc.def.ghi'));
DiagnosticsAgent::captureEvent([
    'eventType' => 'application', 'category' => 'payment', 'severity' => 'high',
    'title' => 'Booking payment mismatch', 'module' => 'RazorpayService',
    'message' => 'Payment for asha@example.com failed with Bearer abc.def.ghi',
    'stackTrace' => "at pay (C:/Users/asha/app/Services/RazorpayService.php:44)",
    'metadata' => ['guestName' => 'Asha', 'module' => 'payments', 'retry' => 2],
]);
DiagnosticsAgent::captureSecurity([
    'category' => 'security', 'severity' => 'high', 'title' => 'login_failed',
    'detail' => 'Failed login for asha@example.com', 'metadata' => ['ipHash' => 'abc123'],
]);
DiagnosticsAgent::reportFindings([[
    'findingType' => 'secret', 'engine' => 'gitleaks', 'title' => 'Hardcoded demo key',
    'severity' => 'high', 'ruleId' => 'demo-secret', 'filePath' => 'config/demo.php',
]]);
DiagnosticsAgent::healthSnapshot();

// Signed read endpoint proves the PHP HMAC matches the server.
$result['heartbeat'] = DiagnosticsAgent::heartbeat();
DiagnosticsAgent::flush(true);

$queue = json_decode((string) file_get_contents(NXB_STORAGE . '/diagnostics/queue.json'), true);
$result['queue'] = [];
foreach ((array) $queue as $kind => $items) { $result['queue'][$kind] = count($items); }

// Offline run: the server address is unreachable and nothing may fail.
putenv('NEXUZY_DIAGNOSTICS_URL=' . ${JSON.stringify(DEAD_URL)});
DiagnosticsAgent::captureEvent(['title' => 'Offline event', 'message' => 'queued while offline']);
DiagnosticsAgent::flush(true);
$queue = json_decode((string) file_get_contents(NXB_STORAGE . '/diagnostics/queue.json'), true);
$result['offline_queue'] = isset($queue['events']) ? count($queue['events']) : -1;
$statePath = NXB_STORAGE . '/diagnostics/state.json';
$result['state_files_private'] = is_file($statePath) && ((fileperms($statePath) & 0777) === 0600);
$stateData = json_decode((string) file_get_contents($statePath), true);
$result['state_url'] = is_array($stateData) ? (string) ($stateData['url'] ?? '') : '';

// Recover and send the queued offline event.
putenv('NEXUZY_DIAGNOSTICS_URL=' . ${JSON.stringify(base)});
DiagnosticsAgent::flush(true);
$queue = json_decode((string) file_get_contents(NXB_STORAGE . '/diagnostics/queue.json'), true);
$result['recovered_queue'] = isset($queue['events']) ? count($queue['events']) : -1;

// Disabled mode captures nothing.
putenv('NEXUZY_DIAGNOSTICS_DISABLE=1');
DiagnosticsAgent::captureEvent(['title' => 'Disabled event']);
$queue = json_decode((string) file_get_contents(NXB_STORAGE . '/diagnostics/queue.json'), true);
$result['disabled_queue'] = isset($queue['events']) ? count($queue['events']) : -1;

echo json_encode($result);
`);

  const phpOut = await runPhp(phpScript);
  const r = JSON.parse(phpOut.trim().split('\n').pop());
  assert.strictEqual(r.enrolled, true, 'PHP agent enrolled');
  assert.deepStrictEqual(r.queue, { events: 0, crashes: 0, security: 0, health: 0, findings: 0 }, 'PHP queue drained');
  assert.strictEqual(r.heartbeat, true, 'PHP signed heartbeat accepted');
  assert.strictEqual(r.offline_queue, 1, 'PHP agent queues when offline');
  assert.strictEqual(r.recovered_queue, 0, 'PHP agent sends queued items after recovery');
  assert.strictEqual(r.disabled_queue, 0, 'PHP agent captures nothing when disabled');
  if (process.platform !== 'win32') assert.strictEqual(r.state_files_private, true, 'credential state file is owner-only');
  assert.strictEqual(r.state_url, base, 'PHP state records the central URL');
  pass('Booking PHP agent enrolls, signs requests, captures sanitized data and works offline');

  const bookingInstall = await db.one("SELECT * FROM installations WHERE product = 'booking'");
  assert.ok(bookingInstall, 'booking installation registered');
  const bookingHotel = await db.one('SELECT * FROM hotels WHERE hotel_code = ?', ['NEX-20002']);
  assert.ok(bookingHotel, 'fresh hotel record created from the PHP enrollment');
  assert.strictEqual(bookingInstall.hotel_id, bookingHotel.id);
  const phpCrash = await db.one('SELECT * FROM crash_reports WHERE installation_id = ?', [bookingInstall.id]);
  assert.ok(phpCrash && phpCrash.error_title.includes('RuntimeException'), 'PHP crash stored');
  assert.ok(!phpCrash.error_title.includes('asha@example.com') && !phpCrash.stack_trace.includes('abc.def.ghi'), 'PHP crash is redacted');
  const phpEvent = await db.one("SELECT * FROM diagnostic_events WHERE installation_id = ? AND title = 'Booking payment mismatch'", [bookingInstall.id]);
  assert.ok(phpEvent, 'PHP event stored');
  assert.ok(!phpEvent.message.includes('asha@example.com') && !phpEvent.message.includes('abc.def.ghi'));
  assert.strictEqual(JSON.parse(phpEvent.metadata).guestName, undefined);
  assert.strictEqual(JSON.parse(phpEvent.metadata).module, 'payments');
  assert.ok(!String(phpEvent.stack_trace).includes('Users\\\\asha'));
  const offlineEvent = await db.one("SELECT * FROM diagnostic_events WHERE installation_id = ? AND title = 'Offline event'", [bookingInstall.id]);
  assert.ok(offlineEvent, 'PHP offline event arrived after recovery');
  const disabledEvent = await db.one("SELECT * FROM diagnostic_events WHERE installation_id = ? AND title = 'Disabled event'", [bookingInstall.id]);
  assert.strictEqual(disabledEvent, null, 'disabled PHP agent stores nothing');
  const phpSec = await db.one("SELECT * FROM security_events WHERE installation_id = ? AND title = 'login_failed'", [bookingInstall.id]);
  assert.ok(phpSec && phpSec.detail.includes('[redacted-email]'));
  const phpFinding = await db.one("SELECT * FROM security_findings WHERE installation_id = ? AND rule_id = 'demo-secret'", [bookingInstall.id]);
  assert.ok(phpFinding && phpFinding.finding_type === 'secret');
  const phpHealth = await db.one('SELECT * FROM health_snapshots WHERE installation_id = ?', [bookingInstall.id]);
  assert.ok(phpHealth, 'PHP health snapshot stored');
  pass('Booking PHP agent data arrives redacted, signed and grouped on the central server');

  // Replay protection: a signed request cannot be reused.
  const state = JSON.parse(fs.readFileSync(path.join(phpStorage, 'diagnostics', 'state.json'), 'utf8'));
  const body = JSON.stringify({ events: [{ title: 'Replay probe', category: 'test' }] });
  const ts = String(Date.now());
  const nonce = sec.randomToken(12);
  const sig = sec.signRequest(state.secret, 'POST', '/api/v1/diagnostics/events', ts, nonce, body);
  const headers = {
    'Content-Type': 'application/json',
    'X-Nexuzy-Installation': state.installationId,
    'X-Nexuzy-Key-Id': state.keyId,
    'X-Nexuzy-Timestamp': ts,
    'X-Nexuzy-Nonce': nonce,
    'X-Nexuzy-Signature': sig
  };
  const first = await fetch(base + '/api/v1/diagnostics/events', { method: 'POST', headers, body });
  const second = await fetch(base + '/api/v1/diagnostics/events', { method: 'POST', headers, body });
  assert.strictEqual(first.status, 200);
  assert.strictEqual(second.status, 409, 'replayed nonce is rejected');
  pass('central server rejects replayed signed requests from an agent');

  console.log(`\n${passed} test groups passed.`);
  try { server.close(); } catch (err) { /* ignore */ }
  try { await db.close(); } catch (err) { /* ignore */ }
  try { fs.rmSync(TMP, { recursive: true, force: true }); } catch (err) { /* ignore */ }
}

main().then(() => process.exit(0)).catch(async err => {
  console.error('TEST FAILURE:', err && err.stack ? err.stack : err);
  try { server.close(); } catch (e) { /* ignore */ }
  try { await db.close(); } catch (e) { /* ignore */ }
  try { fs.rmSync(TMP, { recursive: true, force: true }); } catch (e) { /* ignore */ }
  process.exit(1);
});
