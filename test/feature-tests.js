// Nexuzy PMS — KDS guest instructions, OTA booking management and local tax.
// Runs against an isolated database so it never touches hotel data.

const path = require('path');
process.env.NODE_ENV = 'test';
process.env.DB_PATH = process.env.DB_PATH || path.join(__dirname, '..', 'data', 'test-features.db');

const assert = require('assert');
const http = require('http');

const app = require('../server/app');
const db = require('../server/config/database');
const runSeed = require('../server/db/seed');
const { computeLocalTax, eligibleGuestCount } = require('../server/services/tax');
const network = require('../server/modules/network/service');

let server;
let baseUrl;
let adminToken = '';

function request(method, urlPath, body = null, bearer = adminToken, extraHeaders = {}) {
  return new Promise((resolve, reject) => {
    const url = new URL(urlPath, baseUrl);
    const headers = { 'Content-Type': 'application/json', ...extraHeaders };
    if (bearer) headers.Authorization = `Bearer ${bearer}`;
    const req = http.request(url, { method, headers }, (res) => {
      let data = '';
      res.on('data', chunk => { data += chunk; });
      res.on('end', () => {
        try {
          resolve({ status: res.statusCode, body: JSON.parse(data) });
        } catch (err) {
          resolve({ status: res.statusCode, body: data });
        }
      });
    });
    req.on('error', reject);
    if (body) req.write(JSON.stringify(body));
    req.end();
  });
}

async function login(username, password) {
  const res = await request('POST', '/api/v1/auth/login', { username, password }, '');
  assert.strictEqual(res.status, 200, `Login for ${username}: ${JSON.stringify(res.body)}`);
  return res.body.token;
}

function baseLocalTaxConfig(overrides = {}) {
  return {
    local_tax_amount: 50,
    local_tax_max_guests: 0,
    local_tax_calculation_type: 'per_person_per_night',
    local_tax_rounding_mode: 'none',
    ...overrides
  };
}

function testLocalTaxCalculations() {
  const config = baseLocalTaxConfig({ local_tax_max_guests: 2 });
  const scenario = { rooms: 2, guests: 4, nights: 3, roomTariff: 10000 };

  assert.strictEqual(computeLocalTax({ ...config, local_tax_calculation_type: 'fixed_per_room_per_day' }, scenario).total, 300, 'Fixed per day (per room)');
  assert.strictEqual(computeLocalTax({ ...config, local_tax_calculation_type: 'fixed_per_room_per_night' }, scenario).total, 300, 'Fixed per room per night');
  assert.strictEqual(computeLocalTax({ ...config, local_tax_calculation_type: 'fixed_per_person_per_stay' }, scenario).total, 200, 'Per person per stay');
  assert.strictEqual(computeLocalTax({ ...config, local_tax_calculation_type: 'per_person_per_night' }, scenario).total, 600, 'Per person per night');
  assert.strictEqual(computeLocalTax({ ...config, local_tax_calculation_type: 'fixed_per_booking' }, scenario).total, 50, 'Fixed per booking');
  assert.strictEqual(computeLocalTax({ ...config, local_tax_amount: 2, local_tax_calculation_type: 'percent_of_room_tariff' }, scenario).total, 200, 'Percentage of room tariff');

  // 0 = all guests; a positive limit applies per room and never exceeds occupancy.
  assert.strictEqual(eligibleGuestCount(4, 2, 0), 4);
  assert.strictEqual(eligibleGuestCount(4, 2, 2), 4);
  assert.strictEqual(eligibleGuestCount(6, 2, 2), 4);
  assert.strictEqual(eligibleGuestCount(1, 2, 2), 1);

  // Rounding modes.
  const fraction = computeLocalTax({ ...baseLocalTaxConfig({ local_tax_amount: 33.335, local_tax_calculation_type: 'fixed_per_booking' }), local_tax_rounding_mode: 'none' }, { rooms: 1, guests: 1, nights: 1 }).total;
  assert.strictEqual(fraction, 33.34, 'No rounding keeps monetary precision');
  const rounded = computeLocalTax({ ...baseLocalTaxConfig({ local_tax_amount: 33.335, local_tax_calculation_type: 'fixed_per_booking' }), local_tax_rounding_mode: 'round_individual' }, { rooms: 1, guests: 1, nights: 1 }).total;
  assert.strictEqual(rounded, 33, 'Round individual tax amount');
}

