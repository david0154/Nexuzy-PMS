// v1.4.5 With GST / Without GST checkout tests (reservation/stay and group).
const path = require('path');
process.env.NODE_ENV = 'test';
process.env.DB_PATH = process.env.DB_PATH || path.join(__dirname, '..', 'data', 'test-v145-without-gst.db');
const assert = require('assert');
const http = require('http');
const app = require('../server/app');
const db = require('../server/config/database');
const runSeed = require('../server/db/seed');

let server;
let baseUrl;
let token = '';
let passCount = 0;
function pass(label) { passCount += 1; console.log(`PASS ${label}`); }

function request(method, urlPath, body = null, bearer = token) {
  return new Promise((resolve, reject) => {
    const url = new URL(urlPath, baseUrl);
    const headers = { 'Content-Type': 'application/json' };
    if (bearer) headers.Authorization = `Bearer ${bearer}`;
    const req = http.request(url, { method, headers }, (res) => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => {
        const raw = Buffer.concat(chunks);
        const type = String(res.headers['content-type'] || '');
        if (!type.includes('json')) return resolve({ status: res.statusCode, headers: res.headers, raw });
        try { resolve({ status: res.statusCode, headers: res.headers, body: JSON.parse(raw.toString()) }); }
        catch (e) { resolve({ status: res.statusCode, headers: res.headers, raw }); }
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
const money = value => Math.round((Number(value) || 0) * 100) / 100;

async function freeRooms(checkIn, checkOut, count) {
  const res = await request('GET', `/api/v1/rooms/availability?check_in=${checkIn}&check_out=${checkOut}`);
  assert.strictEqual(res.status, 200, JSON.stringify(res.body));
  const rooms = (res.body.rooms || []).filter(r => r.operational_status !== 'occupied');
  const picked = [];
  for (const room of rooms) {
    if (picked.length >= count) break;
    if (picked.some(p => p.room_type_id === room.room_type_id)) continue;
    picked.push(room);
  }
  for (const room of rooms) {
    if (picked.length >= count) break;
    if (!picked.some(p => p.id === room.id)) picked.push(room);
  }
  return picked;
}

async function setWithoutGst(enabled) {
  const res = await request('PATCH', '/api/v1/settings/property', { without_gst_billing_enabled: enabled ? 1 : 0 });
  assert.strictEqual(res.status, 200, JSON.stringify(res.body));
  return res;
}

async function createGroup(checkIn, checkOut, roomList, rates) {
  const res = await request('POST', '/api/v1/groups', {
    booking_source: 'direct',
    planned_start_date: checkIn,
    planned_end_date: checkOut,
    deposit_amount: 0,
    rooms: roomList.map((room, index) => ({
      room_type_id: room.room_type_id,
      assigned_room_id: room.id,
      ac_type: room.cooling_capability === 'non_ac' ? 'non_ac' : 'ac',
      guest_name: `No GST Guest ${index + 1}`,
      nightly_rate: rates[index]
    }))
  });
  assert.strictEqual(res.status, 200, JSON.stringify(res.body));
  return res.body.groupId;
}

async function main() {
  await runSeed({ force: true });
  server = app.listen(0);
  await new Promise(r => server.once('listening', r));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
  try {
    const login = await request('POST', '/api/v1/auth/login', { username: 'admin', password: 'admin123' }, '');
    assert.strictEqual(login.status, 200, JSON.stringify(login.body));
    token = login.body.token;

    // 1. Setting default is enabled, toggle off and on works.
    let settings = await request('GET', '/api/v1/properties/current');
    assert.strictEqual(settings.status, 200, JSON.stringify(settings.body));
    assert.strictEqual(Number(settings.body.property.without_gst_billing_enabled), 1, 'Without GST option is enabled by default');
    const off = await setWithoutGst(false);
    assert.strictEqual(Number(off.body.property.without_gst_billing_enabled), 0);
    await setWithoutGst(true);
    pass('Without GST billing setting defaults on and can be disabled/enabled from Settings');

    // 2. Individual stay checkout: default With GST, optional Without GST, server enforcement.
    const stayRooms = await freeRooms(day(0), day(1), 1);
    assert.ok(stayRooms.length === 1, 'One free room for walk-in stay');
    const walkIn = await request('POST', '/api/v1/stays/walk-in', {
      first_name: 'NoGst', phone: '+91 90000 88881', room_id: stayRooms[0].id,
      nights: 1, rate_per_night: 2000, adults: 1
    });
    assert.strictEqual(walkIn.status, 200, JSON.stringify(walkIn.body));
    const stayId = walkIn.body.stayId;

    const pvDefault = await request('GET', `/api/v1/stays/${stayId}/checkout-preview`);
    assert.strictEqual(pvDefault.status, 200, JSON.stringify(pvDefault.body));
    assert.strictEqual(pvDefault.body.preview.billing_mode, 'with_gst', 'Checkout defaults to With GST');
    assert.ok(Number(pvDefault.body.preview.totals.total_tax) > 0, 'With GST preview has tax');
    const withTax = Number(pvDefault.body.preview.totals.total_tax);
    const withDue = money(pvDefault.body.preview.totals.balance_due);

    const pvNo = await request('GET', `/api/v1/stays/${stayId}/checkout-preview?billing_mode=without_gst`);
    assert.strictEqual(pvNo.status, 200, JSON.stringify(pvNo.body));
    assert.strictEqual(pvNo.body.preview.billing_mode, 'without_gst');
    assert.strictEqual(Number(pvNo.body.preview.totals.total_tax), 0, 'Without GST preview has zero tax');
    assert.strictEqual((pvNo.body.preview.tax_breakdown || []).length, 0, 'Without GST preview has no tax breakdown');
    const noDue = money(pvNo.body.preview.totals.balance_due);
    assert.ok(Math.abs((withDue - withTax) - noDue) < 0.02, `Without GST due ${noDue} equals With GST due ${withDue} minus tax ${withTax}`);
    pass('Individual checkout preview defaults to With GST and shows zero tax for Without GST');

    // Disabled setting blocks a manual Without GST request and preview stays With GST.
    await setWithoutGst(false);
    const pvDisabled = await request('GET', `/api/v1/stays/${stayId}/checkout-preview?billing_mode=without_gst`);
    assert.strictEqual(pvDisabled.status, 200, JSON.stringify(pvDisabled.body));
    assert.strictEqual(pvDisabled.body.preview.billing_mode, 'with_gst', 'Disabled setting ignores Without GST preview');
    assert.strictEqual(pvDisabled.body.preview.without_gst_enabled, false);
    const blocked = await request('POST', `/api/v1/stays/${stayId}/checkout-payment`, {
      payment_method: 'cash', billing_mode: 'without_gst', refund_acknowledged: true
    }, token, { 'Idempotency-Key': 'v145-blocked' });
    assert.strictEqual(blocked.status, 400, JSON.stringify(blocked.body));
    assert.ok(/disabled/i.test(String(blocked.body.error || '')), JSON.stringify(blocked.body));
    const stillOccupied = await db.get('SELECT status FROM stays WHERE id = ?', [stayId]);
    assert.strictEqual(stillOccupied.status, 'occupied', 'Blocked Without GST checkout keeps the stay occupied');
    await setWithoutGst(true);
    pass('Server blocks Without GST checkout when the option is disabled in Settings');

    const key = `v145-without-gst-${Date.now()}`;
    const checkout = await request('POST', `/api/v1/stays/${stayId}/checkout-payment`, {
      payment_method: 'cash', billing_mode: 'without_gst', refund_acknowledged: true
    }, token, { 'Idempotency-Key': key });
    assert.strictEqual(checkout.status, 200, JSON.stringify(checkout.body));
    const inv = checkout.body.invoice;
    assert.ok(inv, 'Checkout creates an invoice');
    assert.strictEqual(inv.billing_mode, 'without_gst');
    assert.strictEqual(inv.is_tax_invoice, false);
    assert.ok(/WITHOUT GST/i.test(String(inv.document_label || '')), `No-GST label: ${inv.document_label}`);
    assert.strictEqual(Number(inv.total_tax), 0, 'Invoice total tax is zero');
    assert.strictEqual(Number(inv.cgst || 0), 0, 'Invoice CGST is zero');
    assert.strictEqual(Number(inv.sgst || 0), 0, 'Invoice SGST is zero');
    assert.strictEqual(money(inv.grand_total), noDue, 'Invoice total equals the Without GST amount');
    const storedInv = await db.get('SELECT billing_mode, total_tax, grand_total FROM invoices WHERE id = ?', [inv.id]);
    assert.strictEqual(storedInv.billing_mode, 'without_gst');
    assert.strictEqual(Number(storedInv.total_tax), 0);
    assert.strictEqual(money(storedInv.grand_total), noDue);
    const checkoutStay = await db.get('SELECT status FROM stays WHERE id = ?', [stayId]);
    assert.strictEqual(checkoutStay.status, 'checked_out');
    pass('Individual checkout with Without GST stores a bill with no GST, CGST or SGST');

    // 3. Group room checkout preview and whole group checkout without GST.
    const groupRooms = await freeRooms(day(0), day(1), 2);
    assert.ok(groupRooms.length === 2, 'Two free rooms for group without GST test');
    const groupId = await createGroup(day(0), day(1), groupRooms, [2000, 3000]);
    const detail = await request('GET', `/api/v1/groups/${groupId}`);
    assert.strictEqual(detail.status, 200, JSON.stringify(detail.body));
    const checkIn = await request('POST', `/api/v1/groups/${groupId}/check-in-selected`, {
      room_reservation_ids: detail.body.rooms.map(r => r.id)
    });
    assert.strictEqual(checkIn.status, 200, JSON.stringify(checkIn.body));

    const groupPreviewWith = await request('GET', `/api/v1/groups/${groupId}/settlement-preview`);
    assert.strictEqual(groupPreviewWith.status, 200, JSON.stringify(groupPreviewWith.body));
    const stWith = groupPreviewWith.body.settlement || groupPreviewWith.body;
    assert.strictEqual(stWith.billing_mode || (stWith.totals && stWith.totals.billing_mode), 'with_gst');
    const withCharges = money((groupPreviewWith.body.totals || stWith.totals).total_charges);

    const groupPreviewNo = await request('GET', `/api/v1/groups/${groupId}/settlement-preview?billing_mode=without_gst`);
    assert.strictEqual(groupPreviewNo.status, 200, JSON.stringify(groupPreviewNo.body));
    const stNo = groupPreviewNo.body.settlement || groupPreviewNo.body;
    assert.strictEqual(stNo.billing_mode || (stNo.totals && stNo.totals.billing_mode), 'without_gst');
    assert.ok((stNo.rooms || []).every(r => Number(r.tax || 0) === 0), 'Group Without GST preview rooms have zero tax');
    const noCharges = money((groupPreviewNo.body.totals || stNo.totals).total_charges);
    assert.ok(noCharges < withCharges, `Without GST group charges ${noCharges} are lower than With GST ${withCharges}`);
    assert.strictEqual(noCharges, 5000, 'Group Without GST total equals room rent net');

    const roomPreviewNo = await request('GET', `/api/v1/groups/${groupId}/rooms/${detail.body.rooms[0].id}/checkout-preview?billing_mode=without_gst`);
    assert.strictEqual(roomPreviewNo.status, 200, JSON.stringify(roomPreviewNo.body));
    assert.strictEqual(roomPreviewNo.body.preview.billing_mode, 'without_gst');
    assert.strictEqual(Number(roomPreviewNo.body.preview.totals.total_tax), 0, 'Group room Without GST preview has zero tax');
    assert.strictEqual(money(roomPreviewNo.body.preview.totals.balance_due), 2000, 'Group room Without GST balance equals room rent');
    pass('Group checkout preview and group room preview support Without GST with zero tax');

    const groupCheckout = await request('POST', `/api/v1/groups/${groupId}/checkout`, {
      payment_method: 'cash', billing_mode: 'without_gst', idempotency_key: 'v145-group-without-gst'
    });
    assert.strictEqual(groupCheckout.status, 200, JSON.stringify(groupCheckout.body));
    assert.strictEqual(groupCheckout.body.group.status, 'completed');
    assert.strictEqual(groupCheckout.body.billing_mode, 'without_gst');
    assert.strictEqual(money(groupCheckout.body.payment_received), 5000, 'Group payment equals no-GST charges');
    assert.strictEqual(money(groupCheckout.body.statement.totals.outstanding), 0);

    const roomInvoices = await db.all(
      `SELECT i.id, i.billing_mode, i.total_tax, i.cgst_amount, i.sgst_amount, i.grand_total, i.status FROM invoices i
       JOIN folios f ON f.id = i.folio_id
       JOIN stays s ON s.id = f.stay_id
       JOIN group_room_reservations gr ON gr.id = s.group_room_reservation_id
       WHERE gr.group_id = ? AND i.status != 'cancelled'`, [groupId]
    );
    assert.strictEqual(roomInvoices.length, 2, 'Each checked-in room gets a bill');
    for (const row of roomInvoices) {
      assert.strictEqual(row.billing_mode, 'without_gst');
      assert.strictEqual(Number(row.total_tax), 0);
      assert.strictEqual(Number(row.cgst_amount || 0), 0);
      assert.strictEqual(Number(row.sgst_amount || 0), 0);
    }
    const invoiceTotal = money(roomInvoices.reduce((sum, row) => sum + Number(row.grand_total || 0), 0));
    assert.strictEqual(invoiceTotal, 5000, 'Room bills add up to no-GST group charges');

    const settlementDoc = await db.get(
      "SELECT payload FROM booking_documents WHERE group_id = ? AND document_type = 'group_settlement' ORDER BY created_at DESC LIMIT 1",
      [groupId]
    );
    assert.ok(settlementDoc, 'Group settlement document exists');
    const payload = JSON.parse(settlementDoc.payload);
    assert.strictEqual(payload.billing_mode, 'without_gst');
    assert.strictEqual(money(payload.total_tax), 0);
    assert.strictEqual(money(payload.cgst || 0), 0);
    assert.strictEqual(money(payload.sgst || 0), 0);
    assert.strictEqual(money(payload.grand_total), 5000);
    assert.ok(/WITHOUT GST/i.test(String(payload.document_label || '')), `Group bill label: ${payload.document_label}`);
    pass('Group checkout With Without GST creates room bills and group invoice with zero GST');

    // 4. Group checkout is rejected when disabled.
    const blockedRooms = await freeRooms(day(0), day(1), 2);
    const blockedGroupId = await createGroup(day(0), day(1), blockedRooms, [2000, 2000]);
    const blockedDetail = await request('GET', `/api/v1/groups/${blockedGroupId}`);
    const blockedCheckIn = await request('POST', `/api/v1/groups/${blockedGroupId}/check-in-selected`, {
      room_reservation_ids: blockedDetail.body.rooms.map(r => r.id)
    });
    assert.strictEqual(blockedCheckIn.status, 200, JSON.stringify(blockedCheckIn.body));
    await setWithoutGst(false);
    const blockedGroup = await request('POST', `/api/v1/groups/${blockedGroupId}/checkout`, {
      payment_method: 'cash', billing_mode: 'without_gst', idempotency_key: 'v145-group-blocked'
    });
    assert.strictEqual(blockedGroup.status, 400, JSON.stringify(blockedGroup.body));
    assert.ok(/disabled/i.test(String(blockedGroup.body.error || '')), JSON.stringify(blockedGroup.body));
    const groupState = await db.get('SELECT status FROM group_reservations WHERE id = ?', [blockedGroupId]);
    assert.notStrictEqual(groupState.status, 'completed', 'Blocked group checkout rolls back');
    await setWithoutGst(true);
    pass('Server blocks group Without GST checkout when the option is disabled');

    console.log(`\nAll ${passCount} v1.4.5 Without GST checks passed.`);
  } finally {
    await new Promise(r => server.close(r));
  }
}

main().catch(err => {
  console.error('v1.4.5 Without GST tests failed:', err);
  process.exit(1);
});
