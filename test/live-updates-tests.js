// Nexuzy PMS — live updates, audit export, background jobs, pre-update rollback
// and LAN HTTPS. Runs against an isolated database and its own port.

const path = require('path');
const os = require('os');
const fs = require('fs');
const http = require('http');
const https = require('https');
const assert = require('assert');

const TEST_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'nexuzy-live-'));
process.env.NODE_ENV = 'test';
process.env.DB_PATH = path.join(TEST_DIR, 'live.db');

const app = require('../server/app');
const db = require('../server/config/database');
const runSeed = require('../server/db/seed');
const network = require('../server/modules/network/service');
const jobs = require('../server/services/jobs');
const tlsService = require('../server/services/tls');

const PORT = 3611;
let baseUrl = `http://127.0.0.1:${PORT}/api/v1`;
let token = '';

function request(method, urlPath, body = null, bearer = token) {
  return new Promise((resolve, reject) => {
    const url = new URL(`${baseUrl}${urlPath}`);
    const headers = { 'Content-Type': 'application/json', 'X-Client-Id': 'test-client' };
    if (bearer) headers.Authorization = `Bearer ${bearer}`;
    const req = http.request(url, { method, headers }, (res) => {
      let data = '';
      res.on('data', chunk => { data += chunk; });
      res.on('end', () => {
        let parsed = data;
        try { parsed = JSON.parse(data); } catch (err) { /* csv and text responses */ }
        resolve({ status: res.statusCode, body: parsed, headers: res.headers });
      });
    });
    req.on('error', reject);
    if (body) req.write(JSON.stringify(body));
    req.end();
  });
}

function requestHttps(pathname) {
  // Trust this installation's own generated certificate as the CA, so normal
  // certificate and hostname checks stay ON during the test.
  const info = tlsService.certificateInfo();
  const ca = info.exists ? fs.readFileSync(info.cert_file, 'utf8') : undefined;
  return new Promise((resolve, reject) => {
    const req = https.get({ host: '127.0.0.1', port: PORT, path: pathname, ca, rejectUnauthorized: true }, (res) => {
      let data = '';
      res.on('data', chunk => { data += chunk; });
      res.on('end', () => resolve({ status: res.statusCode, body: data, peer: req.socket.getPeerCertificate() }));
    });
    req.on('error', reject);
  });
}

async function login() {
  const res = await request('POST', '/auth/login', { username: 'admin', password: 'admin123' }, null);
  assert.strictEqual(res.status, 200, JSON.stringify(res.body));
  return res.body.token;
}

