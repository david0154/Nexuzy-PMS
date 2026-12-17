// Generate Bill Without Checkout acceptance tests.
// Runs against an isolated database and verifies that billing never changes
// booking, room or folio stay state, never duplicates payments or accounting,
// and works for reservations, walk-ins, groups and multi-room bookings.
const path = require('path');
process.env.DB_PATH = process.env.DB_PATH || path.join(__dirname, '..', 'data', 'test-generate-bill.db');

const assert = require('assert');
const http = require('http');
const app = require('../server/app');
const db = require('../server/config/database');
const runSeed = require('../server/db/seed');

let server;
let baseUrl;
let token = '';

function day(offset) {
  const d = new Date();
  d.setDate(d.getDate() + offset);
  return d.toISOString().slice(0, 10);
}

function request(method, urlPath, body = null, bearer = token) {
  return new Promise((resolve, reject) => {
    const url = new URL(urlPath, baseUrl);
    const headers = { 'Content-Type': 'application/json' };
    if (bearer) headers.Authorization = `Bearer ${bearer}`;
    const req = http.request(url, { method, headers }, (res) => {
      let data = '';
      res.on('data', chunk => data += chunk);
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

function pass(label) {
  console.log(`✔ ${label}`);
}

async function run() {
  console.log('========================================================');
  console.log('  Nexuzy PMS — Generate Bill Without Checkout Tests     ');
  console.log('========================================================\n');

  await runSeed({ force: true });
  server = app.listen(0);
  await new Promise(resolve => server.once('listening', resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;

  try {
    const login = await request('POST', '/api/v1/auth/login', { username: 'admin', password: 'admin123' }, '');
    assert.strictEqual(login.status, 200, 'Admin login should succeed');
    token = login.body.token;

    // ------------------------------------------------------------------
    // 1. Advance reservation -> advance -> check-in -> full payment -> bill
    // ------------------------------------------------------------------
    const resAvail = await request('GET', `/api/v1/rooms/availability?check_in=${day(0)}&check_out=${day(3)}&room_type_id=rt-std-deluxe`);
    assert.strictEqual(resAvail.status, 200, JSON.stringify(resAvail.body));
    const resRoom = (resAvail.body.rooms || []).find(r => r.operational_status !== 'occupied');
    assert.ok(resRoom, 'A free room is required for the reservation test');

    const created = await request('POST', '/api/v1/reservations', {
      guest_data: { first_name: 'Advance', last_name: 'Guest', phone: '+91 90000 22222', email: 'advance@example.com' },
      check_in_date: day(0),
      check_out_date: day(3),
      room_type_id: 'rt-std-deluxe',
      rate_per_night: 2000,
      booking_source: 'direct'
    });
    assert.strictEqual(created.status, 200, JSON.stringify(created.body));
    const reservationId = created.body.reservationId;

    const advance = await request('POST', `/api/v1/reservations/${reservationId}/advances`, {
      amount: 2000, payment_method: 'upi', transaction_ref: 'ADV-UPI-1', idempotency_key: 'gen-bill-adv-1'
    });
    assert.strictEqual(advance.status, 200, JSON.stringify(advance.body));
    const advanceReplay = await request('POST', `/api/v1/reservations/${reservationId}/advances`, {
      amount: 2000, payment_method: 'upi', transaction_ref: 'ADV-UPI-1', idempotency_key: 'gen-bill-adv-1'
    });
    assert.strictEqual(advanceReplay.status, 200);
    assert.strictEqual(advanceReplay.body.duplicate, true, 'Advance replay must not create a second payment');

    const checkIn = await request('POST', '/api/v1/stays/check-in-reservation', {
      reservation_id: reservationId, assigned_room_id: resRoom.id
    });
    assert.strictEqual(checkIn.status, 200, JSON.stringify(checkIn.body));
    const stayId = checkIn.body.stayId;

    const stayPreview = await request('GET', `/api/v1/stays/${stayId}/checkout-preview`);
    assert.strictEqual(stayPreview.status, 200, JSON.stringify(stayPreview.body));
    const folioId = stayPreview.body.preview.folio.id;
    const billPreview = await request('GET', `/api/v1/bills/preview?scope=stay&id=${stayId}`);
    assert.strictEqual(billPreview.status, 200, JSON.stringify(billPreview.body));
    const previewGrand = billPreview.body.preview.grand_total;
    assert.ok(previewGrand > 0, 'Preview bill must calculate room charges and taxes');
    assert.strictEqual(billPreview.body.preview.payments.length, 1, 'Advance payment must appear once in preview');
    const remaining = Number((previewGrand - billPreview.body.preview.paid_amount).toFixed(2));
    assert.ok(remaining > 0, 'A remaining balance must exist after advance');

    const settle = await request('POST', `/api/v1/folios/${folioId}/payments`, {
      amount: remaining, payment_method: 'card', transaction_ref: 'CARD-SETTLE-1', idempotency_key: 'gen-bill-settle-1'
    });
    assert.strictEqual(settle.status, 200, JSON.stringify(settle.body));
    const settleReplay = await request('POST', `/api/v1/folios/${folioId}/payments`, {
      amount: remaining, payment_method: 'card', idempotency_key: 'gen-bill-settle-1'
    });
    assert.strictEqual(settleReplay.status, 200);
    assert.strictEqual(settleReplay.body.duplicate, true, 'Settlement replay must not duplicate payment');

    const payCountBefore = (await db.get('SELECT COUNT(*) AS c FROM payments WHERE folio_id = ?', [folioId])).c;
    const roomBefore = await db.get('SELECT operational_status FROM rooms WHERE id = ?', [resRoom.id]);
    const stayBefore = await db.get('SELECT status, actual_check_out_time FROM stays WHERE id = ?', [stayId]);

    const bill1Res = await request('POST', '/api/v1/bills/generate', { scope: 'stay', id: stayId });
    assert.strictEqual(bill1Res.status, 200, JSON.stringify(bill1Res.body));
    const bill1 = bill1Res.body.bill;
    assert.strictEqual(bill1Res.body.duplicate, false);
    assert.strictEqual(Boolean(bill1.is_tax_invoice), true, 'Checked-in bill must be a tax invoice');
    assert.ok(String(bill1.invoice_number).startsWith('INV-'), 'Bill must use existing invoice series');
    assert.strictEqual(bill1.grand_total, previewGrand, 'Bill total must match preview total');
    assert.strictEqual(bill1.paid_amount, bill1.grand_total, 'Full payment must show as paid');
    assert.strictEqual(bill1.balance_due, 0, 'Outstanding must be zero after full payment');
    assert.strictEqual(bill1.payments.length, 2, 'Advance and settlement must both show once');
    assert.strictEqual(bill1.payments.filter(p => p.payment_type === 'advance_deposit').length, 1, 'One advance row only');
    assert.ok(bill1.check_in_date && bill1.check_out_date && bill1.stay_dates, 'Stay dates must be on the invoice');

    const payCountAfter = (await db.get('SELECT COUNT(*) AS c FROM payments WHERE folio_id = ?', [folioId])).c;
    assert.strictEqual(payCountAfter, payCountBefore, 'Generating a bill must not add payment rows');
    const stayAfterBill = await db.get('SELECT status, actual_check_out_time FROM stays WHERE id = ?', [stayId]);
    const roomAfterBill = await db.get('SELECT operational_status FROM rooms WHERE id = ?', [resRoom.id]);
    const folioAfterBill = await db.get('SELECT status FROM folios WHERE id = ?', [folioId]);
    assert.strictEqual(stayAfterBill.status, stayBefore.status, 'Stay must remain active (Checked In)');
    assert.notStrictEqual(stayAfterBill.status, 'checked_out', 'Stay must not be checked out');
    assert.strictEqual((await db.get('SELECT status FROM reservations WHERE id = ?', [reservationId])).status, 'checked_in', 'Reservation must stay Checked In');
    assert.strictEqual(stayAfterBill.actual_check_out_time, stayBefore.actual_check_out_time, 'Actual checkout time must not change');
    assert.strictEqual(roomAfterBill.operational_status, 'occupied', 'Room must stay occupied');
    assert.strictEqual(folioAfterBill.status, 'open', 'Folio must stay open');
    pass('Advance + full payment bill issues with zero balance, room occupied and guest Checked In');

    const duplicateBill = await request('POST', '/api/v1/bills/generate', { scope: 'stay', id: stayId });
    assert.strictEqual(duplicateBill.status, 200, JSON.stringify(duplicateBill.body));
    assert.strictEqual(duplicateBill.body.duplicate, true, 'Unchanged booking must not get a duplicate bill');
    assert.strictEqual(duplicateBill.body.bill.invoice_number, bill1.invoice_number);
    pass('Immediate repeat click is blocked and returns the existing bill');

    // ------------------------------------------------------------------
    // 2. Subsequent room-service charge -> subsequent bill without duplicate payments
    // ------------------------------------------------------------------
    const extra = await request('POST', `/api/v1/folios/${folioId}/entries`, {
      description: 'Room service snacks after bill',
      department: 'room_service',
      quantity: 1,
      unit_price: 500,
      tax_rate: 12,
      idempotency_key: 'gen-bill-extra-1'
    });
    assert.strictEqual(extra.status, 200, JSON.stringify(extra.body));
    const paidBeforeSecond = bill1.paid_amount;
    const payCountBeforeSecond = (await db.get('SELECT COUNT(*) AS c FROM payments WHERE folio_id = ?', [folioId])).c;

    const bill2Res = await request('POST', '/api/v1/bills/generate', { scope: 'stay', id: stayId });
    assert.strictEqual(bill2Res.status, 200, JSON.stringify(bill2Res.body));
    const bill2 = bill2Res.body.bill;
    assert.strictEqual(bill2Res.body.duplicate, false, 'New charges must allow a subsequent bill');
    assert.notStrictEqual(bill2.id, bill1.id, 'Subsequent bill must be a new record');
    assert.notStrictEqual(bill2.invoice_number, bill1.invoice_number, 'Subsequent bill must get a new number');
    assert.ok(bill2.grand_total > bill1.grand_total, 'Subsequent bill must include the new room-service charge');
    assert.strictEqual(bill2.paid_amount, paidBeforeSecond, 'Subsequent bill must not duplicate or subtract payments');
    assert.strictEqual(bill2.payments.length, 2, 'Payment history must stay the same');
    assert.ok(Math.abs(bill2.balance_due - (bill2.grand_total - bill2.paid_amount)) < 0.01, 'Outstanding must be total minus paid');
    assert.strictEqual((await db.get('SELECT COUNT(*) AS c FROM payments WHERE folio_id = ?', [folioId])).c, payCountBeforeSecond);
    assert.notStrictEqual((await db.get('SELECT status FROM stays WHERE id = ?', [stayId])).status, 'checked_out');
    assert.strictEqual((await db.get('SELECT operational_status FROM rooms WHERE id = ?', [resRoom.id])).operational_status, 'occupied');
    pass('Post-bill room-service charge creates a subsequent bill with no duplicate payments');

    const history = await request('GET', `/api/v1/bills/history?scope=stay&id=${stayId}`);
    assert.strictEqual(history.status, 200, JSON.stringify(history.body));
    assert.strictEqual(history.body.bills.length, 2, 'Both generated bills must be in history');
    const pdf = await request('GET', `/api/v1/bills/${bill2.id}/pdf`);
    assert.strictEqual(pdf.status, 200, 'Generated bill PDF must download');
    pass('Bill history and PDF download work');

    // ------------------------------------------------------------------
    // 3. Actual checkout stays a separate operation and posts no duplicate revenue
    // ------------------------------------------------------------------
    const confirmBill = await request('POST', `/api/v1/stays/${stayId}/checkout-preview/confirm`, {});
    assert.strictEqual(confirmBill.status, 200, JSON.stringify(confirmBill.body));
    const payBalance = await request('POST', `/api/v1/folios/${folioId}/payments`, {
      amount: bill2.balance_due, payment_method: 'upi', transaction_ref: 'UPI-FINAL-1', idempotency_key: 'gen-bill-final-1'
    });
    assert.strictEqual(payBalance.status, 200, JSON.stringify(payBalance.body));
    const checkOut = await request('POST', `/api/v1/stays/${stayId}/check-out`, {});
    assert.strictEqual(checkOut.status, 200, JSON.stringify(checkOut.body));
    assert.ok(checkOut.body.invoice && String(checkOut.body.invoice.invoice_number).startsWith('INV-'));
    assert.strictEqual((await db.get('SELECT status FROM stays WHERE id = ?', [stayId])).status, 'checked_out');
    assert.strictEqual((await db.get('SELECT status FROM folios WHERE id = ?', [folioId])).status, 'closed');
    const roomAfterCheckout = await db.get('SELECT operational_status, housekeeping_status FROM rooms WHERE id = ?', [resRoom.id]);
    assert.strictEqual(roomAfterCheckout.operational_status, 'available', 'Actual checkout releases the room');
    assert.strictEqual(roomAfterCheckout.housekeeping_status, 'dirty');

    const revenueRows = await db.all(
      `SELECT a.account_code AS code, a.account_name AS name, COALESCE(SUM(jl.credit - jl.debit), 0) AS net
       FROM journal_lines jl
       JOIN journal_entries je ON je.id = jl.journal_entry_id
       JOIN chart_of_accounts a ON a.id = jl.account_id
       WHERE je.property_id = ? AND a.account_code IN ('4000', '4010', '4040')
       GROUP BY a.account_code, a.account_name`,
      [(await db.get('SELECT property_id FROM stays WHERE id = ?', [stayId])).property_id]
    );
    const revenueByCode = code => Number((revenueRows.find(r => r.code === code) || {}).net || 0);
    assert.ok(Math.abs(revenueByCode('4000') - 6000) < 0.01, `Room revenue must post once (6000), got ${revenueByCode('4000')}`);
    assert.ok(Math.abs(revenueByCode('4010') + revenueByCode('4040') - 500) < 0.01, `Room-service revenue must post once (500), got ${revenueByCode('4010') + revenueByCode('4040')}`);
    pass('Actual checkout completes separately and accounting posts each revenue once');

    // ------------------------------------------------------------------
    // 4. Instant / walk-in booking bill
    // ------------------------------------------------------------------
    const todayAvail = await request('GET', `/api/v1/rooms/availability?check_in=${day(0)}&check_out=${day(1)}`);
    assert.strictEqual(todayAvail.status, 200, JSON.stringify(todayAvail.body));
    const walkRoom = (todayAvail.body.rooms || []).find(r => r.operational_status !== 'occupied');
    assert.ok(walkRoom, 'A free room is required for the walk-in test');
    const walkIn = await request('POST', '/api/v1/stays/walk-in', {
      first_name: 'Walk', last_name: 'In', phone: '+91 90000 33333',
      room_id: walkRoom.id, nights: 2, rate_per_night: 1500, deposit_paid: 1000
    });
    assert.strictEqual(walkIn.status, 200, JSON.stringify(walkIn.body));
    const walkStayId = walkIn.body.stayId;
    const walkBillRes = await request('POST', '/api/v1/bills/generate', { scope: 'stay', id: walkStayId });
    assert.strictEqual(walkBillRes.status, 200, JSON.stringify(walkBillRes.body));
    const walkBill = walkBillRes.body.bill;
    assert.strictEqual(Boolean(walkBill.is_tax_invoice), true);
    assert.ok(walkBill.grand_total > 0, 'Walk-in bill must include room charges');
    assert.ok(walkBill.paid_amount > 0, 'Walk-in deposit must show as paid');
    assert.strictEqual(walkBill.payments.length, 1, 'Walk-in deposit appears once');
    assert.notStrictEqual((await db.get('SELECT status FROM stays WHERE id = ?', [walkStayId])).status, 'checked_out');
    assert.strictEqual((await db.get('SELECT operational_status FROM rooms WHERE id = ?', [walkRoom.id])).operational_status, 'occupied');
    const walkDup = await request('POST', '/api/v1/bills/generate', { scope: 'stay', id: walkStayId });
    assert.strictEqual(walkDup.body.duplicate, true);
    assert.ok(walkBill.primary_folio_id, 'Generated bill must expose the folio for payment collection');
    assert.ok(walkBill.balance_due > 0, 'Walk-in bill must show an outstanding balance before payment');
    const walkPay = await request('POST', `/api/v1/folios/${walkBill.primary_folio_id}/payments`, {
      amount: walkBill.balance_due, payment_method: 'upi', transaction_ref: 'WALK-UPI-1', idempotency_key: 'walk-pay-1'
    });
    assert.strictEqual(walkPay.status, 200, JSON.stringify(walkPay.body));
    const walkBillPaid = await request('POST', '/api/v1/bills/generate', { scope: 'stay', id: walkStayId });
    assert.strictEqual(walkBillPaid.status, 200, JSON.stringify(walkBillPaid.body));
    assert.strictEqual(walkBillPaid.body.duplicate, false, 'Payment must create an updated bill');
    assert.strictEqual(walkBillPaid.body.bill.balance_due, 0, 'Bill must show clear after payment');
    assert.strictEqual(walkBillPaid.body.bill.paid_amount, walkBillPaid.body.bill.grand_total);
    assert.strictEqual(walkBillPaid.body.bill.payments.length, 2, 'Deposit and new payment must both show once');
    assert.notStrictEqual((await db.get('SELECT status FROM stays WHERE id = ?', [walkStayId])).status, 'checked_out');
    assert.strictEqual((await db.get('SELECT operational_status FROM rooms WHERE id = ?', [walkRoom.id])).operational_status, 'occupied');
    pass('Instant / walk-in booking generate bill keeps guest checked in and room occupied');

    // ------------------------------------------------------------------
    // 5. Group booking generate bill (pre-check-in proforma, then checked-in tax bill)
    // ------------------------------------------------------------------
    const groupAvail = await request('GET', `/api/v1/rooms/availability?check_in=${day(0)}&check_out=${day(2)}&room_type_id=rt-std-deluxe`);
    assert.strictEqual(groupAvail.status, 200, JSON.stringify(groupAvail.body));
    const groupRoom = (groupAvail.body.rooms || []).find(r => r.operational_status !== 'occupied');
    assert.ok(groupRoom, 'A free room is required for the group test');
    const group = await request('POST', '/api/v1/groups', {
      booking_source: 'direct',
      planned_start_date: day(0),
      planned_end_date: day(2),
      deposit_amount: 2000,
      deposit_method: 'cash',
      rooms: [{
        room_type_id: 'rt-std-deluxe',
        assigned_room_id: groupRoom.id,
        ac_type: groupRoom.cooling_capability === 'non_ac' ? 'non_ac' : 'ac',
        guest_name: 'Group Bill Guest',
        nightly_rate: 2000
      }]
    });
    assert.strictEqual(group.status, 200, JSON.stringify(group.body));
    const groupId = group.body.groupId;

    const groupProforma = await request('POST', '/api/v1/bills/generate', { scope: 'group', id: groupId });
    assert.strictEqual(groupProforma.status, 200, JSON.stringify(groupProforma.body));
    assert.strictEqual(Boolean(groupProforma.body.bill.is_tax_invoice), false, 'Pre-check-in group bill must be proforma');
    assert.strictEqual(groupProforma.body.bill.document_type, 'proforma');
    assert.ok(groupProforma.body.bill.items.length >= 1, 'Group bill must include booked rooms');
    assert.ok(groupProforma.body.bill.paid_amount > 0, 'Group deposit must show as advance');

    const groupRows = (await request('GET', `/api/v1/groups/${groupId}`)).body.rooms;
    const groupCheckIn = await request('POST', `/api/v1/groups/${groupId}/check-in-selected`, {
      room_reservation_ids: [groupRows[0].id]
    });
    assert.strictEqual(groupCheckIn.status, 200, JSON.stringify(groupCheckIn.body));
    const groupStatusBefore = (await db.get('SELECT status FROM group_reservations WHERE id = ?', [groupId])).status;
    const groupBillRes = await request('POST', '/api/v1/bills/generate', { scope: 'group', id: groupId });
    assert.strictEqual(groupBillRes.status, 200, JSON.stringify(groupBillRes.body));
    const groupBill = groupBillRes.body.bill;
    assert.strictEqual(groupBillRes.body.duplicate, false, 'Checked-in group needs a new tax bill');
    assert.strictEqual(Boolean(groupBill.is_tax_invoice), true, 'Checked-in group bill must be a tax invoice');
    assert.ok(groupBill.payments.length >= 1, 'Group advance payment must show once');
    assert.strictEqual((await db.get('SELECT status FROM group_reservations WHERE id = ?', [groupId])).status, groupStatusBefore, 'Group status must not change');
    assert.strictEqual((await db.get('SELECT operational_status FROM rooms WHERE id = ?', [groupRoom.id])).operational_status, 'occupied', 'Group room must remain occupied');
    pass('Group booking generates proforma and checked-in bill without changing group or room state');

    // ------------------------------------------------------------------
    // 6. Multi-room advance reservation (pre-check-in proforma)
    // ------------------------------------------------------------------
    const multi = await request('POST', '/api/v1/reservations', {
      guest_data: { first_name: 'Multi', last_name: 'Room', phone: '+91 90000 44444' },
      check_in_date: day(60),
      check_out_date: day(62),
      room_type_id: 'rt-std-deluxe',
      rate_per_night: 1500,
      room_count: 2,
      booking_source: 'direct'
    });
    assert.strictEqual(multi.status, 200, JSON.stringify(multi.body));
    const multiId = multi.body.reservationId;
    const multiAdvance = await request('POST', `/api/v1/reservations/${multiId}/advances`, {
      amount: 1000, payment_method: 'cash', idempotency_key: 'multi-adv-1'
    });
    assert.strictEqual(multiAdvance.status, 200, JSON.stringify(multiAdvance.body));
    const multiBillRes = await request('POST', '/api/v1/bills/generate', { scope: 'reservation', id: multiId });
    assert.strictEqual(multiBillRes.status, 200, JSON.stringify(multiBillRes.body));
    const multiBill = multiBillRes.body.bill;
    assert.strictEqual(Boolean(multiBill.is_tax_invoice), false, 'Pre-check-in reservation bill must be proforma');
    assert.ok(multiBill.items.length >= 2, 'Multi-room bill must contain both rooms');
    assert.strictEqual(multiBill.paid_amount, 1000, 'Advance must be shown once');
    assert.strictEqual((await db.get('SELECT status FROM reservations WHERE id = ?', [multiId])).status, multi.body.status, 'Reservation status must not change');
    assert.strictEqual((await db.get('SELECT COUNT(*) AS c FROM payments WHERE reservation_id = ?', [multiId])).c, 1, 'Bill must not create payment entries');
    const multiPay = await request('POST', `/api/v1/reservations/${multiId}/advances`, {
      amount: 500, payment_method: 'upi', transaction_ref: 'MULTI-UPI-1', idempotency_key: 'multi-pay-1'
    });
    assert.strictEqual(multiPay.status, 200, JSON.stringify(multiPay.body));
    const multiBillPaid = await request('POST', '/api/v1/bills/generate', { scope: 'reservation', id: multiId });
    assert.strictEqual(multiBillPaid.status, 200, JSON.stringify(multiBillPaid.body));
    assert.strictEqual(multiBillPaid.body.duplicate, false, 'Advance payment must create an updated reservation bill');
    assert.strictEqual(multiBillPaid.body.bill.paid_amount, 1500, 'Both advances must show once');
    assert.strictEqual(multiBillPaid.body.bill.payments.length, 2);
    assert.strictEqual((await db.get('SELECT status FROM reservations WHERE id = ?', [multiId])).status, multi.body.status, 'Reservation status must not change after bill payment');
    pass('Multi-room advance reservation bill is proforma and keeps booking unchanged');

    // Generate Bill switch in Settings hides and blocks the option.
    const offRes = await request('PATCH', '/api/v1/settings/property', { generate_bill_enabled: false });
    assert.strictEqual(offRes.status, 200, JSON.stringify(offRes.body));
    const blocked = await request('POST', '/api/v1/bills/generate', { scope: 'reservation', id: multiId });
    assert.strictEqual(blocked.status, 403, 'Generate Bill must be blocked when the setting is off');
    const onRes = await request('PATCH', '/api/v1/settings/property', { generate_bill_enabled: true });
    assert.strictEqual(onRes.status, 200, JSON.stringify(onRes.body));
    const allowed = await request('POST', '/api/v1/bills/generate', { scope: 'reservation', id: multiId });
    assert.strictEqual(allowed.status, 200, 'Generate Bill must work again when the setting is on');
    pass('Generate Bill option can be switched off and on from Settings');

    // Website integration name is exposed on reservation list for Website/OTC UI.
    const settings = await request('PATCH', '/api/v1/website', {
      integration_name: 'Grand Horizon Website',
      base_url: 'https://hotel.example.com',
      is_enabled: false
    });
    assert.strictEqual(settings.status, 200, JSON.stringify(settings.body));
    const list = await request('GET', '/api/v1/reservations');
    assert.strictEqual(list.status, 200);
    assert.ok(list.body.reservations.some(r => r.website_integration_name === 'Grand Horizon Website'), 'Integration name must be returned to the reservation list');
    pass('Website integration name is available for reservation display');

    console.log('\n✅ All Generate Bill Without Checkout tests passed.');
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
}

run().catch(err => {
  console.error('\n❌ Generate Bill test failed:', err && (err.stack || err.message || err));
  process.exit(1);
});
