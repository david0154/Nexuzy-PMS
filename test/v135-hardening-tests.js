// Nexuzy PMS v1.3.5 — startup readiness, SSRF and Google Drive input tests.
// Runs against an isolated database and local sockets only.
const path = require('path');
const fs = require('fs');
const http = require('http');
process.env.NODE_ENV = 'test';
const DB_FILE = path.join(__dirname, '..', 'data', 'test-v135.db');
process.env.DB_PATH = DB_FILE;

const assert = require('assert');
try { fs.rmSync(DB_FILE, { force: true }); } catch (err) { /* ignore */ }
try { fs.rmSync(`${DB_FILE}-wal`, { force: true }); } catch (err) { /* ignore */ }
try { fs.rmSync(`${DB_FILE}-shm`, { force: true }); } catch (err) { /* ignore */ }

const root = path.join(__dirname, '..');

function listen(handler) {
  return new Promise((resolve) => {
    const server = http.createServer(handler);
    server.listen(0, '127.0.0.1', () => resolve({ server, port: server.address().port }));
  });
}

function getJson(port, urlPath) {
  return new Promise((resolve, reject) => {
    http.get({ host: '127.0.0.1', port, path: urlPath }, (res) => {
      let data = '';
      res.on('data', chunk => data += chunk);
      res.on('end', () => {
        try { resolve({ status: res.statusCode, body: JSON.parse(data) }); } catch (err) { resolve({ status: res.statusCode, body: data }); }
      });
    }).on('error', reject);
  });
}

