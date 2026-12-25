// Nexuzy Booking → Nexuzy PMS integration acceptance tests.
//
// The real flow is: the website queues a signed "reservation.request", the PMS
// polls and pulls it, re-checks availability and writes a reservation. Here the
// inbound handler is exercised directly with the same payload shape, so the
// booking rules and the staff notification inbox are verified without needing
// a live PHP website.
//
// Covers:
//  - an unpaid website request becomes a tentative PMS booking (shows up)
//  - every website booking raises a staff notification
//  - a direct front-desk booking raises a notification too
//  - duplicate event delivery does not duplicate the booking or the alert
//  - a request with no availability is rejected and alerted

const path = require('path');
process.env.DB_PATH = process.env.DB_PATH || path.join(__dirname, '..', 'data', 'test-website-integration.db');

const assert = require('assert');
const http = require('http');
const app = require('../server/app');
const runSeed = require('../server/db/seed');
const db = require('../server/config/database');
const sync = require('../server/services/website-sync');

let server;
let baseUrl;
let token = '';
let propertyId = '';

function request(method, urlPath, body = null, bearer = token) {
  return new Promise((resolve, reject) => {
    const url = new URL(urlPath, baseUrl);
    const headers = { 'Content-Type': 'application/json' };
    if (bearer) headers.Authorization = `Bearer ${bearer}`;
    const req = http.request(url, { method, headers }, (res) => {
      let data = '';
      res.on('data', (chunk) => data += chunk);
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

function isoDay(offset = 0) {
  const date = new Date();
  date.setUTCDate(date.getUTCDate() + offset);
  return date.toISOString().slice(0, 10);
}

async function run() {
  console.log('========================================================');
  console.log('  Nexuzy Booking <-> Nexuzy PMS integration tests       ');
  console.log('========================================================\n');

  await runSeed({ force: true });
  server = app.listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;

  try {
    const login = await request('POST', '/api/v1/auth/login', { username: 'admin', password: 'admin123' }, '');
    assert.strictEqual(login.status, 200, JSON.stringify(login.body));
    token = login.body.token;
    propertyId = login.body.user.property_id;

    const roomType = await db.get('SELECT * FROM room_types WHERE property_id = ? ORDER BY base_rate ASC LIMIT 1', [propertyId]);
    assert.ok(roomType, 'A seeded room type is required');

    // The PMS side of the connection is enabled for reservations. No secret is
    // needed: the inbound path is what an already-connected hotel receives.
    await sync.ensureConfig(propertyId);
    await sync.saveConfig(propertyId, {
      is_enabled: 0,
      reservation_enabled: 1,
      payment_enabled: 1,
      availability_enabled: 1
    });

    const payload = {
      connection_key: 'test-key',
      website_booking_id: 9001,
      request_reference: 'NXR-9001',
      booking_number: 'WB-9001',
      pms_room_type_id: roomType.id,
      room_type_name: roomType.name,
      check_in: isoDay(30),
      check_out: isoDay(32),
      nights: 2,
      rooms: 1,
      adults: 2,
      children: 0,
      rate_per_night: Number(roomType.base_rate) || 2000,
      total_amount: 5000,
      advance_amount: 0,
      paid_amount: 0,
      currency: 'INR',
      booking_method: 'reserve',
      mode: 'guest',
      special_requests: 'Higher floor if possible',
      guest: {
        name: 'Website Guest',
        email: 'website.guest@example.com',
        phone: '9876500022',
        address: null,
        city: null,
        country: 'India',
        gstin: null
      },
      payments: [],
      website_url: 'https://booking.example.com'
    };

    // 1. Unpaid website request is accepted as a tentative booking.
    const inbound = await sync.handleEvent(propertyId, {
      event_id: 'evt-website-1',
      type: 'reservation.request',
      payload
    });
    assert.strictEqual(inbound.accepted, true, JSON.stringify(inbound));
    const reservation = await db.get('SELECT * FROM reservations WHERE id = ?', [inbound.reservationId]);
    assert.ok(reservation, 'Website booking must be stored in the PMS');
    assert.strictEqual(reservation.booking_source, 'website');
    assert.strictEqual(reservation.status, 'tentative', 'Unpaid request waits for hotel confirmation');
    assert.strictEqual(reservation.payment_status, 'unpaid');
    assert.strictEqual(Number(reservation.paid_amount || reservation.deposit_paid || 0), 0);
    console.log('✔ Test 1: unpaid website booking appears in the PMS as tentative/unpaid');

    // The reservations screen must list it without any filter.
    const listed = await request('GET', '/api/v1/reservations');
    const row = (listed.body.reservations || []).find((r) => r.id === reservation.id);
    assert.ok(row, 'Website booking must appear in the reservations list');
    assert.strictEqual(row.booking_source, 'website');
    console.log('✔ Test 2: the unpaid website booking is visible in the reservations list');

    // Multi-room bookings remain one linked reservation, but consume every
    // requested room in PMS availability instead of being counted as one row.
    const multiRoom = await sync.handleEvent(propertyId, {
      event_id: 'evt-website-3-rooms',
      type: 'reservation.request',
      payload: { ...payload, website_booking_id: 9003, request_reference: 'NXR-9003', booking_number: 'WB-9003', rooms: 3 }
    });
    assert.strictEqual(multiRoom.accepted, true, JSON.stringify(multiRoom));
    const multiRoomRow = await db.get('SELECT room_count FROM reservations WHERE id = ?', [multiRoom.reservationId]);
    assert.strictEqual(Number(multiRoomRow.room_count), 3, 'The PMS reservation must preserve the website room count');
    const roomUsage = await db.get(
      `SELECT SUM(CASE WHEN COALESCE(room_count, 1) < 1 THEN 1 ELSE room_count END) AS used FROM reservations
       WHERE property_id = ? AND room_type_id = ? AND check_in_date < ? AND check_out_date > ?
         AND status IN ('tentative','awaiting_advance','confirmed','partially_paid','fully_prepaid','checked_in')`,
      [propertyId, roomType.id, payload.check_out, payload.check_in]
    );
    assert.ok(Number(roomUsage.used) >= 4, 'Availability usage must include all rooms from multi-room reservations');
    console.log('✔ Test 2a: a multi-room website booking is represented and consumes all its requested rooms');

    // Booking management must show every room the booking holds, not only the
    // primary assigned_room_id that a 2- or 3-room booking used to expose.
    const allocationCount = await db.get(
      "SELECT COUNT(*) AS total FROM room_allocations WHERE reservation_id = ? AND allocation_status IN ('assigned','checked_in')",
      [multiRoom.reservationId]
    );
    const listedMulti = await request('GET', '/api/v1/reservations');
    const multiRow = (listedMulti.body.reservations || []).find((row) => row.id === multiRoom.reservationId);
    assert.ok(multiRow, 'The multi-room booking must appear in the reservations list');
    if (Number(allocationCount.total) > 0) {
      assert.ok(multiRow.room_numbers, 'A multi-room booking must expose all of its assigned rooms');
      assert.strictEqual(
        multiRow.room_numbers.split(',').length,
        Number(allocationCount.total),
        'Every assigned room must be listed in booking management'
      );
    }
    console.log('✔ Test 2b: booking management exposes every assigned room of a multi-room booking');

    // A shared email or phone must never merge two different guests. Each
    // booking keeps the name it was made with, and a website re-send repairs a
    // booking that was pointed at another guest's record by the old code.
    const guestDates = { check_in: isoDay(100), check_out: isoDay(102) };
    const sharedGuest = { ...payload.guest, email: 'shared.family@example.com', phone: '9876500033' };
    const bookingA = await sync.handleEvent(propertyId, {
      event_id: 'evt-guest-a',
      type: 'reservation.request',
      payload: {
        ...payload, ...guestDates, rooms: 1,
        website_booking_id: 9101, request_reference: 'NXR-9101', booking_number: 'WB-9101',
        guest: { ...sharedGuest, name: 'Joy' }
      }
    });
    const bookingB = await sync.handleEvent(propertyId, {
      event_id: 'evt-guest-b',
      type: 'reservation.request',
      payload: {
        ...payload, ...guestDates, rooms: 1,
        website_booking_id: 9102, request_reference: 'NXR-9102', booking_number: 'WB-9102',
        guest: { ...sharedGuest, name: 'Diya Nath' }
      }
    });
    assert.strictEqual(bookingA.accepted, true, JSON.stringify(bookingA));
    assert.strictEqual(bookingB.accepted, true, JSON.stringify(bookingB));
    const sharedGuests = await db.all(
      'SELECT id, first_name FROM guests WHERE property_id = ? AND lower(email) = ?',
      [propertyId, 'shared.family@example.com']
    );
    assert.strictEqual(sharedGuests.length, 2, 'Two different names on one email must stay two guest records');
    const reservationA = await db.get('SELECT guest_id FROM reservations WHERE id = ?', [bookingA.reservationId]);
    const reservationB = await db.get('SELECT guest_id FROM reservations WHERE id = ?', [bookingB.reservationId]);
    assert.notStrictEqual(reservationB.guest_id, reservationA.guest_id, 'A later booking must not reuse another guest record');

    // Simulate the old rewrite: both reservations on one guest record, then a
    // website re-send must restore the booking's own guest.
    await db.run('UPDATE reservations SET guest_id = ? WHERE id = ?', [reservationA.guest_id, bookingB.reservationId]);
    const resend = await sync.handleEvent(propertyId, {
      event_id: 'evt-guest-b-again',
      type: 'reservation.request',
      payload: {
        ...payload, ...guestDates, rooms: 1,
        website_booking_id: 9102, request_reference: 'NXR-9102', booking_number: 'WB-9102',
        guest: { ...sharedGuest, name: 'Diya Nath' }
      }
    });
    assert.strictEqual(resend.duplicate, true);
    const repaired = await db.get(
      'SELECT g.first_name, g.last_name FROM reservations r JOIN guests g ON g.id = r.guest_id WHERE r.id = ?',
      [bookingB.reservationId]
    );
    assert.strictEqual(`${repaired.first_name} ${repaired.last_name}`.trim(), 'Diya Nath',
      'A re-sent booking must point at the guest record for its own name');
    console.log('✔ Test 2c: a shared email keeps each booking\'s own guest name and re-sync repairs it');

    // 1b. A website booking with a date-adjusted price keeps the website room
    // rent, GST and total in the PMS. A later website re-send repairs the price
    // of an existing reservation instead of keeping the standard-rate amount.
    const adjustedDates = { check_in: isoDay(200), check_out: isoDay(202) };
    const adjustedPayload = {
      ...payload,
      ...adjustedDates,
      website_booking_id: 9005,
      request_reference: 'NXR-9005',
      booking_number: 'WB-9005',
      rate_per_night: 2250,
      room_total: 4500,
      original_room_total: 4000,
      website_price_adjustment: 500,
      discount_total: 0,
      tax_total: 180,
      tax_rate: 4,
      total_amount: 4680
    };
    const adjusted = await sync.handleEvent(propertyId, {
      event_id: 'evt-website-adjusted',
      type: 'reservation.request',
      payload: adjustedPayload
    });
    assert.strictEqual(adjusted.accepted, true, JSON.stringify(adjusted));
    const priced = await db.get('SELECT * FROM reservations WHERE id = ?', [adjusted.reservationId]);
    assert.strictEqual(Number(priced.total_amount), 4680, 'PMS reservation total must match the website total');
    assert.strictEqual(Number(priced.rate_per_night), 2250, 'PMS nightly rate must use the website average room rate');
    const pricedSnapshot = JSON.parse(priced.tax_snapshot || '{}');
    assert.strictEqual(Number(pricedSnapshot.room_total), 4500, 'PMS snapshot must keep the website room rent');
    assert.strictEqual(Number(pricedSnapshot.gst_amount), 180, 'PMS snapshot must keep the website GST');

    // Simulate an older reservation with the wrong standard-rate values, then
    // re-send the website booking: the price must be repaired.
    await db.run(
      "UPDATE reservations SET total_amount = 4000, rate_per_night = 2000, tax_snapshot = '{}' WHERE id = ?",
      [adjusted.reservationId]
    );
    const resendAdjusted = await sync.handleEvent(propertyId, {
      event_id: 'evt-website-adjusted-resend',
      type: 'reservation.request',
      payload: adjustedPayload
    });
    assert.strictEqual(resendAdjusted.duplicate, true, 'The re-sent booking must not create a second reservation');
    const repairedPrice = await db.get('SELECT * FROM reservations WHERE id = ?', [adjusted.reservationId]);
    assert.strictEqual(Number(repairedPrice.total_amount), 4680, 'Re-sync must repair the reservation total');
    assert.strictEqual(Number(repairedPrice.rate_per_night), 2250, 'Re-sync must repair the reservation nightly rate');
    const repairedSnapshot = JSON.parse(repairedPrice.tax_snapshot || '{}');
    assert.strictEqual(Number(repairedSnapshot.gst_amount), 180, 'Re-sync must repair the GST snapshot');
    console.log('✔ Test 1b: website date-adjusted price is stored in PMS and repaired on re-sync');

    // 2. Every website booking raises a staff notification.
    const inbox = await request('GET', '/api/v1/notifications');
    assert.strictEqual(inbox.status, 200, JSON.stringify(inbox.body));
    const alert = (inbox.body.notifications || []).find((n) => n.entity_id === reservation.id);
    assert.ok(alert, 'A website booking must raise a notification');
    assert.strictEqual(alert.type, 'booking.website');
    assert.strictEqual(alert.severity, 'warning', 'An unpaid request is a warning, not a success');
    assert.ok(/unpaid/i.test(alert.title), `Title should say unpaid, got ${alert.title}`);
    assert.ok(alert.metadata && alert.metadata.payment_status === 'unpaid');
    assert.ok(Number(inbox.body.unread) >= 1, 'Unread count must include the alert');
    console.log('✔ Test 3: the website booking raises an unread staff notification');

    // 3. Idempotent delivery: the same event never duplicates booking or alert.
    const replay = await sync.handleEvent(propertyId, {
      event_id: 'evt-website-1',
      type: 'reservation.request',
      payload
    });
    assert.strictEqual(replay.accepted, true);
    assert.strictEqual(replay.duplicate, true);
    const duplicates = await db.get(
      'SELECT COUNT(*) AS total FROM reservations WHERE property_id = ? AND website_booking_id = ?',
      [propertyId, String(payload.website_booking_id)]
    );
    assert.strictEqual(Number(duplicates.total), 1, 'A replayed event must not create a second booking');
    const alertsForReservation = await db.get(
      "SELECT COUNT(*) AS total FROM notifications WHERE property_id = ? AND entity_type = 'reservation' AND entity_id = ?",
      [propertyId, reservation.id]
    );
    assert.strictEqual(Number(alertsForReservation.total), 1, 'A replayed event must not duplicate the alert');
    console.log('✔ Test 4: duplicate delivery is idempotent for booking and notification');

    // 4. Marking read updates the unread count.
    const before = Number((await request('GET', '/api/v1/notifications')).body.unread);
    const read = await request('POST', `/api/v1/notifications/${alert.id}/read`, {});
    assert.strictEqual(read.status, 200, JSON.stringify(read.body));
    assert.strictEqual(Number(read.body.unread), before - 1);
    const readAll = await request('POST', '/api/v1/notifications/read-all', {});
    assert.strictEqual(readAll.status, 200);
    assert.strictEqual(Number(readAll.body.unread), 0);
    console.log('✔ Test 5: notification read and read-all work per property');

    // 5. A front-desk booking also notifies staff.
    const direct = await request('POST', '/api/v1/reservations', {
      guest_data: { full_name: 'Front Desk Guest', phone: '9876500033' },
      check_in_date: isoDay(40),
      check_out_date: isoDay(41),
      room_type_id: roomType.id,
      rate_per_night: 1800,
      deposit_amount: 0,
      deposit_method: 'cash'
    });
    assert.strictEqual(direct.status, 200, JSON.stringify(direct.body));
    const directAlerts = await request('GET', '/api/v1/notifications');
    const directAlert = (directAlerts.body.notifications || [])
      .find((n) => n.entity_id === direct.body.reservationId);
    assert.ok(directAlert, 'A front-desk booking must raise a notification');
    assert.strictEqual(directAlert.type, 'booking.new');
    console.log('✔ Test 6: a front-desk booking raises its own notification');

    // 6. No availability is rejected by the PMS and alerted.
    const oversold = await sync.handleEvent(propertyId, {
      event_id: 'evt-website-2',
      type: 'reservation.request',
      payload: { ...payload, website_booking_id: 9002, booking_number: 'WB-9002', request_reference: 'NXR-9002', rooms: 500 }
    });
    assert.strictEqual(oversold.accepted, false);
    assert.strictEqual(oversold.error, 'no_availability');
    const rejected = await db.get(
      "SELECT * FROM notifications WHERE property_id = ? AND type = 'booking.website_rejected' ORDER BY created_at DESC LIMIT 1",
      [propertyId]
    );
    assert.ok(rejected, 'A rejected website request must alert the hotel');
    assert.strictEqual(rejected.severity, 'critical');
    console.log('✔ Test 7: an overbooked website request is rejected and alerted');

    // 7. The inbox is scoped to the property.
    const otherProperty = 'prop-not-this-hotel';
    await db.run(
      `INSERT INTO properties (id, name, address, city, state, gstin)
       VALUES (?, 'Other Hotel', '2 Other Road', 'Pune', 'MH', '27AAAAA0000A1Z5')`,
      [otherProperty]
    ).catch(() => {});
    await db.run(
      `INSERT INTO notifications (id, property_id, type, title, severity, is_read)
       VALUES ('ntf-other', ?, 'booking.new', 'Other hotel alert', 'info', 0)`,
      [otherProperty]
    ).catch(() => {});
    const scoped = await request('GET', '/api/v1/notifications');
    assert.ok(!(scoped.body.notifications || []).some((n) => n.id === 'ntf-other'), 'Other properties must never leak into the inbox');
    console.log('✔ Test 8: notifications are isolated per property');

    // 8. A Both room is one physical room, never counted twice.
    await db.run(
      `INSERT INTO room_types (id, property_id, name, code, base_rate, max_occupancy)
       VALUES ('dp-test-type', ?, 'Demand Count Type', 'DPT', 1500, 2)`,
      [propertyId]
    );
    const bothType = { id: 'dp-test-type' };
    await db.run(
      `INSERT INTO rooms (id, property_id, room_number, room_type_id, operational_status, ac_type, cooling_capability)
       VALUES ('dp-test-both-1', ?, 'DP-B1', ?, 'available', 'ac', 'both')`,
      [propertyId, bothType.id]
    );
    await db.run(
      `INSERT INTO rooms (id, property_id, room_number, room_type_id, operational_status, ac_type, cooling_capability)
       VALUES ('dp-test-both-2', ?, 'DP-B2', ?, 'available', 'non_ac', 'both')`,
      [propertyId, bothType.id]
    );
    await db.run(
      `INSERT INTO rooms (id, property_id, room_number, room_type_id, operational_status, ac_type, cooling_capability)
       VALUES ('dp-test-ac-1', ?, 'DP-A1', ?, 'available', 'ac', 'ac')`,
      [propertyId, bothType.id]
    );
    const counted = (await sync.roomCountsByType(propertyId)).get(bothType.id);
    assert.ok(counted, 'The category must appear in the count');
    assert.strictEqual(counted.both, 2, JSON.stringify(counted));
    assert.strictEqual(counted.ac, 3, JSON.stringify(counted));
    assert.strictEqual(counted.non_ac, 2, JSON.stringify(counted));
    // ac = 1 AC room + 2 Both = 3, non_ac = 2 Both. The two Both rooms are
    // shared, so the category holds 3 physical rooms, not 5.
    assert.strictEqual(counted.physical, 3, JSON.stringify(counted));
    const realRooms = await db.get(
      'SELECT COUNT(*) AS n FROM rooms WHERE property_id = ? AND room_type_id = ?',
      [propertyId, bothType.id]
    );
    assert.strictEqual(counted.physical, Number(realRooms.n), 'physical must equal the real room rows');
    console.log('✔ Test 9: a Both room counts once as a physical room');

    console.log('\n✔ 9 integration test groups passed');
  } catch (err) {
    console.error('\n✗ Website integration test failed:', err.message);
    if (err.stack) console.error(err.stack);
    process.exitCode = 1;
  } finally {
    if (server) server.close();
  }
}

run();