async function main() {
  console.log('========================================================');
  console.log('  Nexuzy PMS — KDS Notes, OTA Bookings & Local Tax Tests');
  console.log('========================================================\n');

  // LAN reachability must not depend on the router brand. Addresses handed out
  // by common home, hotel, hotspot and CGNAT routers are all accepted.
  for (const address of ['192.168.1.25', '10.0.4.8', '172.20.10.3', '169.254.12.9', '100.64.7.20']) {
    assert.strictEqual(network.isPrivateIp(address), true, `${address} must be treated as a private LAN address`);
  }
  for (const address of ['8.8.8.8', '1.1.1.1', '203.0.113.10']) {
    assert.strictEqual(network.isPrivateIp(address), false, `${address} must stay blocked`);
  }
  assert.strictEqual(network.isPrivateIp('::ffff:192.168.1.25'), true, 'IPv4-mapped LAN clients are accepted');
  console.log('✔ LAN accepts private addresses from any router and still blocks public clients');

  await runSeed({ force: true });

  server = app.listen(0);
  await new Promise(resolve => server.once('listening', resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;

  try {
    adminToken = await login('admin', 'admin123');

    // ---------------------------------------------------------
    // Local tax calculation types (pure calculation)
    // ---------------------------------------------------------
    testLocalTaxCalculations();
    console.log('✔ All six local tax calculation types and rounding modes calculate correctly');

    // ---------------------------------------------------------
    // Local tax configuration persistence
    // ---------------------------------------------------------
    const savedConfig = await request('PATCH', '/api/v1/settings/property', {
      local_tax_enabled: true,
      local_tax_name: 'Tourism Tax',
      local_tax_amount: 50,
      local_tax_max_guests: 2,
      local_tax_calculation_type: 'fixed_per_room_per_day',
      local_tax_rounding_mode: 'none',
      restaurant_tax_enabled: false
    });
    assert.strictEqual(savedConfig.status, 200, JSON.stringify(savedConfig.body));
    assert.strictEqual(savedConfig.body.property.local_tax_calculation_type, 'fixed_per_room_per_day');
    assert.strictEqual(savedConfig.body.property.local_tax_rounding_mode, 'none');
    assert.strictEqual(savedConfig.body.property.local_tax_start_date, undefined, 'Obsolete start date must be gone');
    assert.strictEqual(savedConfig.body.property.local_tax_end_date, undefined, 'Obsolete end date must be gone');

    const badType = await request('PATCH', '/api/v1/settings/property', {
      local_tax_calculation_type: 'made_up_type'
    });
    assert.strictEqual(badType.status, 400, 'Unknown calculation type must be rejected');
    console.log('✔ Local tax settings persist, obsolete date fields are removed and invalid types are rejected');

    // ---------------------------------------------------------
    // OTA booking creation and financials
    // ---------------------------------------------------------
    const paymentsBaseline = await db.get('SELECT COUNT(*) AS count FROM payments');
    const otaBooking = await request('POST', '/api/v1/reservations', {
      guest_data: {
        first_name: 'Aarav', last_name: 'Sharma', phone: '+91 90000 12345',
        email: 'aarav@example.com', address: '12 MG Road', country: 'India'
      },
      check_in_date: '2027-02-01',
      check_out_date: '2027-02-04',
      room_type_id: 'rt-std-deluxe',
      rate_per_night: 1000,
      room_count: 2,
      adult_count: 4,
      child_count: 0,
      booking_source: 'makemytrip',
      ota_reference: 'MMT123456789',
      ota_booking_status: 'confirmed',
      ota_booking_date: '2027-01-15',
      ota_payment_status: 'paid_to_ota',
      ota_paid_amount: 5000,
      hotel_received_amount: 0,
      ota_commission_type: 'percentage',
      ota_commission_rate: 15,
      special_requests: 'High floor if possible',
      internal_notes: 'VIP referral'
    });
    assert.strictEqual(otaBooking.status, 200, JSON.stringify(otaBooking.body));

    const otaReservation = otaBooking.body.reservation;
    assert.strictEqual(otaReservation.booking_source, 'makemytrip');
    assert.strictEqual(otaReservation.ota_reference, 'MMT123456789');
    assert.strictEqual(Number(otaReservation.room_count), 2);
    // 2 rooms x 3 nights x ₹1000 = ₹6000, plus 12% GST = ₹6720.
    assert.strictEqual(Number(otaReservation.total_amount), 6720);
    assert.strictEqual(Number(otaReservation.ota_commission_amount), 1008, '15% OTA commission');
    assert.strictEqual(Number(otaReservation.expected_settlement), 5712, 'Expected settlement after commission');
    assert.strictEqual(Number(otaReservation.ota_paid_amount), 5000);
    assert.strictEqual(Number(otaReservation.hotel_received_amount), 0);
    // Local tax estimate: ₹50 x 2 rooms x 3 nights = ₹300.
    assert.strictEqual(Number(otaReservation.local_tax_estimate), 300);
    assert.strictEqual(otaBooking.body.localTax.amount, 300);

    const paymentsAfterBooking = await db.get('SELECT COUNT(*) AS count FROM payments');
    assert.strictEqual(
      Number(paymentsAfterBooking.count), Number(paymentsBaseline.count),
      'An OTA booking must not create a guest cash payment'
    );
    console.log('✔ OTA booking saves source/reference, blocks fake cash and computes commission and settlement');

    // ---------------------------------------------------------
    // OTA money logic: prepaid bookings never ask the hotel for money
    // ---------------------------------------------------------
    assert.strictEqual(
      otaReservation.payment_status, 'fully_prepaid',
      'A booking paid in full to the OTA is settled and must not ask the hotel for an advance'
    );
    const autoPaid = await request('POST', '/api/v1/reservations', {
      guest_data: { first_name: 'AutoPaid', phone: '+91 90000 55555' },
      check_in_date: '2027-04-10',
      check_out_date: '2027-04-12',
      room_type_id: 'rt-std-deluxe',
      rate_per_night: 1000,
      booking_source: 'goibibo',
      ota_reference: 'GO-AUTO-PAID-1',
      ota_payment_status: 'paid_to_ota'
    });
    assert.strictEqual(autoPaid.status, 200, JSON.stringify(autoPaid.body));
    assert.strictEqual(
      Number(autoPaid.body.reservation.ota_paid_amount),
      Number(autoPaid.body.reservation.total_amount),
      'Choosing "paid to OTA" fills the collected amount with the booking total'
    );
    assert.strictEqual(autoPaid.body.reservation.payment_status, 'fully_prepaid');

    const payAtHotel = await request('POST', '/api/v1/reservations', {
      guest_data: { first_name: 'PayHotel', phone: '+91 90000 66666' },
      check_in_date: '2027-04-20',
      check_out_date: '2027-04-22',
      room_type_id: 'rt-std-deluxe',
      rate_per_night: 1000,
      booking_source: 'agoda',
      ota_reference: 'AG-PAY-HOTEL-1',
      ota_payment_status: 'pay_at_hotel'
    });
    assert.strictEqual(payAtHotel.status, 200, JSON.stringify(payAtHotel.body));
    assert.strictEqual(
      payAtHotel.body.reservation.payment_status, 'unpaid',
      'A pay-at-hotel OTA booking still needs the hotel advance/payment'
    );
    console.log('✔ OTA prepaid bookings collect nothing at the hotel; pay-at-hotel keeps the advance flow');

    // ---------------------------------------------------------
    // OTA edit form (PATCH) updates the right columns and re-derives money
    // ---------------------------------------------------------
    const fixedEdit = await request('PATCH', `/api/v1/reservations/${otaReservation.id}`, {
      ota_reference: 'MMT987654321',
      ota_booking_status: 'modified',
      ota_booking_date: '2027-01-16',
      ota_payment_status: 'partially_paid',
      ota_paid_amount: 3000,
      hotel_received_amount: 1000,
      ota_commission_type: 'fixed',
      ota_commission_rate: 0,
      ota_commission_amount: 500,
      hotel_collection_status: 'partially_received',
      ota_payment_method: 'upi',
      ota_payment_reference: 'UPI-OTA-1',
      ota_payment_date: '2027-01-20',
      ota_booking_notes: 'Changed dates on the extranet',
      internal_notes: 'Verified with OTA partner',
      confirm_change: true
    });
    assert.strictEqual(fixedEdit.status, 200, JSON.stringify(fixedEdit.body));
    const fixedRow = (await db.get('SELECT * FROM reservations WHERE id = ?', [otaReservation.id]));
    assert.strictEqual(fixedRow.ota_reference, 'MMT987654321');
    assert.strictEqual(fixedRow.ota_booking_status, 'modified');
    assert.strictEqual(fixedRow.ota_payment_status, 'partially_paid');
    assert.strictEqual(fixedRow.ota_commission_type, 'fixed');
    assert.strictEqual(Number(fixedRow.ota_commission_amount), 500, 'Fixed commission replaces the percentage');
    assert.strictEqual(Number(fixedRow.expected_settlement), 6220, 'Expected settlement uses the fixed commission');
    assert.strictEqual(Number(fixedRow.ota_paid_amount), 3000);
    assert.strictEqual(Number(fixedRow.hotel_received_amount), 1000);
    assert.strictEqual(fixedRow.hotel_collection_status, 'partially_received');
    assert.strictEqual(fixedRow.ota_payment_method, 'upi');
    assert.strictEqual(fixedRow.ota_payment_reference, 'UPI-OTA-1');
    assert.strictEqual(fixedRow.ota_payment_date, '2027-01-20');
    assert.ok(String(fixedRow.ota_booking_notes).includes('extranet'));

    const percentEdit = await request('PATCH', `/api/v1/reservations/${otaReservation.id}`, {
      ota_commission_type: 'percentage',
      ota_commission_rate: 10,
      ota_commission_amount: 0,
      confirm_change: true
    });
    assert.strictEqual(percentEdit.status, 200, JSON.stringify(percentEdit.body));
    const percentRow = await db.get('SELECT * FROM reservations WHERE id = ?', [otaReservation.id]);
    assert.strictEqual(Number(percentRow.ota_commission_amount), 672, '10% of the ₹6720 booking total');
    assert.strictEqual(Number(percentRow.expected_settlement), 6048);

    // Leave the booking on the original 15% deal so the settlement and report
    // tests below keep checking the same expectations.
    const restored = await request('PATCH', `/api/v1/reservations/${otaReservation.id}`, {
      ota_commission_type: 'percentage',
      ota_commission_rate: 15,
      ota_commission_amount: 0,
      confirm_change: true
    });
    assert.strictEqual(restored.status, 200, JSON.stringify(restored.body));
    const restoredRow = await db.get('SELECT * FROM reservations WHERE id = ?', [otaReservation.id]);
    assert.strictEqual(Number(restoredRow.ota_commission_amount), 1008);
    assert.strictEqual(Number(restoredRow.expected_settlement), 5712);

    const badReference = await request('PATCH', `/api/v1/reservations/${otaReservation.id}`, {
      ota_reference: '   ', confirm_change: true
    });
    assert.strictEqual(badReference.status, 400, 'An empty OTA reference is rejected on edit');

    const negativePaid = await request('PATCH', `/api/v1/reservations/${otaReservation.id}`, {
      ota_paid_amount: -100, confirm_change: true
    });
    assert.strictEqual(negativePaid.status, 400, 'Negative OTA amounts are rejected on edit');
    console.log('✔ OTA edit PATCH updates reference, statuses, commission and paid amounts with validation');

    // ---------------------------------------------------------
    // Duplicate OTA references and validation
    // ---------------------------------------------------------
    const duplicate = await request('POST', '/api/v1/reservations', {
      guest_data: { first_name: 'Duplicate', phone: '+91 90000 22222' },
      check_in_date: '2027-03-01',
      check_out_date: '2027-03-02',
      room_type_id: 'rt-std-deluxe',
      rate_per_night: 1500,
      booking_source: 'makemytrip',
      ota_reference: '  mmt987654321  '
    });
    assert.strictEqual(duplicate.status, 409, 'Duplicate OTA reference must be rejected case/space-insensitively');

    const missingPlatform = await request('POST', '/api/v1/reservations', {
      guest_data: { first_name: 'NoPlatform', phone: '+91 90000 33333' },
      check_in_date: '2027-03-01',
      check_out_date: '2027-03-02',
      room_type_id: 'rt-std-deluxe',
      rate_per_night: 1500,
      booking_source: 'other_ota',
      ota_reference: 'YATRA-1',
      ota_platform_name: ''
    });
    assert.strictEqual(missingPlatform.status, 400, 'Other OTA requires a platform name');

    const missingReference = await request('POST', '/api/v1/reservations', {
      guest_data: { first_name: 'NoReference', phone: '+91 90000 44444' },
      check_in_date: '2027-03-01',
      check_out_date: '2027-03-02',
      room_type_id: 'rt-std-deluxe',
      rate_per_night: 1500,
      booking_source: 'booking_com'
    });
    assert.strictEqual(missingReference.status, 400, 'OTA reference is required for an OTA booking');

    const directBooking = await request('POST', '/api/v1/reservations', {
      guest_data: { first_name: 'Direct', phone: '+91 90000 66666' },
      check_in_date: '2027-03-05',
      check_out_date: '2027-03-06',
      room_type_id: 'rt-std-deluxe',
      rate_per_night: 1500,
      booking_source: 'direct'
    });
    assert.strictEqual(directBooking.status, 200, JSON.stringify(directBooking.body));
    assert.strictEqual(directBooking.body.otaReference, null, 'Direct bookings do not need an OTA reference');
    console.log('✔ Duplicate references, required references and Other OTA platform names are validated');

    // ---------------------------------------------------------
    // OTA settlement ledger and reporting
    // ---------------------------------------------------------
    const settlement = await request('POST', `/api/v1/reservations/${otaReservation.id}/ota-settlements`, {
      amount: 1000,
      settlement_date: '2027-02-10',
      reference: 'HDFC-OTA-991'
    });
    assert.strictEqual(settlement.status, 200, JSON.stringify(settlement.body));
    assert.strictEqual(Number(settlement.body.actual_settlement), 1000);
    assert.strictEqual(settlement.body.settlement_status, 'partially_settled');

    const paymentsAfter = await db.get('SELECT COUNT(*) AS count FROM payments');
    assert.strictEqual(
      Number(paymentsAfter.count), Number(paymentsBaseline.count),
      'An OTA settlement must never be recorded as a guest cash payment'
    );

    const fullSettlement = await request('POST', `/api/v1/reservations/${otaReservation.id}/ota-settlements`, {
      amount: 4712,
      settlement_date: '2027-02-11'
    });
    assert.strictEqual(fullSettlement.status, 200, JSON.stringify(fullSettlement.body));
    assert.strictEqual(Number(fullSettlement.body.actual_settlement), 5712);
    assert.strictEqual(fullSettlement.body.settlement_status, 'fully_settled');

    const summary = await request('GET', '/api/v1/reservations/ota/summary');
    assert.strictEqual(summary.status, 200, JSON.stringify(summary.body));
    assert.ok(Number(summary.body.totals.bookings) >= 1);
    assert.ok(summary.body.sources.some(s => s.booking_source === 'makemytrip'));

    const filtered = await request('GET', '/api/v1/reservations?ota_only=1&booking_source=makemytrip&ota_reference=MMT987654321');
    assert.strictEqual(filtered.status, 200);
    assert.strictEqual(filtered.body.reservations.length, 1, 'OTA reference filter must find the booking');
    assert.strictEqual(filtered.body.reservations[0].booking_source_label, 'MakeMyTrip');

    const report = await request('GET', '/api/v1/reports/ota?from=2027-01-01&to=2027-12-31');
    assert.strictEqual(report.status, 200, JSON.stringify(report.body));
    const mmt = report.body.sources.find(s => s.booking_source === 'makemytrip');
    assert.ok(mmt, 'MakeMyTrip must appear in the OTA report');
    assert.strictEqual(Number(mmt.gross_booking_value), 6720);
    assert.strictEqual(Number(mmt.commission), 1008);
    assert.strictEqual(Number(mmt.actual_settlement), 5712);
    assert.strictEqual(Number(mmt.outstanding_settlement), 0);
    console.log('✔ OTA settlements stay separate from guest payments and the OTA report reconciles');

    // ---------------------------------------------------------
    // OTA modification keeps history and revalidates the reference
    // ---------------------------------------------------------
    await db.run('UPDATE properties SET booking_edit_enabled = 1');
    const modified = await request('PATCH', `/api/v1/reservations/${otaReservation.id}`, {
      check_in_date: '2027-02-02',
      check_out_date: '2027-02-05',
      ota_reference: 'MMT123456790',
      ota_booking_status: 'modified',
      confirm_change: true
    });
    assert.strictEqual(modified.status, 200, JSON.stringify(modified.body));
    assert.strictEqual(modified.body.reservation.ota_reference, 'MMT123456790');
    assert.strictEqual(modified.body.reservation.ota_booking_status, 'modified');
    assert.strictEqual(Number(modified.body.reservation.total_amount), 6720, 'Same room count and nights keep the total');
    assert.strictEqual(Number(modified.body.reservation.expected_settlement), 5712, 'Commission is recalculated on modification');
    const modificationAudit = await db.get(
      "SELECT COUNT(*) AS count FROM audit_logs WHERE entity_type = 'reservation' AND entity_id = ? AND action = 'UPDATE_RESERVATION'",
      [otaReservation.id]
    );
    assert.ok(Number(modificationAudit.count) >= 1, 'OTA modification is recorded in the audit trail');
    console.log('✔ OTA modification updates the reference, recalculates finances and is audited');

    // ---------------------------------------------------------
    // Cancellation keeps the OTA reference
    // ---------------------------------------------------------
    const cancelled = await request('POST', `/api/v1/reservations/${otaReservation.id}/cancel`, {
      reason: 'Guest cancelled through MakeMyTrip'
    });
    assert.ok([200, 409].includes(cancelled.status), JSON.stringify(cancelled.body));
    const stillThere = await db.get('SELECT ota_reference, status FROM reservations WHERE id = ?', [otaReservation.id]);
    assert.strictEqual(stillThere.ota_reference, 'MMT123456790', 'Cancellation must keep the OTA reference');
    console.log('✔ Cancellation preserves the original OTA reference');

    // ---------------------------------------------------------
    // Room QR order with order-level and item-level instructions
    // ---------------------------------------------------------
    const generate = await request('POST', '/api/v1/room-qr/generate-all', {});
    assert.strictEqual(generate.status, 200, JSON.stringify(generate.body));
    const qr101 = await db.get("SELECT * FROM room_qr_codes WHERE room_id = 'room-101'");
    assert.ok(qr101, 'Room 101 must have a QR code');
    const resolve = await request('POST', '/api/v1/guest-room/resolve', { qr_token: qr101.qr_token }, '');
    assert.strictEqual(resolve.status, 200, JSON.stringify(resolve.body));
    const guestHeaders = { 'X-Guest-Session': resolve.body.session_token };

    const menu = await request('GET', '/api/v1/guest-room/menu', null, '', guestHeaders);
    const menuItem = (menu.body.items || [])[0];
    assert.ok(menuItem, 'Guest menu must not be empty');

    const localTaxBefore = await db.get("SELECT COUNT(*) AS count FROM folio_entries WHERE department = 'local_tax'");
    const order = await request('POST', '/api/v1/guest-room/orders', {
      items: [
        { menu_item_id: menuItem.id, quantity: 2, notes: '<b>Less spicy</b>' },
        { menu_item_id: menuItem.id, quantity: 1 }
      ],
      guest_instructions: 'Please deliver quickly. <script>alert(1)</script> Do not knock loudly.',
      idempotency_key: `guest-order-instructions-${Date.now()}`
    }, '', guestHeaders);
    assert.strictEqual(order.status, 200, JSON.stringify(order.body));
    assert.strictEqual(
      order.body.order.guest_instructions,
      'Please deliver quickly. <script>alert(1)</script> Do not knock loudly.',
      'Order instructions are preserved verbatim'
    );

    const kds = await request('GET', '/api/v1/restaurant/kds');
    assert.strictEqual(kds.status, 200);
    const ticket = kds.body.tickets.find(t => t.order_id === order.body.order.id);
    assert.ok(ticket, 'The guest order must appear on the KDS');
    assert.ok(
      String(ticket.guest_instructions).includes('Do not knock loudly'),
      'KDS must return the order-level guest instructions'
    );
    const notedItem = (ticket.items || []).find(i => i.notes);
    assert.ok(notedItem, 'KDS must return the item-level note');
    assert.strictEqual(notedItem.notes, '<b>Less spicy</b>', 'Item note is stored verbatim, not overwritten by order instructions');
    assert.ok(!String(notedItem.notes).includes('deliver quickly'), 'Item notes must never be overwritten by order instructions');

    const localTaxAfter = await db.get("SELECT COUNT(*) AS count FROM folio_entries WHERE department = 'local_tax'");
    assert.strictEqual(
      Number(localTaxAfter.count), Number(localTaxBefore.count),
      'Room-service orders must not receive accommodation local tax'
    );
    console.log('✔ Guest order instructions and item notes reach the KDS, and restaurant orders never get local tax');

    // A later KOT round on the same order keeps the order-level instructions.
    const staffOrder = await request('POST', '/api/v1/restaurant/orders', {
      order_type: 'takeaway',
      guest_name: 'Round Test',
      guest_instructions: 'Deliver everything together.',
      items: [{ menu_item_id: menuItem.id, quantity: 1, notes: 'Well cooked' }]
    });
    assert.strictEqual(staffOrder.status, 200, JSON.stringify(staffOrder.body));
    const firstRound = await request('POST', `/api/v1/restaurant/orders/${staffOrder.body.orderId}/send-kitchen`, {});
    assert.strictEqual(firstRound.status, 200, JSON.stringify(firstRound.body));
    const addRound = await request('POST', `/api/v1/restaurant/orders/${staffOrder.body.orderId}/items`, {
      items: [{ menu_item_id: menuItem.id, quantity: 1, notes: 'Serve separately' }]
    });
    assert.strictEqual(addRound.status, 200, JSON.stringify(addRound.body));
    const roundKot = await request('POST', `/api/v1/restaurant/orders/${staffOrder.body.orderId}/send-kitchen`, {});
    assert.strictEqual(roundKot.status, 200, JSON.stringify(roundKot.body));
    assert.strictEqual(Number(roundKot.body.round), 2, 'The second send must be round 2');
    const roundTicket = await db.get('SELECT * FROM kitchen_tickets WHERE id = ?', [roundKot.body.kotId]);
    assert.strictEqual(roundTicket.guest_instructions, 'Deliver everything together.', 'Later KOT rounds keep the instructions');

    const kdsRounds = await request('GET', '/api/v1/restaurant/kds');
    const roundTwo = kdsRounds.body.tickets.find(t => t.id === roundKot.body.kotId);
    assert.strictEqual(roundTwo.guest_instructions, 'Deliver everything together.');
    assert.strictEqual((roundTwo.items || [])[0].notes, 'Serve separately');
    console.log('✔ Later KOT rounds retain the guest instructions and their own item notes');

    // ---------------------------------------------------------
    // Local tax estimate for other calculation types
    // ---------------------------------------------------------
    await request('PATCH', '/api/v1/settings/property', {
      local_tax_calculation_type: 'fixed_per_booking',
      local_tax_amount: 100,
      local_tax_max_guests: 0
    });
    const perBooking = await request('POST', '/api/v1/reservations', {
      guest_data: { first_name: 'BookingTax', phone: '+91 90000 77777' },
      check_in_date: '2027-04-01',
      check_out_date: '2027-04-04',
      room_type_id: 'rt-std-deluxe',
      rate_per_night: 1000,
      room_count: 2,
      adult_count: 4
    });
    assert.strictEqual(perBooking.status, 200, JSON.stringify(perBooking.body));
    assert.strictEqual(perBooking.body.localTax.amount, 100, 'Fixed per booking ignores rooms and nights');

    await request('PATCH', '/api/v1/settings/property', {
      local_tax_calculation_type: 'per_person_per_night',
      local_tax_amount: 50,
      local_tax_max_guests: 2
    });
    const perPerson = await request('POST', '/api/v1/reservations', {
      guest_data: { first_name: 'PersonTax', phone: '+91 90000 88888' },
      check_in_date: '2027-04-01',
      check_out_date: '2027-04-04',
      room_type_id: 'rt-std-deluxe',
      rate_per_night: 1000,
      room_count: 2,
      adult_count: 4
    });
    assert.strictEqual(perPerson.status, 200, JSON.stringify(perPerson.body));
    assert.strictEqual(perPerson.body.localTax.amount, 600, '₹50 x 2 eligible per room x 3 nights = ₹600');

    const snapshot = JSON.parse((await db.get('SELECT tax_snapshot FROM reservations WHERE id = ?', [perPerson.body.reservationId])).tax_snapshot);
    assert.ok(snapshot.local_tax, 'Reservation must keep a tax snapshot');
    assert.strictEqual(Number(snapshot.local_tax.estimated_amount), 600);
    console.log('✔ Per-booking and per-person capped local tax estimates are stored with the reservation');

    console.log('\n========================================================');
    console.log('  ALL KDS, OTA AND LOCAL TAX TESTS PASSED               ');
    console.log('========================================================');
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
}

main()
  .then(async () => {
    await db.close();
    process.exit(0);
  })
  .catch(async (err) => {
    console.error('\n✘ TEST FAILURE:', err.message);
    console.error(err.stack);
    try { await db.close(); } catch (closeErr) { /* ignore */ }
    process.exit(1);
  });
