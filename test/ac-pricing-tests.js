// Independent AC / Non-AC pricing: schema, room types, availability,
// allocation, seasonal rules, website validation and price preservation.
// Runs on its own database so hotel data is never touched.

const path = require('path');
process.env.NODE_ENV = 'test';
process.env.DB_PATH = process.env.DB_PATH || path.join(__dirname, '..', 'data', 'test-ac-pricing.db');

const assert = require('assert');
const http = require('http');
const app = require('../server/app');
const db = require('../server/config/database');
const runSeed = require('../server/db/seed');
const pricing = require('../server/services/pricing');

let server;
let baseUrl;
let token = '';

function request(method, urlPath, body = null, bearer = token) {
  return new Promise((resolve, reject) => {
    const url = new URL(urlPath, baseUrl);
    const headers = { 'Content-Type': 'application/json' };
    if (bearer) headers.Authorization = `Bearer ${bearer}`;
    const req = http.request(url, { method, headers }, (res) => {
      let data = '';
      res.on('data', chunk => (data += chunk));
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

function day(offset) {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() + offset);
  return d.toISOString().slice(0, 10);
}

const stamp = Date.now();
let passCount = 0;
function pass(label) {
  passCount += 1;
  console.log(`✔ ${label}`);
}

async function createType(payload) {
  return request('POST', '/api/v1/rooms/types', {
    name: `ACP ${stamp} ${payload.code}`,
    code: `ACP${stamp}${payload.code}`.slice(0, 28),
    max_occupancy: 3,
    tax_rate: 12,
    ...payload
  });
}

async function createRoom(typeId, number, acType) {
  return request('POST', '/api/v1/rooms', {
    room_number: number,
    room_type_id: typeId,
    floor: 'Test Floor',
    bed_type: 'queen',
    ac_type: acType
  });
}

async function createReservation(body) {
  return request('POST', '/api/v1/reservations', {
    guest_data: { first_name: 'Price', last_name: `Guest${Math.floor(Math.random() * 9999)}`, phone: `9${String(Date.now()).slice(-9)}` },
    adult_count: 1,
    child_count: 0,
    ...body
  });
}

async function main() {
  console.log('========================================================');
  console.log('  Nexuzy PMS — AC / Non-AC Pricing Tests               ');
  console.log('========================================================\n');

  await runSeed({ force: true });
  server = app.listen(0);
  await new Promise(resolve => server.once('listening', resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;

  try {
    const login = await request('POST', '/api/v1/auth/login', { username: 'admin', password: 'admin123' }, '');
    assert.strictEqual(login.status, 200, 'Admin login');
    token = login.body.token;

    // 1. Additive migration
    const cols = await db.all("PRAGMA table_info('room_types')");
    const names = cols.map(c => c.name);
    for (const column of ['ac_pricing_enabled', 'ac_sale_mode', 'ac_base_rate', 'non_ac_base_rate']) {
      assert.ok(names.includes(column), `Migration must add room_types.${column}`);
    }
    const ruleTable = await db.get("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'rate_rules'");
    assert.ok(ruleTable, 'rate_rules table must exist');
    const grCols = (await db.all("PRAGMA table_info('group_room_reservations')")).map(c => c.name);
    assert.ok(grCols.includes('ac_type'), 'group slots must keep their cooling type');
    pass('Additive migration keeps existing tables and adds variant pricing columns');

    // 2. Legacy category keeps base_rate
    const legacy = await db.get("SELECT * FROM room_types WHERE id = 'rt-std-deluxe'");
    assert.strictEqual(pricing.baseRateFor(legacy, 'ac'), Number(legacy.base_rate));
    assert.strictEqual(pricing.baseRateFor(legacy, 'non_ac'), Number(legacy.base_rate));
    assert.strictEqual(Number(legacy.ac_pricing_enabled || 0), 0);
    pass('Legacy category still prices both types from base_rate');

    // 3. AC-only category
    const acOnly = await createType({
      code: 'ACONLY', base_rate: 1000, ac_pricing_enabled: 1, ac_sale_mode: 'ac',
      ac_base_rate: 2200, non_ac_base_rate: null
    });
    assert.strictEqual(acOnly.status, 201, JSON.stringify(acOnly.body));
    await createRoom(acOnly.body.id, `A${stamp}1`, 'ac');
    await createRoom(acOnly.body.id, `A${stamp}2`, 'ac');
    let types = (await request('GET', '/api/v1/rooms/types')).body.roomTypes;
    let type = types.find(t => t.id === acOnly.body.id);
    assert.strictEqual(type.ac_sale_mode, 'ac');
    assert.strictEqual(type.effective_ac_rate, 2200);
    assert.strictEqual(type.ac_room_count, 2);
    assert.strictEqual(type.non_ac_room_count, 0);
    assert.strictEqual(type.total_room_count, 2);
    assert.deepStrictEqual(type.ac_options, ['ac']);
    pass('AC-only category stores its rate and real inventory counts');

    // 4. Non-AC-only category
    const nonOnly = await createType({
      code: 'NONONLY', base_rate: 900, ac_pricing_enabled: 1, ac_sale_mode: 'non_ac',
      ac_base_rate: null, non_ac_base_rate: 1400
    });
    assert.strictEqual(nonOnly.status, 201, JSON.stringify(nonOnly.body));
    await createRoom(nonOnly.body.id, `N${stamp}1`, 'non_ac');
    await createRoom(nonOnly.body.id, `N${stamp}2`, 'non_ac');
    types = (await request('GET', '/api/v1/rooms/types')).body.roomTypes;
    type = types.find(t => t.id === nonOnly.body.id);
    assert.strictEqual(type.effective_non_ac_rate, 1400);
    assert.strictEqual(type.ac_room_count, 0);
    assert.strictEqual(type.non_ac_room_count, 2);
    assert.deepStrictEqual(type.ac_options, ['non_ac']);
    pass('Non-AC-only category needs no unused AC rate');

    // 5. Mixed category and independent rate edit
    const mixed = await createType({
      code: 'MIXED', base_rate: 1500, ac_pricing_enabled: 1, ac_sale_mode: 'both',
      ac_base_rate: 3000, non_ac_base_rate: 1800
    });
    assert.strictEqual(mixed.status, 201, JSON.stringify(mixed.body));
    await createRoom(mixed.body.id, `M${stamp}1`, 'ac');
    await createRoom(mixed.body.id, `M${stamp}2`, 'non_ac');
    types = (await request('GET', '/api/v1/rooms/types')).body.roomTypes;
    type = types.find(t => t.id === mixed.body.id);
    assert.strictEqual(type.effective_ac_rate, 3000);
    assert.strictEqual(type.effective_non_ac_rate, 1800);
    assert.strictEqual(type.ac_rate_difference, 1200);
    assert.strictEqual(type.ac_room_count, 1);
    assert.strictEqual(type.non_ac_room_count, 1);

    const changed = await request('PATCH', `/api/v1/rooms/types/${mixed.body.id}`, { non_ac_base_rate: 1900 });
    assert.strictEqual(changed.status, 200, JSON.stringify(changed.body));
    types = (await request('GET', '/api/v1/rooms/types')).body.roomTypes;
    type = types.find(t => t.id === mixed.body.id);
    assert.strictEqual(type.effective_ac_rate, 3000, 'Editing Non-AC must not change AC rate');
    assert.strictEqual(type.effective_non_ac_rate, 1900);
    pass('Mixed category keeps each rate independent when only one is edited');

    // 6. Invalid and missing rates
    const negative = await request('PATCH', `/api/v1/rooms/types/${mixed.body.id}`, { ac_base_rate: -1 });
    assert.strictEqual(negative.status, 400);
    const missing = await createType({
      code: 'MISS', base_rate: 1000, ac_pricing_enabled: 1, ac_sale_mode: 'both',
      ac_base_rate: 2000, non_ac_base_rate: null
    });
    assert.strictEqual(missing.status, 400);
    const infinity = await request('PATCH', `/api/v1/rooms/types/${mixed.body.id}`, { ac_base_rate: 'Infinity' });
    assert.strictEqual(infinity.status, 400);
    pass('Invalid, infinite and missing variant rates are rejected');

    // 7. Seasonal, weekend and variant-specific rules
    const rules = [
      { id: 'r-ac', name: 'AC high season', adjustment_type: 'percent', adjustment_value: 10, start_date: '2031-12-20', end_date: '2031-12-31', ac_type: 'ac', priority: 5, is_active: 1 },
      { id: 'r-all', name: 'Fixed festival', adjustment_type: 'price', price: 5000, start_date: '2031-12-25', end_date: '2031-12-25', ac_type: 'any', priority: 9, is_active: 1 },
      { id: 'r-non', name: 'Non-AC weekend', adjustment_type: 'fixed', adjustment_value: 200, days_of_week: '5', start_date: '2031-12-19', end_date: '2031-12-28', ac_type: 'non_ac', priority: 6, is_active: 1 }
    ];
    const acQuote = pricing.quote(
      { ...typeRow(types.find(t => t.id === mixed.body.id)), base_rate: 1500 },
      { acType: 'ac', checkIn: '2031-12-20', checkOut: '2031-12-22', rooms: 1, adults: 1, rules }
    );
    assert.strictEqual(acQuote.base_nightly_rate, 3000);
    assert.strictEqual(acQuote.nightly_rates[0], 3300, 'AC rule adds 10%');
    assert.ok(acQuote.nightly_rates.every(r => r >= 3000), 'Non-AC fixed rule must not apply to AC');
    const festival = pricing.quote(
      { ...typeRow(types.find(t => t.id === mixed.body.id)), base_rate: 1500 },
      { acType: 'ac', checkIn: '2031-12-25', checkOut: '2031-12-26', rooms: 1, adults: 1, rules }
    );
    assert.strictEqual(festival.nightly_rates[0], 5000, 'Higher priority fixed price wins');
    const nonQuote = pricing.quote(
      { ...typeRow(types.find(t => t.id === mixed.body.id)), base_rate: 1500 },
      { acType: 'non_ac', checkIn: '2031-12-26', checkOut: '2031-12-27', rooms: 1, adults: 1, rules }
    );
    assert.strictEqual(nonQuote.nightly_rates[0], 2100, 'Non-AC weekend adds ₹200 only for Non-AC');
    pass('Variant seasonal, weekend, fixed-price and priority rules apply to the right type');

    // 8. Stop-sell
    const stopRules = [{ id: 'r-stop', adjustment_type: 'percent', adjustment_value: 0, stop_sell: 1, start_date: '2032-01-01', end_date: '2032-01-01', priority: 10, is_active: 1 }];
    const stopped = pricing.quote({ ...typeRow(type), base_rate: 1500 }, { acType: 'ac', checkIn: '2032-01-01', checkOut: '2032-01-02', rules: stopRules });
    assert.strictEqual(stopped.stop_sell, true);
    pass('Stop-sell dates are reported and never silently priced');

    // 9. Availability respects the cooling filter and variant rate
    const futureIn = day(120);
    const futureOut = day(122);
    const avail = await request('GET', `/api/v1/rooms/availability?check_in=${futureIn}&check_out=${futureOut}&room_type_id=${mixed.body.id}&ac_type=non_ac`);
    assert.strictEqual(avail.status, 200);
    assert.strictEqual(avail.body.rooms.length, 1);
    assert.strictEqual(avail.body.rooms[0].ac_type, 'non_ac');
    assert.strictEqual(avail.body.rooms[0].rate, 1900);
    pass('Availability lists only the requested cooling type at its own rate');

    // 10. Mixed booking requires a choice; price comes from the server
    const noChoice = await createReservation({
      check_in_date: futureIn, check_out_date: futureOut, room_type_id: mixed.body.id
    });
    assert.strictEqual(noChoice.status, 400);
    assert.ok(/Choose AC or Non-AC/i.test(noChoice.body.error));

    // With no rate typed, the server sets the Non-AC published rate. A rate
    // typed by the desk is kept (covered by test/rate-input-tests.js).
    const nonAcBooking = await createReservation({
      check_in_date: futureIn, check_out_date: futureOut, room_type_id: mixed.body.id,
      ac_preference: 'non_ac', auto_assign: true
    });
    assert.strictEqual(nonAcBooking.status, 200, JSON.stringify(nonAcBooking.body));
    assert.strictEqual(nonAcBooking.body.ac_type, 'non_ac');
    assert.strictEqual(Number(nonAcBooking.body.reservation.rate_per_night), 1900, 'Server must price a booking with no typed rate');
    assert.strictEqual(nonAcBooking.body.reservation.ac_preference, 'non_ac');
    assert.ok(nonAcBooking.body.assignedRooms.length >= 1);
    const allocatedRoom = await db.get(
      `SELECT r.ac_type FROM room_allocations ra JOIN rooms r ON r.id = ra.room_id
       WHERE ra.reservation_id = ? AND ra.allocation_status IN ('assigned','checked_in')`,
      [nonAcBooking.body.reservationId]
    );
    assert.strictEqual(allocatedRoom.ac_type, 'non_ac', 'A Non-AC booking must receive a Non-AC room');
    pass('Mixed booking needs a choice and is priced and allocated by the server');

    // 11. AC booking never receives a Non-AC room
    const acBooking = await createReservation({
      check_in_date: day(125), check_out_date: day(127), room_type_id: mixed.body.id,
      ac_preference: 'ac', auto_assign: true
    });
    assert.strictEqual(acBooking.status, 200, JSON.stringify(acBooking.body));
    assert.strictEqual(Number(acBooking.body.reservation.rate_per_night), 3000);
    const acRoom = await db.get(
      `SELECT r.ac_type FROM room_allocations ra JOIN rooms r ON r.id = ra.room_id
       WHERE ra.reservation_id = ? AND ra.allocation_status IN ('assigned','checked_in')`,
      [acBooking.body.reservationId]
    );
    assert.strictEqual(acRoom.ac_type, 'ac');
    pass('AC booking receives an AC room and the AC rate');

    // 12. Manual allocation cannot cross the cooling type
    const wrongRoom = await db.get(
      "SELECT id FROM rooms WHERE room_type_id = ? AND ac_type = 'non_ac' LIMIT 1",
      [mixed.body.id]
    );
    const manualWrong = await createReservation({
      check_in_date: day(130), check_out_date: day(132), room_type_id: mixed.body.id,
      ac_preference: 'ac', assigned_room_id: wrongRoom.id, rate_per_night: 3000
    });
    assert.ok([400, 409].includes(manualWrong.status), JSON.stringify(manualWrong.body));
    pass('Manual allocation cannot put a Non-AC room on an AC-priced booking');

    // 13. Single-variant category forces its type
    const forced = await createReservation({
      check_in_date: day(135), check_out_date: day(137), room_type_id: acOnly.body.id,
      ac_preference: 'non_ac', auto_assign: true
    });
    assert.strictEqual(forced.status, 200, JSON.stringify(forced.body));
    assert.strictEqual(forced.body.ac_type, 'ac');
    assert.strictEqual(Number(forced.body.reservation.rate_per_night), 2200);
    pass('AC-only category ignores a wrong choice and uses the AC rate');

    // 14. Existing booking keeps its captured price after a rate change
    const before = Number(acBooking.body.reservation.total_amount);
    const raise = await request('PATCH', `/api/v1/rooms/types/${mixed.body.id}`, { ac_base_rate: 4500 });
    assert.strictEqual(raise.status, 200);
    const kept = await request('GET', `/api/v1/reservations/${acBooking.body.reservationId}`);
    assert.strictEqual(kept.status, 200, JSON.stringify(kept.body));
    assert.strictEqual(Number(kept.body.reservation.rate_per_night), 3000);
    assert.strictEqual(Number(kept.body.reservation.total_amount), before);
    pass('Existing reservation keeps its original financial snapshot');

    // 15. Audit trail records before and after variant prices
    const audit = await db.get(
      "SELECT * FROM audit_logs WHERE action = 'UPDATE_ROOM_TYPE' AND entity_id = ? ORDER BY rowid DESC LIMIT 1",
      [mixed.body.id]
    );
    assert.ok(audit && audit.before_value && audit.after_value, 'Variant price edits must be audited');
    const afterValue = JSON.parse(audit.after_value);
    assert.strictEqual(Number(afterValue.ac_base_rate), 4500);
    pass('Room type audit log records before and after variant rates');

    // 16. Double booking of the last Non-AC room is blocked
    const lastNon = await db.get(
      "SELECT id FROM rooms WHERE room_type_id = ? AND ac_type = 'non_ac' LIMIT 1",
      [nonOnly.body.id]
    );
    const firstHold = await createReservation({
      check_in_date: day(140), check_out_date: day(142), room_type_id: nonOnly.body.id,
      assigned_room_id: lastNon.id, ac_preference: 'non_ac', auto_assign: false, rate_per_night: 1400
    });
    assert.strictEqual(firstHold.status, 200, JSON.stringify(firstHold.body));
    const clash = await createReservation({
      check_in_date: day(140), check_out_date: day(142), room_type_id: nonOnly.body.id,
      assigned_room_id: lastNon.id, ac_preference: 'non_ac', auto_assign: false, rate_per_night: 1400
    });
    assert.ok([400, 409].includes(clash.status), 'Concurrent placement of one room must be refused');
    pass('Overlapping placement of the same variant room is prevented');

    // 17. GST and room total use the selected variant
    const quote = pricing.quote(
      { ...typeRow(types.find(t => t.id === acOnly.body.id)), base_rate: 1000 },
      { acType: 'ac', checkIn: day(150), checkOut: day(152), rooms: 2, adults: 2, taxRate: 12 }
    );
    assert.strictEqual(quote.room_total, 8800);
    assert.strictEqual(quote.gst, 1056);
    assert.strictEqual(quote.total, 9856);
    pass('GST is calculated on the selected variant room charges');

    // 18. Non-AC-only category never prices an AC booking
    const nonOnlyBooking = await createReservation({
      check_in_date: day(155), check_out_date: day(157), room_type_id: nonOnly.body.id,
      ac_preference: 'ac', auto_assign: true
    });
    assert.strictEqual(nonOnlyBooking.status, 200, JSON.stringify(nonOnlyBooking.body));
    assert.strictEqual(nonOnlyBooking.body.ac_type, 'non_ac');
    assert.strictEqual(Number(nonOnlyBooking.body.reservation.rate_per_night), 1400);
    pass('Non-AC-only category always sells at its Non-AC rate');

    console.log(`\n========================================================`);
    console.log(`  ALL ${passCount} AC / NON-AC PRICING TESTS PASSED`);
    console.log('========================================================\n');
    server.close();
    process.exit(0);
  } catch (err) {
    console.error('❌ AC pricing test failed:', err);
    if (server) server.close();
    process.exit(1);
  }
}

// The API returns decorated types; the pricing service wants the raw columns.
function typeRow(type) {
  return {
    ac_pricing_enabled: type.ac_pricing_enabled,
    ac_sale_mode: type.ac_sale_mode,
    ac_base_rate: type.ac_base_rate,
    non_ac_base_rate: type.non_ac_base_rate,
    base_rate: type.base_rate,
    max_occupancy: type.max_occupancy,
    extra_adult_rate: type.extra_adult_rate,
    tax_rate: type.tax_rate
  };
}

main();
