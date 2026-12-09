// Smoke test: a brand-new installation must be able to complete first-time
// setup and log in, exactly as a fresh computer does after the installer runs.
//
// Runs against an isolated database and removes it afterwards.
const path = require('path');
const fs = require('fs');
const http = require('http');

const DB_PATH = path.join(__dirname, '..', 'data', 'test-fresh-setup.db');
for (const suffix of ['', '-shm', '-wal']) {
  try { fs.unlinkSync(DB_PATH + suffix); } catch (err) { /* first run */ }
}
process.env.DB_PATH = DB_PATH;
process.env.NODE_ENV = 'test';

const app = require('../server/app');
const db = require('../server/config/database');
const { applyMigrations } = require('../server/config/migrations');

function request(base, method, urlPath, body = null, token = null) {
  return new Promise((resolve, reject) => {
    const url = new URL(urlPath, base);
    const headers = { 'Content-Type': 'application/json' };
    if (token) headers.Authorization = `Bearer ${token}`;
    const req = http.request(url, { method, headers }, (res) => {
      let data = '';
      res.on('data', chunk => { data += chunk; });
      res.on('end', () => {
        let parsed = data;
        try { parsed = JSON.parse(data); } catch (err) { /* html */ }
        resolve({ status: res.statusCode, body: parsed });
      });
    });
    req.on('error', reject);
    if (body) req.write(JSON.stringify(body));
    req.end();
  });
}

(async () => {
  // Mirror the real bootstrap order: schema first, additive migrations second.
  const schemaSql = fs.readFileSync(path.join(__dirname, '..', 'server', 'db', 'schema.sql'), 'utf8');
  await db.exec(schemaSql);
  await applyMigrations();
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const status = await request(base, 'GET', '/api/v1/setup/status');
    if (!status.body.initialized) console.log('✔ Fresh install reports "not initialized"');

    const init = await request(base, 'POST', '/api/v1/setup/initialize', {
      hotel_name: 'Fresh Test Hotel',
      hotel_code: 'FTH',
      phone: '9999999999',
      city: 'Pune',
      admin_full_name: 'Fresh Admin',
      admin_username: 'freshadmin',
      admin_password: 'FreshPass123!'
    });
    if (init.status !== 200 || !init.body.token) {
      throw new Error(`Setup failed: HTTP ${init.status} ${JSON.stringify(init.body)}`);
    }
    console.log('✔ First-time setup completed and returned an admin session');

    const login = await request(base, 'POST', '/api/v1/auth/login', {
      username: 'freshadmin', password: 'FreshPass123!'
    });
    if (login.status !== 200 || !login.body.token) {
      throw new Error(`Login after setup failed: HTTP ${login.status} ${JSON.stringify(login.body)}`);
    }
    console.log('✔ The new administrator can sign in immediately');

    const token = login.body.token;
    for (const [label, urlPath] of [
      ['property settings', '/api/v1/settings'],
      ['rooms list', '/api/v1/rooms'],
      ['network status', '/api/v1/network/status'],
      ['room QR list', '/api/v1/room-qr']
    ]) {
      const res = await request(base, 'GET', urlPath, null, token);
      if (res.status !== 200) throw new Error(`${label} failed: HTTP ${res.status} ${JSON.stringify(res.body)}`);
      console.log(`✔ ${label} loads after setup`);
    }
  } finally {
    await new Promise(resolve => server.close(resolve));
    await db.close();
    for (const suffix of ['', '-shm', '-wal']) {
      try { fs.unlinkSync(DB_PATH + suffix); } catch (err) { /* already gone */ }
    }
  }
})().catch((err) => {
  console.error('✘ FRESH SETUP FAILURE:', err.message);
  process.exit(1);
});
