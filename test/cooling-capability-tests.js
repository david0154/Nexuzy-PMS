// Flexible room cooling configuration: AC only, Non-AC only or Both.
// One physical room stays one inventory unit, so a Both room can never be
// booked twice for overlapping dates. Runs on its own database.

const path = require('path');
process.env.NODE_ENV = 'test';
process.env.DB_PATH = process.env.DB_PATH || path.join(__dirname, '..', 'data', 'test-cooling.db');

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

async function createReservation(body) {
  return request('POST', '/api/v1/reservations', {
    guest_data: {
      first_name: 'Cool',
      last_name: `Guest${Math.floor(Math.random() * 9999)}`,
      phone: `9${String(Date.now()).slice(-9)}`
    },
    adult_count: 1,
    child_count: 0,
    ...body
  });
}

async function main() {
  console.log('========================================================');
  console.log('  Nexuzy PMS — Room Cooling Capability Tests           ');
  console.log('========================================================\n');

  await runSeed({ force: true });
  server = app.listen(0);
  await new Promise(resolve => server.once('listening', resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;

  try {
    const login = await request('POST', '/api/v1/auth/login', { username: 'admin', password: 'admin123' }, '');
    assert.strictEqual(login.status, 200, 'Admin login');
    token = login.body.token;

    // 1. Additive migration, safe backfill. No room becomes Both by itself.
    const roomCols = (await db.all("PRAGMA table_info('rooms')")).map(c => c.name);
    assert.ok(roomCols.includes('cooling_capability'), 'rooms.cooling_capability must exist');
    const legacyRows = await db.all("SELECT ac_type, cooling_capability FROM rooms");
    assert.ok(legacyRows.length > 0, 'Seed rooms must exist');
    for (const row of legacyRows) {
      assert.ok(['ac', 'non_ac'].includes(String(row.cooling_capability)),
        'Migration must not create a Both room');
      assert.strictEqual(String(row.cooling_capability), String(row.ac_type));
    }
    pass('Migration adds cooling_capability and keeps every existing room type');

    // 2. Category with both rates, so one Both room has an AC and a Non-AC price.
    const type = await request('POST', '/api/v1/rooms/types', {
      name: `Cooling Test ${stamp}`,
      code: `CL${stamp}`.slice(0, 28),
      base_rate: 1500,
      max_occupancy: 3,
      tax_rate: 12,
      ac_pricing_enabled: 1,
      ac_sale_mode: 'both',
      ac_base_rate: 2500,
      non_ac_base_rate: 1600
    });
    assert.strictEqual(type.status, 201, JSON.stringify(type.body));

    // 3. Create one Both room.
    const created = await request('POST', '/api/v1/rooms', {
      room_number: `B${stamp}`,
      room_type_id: type.body.id,
      floor: 'Test Floor',
      bed_type: 'queen',
      cooling_capability: 'both'
    });
    assert.strictEqual(created.status, 201, JSON.stringify(created.body));
    const room = await db.get('SELECT * FROM rooms WHERE id = ?', [created.body.id]);
    assert.strictEqual(room.cooling_capability, 'both');
    assert.ok(['ac', 'non_ac'].includes(room.ac_type), 'Both keeps a legacy default ac_type');

    const listed = (await request('GET', '/api/v1/rooms')).body.rooms.find(r => r.id === room.id);
    assert.strictEqual(listed.cooling_capability, 'both');
    assert.strictEqual(listed.cooling_label, 'AC / Non-AC');
    pass('A Both room is created and reported as one physical room');

    const types = (await request('GET', '/api/v1/rooms/types')).body.roomTypes;
    const decorated = types.find(t => t.id === type.body.id);
    assert.strictEqual(decorated.both_room_count, 1);
    assert.strictEqual(decorated.ac_room_count, 0);
    assert.strictEqual(decorated.non_ac_room_count, 0);
    assert.strictEqual(decorated.total_room_count, 1, 'A Both room counts once');
    pass('Inventory counts the Both room once, not as AC plus Non-AC');

    // 4. Availability sells the same Both room as either type, at its own rate.
    const futureIn = day(140);
    const futureOut = day(142);
    const nonAcAvail = await request('GET', `/api/v1/rooms/availability?check_in=${futureIn}&check_out=${futureOut}&room_type_id=${type.body.id}&ac_type=non_ac`);
    assert.strictEqual(nonAcAvail.status, 200);
    assert.strictEqual(nonAcAvail.body.rooms.length, 1, 'Both room must appear for Non-AC');
    assert.strictEqual(nonAcAvail.body.rooms[0].rate, 1600);
    const acAvail = await request('GET', `/api/v1/rooms/availability?check_in=${futureIn}&check_out=${futureOut}&room_type_id=${type.body.id}&ac_type=ac`);
    assert.strictEqual(acAvail.body.rooms.length, 1, 'Both room must appear for AC');
    assert.strictEqual(acAvail.body.rooms[0].rate, 2500);
    pass('A Both room is offered as AC and as Non-AC at the right rate');

    // 5. An AC-only room cannot be sold as Non-AC.
    const acOnlyRoom = await request('POST', '/api/v1/rooms', {
      room_number: `A${stamp}`,
      room_type_id: type.body.id,
      cooling_capability: 'ac'
    });
    assert.strictEqual(acOnlyRoom.status, 201, JSON.stringify(acOnlyRoom.body));
    const wrongBooking = await createReservation({
      check_in_date: futureIn, check_out_date: futureOut,
      room_type_id: type.body.id, ac_preference: 'non_ac',
      assigned_room_id: acOnlyRoom.body.id
    });
    assert.strictEqual(wrongBooking.status, 409, JSON.stringify(wrongBooking.body));
    assert.ok(/cannot be sold as Non-AC/i.test(wrongBooking.body.error));
    pass('An AC-only room rejects a Non-AC booking');

    // 6. Book the Both room as AC, then try Non-AC for the same dates.
    const acBooking = await createReservation({
      check_in_date: futureIn, check_out_date: futureOut,
      room_type_id: type.body.id, ac_preference: 'ac',
      assigned_room_id: room.id
    });
    assert.strictEqual(acBooking.status, 200, JSON.stringify(acBooking.body));
    assert.strictEqual(Number(acBooking.body.reservation.rate_per_night), 2500);

    const overlap = await createReservation({
      check_in_date: futureIn, check_out_date: futureOut,
      room_type_id: type.body.id, ac_preference: 'non_ac',
      assigned_room_id: room.id
    });
    assert.ok([400, 409].includes(overlap.status), 'Overlapping Both bookings must be rejected');
    assert.ok(/Double booking prevented|already reserved/i.test(overlap.body.error), overlap.body.error);
    pass('One Both room cannot be booked as AC and Non-AC for the same dates');

    // 7. Capability change is blocked while a future booking needs the type.
    // The booking on this room is AC, so removing Non-AC is still allowed.
    const allowed = await request('PATCH', `/api/v1/rooms/${room.id}`, { cooling_capability: 'ac' });
    assert.strictEqual(allowed.status, 200, JSON.stringify(allowed.body));
    // A second Both room with an AC booking cannot lose AC.
    const guardedRoom = await request('POST', '/api/v1/rooms', {
      room_number: `G${stamp}`,
      room_type_id: type.body.id,
      cooling_capability: 'both'
    });
    const guardedBooking = await createReservation({
      check_in_date: day(150), check_out_date: day(152),
      room_type_id: type.body.id, ac_preference: 'ac',
      assigned_room_id: guardedRoom.body.id
    });
    assert.strictEqual(guardedBooking.status, 200, JSON.stringify(guardedBooking.body));
    const blocked = await request('PATCH', `/api/v1/rooms/${guardedRoom.body.id}`, { cooling_capability: 'non_ac' });
    assert.strictEqual(blocked.status, 409, JSON.stringify(blocked.body));
    assert.ok(/needs AC|cannot sell/i.test(blocked.body.error), blocked.body.error);
    const invalid = await request('PATCH', `/api/v1/rooms/${acOnlyRoom.body.id}`, { cooling_capability: 'sometimes' });
    assert.strictEqual(invalid.status, 400);
    pass('Capability change is guarded and invalid values are rejected');

    // 8. A room with no future booking can be changed to Both.
    const freeRoom = await request('POST', '/api/v1/rooms', {
      room_number: `F${stamp}`,
      room_type_id: type.body.id,
      cooling_capability: 'ac'
    });
    const widened = await request('PATCH', `/api/v1/rooms/${freeRoom.body.id}`, { cooling_capability: 'both' });
    assert.strictEqual(widened.status, 200, JSON.stringify(widened.body));
    const widenedRow = await db.get('SELECT cooling_capability FROM rooms WHERE id = ?', [freeRoom.body.id]);
    assert.strictEqual(widenedRow.cooling_capability, 'both');
    pass('A free room can be widened to Both');

    // 9. Pricing helper keeps a Both room sellable and a fixed room fixed.
    assert.strictEqual(pricing.capabilitySupports('both', 'non_ac'), true);
    assert.strictEqual(pricing.capabilitySupports('both', 'ac'), true);
    assert.strictEqual(pricing.capabilitySupports('ac', 'non_ac'), false);
    assert.strictEqual(pricing.capabilitySupports('non_ac', 'ac'), false);
    pass('Cooling capability helper never widens a fixed room');

    // 10. A walk-in into a Both room can be sold as Non-AC, and the guest
    // address is saved on the guest record.
    const walkIn = await request('POST', '/api/v1/stays/walk-in', {
      first_name: 'Walkin',
      last_name: 'Guest',
      phone: `8${String(Date.now()).slice(-9)}`,
      address: '12 MG Road, near the park',
      city: 'Bengaluru',
      state: 'Karnataka',
      ac_preference: 'non_ac',
      room_id: freeRoom.body.id,
      nights: 1,
      // No rate typed: the server must price the Non-AC choice for a Both
      // category. A rate typed by the desk is kept (test/rate-input-tests.js).
    });
    assert.strictEqual(walkIn.status, 200, JSON.stringify(walkIn.body));
    const walkInStay = await db.get('SELECT * FROM stays WHERE id = ?', [walkIn.body.stayId]);
    assert.strictEqual(Number(walkInStay.nightly_rate), 1600, 'A Both room charges the Non-AC rate');
    const walkInGuest = await db.get('SELECT * FROM guests WHERE id = ?', [walkInStay.primary_guest_id]);
    assert.strictEqual(walkInGuest.address, '12 MG Road, near the park');
    assert.strictEqual(walkInGuest.city, 'Bengaluru');
    const walkInFolio = await db.get("SELECT * FROM folios WHERE stay_id = ?", [walkIn.body.stayId]);
    const firstCharge = await db.get('SELECT * FROM folio_entries WHERE folio_id = ?', [walkInFolio.id]);
    assert.ok(/Non-AC/.test(firstCharge.description), firstCharge.description);
    pass('A walk-in takes a Both room as Non-AC and saves the guest address');

    // 11. A Non-AC booking on a Both room prints Non-AC on the bill, not the
    // room's own default type.
    const billsBothRoom = await request('POST', '/api/v1/rooms', {
      room_number: `N${stamp}`,
      room_type_id: type.body.id,
      cooling_capability: 'both'
    });
    const billsBooking = await createReservation({
      check_in_date: day(160), check_out_date: day(162),
      room_type_id: type.body.id, ac_preference: 'non_ac',
      assigned_room_id: billsBothRoom.body.id
    });
    assert.strictEqual(billsBooking.status, 200, JSON.stringify(billsBooking.body));
    assert.strictEqual(Number(billsBooking.body.reservation.rate_per_night), 1600);
    const documents = require('../server/services/documents');
    const billContext = await documents.getBookingContext(db, billsBooking.body.reservation.id);
    assert.strictEqual(billContext.reservation.ac_label, 'Non-AC');
    assert.strictEqual(billContext.reservation.room_details[0].ac_label, 'Non-AC');
    pass('A Non-AC booking on a Both room prints Non-AC on the advance bill');

    // 12. Reservation edit can switch AC / Non-AC, with the same manager gate
    // as dates, room and rate.
    const editBothRoom = await request('POST', '/api/v1/rooms', {
      room_number: `E${stamp}`,
      room_type_id: type.body.id,
      cooling_capability: 'both'
    });
    assert.strictEqual(editBothRoom.status, 201, JSON.stringify(editBothRoom.body));
    const editBooking = await createReservation({
      check_in_date: day(170), check_out_date: day(172),
      room_type_id: type.body.id, ac_preference: 'ac',
      assigned_room_id: editBothRoom.body.id
    });
    assert.strictEqual(editBooking.status, 200, JSON.stringify(editBooking.body));
    const editId = editBooking.body.reservation.id;
    await db.run('UPDATE properties SET booking_edit_enabled = 0');
    const blockedAcEdit = await request('PATCH', `/api/v1/reservations/${editId}`, { ac_preference: 'non_ac' });
    assert.strictEqual(blockedAcEdit.status, 403, 'AC edit must follow the booking edit setting');
    await db.run('UPDATE properties SET booking_edit_enabled = 1');
    const acEdit = await request('PATCH', `/api/v1/reservations/${editId}`, {
      ac_preference: 'non_ac',
      rate_per_night: 1600,
      confirm_change: true
    });
    assert.strictEqual(acEdit.status, 200, JSON.stringify(acEdit.body));
    const editedBooking = await db.get('SELECT * FROM reservations WHERE id = ?', [editId]);
    assert.strictEqual(editedBooking.ac_preference, 'non_ac', 'Reservation edit saves Non-AC');
    assert.strictEqual(Number(editedBooking.rate_per_night), 1600, 'Non-AC rate is saved');
    assert.strictEqual(Number(editedBooking.total_amount), 3584, 'Total follows the Non-AC rate and GST');
    pass('Reservation edit switches AC / Non-AC and recalculates the total');

    // 13. Instant walk-in edit also shows and saves AC / Non-AC on a Both room.
    const instantBoth = await request('POST', '/api/v1/rooms', {
      room_number: `IW${String(stamp).slice(-6)}`,
      room_type_id: type.body.id,
      cooling_capability: 'both'
    });
    const walkNonAc = await request('POST', '/api/v1/stays/walk-in', {
      first_name: 'Instant', last_name: 'Edit', phone: '9000012345',
      room_id: instantBoth.body.id, nights: 1, ac_preference: 'non_ac', rate_per_night: 1600
    });
    assert.strictEqual(walkNonAc.status, 200, JSON.stringify(walkNonAc.body));
    const instantInfo = await request('GET', `/api/v1/stays/${walkNonAc.body.stayId}/edit-info`);
    assert.strictEqual(instantInfo.body.stay.ac_preference, 'non_ac');
    const instantEdit = await request('PATCH', `/api/v1/stays/${walkNonAc.body.stayId}/edit`, {
      ac_preference: 'ac', nightly_rate: 1800,
      check_in_date: day(0), check_out_date: day(2),
      guest_data: { first_name: 'Instant', last_name: 'Edit', phone: '9000012345' }
    });
    assert.strictEqual(instantEdit.status, 200, JSON.stringify(instantEdit.body));
    const instantStay = await db.get('SELECT * FROM stays WHERE id = ?', [walkNonAc.body.stayId]);
    assert.strictEqual(instantStay.ac_preference, 'ac');
    const instantFolio = await db.get('SELECT id FROM folios WHERE stay_id = ?', [walkNonAc.body.stayId]);
    const instantRent = await db.all("SELECT description FROM folio_entries WHERE folio_id = ? AND department = 'room_rent'", [instantFolio.id]);
    assert.ok(instantRent.length === 2 && instantRent.every(row => /\(AC\)/.test(row.description)));
    pass('Instant walk-in edit shows and saves AC / Non-AC on a Both room');

    console.log(`\n  ALL ${passCount} COOLING CAPABILITY TESTS PASSED\n`);
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
}

main().catch(err => {
  console.error('\n✖ Cooling capability test failed:', err.message);
  if (server) server.close();
  process.exit(1);
});