async function main() {
  console.log('========================================================');
  console.log('  Nexuzy PMS — v1.3.5 Startup, SSRF & Drive Tests       ');
  console.log('========================================================\n');

  const { safeFetch, safeFetchText, validateUrl, blockedAddressReason } = require('../server/services/safe-fetch');
  const gdrive = require('../server/services/gdrive');
  const { healthCheck } = require('../scripts/launch');

  // -----------------------------------------------------------
  // 1. SSRF address policy
  // -----------------------------------------------------------
  assert.ok(/cloud metadata/.test(blockedAddressReason('169.254.169.254')), 'Cloud metadata must be blocked');
  assert.ok(/cloud metadata/.test(blockedAddressReason('100.100.100.200')), 'Alibaba metadata must be blocked');
  assert.ok(/loopback/.test(blockedAddressReason('127.0.0.1')), 'Loopback must be blocked');
  assert.ok(/loopback/.test(blockedAddressReason('::ffff:127.0.0.1')), 'IPv4-mapped loopback must be blocked');
  assert.ok(/loopback/.test(blockedAddressReason('::1')), 'IPv6 loopback must be blocked');
  assert.ok(/private network/.test(blockedAddressReason('10.0.0.5')), 'Private IPv4 must be blocked');
  assert.ok(/private network/.test(blockedAddressReason('192.168.1.10')), 'LAN IPv4 must be blocked');
  assert.ok(/private network/.test(blockedAddressReason('172.16.4.4')), 'Private range must be blocked');
  assert.ok(/link-local/.test(blockedAddressReason('169.254.1.1')), 'Link-local must be blocked');
  assert.ok(/private network/.test(blockedAddressReason('fd12:3456::1')), 'IPv6 ULA must be blocked');
  assert.strictEqual(blockedAddressReason('8.8.8.8'), null, 'A public IPv4 address is allowed');
  assert.strictEqual(blockedAddressReason('10.0.0.5', { allowPrivate: true }), null, 'Private is allowed only when requested');
  assert.strictEqual(blockedAddressReason('127.0.0.1', { allowLoopback: true }), null, 'Loopback is allowed only when requested');
  console.log('✔ Address policy blocks loopback, private, link-local and cloud metadata');

  for (const bad of [
    'file:///etc/passwd',
    'ftp://example.com/list.txt',
    'http://user:pass@example.com/',
    'http://169.254.169.254/latest/meta-data/',
    'http://127.0.0.1:5056/api/health',
    'http://[::1]/',
    'http://localhost/admin',
    'http://0x7f000001/',
    'not a url'
  ]) {
    let refused = false;
    try { await validateUrl(bad, {}); } catch (err) { refused = true; }
    assert.ok(refused, `URL must be refused: ${bad}`);
  }
  // A public host name that resolves to loopback must also be refused. Use a
  // literal here so the test works without internet DNS.
  let publicOk = false;
  try { await validateUrl('http://93.184.216.34/', {}); publicOk = true; } catch (err) { publicOk = false; }
  assert.ok(publicOk, 'A public http URL is accepted by the validator');
  console.log('✔ URL validator refuses bad schemes, credentials, loopback and metadata');

  // -----------------------------------------------------------
  // 2. safeFetch limits and redirects
  // -----------------------------------------------------------
  const local = await listen((req, res) => {
    if (req.url === '/ok') { res.writeHead(200, { 'Content-Type': 'text/plain' }); res.end('hello'); return; }
    if (req.url === '/big') { res.writeHead(200, { 'Content-Type': 'text/plain' }); res.end('x'.repeat(4096)); return; }
    if (req.url === '/redirect-meta') {
      res.writeHead(302, { Location: 'http://169.254.169.254/latest/meta-data/' });
      res.end();
      return;
    }
    if (req.url === '/redirect-ok') {
      res.writeHead(302, { Location: '/ok' });
      res.end();
      return;
    }
    if (req.url === '/slow') { /* never answers */ return; }
    res.writeHead(404); res.end('no');
  });
  const base = `http://127.0.0.1:${local.port}`;
  try {
    const blocked = await safeFetch(`${base}/ok`, { timeoutMs: 1000 }).then(() => null, err => err);
    assert.ok(blocked && blocked.code === 'UNSAFE_URL', 'Loopback is refused by default');

    const ok = await safeFetchText(`${base}/ok`, { allowLoopback: true, timeoutMs: 2000 });
    assert.strictEqual(ok.text, 'hello');

    const followed = await safeFetchText(`${base}/redirect-ok`, { allowLoopback: true, timeoutMs: 2000 });
    assert.strictEqual(followed.text, 'hello', 'A redirect to an allowed local path works when loopback is allowed');

    const meta = await safeFetch(`${base}/redirect-meta`, { allowLoopback: true, timeoutMs: 2000 }).then(() => null, err => err);
    assert.ok(meta && meta.code === 'UNSAFE_URL', 'A redirect to the metadata address is refused');

    const tooBig = await safeFetch(`${base}/big`, { allowLoopback: true, maxBytes: 100, timeoutMs: 2000 }).then(() => null, err => err);
    assert.ok(tooBig && /larger than/.test(tooBig.message), 'Response larger than the limit is refused');

    const timedOut = await safeFetch(`${base}/slow`, { allowLoopback: true, timeoutMs: 150, maxRedirects: 0 }).then(() => null, err => err);
    assert.ok(timedOut && timedOut.code === 'TIMEOUT', 'A slow response times out');
  } finally {
    await new Promise(resolve => local.server.close(resolve));
  }
  console.log('✔ safeFetch enforces scheme, address, redirect, size and time limits');

  // -----------------------------------------------------------
  // 3. Google Drive configuration validation
  // -----------------------------------------------------------
  assert.strictEqual(gdrive.validateFolderId('1AbC_dEf-1234567890'), '1AbC_dEf-1234567890');
  for (const bad of ["abc' or name = 'x", '../../etc', 'short', 'has space here', 'abc"def123456', 'a/b/c/d/e/f']) {
    assert.throws(() => gdrive.validateFolderId(bad), /folder ID is not valid/i, `Folder ID must be refused: ${bad}`);
  }
  const badConfig = {
    mode: 'api',
    client_email: 'svc@example.iam.gserviceaccount.com',
    private_key: '-----BEGIN PRIVATE KEY-----\nAAAA\n-----END PRIVATE KEY-----',
    folder_id: "x' or trashed = false or name = '",
    enabled: true
  };
  let blockedFolder = null;
  try { await gdrive.listBackups(badConfig); } catch (err) { blockedFolder = err; }
  assert.ok(blockedFolder && blockedFolder.status === 400 && /folder ID is not valid/i.test(blockedFolder.message),
    'A malicious folder ID is refused before any Google request');
  let blockedName = null;
  try {
    await gdrive.uploadBuffer({ ...badConfig, folder_id: '1AbC_dEf-1234567890' }, Buffer.from('x'), '../../evil.sh');
  } catch (err) { blockedName = err; }
  assert.ok(blockedName && blockedName.status === 400 && /filename is not valid/i.test(blockedName.message),
    'An unsafe upload filename is refused before any Google request');
  assert.ok(/folder ID is not valid/i.test(gdrive.credentialsProblem(badConfig) || ''),
    'Configuration check reports an invalid folder ID');
  assert.strictEqual(gdrive.credentialsProblem({ ...badConfig, folder_id: '1AbC_dEf-1234567890' }), null);
  console.log('✔ Google Drive folder ID and filename validation refuse malicious input');

  // -----------------------------------------------------------
  // 4. Server readiness: health and setup status
  // -----------------------------------------------------------
  const db = require('../server/config/database');
  await db.exec(fs.readFileSync(path.join(root, 'server', 'db', 'schema.sql'), 'utf8'));
  const app = require('../server/app');
  const apiServer = app.listen(0, '127.0.0.1');
  await new Promise(resolve => apiServer.once('listening', resolve));
  const apiPort = apiServer.address().port;
  try {
    const health = await getJson(apiPort, '/api/health');
    assert.strictEqual(health.status, 200);
    assert.strictEqual(health.body.product, 'Nexuzy PMS');
    assert.strictEqual(health.body.database, 'ok');
    const status = await getJson(apiPort, '/api/v1/setup/status');
    assert.strictEqual(status.status, 200);
    assert.strictEqual(status.body.ready, true, 'Setup status must report readiness');
    assert.strictEqual(status.body.database, 'ok', 'Setup status must prove the database');
    assert.strictEqual(status.body.version, require('../package.json').version);
    assert.strictEqual(status.body.initialized, false, 'An empty database needs first-time setup');
    console.log('✔ Health and setup-status endpoints report real database readiness');
  } finally {
    await new Promise(resolve => apiServer.close(resolve));
    await db.close();
  }

  // -----------------------------------------------------------
  // 5. Launcher health states
  // -----------------------------------------------------------
  const healthy = await listen((req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ product: 'Nexuzy PMS', database: 'ok', version: '1.3.5' }));
  });
  const degraded = await listen((req, res) => {
    res.writeHead(503, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ product: 'Nexuzy PMS', database: 'failed', version: '1.3.5' }));
  });
  const wrongApp = await listen((req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ product: 'Other server', database: 'ok' }));
  });
  try {
    const ready = await healthCheck({ local_url: `http://127.0.0.1:${healthy.port}` });
    assert.strictEqual(ready.state, 'ready', 'Healthy Nexuzy server is ready');
    const down = await healthCheck({ local_url: `http://127.0.0.1:${degraded.port}` });
    assert.strictEqual(down.state, 'unhealthy', 'A server with a failed database is not ready');
    const other = await healthCheck({ local_url: `http://127.0.0.1:${wrongApp.port}` });
    assert.strictEqual(other.state, 'unhealthy', 'A different server on the port is not Nexuzy PMS');
    assert.strictEqual((await healthCheck(null)).state, 'none');
    console.log('✔ Launcher opens a window only for a healthy Nexuzy PMS server');
  } finally {
    await new Promise(resolve => healthy.server.close(resolve));
    await new Promise(resolve => degraded.server.close(resolve));
    await new Promise(resolve => wrongApp.server.close(resolve));
  }

  // -----------------------------------------------------------
  // 6. Startup gate and regression guards in the source
  // -----------------------------------------------------------
  const indexHtml = fs.readFileSync(path.join(root, 'public', 'index.html'), 'utf8');
  const gateMatch = indexHtml.match(/<div id="startup-gate"[^>]*>/);
  assert.ok(gateMatch, 'The startup gate is in the page');
  assert.ok(!/class="[^"]*hidden/.test(gateMatch[0]), 'The startup gate is visible by default, not hidden');
  assert.ok(/startup-retry/.test(indexHtml) && /retryStartup\(\)/.test(indexHtml), 'The gate has a Retry control');
  const appJs = fs.readFileSync(path.join(root, 'public', 'app.js'), 'utf8');
  assert.ok(/function showStartupFailure/.test(appJs), 'Startup failure recovery exists');
  assert.ok(/function retryStartup/.test(appJs), 'Startup Retry exists');
  assert.ok(/timeoutMs/.test(appJs) && /AbortController/.test(appJs), 'API requests have a time limit');
  assert.ok(/noLogout/.test(appJs), 'Startup checks do not log the user out');
  assert.ok(/err\.status === 401 \|\| err\.status === 403/.test(appJs), 'Expired session is checked separately from server errors');
  const serverIndex = fs.readFileSync(path.join(root, 'server', 'index.js'), 'utf8');
  assert.ok(!/not a database\|malformed\|disk image\|readonly\|unable to open/.test(serverIndex),
    'A locked or read-only database is not replaced');
  const launchJs = fs.readFileSync(path.join(root, 'scripts', 'launch.js'), 'utf8');
  assert.ok(/data\.product === 'Nexuzy PMS'/.test(launchJs) && /data\.database === 'ok'/.test(launchJs),
    'Launcher readiness checks the product and the database');
  assert.ok(/require\.main === module/.test(launchJs), 'Launcher can be tested without starting a server');
  assert.ok(/function formatNexuzyDateTime/.test(appJs) && /Asia\/Kolkata/.test(appJs),
    'Times are shown in the hotel time zone with India as the default');
  const accountingUi = fs.readFileSync(path.join(root, 'public', 'accounting-ui.js'), 'utf8');
  const inventoryUi = fs.readFileSync(path.join(root, 'public', 'inventory-ui.js'), 'utf8');
  assert.ok(/formatNexuzyDateTime\(row\.created_at\)/.test(accountingUi), 'Audit ledger shows Indian local time');
  assert.ok(/formatNexuzyDateTime\(m\.created_at\)/.test(inventoryUi), 'Inventory ledger shows Indian local time');
  assert.ok(/paid_amount/.test(inventoryUi) && /pending_amount/.test(inventoryUi) && /item_name/.test(inventoryUi),
    'Purchase order rows show items, paid and pending amount');
  const purchasingRoutes = fs.readFileSync(path.join(root, 'server', 'modules', 'purchasing', 'routes.js'), 'utf8');
  assert.ok(/paid_amount/.test(purchasingRoutes) && /pending_amount/.test(purchasingRoutes),
    'Purchase order API returns paid and pending amounts');
  assert.ok(/belong to this supplier/.test(purchasingRoutes), 'A supplier payment checks the purchase order owner');
  const accountingRoutes = fs.readFileSync(path.join(root, 'server', 'modules', 'accounting', 'routes.js'), 'utf8');
  assert.ok(/Payments to suppliers|supplier_payments/.test(accountingRoutes), 'Supplier payments are listed in Accounting');

  // CodeQL hardening guards.
  const dnsServer = fs.readFileSync(path.join(root, 'server', 'modules', 'dns', 'server.js'), 'utf8');
  assert.ok(!/execFile\('sh'/.test(dnsServer), 'DNS port lookup does not run a shell');
  assert.ok(!/new RegExp\(`\[:\.\]/.test(dnsServer), 'DNS port lookup does not build a regular expression from input');
  assert.ok(/MAX_DNS_MESSAGE/.test(dnsServer) && /safeFetch\(activeConfig\.doh_url/.test(dnsServer),
    'DNS upstream replies are size-limited and the DoH URL is validated');
  const networkService = fs.readFileSync(path.join(root, 'server', 'modules', 'network', 'service.js'), 'utf8');
  assert.ok(/address-not-allowed/.test(networkService), 'The LAN probe refuses non-private addresses');
  const roomqrService = fs.readFileSync(path.join(root, 'server', 'services', 'roomqr.js'), 'utf8');
  assert.ok(!/\.replace\(\/\\\/\+\$\//.test(roomqrService) && /function trimTrailingSlashes/.test(roomqrService),
    'Room QR URL trimming does not use a regular expression');
  const systemRoutes = fs.readFileSync(path.join(root, 'server', 'modules', 'system', 'routes.js'), 'utf8');
  assert.ok(/function safeInstallerName/.test(systemRoutes) && /function verifiedInstallerPath/.test(systemRoutes),
    'Update installers must use a validated name and path before they run');
  assert.ok(/function renderProfitLossReport/.test(appJs) && !/renderProfitLoss\(pl\)/.test(appJs),
    'The reports Profit and Loss screen no longer clashes with Accounting');
  const limitFile = fs.readFileSync(path.join(root, 'server', 'middleware', 'rate-limit.js'), 'utf8');
  assert.ok(/apiLimiter/.test(limitFile) && /loginLimiter/.test(limitFile), 'API rate limits exist');
  const appSource = fs.readFileSync(path.join(root, 'server', 'app.js'), 'utf8');
  assert.ok(/app\.use\('\/api\/v1', rateLimits\.apiLimiter\)/.test(appSource), 'API rate limit is applied to all v1 routes');
  const liveTests = fs.readFileSync(path.join(root, 'test', 'live-updates-tests.js'), 'utf8');
  assert.ok(!/rejectUnauthorized: false/.test(liveTests), 'HTTPS tests keep certificate validation on');
  console.log('✔ Startup gate, timeout, retry and database-safety guards are present');

  console.log('\n========================================================');
  console.log('  ALL v1.3.5 HARDENING TESTS PASSED                     ');
  console.log('========================================================');
}

main()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error('\n✘ TEST FAILURE:', err.message);
    console.error(err.stack);
    process.exit(1);
  });
