// Booking types v1.3.8 — Hourly Stay and Same-Day Check-in & Checkout tests.
const path = require('path');
process.env.NODE_ENV = 'test';
process.env.DB_PATH = process.env.DB_PATH || path.join(__dirname, '..', 'data', 'test-booking-types.db');

const assert = require('assert');
const http = require('http');
const { v4: uuidv4 } = require('uuid');
const app = require('../server/app');
const db = require('../server/config/database');
const runSeed = require('../server/db/seed');
const bookingTypes = require('../server/services/booking-types');
const allocation = require('../server/services/allocation');
const billing = require('../server/services/billing');
const migrations = require('../server/config/migrations');

let server;
let baseUrl;
let token = '';
let propertyId = '';
let passCount = 0;

function pass(label) {
  passCount += 1;
  console.log(`PASS ${label}`);
}

function request(method, urlPath, body = null, bearer = token) {
  return new Promise((resolve, reject) => {
    const url = new URL(urlPath, baseUrl);
    const headers = { 'Content-Type': 'application/json' };
    if (bearer) headers.Authorization = `Bearer ${bearer}`;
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

function isoDay(offset = 0) {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() + offset);
  return d.toISOString().slice(0, 10);
}

async function patchProperty(payload) {
  return request('PATCH', '/api/v1/settings/property', payload);
}

async function main() {
  await runSeed({ force: true });
  server = app.listen(0);
  await new Promise(resolve => server.once('listening', resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
  try {
    const login = await request('POST', '/api/v1/auth/login', { username: 'admin', password: 'admin123' }, '');
    assert.strictEqual(login.status, 200, JSON.stringify(login.body));
    token = login.body.token;
    propertyId = login.body.user.property_id;
    const roomType = await db.get('SELECT * FROM room_types WHERE property_id = ? LIMIT 1', [propertyId]);
    const room = await db.get(
      `SELECT r.* FROM rooms r WHERE r.property_id = ?
         AND NOT EXISTS (SELECT 1 FROM stays s WHERE s.room_id = r.id AND s.status = 'occupied')
       ORDER BY r.room_number LIMIT 1`, [propertyId]
    );
    assert.ok(roomType && room, 'Seeded room type and room exist');

    // Defaults off.
    const defaults = await request('GET', '/api/v1/stays/booking-options');
    assert.strictEqual(defaults.status, 200, JSON.stringify(defaults.body));
    assert.strictEqual(defaults.body.hourly_stay_enabled, false);
    assert.strictEqual(defaults.body.same_day_enabled, false);
    pass('Both features are off by default');

    // Disabled booking requests are rejected.
    const day = isoDay(7);
    let res = await request('POST', '/api/v1/reservations', {
      guest_data: { first_name: 'H', phone: '9000000011' }, booking_type: 'hourly',
      room_type_id: roomType.id, check_in_date: day, hourly_hours: 2
    });
    assert.strictEqual(res.status, 403, JSON.stringify(res.body));
    pass('Disabled hourly booking is rejected');

    res = await request('POST', '/api/v1/reservations', {
      guest_data: { first_name: 'S', phone: '9000000012' }, booking_type: 'same_day',
      room_type_id: roomType.id, check_in_at: `${day} 09:00:00`, check_out_at: `${day} 18:00:00`
    });
    assert.strictEqual(res.status, 403, JSON.stringify(res.body));
    pass('Disabled same-day booking is rejected');

    // Overnight still works.
    const overnight = await request('POST', '/api/v1/reservations', {
      guest_data: { first_name: 'Over', phone: '9000000013' }, room_type_id: roomType.id,
      check_in_date: isoDay(14), check_out_date: isoDay(16)
    });
    assert.ok([200, 201].includes(overnight.status), JSON.stringify(overnight.body));
    pass('Overnight booking works with both features off');

    // Enable hourly only.
    res = await patchProperty({
      hourly_stay_enabled: true, hourly_base_price: 500, hourly_min_hours: 2, hourly_max_hours: 6,
      hourly_extra_hour_price: 150, hourly_grace_minutes: 15, hourly_late_checkout_charge: 100,
      hourly_custom_duration_enabled: true
    });
    assert.strictEqual(res.status, 200, JSON.stringify(res.body));
    let options = await request('GET', '/api/v1/stays/booking-options');
    assert.strictEqual(options.body.hourly_stay_enabled, true);
    assert.strictEqual(options.body.same_day_enabled, false);
    pass('Hourly enables independently; same-day stays off');

    // Enable same-day and verify persistence.
    res = await patchProperty({
      same_day_enabled: true, same_day_rate: 1200, same_day_checkin_time: '09:00',
      same_day_checkout_time: '18:00', same_day_late_checkout_charge: 300, same_day_grace_minutes: 15
    });
    assert.strictEqual(res.status, 200, JSON.stringify(res.body));
    const settings = await request('GET', '/api/v1/settings');
    assert.strictEqual(Number(settings.body.property.hourly_base_price), 500);
    assert.strictEqual(Number(settings.body.property.same_day_rate), 1200);
    pass('Settings save persistently and independently');

    // Property isolation.
    const otherProp = uuidv4();
    await db.run('INSERT INTO properties (id, name, code, business_date) VALUES (?, ?, ?, ?)',
      [otherProp, 'Other Hotel', 'OTH1', isoDay(0)]);
    const otherRow = await db.get('SELECT * FROM properties WHERE id = ?', [otherProp]);
    assert.strictEqual(bookingTypes.isFeatureEnabled(otherRow, 'hourly'), false);
    assert.strictEqual(bookingTypes.isFeatureEnabled(otherRow, 'same_day'), false);
    pass('Settings are property-specific');

    // Hourly pricing: base 500 (2h) + 1 extra hour 150 = 650, GST 12% = 728.
    const hourlyStart = `${isoDay(8)} 10:00:00`;
    const hourly = await request('POST', '/api/v1/reservations', {
      guest_data: { first_name: 'Hourly', phone: '9000000021' }, booking_type: 'hourly',
      room_type_id: roomType.id, assigned_room_id: room.id, check_in_at: hourlyStart, hourly_hours: 3, rate_per_night: 1, rate_is_auto: true
    });
    assert.ok([200, 201].includes(hourly.status), JSON.stringify(hourly.body));
    const hourlyRow = await db.get('SELECT * FROM reservations WHERE id = ?', [hourly.body.reservationId]);
    assert.strictEqual(hourlyRow.booking_type, 'hourly');
    assert.strictEqual(Number(hourlyRow.rate_per_night), 650);
    assert.strictEqual(Number(hourlyRow.total_amount), 728);
    assert.strictEqual(hourlyRow.check_in_at, hourlyStart);
    assert.strictEqual(hourlyRow.check_out_at, `${isoDay(8)} 13:00:00`);
    pass('Hourly pricing uses server tariff, extra hour and GST');

    // Manual staff rate works for hourly and same-day bookings (manual = room charge before GST).
    const manualHourly = await request('POST', '/api/v1/reservations', {
      guest_data: { first_name: 'ManualH', phone: '9000000025' }, booking_type: 'hourly',
      room_type_id: roomType.id, check_in_at: `${isoDay(8)} 16:00:00`, hourly_hours: 2,
      rate_per_night: 800, rate_is_auto: false
    });
    assert.ok([200, 201].includes(manualHourly.status), JSON.stringify(manualHourly.body));
    const manualHRow = await db.get('SELECT * FROM reservations WHERE id = ?', [manualHourly.body.reservationId]);
    assert.strictEqual(Number(manualHRow.rate_per_night), 800);
    assert.strictEqual(Number(manualHRow.total_amount), 896);
    pass('Manual rate is accepted for hourly booking');

    const autoHourly = await request('POST', '/api/v1/reservations', {
      guest_data: { first_name: 'AutoH', phone: '9000000026' }, booking_type: 'hourly',
      room_type_id: roomType.id, check_in_at: `${isoDay(8)} 19:00:00`, hourly_hours: 2,
      rate_per_night: 1, rate_is_auto: true
    });
    assert.ok([200, 201].includes(autoHourly.status), JSON.stringify(autoHourly.body));
    const autoHRow = await db.get('SELECT * FROM reservations WHERE id = ?', [autoHourly.body.reservationId]);
    assert.strictEqual(Number(autoHRow.rate_per_night), 500);
    pass('Auto rate keeps the server hourly tariff');

    // Minimum hours validation.
    res = await request('POST', '/api/v1/reservations', {
      guest_data: { first_name: 'Short', phone: '9000000022' }, booking_type: 'hourly',
      room_type_id: roomType.id, check_in_at: hourlyStart, hourly_hours: 1
    });
    assert.strictEqual(res.status, 400, JSON.stringify(res.body));
    pass('Hourly duration below minimum is rejected');

    // Same-day pricing.
    const sdDay = isoDay(9);
    const sameDay = await request('POST', '/api/v1/reservations', {
      guest_data: { first_name: 'SD', phone: '9000000023' }, booking_type: 'same_day',
      room_type_id: roomType.id, check_in_at: `${sdDay} 09:00:00`, check_out_at: `${sdDay} 18:00:00`, rate_per_night: 1, rate_is_auto: true
    });
    assert.ok([200, 201].includes(sameDay.status), JSON.stringify(sameDay.body));
    const sdRow = await db.get('SELECT * FROM reservations WHERE id = ?', [sameDay.body.reservationId]);
    assert.strictEqual(sdRow.booking_type, 'same_day');
    assert.strictEqual(Number(sdRow.rate_per_night), 1200);
    assert.strictEqual(Number(sdRow.total_amount), 1344);
    pass('Same-day pricing applies configured tariff and GST');

    const manualSameDay = await request('POST', '/api/v1/reservations', {
      guest_data: { first_name: 'ManualSD', phone: '9000000027' }, booking_type: 'same_day',
      room_type_id: roomType.id, check_in_at: `${sdDay} 09:00:00`, check_out_at: `${sdDay} 18:00:00`,
      rate_per_night: 1500, rate_is_auto: false
    });
    assert.ok([200, 201].includes(manualSameDay.status), JSON.stringify(manualSameDay.body));
    const manualSdRow = await db.get('SELECT * FROM reservations WHERE id = ?', [manualSameDay.body.reservationId]);
    assert.strictEqual(Number(manualSdRow.rate_per_night), 1500);
    assert.strictEqual(Number(manualSdRow.total_amount), 1680);
    pass('Manual rate is accepted for same-day booking');

    // Same-day different date rejected.
    res = await request('POST', '/api/v1/reservations', {
      guest_data: { first_name: 'BadSD', phone: '9000000024' }, booking_type: 'same_day',
      room_type_id: roomType.id, check_in_at: `${sdDay} 09:00:00`, check_out_at: `${isoDay(10)} 09:00:00`
    });
    assert.strictEqual(res.status, 400, JSON.stringify(res.body));
    pass('Same-day checkout on another date is rejected');

    // Timestamp overlap on the assigned room of the hourly booking.
    const assignedHourlyRoom = room.id;
    let conflicts = await allocation.findConflicts(db, {
      propertyId, roomId: assignedHourlyRoom, checkIn: `${isoDay(8)} 12:00:00`, checkOut: `${isoDay(8)} 15:00:00`
    });
    assert.ok(conflicts.length > 0, 'Overlapping booking must conflict');
    pass('Overlapping timestamp booking is prevented');

    conflicts = await allocation.findConflicts(db, {
      propertyId, roomId: assignedHourlyRoom, checkIn: `${isoDay(8)} 13:00:00`, checkOut: `${isoDay(8)} 16:00:00`
    });
    assert.strictEqual(conflicts.length, 0, JSON.stringify(conflicts));
    pass('Back-to-back booking after end time is allowed');

    // Additional-hour charge.
    const ext = bookingTypes.hourlyExtensionCharge(
      { hourly_base_price: 500, hourly_min_hours: 2, hourly_max_hours: 6, hourly_extra_hour_price: 150, hourly_custom_duration_enabled: 1 },
      roomType, 2
    );
    assert.strictEqual(ext.amount, 300);
    pass('Additional hours use configured extra-hour price');

    // Walk-in hourly booking.
    const walkRoom = room;
    const nowSql = new Date().toISOString().slice(0, 19).replace('T', ' ');
    const walkIn = await request('POST', '/api/v1/stays/walk-in', {
      first_name: 'WalkHourly', phone: '9000000031', room_id: walkRoom.id,
      booking_type: 'hourly', check_in_at: nowSql, hourly_hours: 2, ac_preference: 'any', rate_per_night: 1, rate_is_auto: true
    });
    assert.ok([200, 201].includes(walkIn.status), JSON.stringify(walkIn.body));
    const walkStay = await db.get('SELECT * FROM stays WHERE property_id = ? AND booking_type = ? ORDER BY created_at DESC LIMIT 1', [propertyId, 'hourly']);
    assert.ok(walkStay, 'Hourly stay created');
    const walkCharge = await db.get(
      `SELECT fe.* FROM folio_entries fe JOIN folios f ON f.id = fe.folio_id
       WHERE f.stay_id = ? AND fe.department = 'room_rent'`, [walkStay.id]
    );
    assert.ok(walkCharge && /Hourly Stay/i.test(walkCharge.description), JSON.stringify(walkCharge));
    pass('Walk-in hourly booking posts one hourly charge');

    // Night audit / room-night posting skips hourly stays.
    const posted = await billing.postStayRoomNights(db, { stay: walkStay, userId: 'test' });
    assert.strictEqual(posted.nonOvernight, true);
    assert.strictEqual(posted.posted, 0);
    pass('Night audit and nightly posting skip hourly stays');

    // Checkout preview recognises non-overnight stay.
    const preview = await billing.buildCheckoutPreview(db, walkStay.id, propertyId, {});
    assert.strictEqual(preview.stay.booking_type, 'hourly');
    pass('Checkout preview recognises hourly stay');

    // Disabling hourly blocks new bookings but keeps existing.
    res = await patchProperty({ hourly_stay_enabled: false });
    assert.strictEqual(res.status, 200, JSON.stringify(res.body));
    const existing = await db.get('SELECT * FROM reservations WHERE id = ?', [hourly.body.reservationId]);
    assert.strictEqual(existing.booking_type, 'hourly');
    res = await request('POST', '/api/v1/reservations', {
      guest_data: { first_name: 'Reject', phone: '9000000032' }, booking_type: 'hourly',
      room_type_id: roomType.id, check_in_at: hourlyStart, hourly_hours: 2
    });
    assert.strictEqual(res.status, 403, JSON.stringify(res.body));
    pass('Disabling hourly blocks new bookings and keeps existing ones');

    // Group booking rejects disabled hourly type.
    const groupDisabled = await request('POST', '/api/v1/groups', {
      group_name: 'Hourly Disabled', planned_start_date: sdDay, planned_end_date: isoDay(10),
      booking_type: 'hourly',
      rooms: [{ room_type_id: roomType.id, guest_name: 'G1', hourly_hours: 2 }]
    });
    assert.notStrictEqual(groupDisabled.status, 200);
    const disabledGroupRows = await db.all("SELECT id FROM group_reservations WHERE group_name = 'Hourly Disabled'");
    assert.strictEqual(disabledGroupRows.length, 0);
    pass('Group booking rejects disabled hourly slots');

    // Group same-day booking works when enabled.
    const groupSameDay = await request('POST', '/api/v1/groups', {
      group_name: 'SameDay Group', planned_start_date: sdDay, planned_end_date: sdDay,
      rooms: [{ room_type_id: roomType.id, guest_name: 'SD Guest', booking_type: 'same_day' }]
    });
    assert.ok([200, 201].includes(groupSameDay.status), JSON.stringify(groupSameDay.body));
    const grSlot = await db.get('SELECT * FROM group_room_reservations WHERE group_id = ?', [groupSameDay.body.groupId]);
    assert.strictEqual(grSlot.booking_type, 'same_day');
    assert.ok(grSlot.check_in_at && grSlot.check_out_at);
    pass('Group same-day booking stores timestamps and type');

    // Website sync rejects disabled hourly type.
    const websiteSync = require('../server/services/website-sync');
    const syncResult = await websiteSync.receiveReservation(propertyId, {
      booking_type: 'hourly', pms_room_type_id: roomType.id, room_type_name: roomType.name,
      check_in: isoDay(12), hours: 8, guest: { name: 'Web Guest', phone: '9000000041' }
    }).catch(err => ({ accepted: false, error: err.message }));
    assert.strictEqual(syncResult.accepted, false);
    pass('Website booking cannot bypass disabled types');

    // Migration metadata includes new columns.
    const flat = JSON.stringify(migrations.COLUMNS || migrations.columns || []);
    ['hourly_stay_enabled', 'same_day_enabled', 'hourly_base_price', 'same_day_rate', 'booking_type', 'check_in_at'].forEach(col => {
      assert.ok(flat.includes(col), `Migration must include ${col}`);
    });
    pass('Migration metadata is additive with new columns');

    console.log(`ALL ${passCount} BOOKING TYPE TESTS PASSED`);
  } finally {
    server.close();
  }
}

main().catch(err => {
  console.error('Booking types test failed:', err.message);
  if (err.stack) console.error(err.stack.split('\n').slice(0, 8).join('\n'));
  process.exitCode = 1;
}).then(() => {
  setTimeout(() => process.exit(process.exitCode || 0), 200);
});
