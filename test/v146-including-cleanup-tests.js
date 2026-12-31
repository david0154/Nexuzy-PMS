// v1.4.6 Including GST checkout, Without GST auto-delete and cloud auto-config tests.
const path = require('path');
process.env.NODE_ENV = 'test';
process.env.DB_PATH = process.env.DB_PATH || path.join(__dirname, '..', 'data', 'test-v146-including-cleanup.db');
const assert = require('assert');
const http = require('http');
const app = require('../server/app');
const db = require('../server/config/database');
const runSeed = require('../server/db/seed');
const cleanup = require('../server/services/without-gst-cleanup');
const agent = require('../server/services/cloud/agent');

let server;
let baseUrl;
let token = '';
let passCount = 0;
function pass(label) { passCount += 1; console.log(`PASS ${label}`); }

function request(method, urlPath, body = null, bearer = token, extraHeaders = {}) {
  return new Promise((resolve, reject) => {
    const url = new URL(urlPath, baseUrl);
    const headers = { 'Content-Type': 'application/json', ...extraHeaders };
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
      guest_name: `Cleanup Guest ${index + 1}`,
      nightly_rate: rates[index]
    }))
  });
  assert.strictEqual(res.status, 200, JSON.stringify(res.body));
  return res.body.groupId;
}

async function checkInGroup(groupId) {
  const detail = await request('GET', `/api/v1/groups/${groupId}`);
  assert.strictEqual(detail.status, 200, JSON.stringify(detail.body));
  const checkIn = await request('POST', `/api/v1/groups/${groupId}/check-in-selected`, {
    room_reservation_ids: detail.body.rooms.map(r => r.id)
  });
  assert.strictEqual(checkIn.status, 200, JSON.stringify(checkIn.body));
  return detail.body;
}