async function main() {
  console.log('\n========================================================');
  console.log('  Nexuzy PMS — Live Updates, Jobs, Export & HTTPS Tests');
  console.log('========================================================\n');

  await db.exec(fs.readFileSync(path.join(__dirname, '..', 'server', 'db', 'schema.sql'), 'utf8'));
  await require('../server/config/migrations').applyMigrations();
  await runSeed({ force: true });

  await network.saveConfig({ enabled: true, staff_port: PORT, port: PORT });
  await network.start(app, PORT);
  token = await login();

  try {
    // ------------------------------------------------------------------
    // 1. Live updates: a change made by one client reaches the others.
    // ------------------------------------------------------------------
    const ticketRes = await request('POST', '/system/events/ticket', { client_id: 'browser-a' });
    assert.strictEqual(ticketRes.status, 200, JSON.stringify(ticketRes.body));
    const ticket = ticketRes.body.ticket;
    assert.ok(ticket, 'A ticket is issued');

    const received = [];
    const streamReady = new Promise((resolve, reject) => {
      const req = http.get(`${baseUrl}/system/events?ticket=${encodeURIComponent(ticket)}`, (res) => {
        assert.strictEqual(res.statusCode, 200);
        assert.ok(/text\/event-stream/.test(res.headers['content-type']), 'The stream is an event stream');
        let buffer = '';
        res.on('data', (chunk) => {
          buffer += chunk.toString('utf8');
          const blocks = buffer.split('\n\n');
          buffer = blocks.pop();
          for (const block of blocks) {
            const eventLine = block.split('\n').find(line => line.startsWith('event: '));
            const dataLine = block.split('\n').find(line => line.startsWith('data: '));
            if (!eventLine || !dataLine) continue;
            const eventName = eventLine.slice(7).trim();
            let payload = null;
            try { payload = JSON.parse(dataLine.slice(6)); } catch (err) { payload = null; }
            received.push({ event: eventName, payload });
            if (eventName === 'ready') resolve();
          }
        });
        res.on('error', reject);
      });
      req.on('error', reject);
    });
    await streamReady;

    const expense = await request('POST', '/expenses', {
      category: 'utilities',
      description: 'Live update test',
      amount: 10,
      expense_date: new Date().toISOString().slice(0, 10)
    });
    assert.strictEqual(expense.status, 201, JSON.stringify(expense.body));

    const deadline = Date.now() + 4000;
    while (Date.now() < deadline && !received.some(item => item.event === 'change')) {
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    const change = received.find(item => item.event === 'change');
    assert.ok(change, 'A change event reaches the open stream');
    assert.strictEqual(change.payload.entity, 'expenses', 'The event names the changed area');
    assert.strictEqual(change.payload.origin, 'test-client', 'The causing browser is identified so it can skip its own event');
    console.log('✔ A write from another device is pushed to open screens');

    const badTicket = await request('GET', '/system/events?ticket=not-a-ticket', null, null);
    assert.strictEqual(badTicket.status, 401, 'An invalid ticket cannot open the stream');
    console.log('✔ The stream refuses a missing or invalid ticket');

    // ------------------------------------------------------------------
    // 2. Audit log export
    // ------------------------------------------------------------------
    const csv = await request('GET', '/system/audit/export?format=csv');
    assert.strictEqual(csv.status, 200, JSON.stringify(csv.body));
    assert.ok(/text\/csv/.test(csv.headers['content-type']), 'CSV content type');
    assert.ok(String(csv.headers['content-disposition']).includes('audit-log-'), 'Download is named');
    assert.ok(/created_at,action,entity_type/.test(String(csv.body)), 'CSV header present');

    const json = await request('GET', '/system/audit/export?format=json');
    assert.strictEqual(json.status, 200);
    assert.ok(Array.isArray(json.body.rows), 'JSON export lists rows');

    const badFormat = await request('GET', '/system/audit/export?format=xlsx');
    assert.strictEqual(badFormat.status, 400, 'An unknown format is refused');
    console.log('✔ The audit log downloads as CSV and JSON');

    // ------------------------------------------------------------------
    // 3. Background jobs with retry and backoff
    // ------------------------------------------------------------------
    await jobs.ensureSchema?.();
    let attempts = 0;
    jobs.register('test.flaky', async () => {
      attempts += 1;
      if (attempts < 2) throw new Error('temporary outage');
    });
    const jobId = await jobs.enqueue('test.flaky', { hello: 'world' }, { propertyId: 'prop-test' });
    await jobs.runDue(10);
    let row = await db.get('SELECT * FROM job_queue WHERE id = ?', [jobId]);
    assert.strictEqual(row.status, 'pending', 'A failed job stays pending for a retry');
    assert.strictEqual(Number(row.attempts), 1);
    assert.ok(/temporary outage/.test(row.last_error), 'The failure reason is kept');
    assert.ok(new Date(row.run_at).getTime() > Date.now() - 60000, 'The retry is scheduled with a backoff');

    await db.run("UPDATE job_queue SET run_at = ? WHERE id = ?", [new Date(Date.now() - 1000).toISOString(), jobId]);
    await jobs.runDue(10);
    row = await db.get('SELECT * FROM job_queue WHERE id = ?', [jobId]);
    assert.strictEqual(row.status, 'done', 'The retried job completes');

    jobs.register('test.alwaysFails', async () => { throw new Error('bad payload'); });
    const failingId = await jobs.enqueue('test.alwaysFails', {}, { maxAttempts: 1 });
    await jobs.runDue(10);
    const failedRow = await db.get('SELECT * FROM job_queue WHERE id = ?', [failingId]);
    assert.strictEqual(failedRow.status, 'failed', 'A job that exhausts its attempts is marked failed');

    const jobsRes = await request('GET', '/system/jobs');
    assert.strictEqual(jobsRes.status, 200);
    assert.ok(jobsRes.body.counts, 'The panel receives counts');
    const retried = await request('POST', `/system/jobs/${failingId}/retry`);
    assert.strictEqual(retried.status, 200, JSON.stringify(retried.body));
    const afterRetry = await db.get('SELECT * FROM job_queue WHERE id = ?', [failingId]);
    assert.strictEqual(afterRetry.status, 'pending', 'A failed job can be retried by hand');
    console.log('✔ Failed work is retried with backoff and can be re-run from the panel');

    // ------------------------------------------------------------------
    // 4. Pre-update backup and rollback
    // ------------------------------------------------------------------
    const backupsRes = await request('GET', '/system/update/backups');
    assert.strictEqual(backupsRes.status, 200);
    assert.ok(Array.isArray(backupsRes.body.backups), 'The list of pre-update copies is returned');

    const backupsDir = path.join(__dirname, '..', 'backups');
    fs.mkdirSync(backupsDir, { recursive: true });
    const fakeBackup = path.join(backupsDir, 'pre-update-test-rollback.db');
    fs.copyFileSync(process.env.DB_PATH, fakeBackup);

    const rollback = await request('POST', '/system/update/rollback', { file: 'pre-update-test-rollback.db' });
    assert.strictEqual(rollback.status, 200, JSON.stringify(rollback.body));
    const flagPath = path.join(path.dirname(process.env.DB_PATH), 'pending-rollback.json');
    assert.ok(fs.existsSync(flagPath), 'The rollback is queued for the next start');
    const flag = JSON.parse(fs.readFileSync(flagPath, 'utf8'));
    assert.strictEqual(flag.file, fakeBackup, 'The queued rollback points at the chosen copy');

    const traversal = await request('POST', '/system/update/rollback', { file: '../../etc/passwd' });
    assert.strictEqual(traversal.status, 400, 'Only a pre-update copy can be restored');

    // The flag must not survive this test run: a later start would restore the
    // copy and discard the real database.
    fs.unlinkSync(flagPath);
    fs.unlinkSync(fakeBackup);
    console.log('✔ A rollback copy is queued safely for the next start');

    // ------------------------------------------------------------------
    // 5. LAN HTTPS
    // ------------------------------------------------------------------
    const tlsInfo = tlsService.ensureCertificate({ extraNames: ['127.0.0.1', 'pms.hotel.nexuzy'] });
    const cert = new (require('crypto').X509Certificate)(fs.readFileSync(tlsService.CERT_FILE));
    assert.ok(cert.verify(cert.publicKey), 'The generated certificate is signed with its own key');
    assert.ok(/IP Address:127\.0\.0\.1/.test(cert.subjectAltName || ''), 'The certificate covers the LAN address');
    assert.ok(tlsInfo.exists, 'The certificate is written to the data folder');
    console.log('✔ A self-signed certificate is generated for the LAN address');

    const enable = await request('POST', '/network/https', { enabled: true });
    assert.strictEqual(enable.status, 200, JSON.stringify(enable.body));
    assert.strictEqual(enable.body.status.https_active, true, 'The listener is serving TLS');

    const secure = await requestHttps('/api/health');
    assert.strictEqual(secure.status, 200, 'The staff app answers over HTTPS');
    assert.ok(secure.peer && /127\.0\.0\.1/.test(secure.peer.subjectaltname || ''), 'The served certificate covers the address');
    console.log('✔ The staff app answers over HTTPS with that certificate');

    const disable = await request('POST', '/network/https', { enabled: false });
    assert.strictEqual(disable.status, 200, JSON.stringify(disable.body));
    const plain = await request('GET', '/network/status');
    assert.strictEqual(plain.status, 200, 'The app is reachable over HTTP again');
    assert.strictEqual(plain.body.https_active, false);
    console.log('✔ Switching back to HTTP leaves a working server');

    console.log('\n========================================================');
    console.log('  ALL LIVE UPDATE, JOB, EXPORT & HTTPS TESTS PASSED     ');
    console.log('========================================================\n');
  } finally {
    await network.stop().catch(() => {});
    await db.close().catch(() => {});
    fs.rmSync(TEST_DIR, { recursive: true, force: true });
    const tlsDir = path.join(path.dirname(process.env.DB_PATH), 'tls');
    fs.rmSync(tlsDir, { recursive: true, force: true });
  }
}

main().then(() => process.exit(0)).catch((err) => {
  console.error('\n✘ TEST FAILURE:', err && err.message);
  console.error(err);
  process.exit(1);
});
