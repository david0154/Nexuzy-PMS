// A room rate typed by the front desk must be kept on every booking screen,
// including a category with separate AC and Non-AC rates.

process.env.NODE_ENV = 'test';
process.env.DB_PATH = process.env.DB_PATH || 'data/test-rate-input.db';

const assert = require('assert');
const http = require('http');
const { v4: uuidv4 } = require('uuid');
const app = require('../server/app');
const runSeed = require('../server/db/seed');
const db = require('../server/config/database');

let server;
let baseUrl;
let token = '';
let propertyId = '';

function request(method, urlPath, body = null) {
  return new Promise((resolve, reject) => {
    const url = new URL(urlPath, baseUrl);
    const headers = { 'Content-Type': 'application/json' };
    if (token) headers.Authorization = `Bearer ${token}`;
    const req = http.request(url, { method, headers }, (res) => {
      const chunks = [];
      res.on('data', chunk => chunks.push(chunk));
      res.on('end', () => {
        const data = Buffer.concat(chunks).toString();
        try { resolve({ status: res.statusCode, body: JSON.parse(data) }); }
        catch (err) { resolve({ status: res.statusCode, body: data }); }
      });
    });
    req.on('error', reject);
    if (body) req.write(JSON.stringify(body));
    req.end();
  });
}

let passCount = 0;
function pass(label) {
  passCount += 1;
  console.log(`✔ ${label}`);
}

function isoDay(offset = 0) {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() + offset);
  return d.toISOString().slice(0, 10);
}

async function main() {
  console.log('======================================================');
  console.log('  Nexuzy PMS — Rate Input Tests                      ');
  console.log('======================================================\n');
  await runSeed({ force: true });
  server = app.listen(0);
  await new Promise(resolve => server.once('listening', resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;

  try {
    const login = await request('POST', '/api/v1/auth/login', { username: 'admin', password: 'admin123' });
    assert.strictEqual(login.status, 200, 'Admin login');
    token = login.body.token;
    propertyId = login.body.user.property_id;
    const guest = await db.get('SELECT id FROM guests LIMIT 1');

    // A category with independent AC / Non-AC prices and Both rooms.
    const typeId = uuidv4();
    await db.run(
      `INSERT INTO room_types
       (id, property_id, name, code, base_rate, ac_pricing_enabled, ac_sale_mode, ac_base_rate,
        non_ac_base_rate, max_occupancy, extra_adult_rate, tax_rate)
       VALUES (?, ?, 'Rate Test Room', 'RTR', 2000, 1, 'both', 2000, 1500, 2, 0, 12)`,
      [typeId, propertyId]
    );
    const roomIds = [];
    for (let i = 1; i <= 3; i += 1) {
      const id = uuidv4();
      await db.run(
        `INSERT INTO rooms (id, property_id, room_number, room_type_id, operational_status, housekeeping_status, ac_type, cooling_capability)
         VALUES (?, ?, ?, ?, 'available', 'clean', 'ac', 'both')`,
        [id, propertyId, `RT${i}`, typeId]
      );
      roomIds.push(id);
    }

    // 1. Instant walk-in keeps the typed rate.
    const walkIn = await request('POST', '/api/v1/stays/walk-in', {
      first_name: 'Rate', last_name: 'Guest', phone: '9876500099',
      room_id: roomIds[0], room_type_id: typeId, ac_preference: 'non_ac',
      nights: 2, rate_per_night: 1234, adults: 1, deposit_paid: 0
    });
    assert.strictEqual(walkIn.status, 200, JSON.stringify(walkIn.body));
    const stay = await db.get(
      'SELECT nightly_rate FROM stays WHERE room_id = ? AND status IN (\'occupied\', \'extended\')',
      [roomIds[0]]
    );
    assert.ok(stay, 'The walk-in stay exists');
    assert.strictEqual(Number(stay.nightly_rate), 1234);
    pass('Instant walk-in keeps the rate typed at the desk (₹1,234)');

    // 2. An empty rate falls back to the Non-AC server rate.
    const walkInAuto = await request('POST', '/api/v1/stays/walk-in', {
      first_name: 'Auto', last_name: 'Rate', phone: '9876500098',
      room_id: roomIds[1], room_type_id: typeId, ac_preference: 'non_ac',
      nights: 1, rate_per_night: '', adults: 1, deposit_paid: 0
    });
    assert.strictEqual(walkInAuto.status, 200, JSON.stringify(walkInAuto.body));
    const autoStay = await db.get(
      'SELECT nightly_rate FROM stays WHERE room_id = ?', [roomIds[1]]
    );
    assert.strictEqual(Number(autoStay.nightly_rate), 1500);
    pass('An empty rate uses the category Non-AC rate (₹1,500)');

    // 3. A reservation keeps the typed rate even with variant pricing on.
    const created = await request('POST', '/api/v1/reservations', {
      guest_id: guest.id,
      check_in_date: isoDay(6),
      check_out_date: isoDay(8),
      room_type_id: typeId,
      ac_preference: 'non_ac',
      rate_per_night: 900,
      adult_count: 1,
      room_count: 1
    });
    assert.strictEqual(created.status, 200, JSON.stringify(created.body));
    const saved = await db.get(
      'SELECT rate_per_night FROM reservations WHERE id = ?', [created.body.reservationId]
    );
    assert.strictEqual(Number(saved.rate_per_night), 900);
    pass('A reservation keeps the negotiated rate (₹900)');

    // 4. A reservation with no rate uses the server quote.
    const quoted = await request('POST', '/api/v1/reservations', {
      guest_id: guest.id,
      check_in_date: isoDay(10),
      check_out_date: isoDay(12),
      room_type_id: typeId,
      ac_preference: 'ac',
      adult_count: 1,
      room_count: 1
    });
    assert.strictEqual(quoted.status, 200, JSON.stringify(quoted.body));
    const quotedRow = await db.get(
      'SELECT rate_per_night FROM reservations WHERE id = ?', [quoted.body.reservationId]
    );
    assert.strictEqual(Number(quotedRow.rate_per_night), 2000);
    pass('A reservation without a rate uses the AC category rate (₹2,000)');

    // 5. An impossible rate is refused.
    const tooHigh = await request('POST', '/api/v1/reservations', {
      guest_id: guest.id,
      check_in_date: isoDay(14),
      check_out_date: isoDay(15),
      room_type_id: typeId,
      ac_preference: 'ac',
      rate_per_night: 5000000,
      adult_count: 1,
      room_count: 1
    });
    assert.strictEqual(tooHigh.status, 400);
    pass('A rate above ₹10,00,000 is refused');

    console.log(`\n  ALL ${passCount} RATE INPUT TESTS PASSED\n`);
  } finally {
    server.close();
  }
}

main().catch(err => {
  console.error('\n✖ Rate input test failed:', err.message);
  if (err.stack) console.error(err.stack.split('\n').slice(0, 5).join('\n'));
  process.exitCode = 1;
}).then(() => setTimeout(() => process.exit(process.exitCode || 0), 200));