async function walkIn(name, phone, rate) {
  const rooms = await freeRooms(day(0), day(1), 1);
  assert.ok(rooms.length === 1, 'One free room for walk-in');
  const res = await request('POST', '/api/v1/stays/walk-in', {
    first_name: name, phone, room_id: rooms[0].id, nights: 1, rate_per_night: rate, adults: 1
  });
  assert.strictEqual(res.status, 200, JSON.stringify(res.body));
  return res.body.stayId;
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
    const prop = await db.get('SELECT * FROM properties LIMIT 1');
    const today = day(0);

    // 1. Auto-delete setting defaults off and can be enabled/disabled.
    const propBefore = await request('GET', '/api/v1/properties/current');
    assert.strictEqual(propBefore.status, 200, JSON.stringify(propBefore.body));
    assert.strictEqual(Number(propBefore.body.property.without_gst_auto_delete_enabled || 0), 0, 'Auto-delete is off by default');
    const enable = await request('PATCH', '/api/v1/settings/property', { without_gst_auto_delete_enabled: true });
    assert.strictEqual(enable.status, 200, JSON.stringify(enable.body));
    assert.strictEqual(Number(enable.body.property.without_gst_auto_delete_enabled), 1);
    const disable = await request('PATCH', '/api/v1/settings/property', { without_gst_auto_delete_enabled: false });
    assert.strictEqual(Number(disable.body.property.without_gst_auto_delete_enabled), 0);
    await request('PATCH', '/api/v1/settings/property', { without_gst_auto_delete_enabled: true });
    pass('Without GST auto-delete setting defaults off and can be toggled in Settings');

    // 2. Individual Including GST preview and checkout.
    const inclStayId = await walkIn('Including', '+91 90000 77771', 2000);
    const pvWith = await request('GET', `/api/v1/stays/${inclStayId}/checkout-preview`);
    assert.strictEqual(pvWith.status, 200, JSON.stringify(pvWith.body));
    assert.strictEqual(pvWith.body.preview.billing_mode, 'with_gst');
    const withTax = money(pvWith.body.preview.totals.total_tax);
    assert.ok(withTax > 0, 'With GST preview has tax');

    const pvIncl = await request('GET', `/api/v1/stays/${inclStayId}/checkout-preview?gst_mode=including_gst`);
    assert.strictEqual(pvIncl.status, 200, JSON.stringify(pvIncl.body));
    const inclPreview = pvIncl.body.preview;
    assert.strictEqual(inclPreview.billing_mode, 'including_gst');
    assert.ok(inclPreview.including_gst_applied, 'Including GST adjustment applied in preview');
    assert.strictEqual(money(inclPreview.totals.gross_charges), 2000, 'Including GST gross stays at the room price');
    assert.ok(Math.abs(money(inclPreview.totals.total_tax) - 214.29) < 0.02, `Included GST should be 214.29, got ${inclPreview.totals.total_tax}`);
    assert.ok(Math.abs(money(inclPreview.totals.balance_due) - 2000) < 0.02, 'Payable equals the inclusive room price');
    const inclBreak = inclPreview.tax_breakdown || [];
    assert.strictEqual(inclBreak.length, 1, 'Including GST preview has a tax breakdown row');
    assert.ok(Math.abs(Number(inclBreak[0].taxable_value) - 1785.71) < 0.02 && Math.abs(Number(inclBreak[0].tax_amount) - 214.29) < 0.02, JSON.stringify(inclBreak));

    const inclKey = `v146-including-${Date.now()}`;
    const inclCheckout = await request('POST', `/api/v1/stays/${inclStayId}/checkout-payment`, {
      payment_method: 'cash', billing_mode: 'including_gst', refund_acknowledged: true
    }, token, { 'Idempotency-Key': inclKey });
    assert.strictEqual(inclCheckout.status, 200, JSON.stringify(inclCheckout.body));
    const inclInv = inclCheckout.body.invoice;
    assert.ok(inclInv, 'Including GST checkout issues an invoice');
    assert.strictEqual(inclInv.billing_mode, 'including_gst');
    assert.strictEqual(inclInv.is_tax_invoice, true);
    assert.ok(/INCLUDING GST/i.test(String(inclInv.document_label || '')), `Including GST label: ${inclInv.document_label}`);
    assert.strictEqual(money(inclInv.grand_total), 2000, 'Invoice grand total equals the inclusive room price');
    assert.ok(Math.abs(money(inclInv.total_tax) - 214.29) < 0.02, `Invoice total tax is included GST, got ${inclInv.total_tax}`);
    assert.ok(Math.abs(money(Number(inclInv.cgst || 0) + Number(inclInv.sgst || 0)) - money(inclInv.total_tax)) < 0.02, 'CGST + SGST equals included GST');
    const inclStored = await db.get('SELECT billing_mode, total_tax, grand_total FROM invoices WHERE id = ?', [inclInv.id]);
    assert.strictEqual(inclStored.billing_mode, 'including_gst');
    assert.strictEqual(money(inclStored.grand_total), 2000);

    const inclJournal = await db.get(
      "SELECT id FROM journal_entries WHERE source_type = 'invoice' AND reference = ?", [inclInv.invoice_number]
    );
    assert.ok(inclJournal, 'Including GST invoice posts to accounting');
    const inclLines = await db.all(
      `SELECT a.account_code, jl.debit, jl.credit FROM journal_lines jl
       JOIN chart_of_accounts a ON a.id = jl.account_id WHERE jl.journal_entry_id = ?`,
      [inclJournal.id]
    );
    const roomRevenueCredit = money(inclLines.filter(l => l.account_code === '4000').reduce((s, l) => s + Number(l.credit || 0) - Number(l.debit || 0), 0));
    const gstCredit = money(inclLines.filter(l => ['2200', '2201', '2202'].includes(l.account_code)).reduce((s, l) => s + Number(l.credit || 0) - Number(l.debit || 0), 0));
    assert.ok(Math.abs(roomRevenueCredit - 1785.71) < 0.02, `Room revenue should be net 1785.71, got ${roomRevenueCredit}`);
    assert.ok(Math.abs(gstCredit - 214.29) < 0.03, `Output GST should be 214.29, got ${gstCredit}`);
    const receivable = money(inclLines.reduce((s, l) => s + Number(l.debit || 0) - Number(l.credit || 0), 0));
    assert.ok(Math.abs(receivable) < 0.02, 'Journal debits equal credits');

    const gstInclSummary = await request('GET', `/api/v1/gst/summary?from=${today}&to=${today}`);
    assert.strictEqual(gstInclSummary.status, 200, JSON.stringify(gstInclSummary.body));
    assert.ok(Math.abs(Number(gstInclSummary.body.output.taxable_value || 0) - 1785.71) < 0.02, 'Including GST taxable value is net of included tax');
    assert.ok(Math.abs(Number(gstInclSummary.body.output.total_tax || 0) - 214.29) < 0.02, 'Including GST appears in GST output tax');
    assert.strictEqual(Number(gstInclSummary.body.without_gst_invoice_count || 0), 0, 'Including GST is not counted as Without GST');
    pass('Individual Including GST preview, checkout, invoice and accounting show embedded GST');

    // 3. Group Including GST preview and checkout.
    const grpRooms = await freeRooms(day(0), day(1), 2);
    const inclGroupId = await createGroup(day(0), day(1), grpRooms, [2000, 3000]);
    const inclGroupDetail = await checkInGroup(inclGroupId);
    const grpPv = await request('GET', `/api/v1/groups/${inclGroupId}/settlement-preview?gst_mode=including_gst`);
    assert.strictEqual(grpPv.status, 200, JSON.stringify(grpPv.body));
    const stIncl = grpPv.body.settlement || grpPv.body;
    assert.strictEqual(stIncl.billing_mode || (stIncl.totals && stIncl.totals.billing_mode), 'including_gst');
    assert.ok(Math.abs(money((grpPv.body.totals || stIncl.totals).total_charges) - 5000) < 0.02, 'Group including total equals room rent sum');
    assert.ok((stIncl.rooms || []).every(r => Number(r.tax || 0) > 0), 'Group including rooms show included tax');
    const inclTaxSum = money((stIncl.rooms || []).reduce((s, r) => s + Number(r.tax || 0), 0));
    assert.ok(Math.abs(inclTaxSum - 535.71) < 0.03, `Group included tax should be 535.71, got ${inclTaxSum}`);
    const grpRoomPv = await request('GET', `/api/v1/groups/${inclGroupId}/rooms/${inclGroupDetail.rooms[0].id}/checkout-preview?gst_mode=including_gst`);
    assert.strictEqual(grpRoomPv.status, 200, JSON.stringify(grpRoomPv.body));
    assert.strictEqual(grpRoomPv.body.preview.billing_mode, 'including_gst');
    assert.ok(Math.abs(money(grpRoomPv.body.preview.totals.balance_due) - 2000) < 0.02);
    assert.ok(Math.abs(money(grpRoomPv.body.preview.totals.total_tax) - 214.29) < 0.02);

    const grpCheckout = await request('POST', `/api/v1/groups/${inclGroupId}/checkout`, {
      payment_method: 'cash', billing_mode: 'including_gst', idempotency_key: `v146-group-incl-${Date.now()}`
    });
    assert.strictEqual(grpCheckout.status, 200, JSON.stringify(grpCheckout.body));
    assert.strictEqual(grpCheckout.body.group.status, 'completed');
    assert.strictEqual(grpCheckout.body.billing_mode, 'including_gst');
    assert.ok(Math.abs(money(grpCheckout.body.payment_received) - 5000) < 0.02, 'Group payment is collected on the inclusive room total');
    const inclGroupInvoices = await db.all(
      `SELECT i.id, i.billing_mode, i.total_tax, i.grand_total FROM invoices i
       JOIN folios f ON f.id = i.folio_id JOIN stays s ON s.id = f.stay_id
       JOIN group_room_reservations gr ON gr.id = s.group_room_reservation_id
       WHERE gr.group_id = ? AND i.status != 'cancelled'`, [inclGroupId]
    );
    assert.strictEqual(inclGroupInvoices.length, 2);
    assert.ok(inclGroupInvoices.every(row => row.billing_mode === 'including_gst'), 'Each group room bill is Including GST');
    assert.ok(Math.abs(money(inclGroupInvoices.reduce((s, row) => s + Number(row.grand_total || 0), 0)) - 5000) < 0.02);
    assert.ok(Math.abs(money(inclGroupInvoices.reduce((s, row) => s + Number(row.total_tax || 0), 0)) - 535.71) < 0.03);
    const inclSettlementDoc = await db.get(
      "SELECT payload FROM booking_documents WHERE group_id = ? AND document_type = 'group_settlement' ORDER BY created_at DESC LIMIT 1",
      [inclGroupId]
    );
    assert.ok(inclSettlementDoc, 'Including GST group settlement document exists');
    const inclPayload = JSON.parse(inclSettlementDoc.payload);
    assert.strictEqual(inclPayload.billing_mode, 'including_gst');
    assert.ok(/INCLUDING GST/i.test(String(inclPayload.document_label || '')), `Group label: ${inclPayload.document_label}`);
    assert.ok(Math.abs(money(inclPayload.grand_total) - 5000) < 0.02);
    assert.ok(Math.abs(money(inclPayload.total_tax) - 535.71) < 0.03);
    pass('Group Including GST checkout creates room bills and a consolidated invoice with embedded GST');

    // 4. Without GST auto-delete logic: only old Without GST records are cleaned.
    const withStayId = await walkIn('WithGstKeep', '+91 90000 77772', 1500);
    const withCheckout = await request('POST', `/api/v1/stays/${withStayId}/checkout-payment`, {
      payment_method: 'cash', refund_acknowledged: true
    }, token, { 'Idempotency-Key': `v146-with-${Date.now()}` });
    assert.strictEqual(withCheckout.status, 200, JSON.stringify(withCheckout.body));
    assert.strictEqual(withCheckout.body.invoice.billing_mode, 'with_gst');

    const noStayId = await walkIn('NoAutoDelete', '+91 90000 77773', 1200);
    const noCheckout = await request('POST', `/api/v1/stays/${noStayId}/checkout-payment`, {
      payment_method: 'cash', billing_mode: 'without_gst', refund_acknowledged: true
    }, token, { 'Idempotency-Key': `v146-no-${Date.now()}` });
    assert.strictEqual(noCheckout.status, 200, JSON.stringify(noCheckout.body));
    assert.strictEqual(noCheckout.body.invoice.billing_mode, 'without_gst');
    const noInvId = noCheckout.body.invoice.id;
    const noInvNumber = noCheckout.body.invoice.invoice_number;
    const noStay = await db.get('SELECT * FROM stays WHERE id = ?', [noStayId]);
    const noFolio = await db.get('SELECT id FROM folios WHERE stay_id = ?', [noStayId]);
    const noPayments = await db.all('SELECT id FROM payments WHERE folio_id = ?', [noFolio.id]);
    const noJournal = await db.get("SELECT id FROM journal_entries WHERE source_type = 'invoice' AND source_id = ?", [noInvId]);
    assert.ok(noJournal, 'Without GST invoice posted a journal before cleanup');

    // With auto-delete turned off, even an old Without GST record must stay.
    await request('PATCH', '/api/v1/settings/property', { without_gst_auto_delete_enabled: false });
    const offRun = await cleanup.runCleanup({ now: Date.now() + 25 * 60 * 1000 });
    assert.strictEqual(Number(offRun.deleted_stays || 0), 0, 'Cleanup does nothing while setting is off');
    assert.ok(await db.get('SELECT id FROM stays WHERE id = ?', [noStayId]), 'Setting off keeps old Without GST record');
    await request('PATCH', '/api/v1/settings/property', { without_gst_auto_delete_enabled: true });

    // Five minutes after checkout the record is still inside the 20-minute window.
    const earlyRun = await cleanup.runCleanup({ now: Date.now() + 5 * 60 * 1000 });
    assert.strictEqual(Number(earlyRun.deleted_stays || 0), 0, '20-minute retention keeps a recent Without GST record');
    assert.ok(await db.get('SELECT id FROM stays WHERE id = ?', [noStayId]), 'Recent Without GST stay is still present');

    const cleanRun = await cleanup.runCleanup({ now: Date.now() + 25 * 60 * 1000 });
    assert.ok(Number(cleanRun.deleted_stays || 0) >= 1, `Cleanup deletes old Without GST stay: ${JSON.stringify(cleanRun)}`);
    assert.strictEqual(await db.get('SELECT id FROM stays WHERE id = ?', [noStayId]), undefined, 'Without GST stay is deleted');
    assert.strictEqual(await db.get('SELECT id FROM folios WHERE id = ?', [noFolio.id]), undefined, 'Without GST folio is deleted');
    assert.strictEqual(await db.get('SELECT id FROM invoices WHERE id = ?', [noInvId]), undefined, 'Without GST invoice is deleted');
    for (const pay of noPayments) {
      assert.strictEqual(await db.get('SELECT id FROM payments WHERE id = ?', [pay.id]), undefined, 'Without GST payment is deleted');
    }
    assert.strictEqual(await db.get('SELECT id FROM journal_entries WHERE id = ?', [noJournal.id]), undefined, 'Without GST journal is deleted');
    if (noStay.reservation_id) {
      assert.strictEqual(await db.get('SELECT id FROM reservations WHERE id = ?', [noStay.reservation_id]), undefined, 'Without GST reservation is deleted');
    }
    // With GST and Including GST data must survive.
    assert.ok(await db.get('SELECT id FROM stays WHERE id = ?', [withStayId]), 'With GST stay survives cleanup');
    assert.ok(await db.get('SELECT id FROM invoices WHERE invoice_number = ?', [withCheckout.body.invoice.invoice_number]), 'With GST invoice survives cleanup');
    assert.ok(await db.get('SELECT id FROM stays WHERE id = ?', [inclStayId]), 'Including GST stay survives cleanup');
    assert.ok(await db.get('SELECT id FROM invoices WHERE id = ?', [inclInv.id]), 'Including GST invoice survives cleanup');
    assert.ok(await db.get('SELECT id FROM group_reservations WHERE id = ?', [inclGroupId]), 'Including GST group survives cleanup');
    const cleanupAudit = await db.get(
      "SELECT details FROM audit_logs WHERE property_id = ? AND action = 'WITHOUT_GST_AUTO_CLEANUP' ORDER BY created_at DESC LIMIT 1",
      [prop.id]
    );
    assert.ok(cleanupAudit, 'Cleanup writes an audit log row');
    assert.ok(!String(cleanupAudit.details || '').includes('NoAutoDelete') && !String(cleanupAudit.details || '').includes('90000 77773'), 'Cleanup audit log carries no guest PII');
    pass('Without GST records auto-delete after 20 minutes; With GST and Including GST records are preserved');

    // 4b. An individual reservation checked out Without GST must remain visible
    // in Reservations, Folios and GST during the 20-minute window, then all go.
    const retRooms = await freeRooms(day(0), day(1), 1);
    const retRes = await request('POST', '/api/v1/reservations', {
      guest_data: { first_name: 'Retained', last_name: 'Reservation', phone: '9000012345' },
      check_in_date: day(0), check_out_date: day(1), room_type_id: retRooms[0].room_type_id,
      assigned_room_id: retRooms[0].id, auto_assign: true, adult_count: 1, child_count: 0, rate_per_night: 2000
    });
    assert.strictEqual(retRes.status, 200, JSON.stringify(retRes.body));
    const retResId = retRes.body.reservationId;
    const retCheckIn = await request('POST', '/api/v1/stays/check-in-reservation', {
      reservation_id: retResId, auto_assign: true
    });
    assert.strictEqual(retCheckIn.status, 200, JSON.stringify(retCheckIn.body));
    const retStayId = retCheckIn.body.stayId || retCheckIn.body.stay_id;
    const retCheckout = await request('POST', `/api/v1/stays/${retStayId}/checkout-payment`, {
      payment_method: 'cash', billing_mode: 'without_gst', refund_acknowledged: true
    }, token, { 'Idempotency-Key': `v146-retained-${Date.now()}` });
    assert.strictEqual(retCheckout.status, 200, JSON.stringify(retCheckout.body));
    assert.strictEqual(retCheckout.body.invoice.billing_mode, 'without_gst');
    const retFolio = await db.get('SELECT id FROM folios WHERE stay_id = ?', [retStayId]);

    const retainedReservations = await request('GET', '/api/v1/reservations');
    const retainedRow = (retainedReservations.body.reservations || []).find(r => r.id === retResId);
    assert.ok(retainedRow, 'Checked-out Without GST reservation is immediately visible in Reservations');
    assert.strictEqual(retainedRow.status, 'checked_out');
    assert.strictEqual(retainedRow.without_gst_auto_delete, true, 'Reservation carries retention flag');
    assert.ok(retainedRow.auto_delete_at, 'Reservation carries auto-delete time for the UI');

    const retainedFolios = await request('GET', '/api/v1/folios');
    const retainedFolioRow = (retainedFolios.body.folios || []).find(f => f.id === retFolio.id);
    assert.ok(retainedFolioRow, 'Checked-out Without GST folio is immediately visible in Folios');
    assert.strictEqual(retainedFolioRow.without_gst_auto_delete, true, 'Folio carries retention flag');
    assert.ok(retainedFolioRow.auto_delete_at, 'Folio carries auto-delete time for the UI');

    const gstBeforeRetained = await request('GET', `/api/v1/gst/summary?from=${today}&to=${today}`);
    assert.strictEqual(gstBeforeRetained.status, 200, JSON.stringify(gstBeforeRetained.body));
    const withoutGstCountBefore = Number(gstBeforeRetained.body.without_gst_invoice_count || 0);
    assert.ok(withoutGstCountBefore >= 1, 'Without GST bill is visible in GST summary during retention');

    const earlyRetained = await cleanup.runCleanup({ now: Date.now() + 5 * 60 * 1000 });
    assert.strictEqual(Number(earlyRetained.deleted_reservations || 0), 0, 'Reservation is not cleaned at 5 minutes');
    const stillThere = await request('GET', '/api/v1/reservations');
    assert.ok((stillThere.body.reservations || []).some(r => r.id === retResId), 'Reservation stays visible at 5 minutes');

    const afterRetained = await cleanup.runCleanup({ now: Date.now() + 25 * 60 * 1000 });
    assert.ok(Number(afterRetained.deleted_reservations || 0) >= 1, `Retained reservation is cleaned at 25 minutes: ${JSON.stringify(afterRetained)}`);
    const goneReservations = await request('GET', '/api/v1/reservations');
    assert.ok(!(goneReservations.body.reservations || []).some(r => r.id === retResId), 'Reservation is gone from Reservations after cleanup');
    const goneFolios = await request('GET', '/api/v1/folios');
    assert.ok(!(goneFolios.body.folios || []).some(f => f.id === retFolio.id), 'Folio is gone from Folios after cleanup');
    const gstAfterRetained = await request('GET', `/api/v1/gst/summary?from=${today}&to=${today}`);
    assert.strictEqual(Number(gstAfterRetained.body.without_gst_invoice_count || 0), withoutGstCountBefore - 1, 'Without GST bill is gone from GST summary after cleanup');
    pass('Without GST reservation stays in Reservations, Folios and GST for 20 minutes, then all are removed together');

    // 5. Whole group Without GST cleanup removes the group, room stays, folios, invoices and payments.
    const noGrpRooms = await freeRooms(day(0), day(1), 2);
    const noGroupId = await createGroup(day(0), day(1), noGrpRooms, [2000, 3000]);
    await checkInGroup(noGroupId);
    const noGroupCheckout = await request('POST', `/api/v1/groups/${noGroupId}/checkout`, {
      payment_method: 'cash', billing_mode: 'without_gst', idempotency_key: `v146-group-no-${Date.now()}`
    });
    assert.strictEqual(noGroupCheckout.status, 200, JSON.stringify(noGroupCheckout.body));
    assert.strictEqual(noGroupCheckout.body.group.status, 'completed');
    const noGroup = await db.get('SELECT * FROM group_reservations WHERE id = ?', [noGroupId]);
    const noGroupStays = await db.all(
      `SELECT s.id FROM stays s JOIN group_room_reservations gr ON gr.id = s.group_room_reservation_id WHERE gr.group_id = ?`, [noGroupId]
    );
    const noGroupInvoices = await db.all(
      `SELECT i.id, i.invoice_number FROM invoices i JOIN folios f ON f.id = i.folio_id
       JOIN stays s ON s.id = f.stay_id JOIN group_room_reservations gr ON gr.id = s.group_room_reservation_id WHERE gr.group_id = ?`, [noGroupId]
    );
    const noGroupPayments = await db.all('SELECT id FROM payments WHERE group_id = ?', [noGroupId]);
    assert.ok(noGroupStays.length === 2 && noGroupInvoices.length === 2, 'Without GST group has two stays and invoices');

    const groupCleanRun = await cleanup.runCleanup({ now: Date.now() + 25 * 60 * 1000 });
    assert.ok(Number(groupCleanRun.deleted_groups || 0) >= 1, `Cleanup deletes completed Without GST group: ${JSON.stringify(groupCleanRun)}`);
    assert.strictEqual(await db.get('SELECT id FROM group_reservations WHERE id = ?', [noGroupId]), undefined, 'Without GST group row is deleted');
    assert.strictEqual(await db.get('SELECT id FROM group_room_reservations WHERE group_id = ? LIMIT 1', [noGroupId]), undefined, 'Group room slots are deleted');
    for (const stay of noGroupStays) {
      assert.strictEqual(await db.get('SELECT id FROM stays WHERE id = ?', [stay.id]), undefined, 'Group room stay is deleted');
    }
    for (const invoice of noGroupInvoices) {
      assert.strictEqual(await db.get('SELECT id FROM invoices WHERE id = ?', [invoice.id]), undefined, 'Group room invoice is deleted');
      const journal = await db.get("SELECT id FROM journal_entries WHERE source_type = 'invoice' AND reference = ?", [invoice.invoice_number]);
      assert.ok(!journal, 'Group room invoice journal is deleted');
    }
    for (const payment of noGroupPayments) {
      assert.strictEqual(await db.get('SELECT id FROM payments WHERE id = ?', [payment.id]), undefined, 'Group payment is deleted');
    }
    if (noGroup.master_folio_id) {
      assert.strictEqual(await db.get('SELECT id FROM folios WHERE id = ?', [noGroup.master_folio_id]), undefined, 'Group master folio is deleted');
    }
    assert.strictEqual(await db.get('SELECT id FROM booking_documents WHERE group_id = ? LIMIT 1', [noGroupId]), undefined, 'Group settlement documents are deleted');
    assert.strictEqual(await db.get('SELECT id FROM group_settlement_snapshots WHERE group_id = ? LIMIT 1', [noGroupId]), undefined, 'Group settlement snapshots are deleted');
    assert.ok(await db.get('SELECT id FROM group_reservations WHERE id = ?', [inclGroupId]), 'Including GST group still survives after group cleanup');
    pass('Without GST group checkout cleans group, rooms, bills, payments and documents; Including GST group stays');

    // 6. Cloud, remote staff and Internet Room QR are independent owner switches.
    const propBeforeCloud = await db.get('SELECT room_qr_enabled, guest_portal_enabled FROM properties WHERE id = ?', [prop.id]);
    const cloudOn = await request('PATCH', '/api/v1/cloud', { enabled: true });
    assert.strictEqual(cloudOn.status, 200, JSON.stringify(cloudOn.body));
    const cloudCfg = cloudOn.body.config || cloudOn.body.status || {};
    assert.strictEqual(cloudCfg.enabled, true, 'Cloud connection is enabled');
    assert.strictEqual(cloudCfg.remote_staff_enabled, false, 'Enabling cloud does not auto-turn on remote staff access');
    assert.strictEqual(cloudCfg.internet_room_qr_enabled, false, 'Enabling cloud does not auto-turn on Internet Room QR');
    const propAfterCloud = await db.get('SELECT room_qr_enabled, guest_portal_enabled FROM properties WHERE id = ?', [prop.id]);
    assert.strictEqual(Number(propAfterCloud.room_qr_enabled), Number(propBeforeCloud.room_qr_enabled), 'Enabling cloud does not change the Room QR feature switch');
    assert.strictEqual(Number(propAfterCloud.guest_portal_enabled), Number(propBeforeCloud.guest_portal_enabled), 'Enabling cloud does not change the Guest Portal feature switch');

    // Owner can turn on only remote staff, or only Internet Room QR.
    const staffOnly = await request('PATCH', '/api/v1/cloud', { remote_staff_enabled: true, internet_room_qr_enabled: false });
    assert.strictEqual(staffOnly.status, 200, JSON.stringify(staffOnly.body));
    assert.strictEqual((staffOnly.body.config || staffOnly.body.status).remote_staff_enabled, true, 'Remote staff can be enabled by itself');
    assert.strictEqual((staffOnly.body.config || staffOnly.body.status).internet_room_qr_enabled, false, 'Internet Room QR stays off when only staff is needed');
    const qrOnly = await request('PATCH', '/api/v1/cloud', { internet_room_qr_enabled: true, remote_staff_enabled: false });
    assert.strictEqual(qrOnly.status, 200, JSON.stringify(qrOnly.body));
    assert.strictEqual((qrOnly.body.config || qrOnly.body.status).remote_staff_enabled, false, 'Remote staff stays off when only Internet Room QR is needed');
    assert.strictEqual((qrOnly.body.config || qrOnly.body.status).internet_room_qr_enabled, true, 'Internet Room QR can be enabled by itself');
    const propAfterQr = await db.get('SELECT room_qr_enabled, guest_portal_enabled FROM properties WHERE id = ?', [prop.id]);
    assert.strictEqual(Number(propAfterQr.room_qr_enabled), 1, 'Turning on Internet Room QR prepares the Room QR feature');
    assert.strictEqual(Number(propAfterQr.guest_portal_enabled), 1, 'Turning on Internet Room QR prepares the Guest Portal feature');

    // Manual turn-off after cloud is already enabled must be respected.
    const manualOff = await request('PATCH', '/api/v1/cloud', { internet_room_qr_enabled: false });
    assert.strictEqual(manualOff.status, 200, JSON.stringify(manualOff.body));
    assert.strictEqual((manualOff.body.config || manualOff.body.status).internet_room_qr_enabled, false, 'Manual Internet Room QR off is respected');
    await request('PATCH', '/api/v1/cloud', { internet_room_qr_enabled: true, remote_staff_enabled: true });

    // Simulate a connected device with the cloud guest base. Auto-config must
    // create missing room QR tokens and the poster must print using cloud URL.
    await db.run(
      `UPDATE cloud_connection SET device_id = ?, guest_base_url = ?, status = 'connected' WHERE property_id = ?`,
      ['dev-test-v146', 'https://guest.nexuzy.in/g/nxh_testhotel', prop.id]
    );
    const qrAuto = await agent.autoConfigureCloudFeatures(prop.id, { force: false, userId: null });
    assert.ok(qrAuto && qrAuto.created >= 1, `Cloud auto-config generates missing room QR tokens: ${JSON.stringify(qrAuto)}`);
    const qrCount = await db.get('SELECT COUNT(*) AS n FROM room_qr_codes WHERE property_id = ?', [prop.id]);
    const roomCount = await db.get('SELECT COUNT(*) AS n FROM rooms WHERE property_id = ?', [prop.id]);
    assert.strictEqual(Number(qrCount.n), Number(roomCount.n), 'Every room has a permanent QR token after cloud auto-config');

    // With local LAN off, room QR list/diagnostics/poster must still work via cloud.
    const lanOff = await request('PATCH', '/api/v1/network/config', { enabled: false });
    assert.strictEqual(lanOff.status, 200, JSON.stringify(lanOff.body));
    const qrList = await request('GET', '/api/v1/room-qr');
    assert.strictEqual(qrList.status, 200, JSON.stringify(qrList.body));
    assert.strictEqual(qrList.body.portal_cloud, true, 'Room QR list detects cloud guest URL');
    assert.ok(String(qrList.body.portal_base_url || '').includes('guest.nexuzy.in'), `Cloud base used: ${qrList.body.portal_base_url}`);
    assert.ok(qrList.body.rooms.every(r => r.qr_status === 'active' && String(r.portal_url || '').includes('guest.nexuzy.in')), 'Every room link points at cloud guest URL');

    const diag = await request('GET', '/api/v1/room-qr/diagnostics');
    assert.strictEqual(diag.status, 200, JSON.stringify(diag.body));
    assert.strictEqual(diag.body.portal_cloud, true, 'Diagnostics reports cloud mode');
    const check = key => (diag.body.checks || []).find(row => row.key === key) || {};
    assert.strictEqual(check('internet_room_qr').ok, true, 'Diagnostics cloud Room QR check passes');
    assert.strictEqual(check('link_detection').ok, true, 'Diagnostics detects the cloud guest link');
    assert.strictEqual(check('route').ok, true, 'Diagnostics cloud route passes without local probe');
    assert.strictEqual(check('lan').ok, true, 'Diagnostics does not mark LAN off as failure while cloud link is active');

    const roomId = qrList.body.rooms[0].room_id;
    const poster = await request('GET', `/api/v1/room-qr/${roomId}/poster?format=png`);
    assert.strictEqual(poster.status, 200, `Cloud room QR poster downloads with LAN off: ${poster.status} ${poster.raw ? poster.raw.toString().slice(0, 120) : ''}`);
    assert.ok(poster.raw && poster.raw.length > 500, 'Poster PNG has content');
    const batch = await request('POST', '/api/v1/room-qr/posters/pdf', { room_ids: [roomId] });
    assert.strictEqual(batch.status, 200, `Cloud room QR PDF poster prints with LAN off: ${batch.status}`);
    assert.ok(batch.raw && batch.raw.length > 500, 'Poster PDF has content');
    pass('Cloud switches are independent, Internet Room QR prepares tokens and prints cloud poster with LAN off');

    await request('PATCH', '/api/v1/network/config', { enabled: true });
    console.log(`\nAll ${passCount} v1.4.6 Including GST, cleanup and cloud auto-config checks passed.`);
  } finally {
    await new Promise(r => server.close(r));
  }
}

main().catch(err => {
  console.error('v1.4.6 Including GST / cleanup tests failed:', err);
  process.exit(1);
});
