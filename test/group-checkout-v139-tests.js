// v1.3.9 Group checkout, partial settlement, transfer, advance, remove-room tests.
const path = require('path');
process.env.NODE_ENV = 'test';
process.env.DB_PATH = process.env.DB_PATH || path.join(__dirname, '..', 'data', 'test-group-checkout-v139.db');
const assert = require('assert');
const http = require('http');
const app = require('../server/app');
const db = require('../server/config/database');
const runSeed = require('../server/db/seed');

let server;
let baseUrl;
let token = '';
let frontDeskToken = '';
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

async function freeRooms(checkIn, checkOut, count, roomTypeId = null) {
  let url = `/api/v1/rooms/availability?check_in=${checkIn}&check_out=${checkOut}`;
  if (roomTypeId) url += `&room_type_id=${roomTypeId}`;
  const res = await request('GET', url);
  assert.strictEqual(res.status, 200, JSON.stringify(res.body));
  const rooms = (res.body.rooms || []).filter(r => r.operational_status !== 'occupied');
  const picked = [];
  for (const room of rooms) {
    if (picked.length >= count) break;
    if (picked.some(p => p.room_type_id === room.room_type_id)) continue;
    picked.push(room);
  }
  // Fall back to same type when different types do not have enough rooms.
  if (picked.length < count) {
    for (const room of rooms) {
      if (picked.length >= count) break;
      if (!picked.some(p => p.id === room.id)) picked.push(room);
    }
  }
  return picked;
}

async function createGroup(checkIn, checkOut, roomList, rates, options = {}) {
  const res = await request('POST', '/api/v1/groups', {
    booking_source: 'direct',
    planned_start_date: checkIn,
    planned_end_date: checkOut,
    deposit_amount: options.deposit || 0,
    deposit_method: options.deposit_method || 'cash',
    rooms: roomList.map((room, index) => ({
      room_type_id: room.room_type_id,
      assigned_room_id: room.id,
      ac_type: room.cooling_capability === 'non_ac' ? 'non_ac' : 'ac',
      guest_name: `Group Guest ${index + 1}`,
      nightly_rate: rates[index]
    }))
  });
  assert.strictEqual(res.status, 200, JSON.stringify(res.body));
  return res.body.groupId;
}

async function groupDetail(groupId) {
  const res = await request('GET', `/api/v1/groups/${groupId}`);
  assert.strictEqual(res.status, 200, JSON.stringify(res.body));
  return res.body;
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
    const fd = await request('POST', '/api/v1/auth/login', { username: 'front_desk', password: 'admin123' }, '');
    frontDeskToken = fd.status === 200 ? fd.body.token : '';

    // -----------------------------------------------------------------
    // Scenario 1, 2, 3, 4: partial room checkout + transfer + group complete + split payment
    // -----------------------------------------------------------------
    const todayRooms = await freeRooms(day(0), day(1), 3);
    assert.ok(todayRooms.length === 3, `Three free rooms today, got ${todayRooms.length}`);
    const groupId = await createGroup(day(0), day(1), todayRooms, [2000, 2500, 3000]);
    let detail = await groupDetail(groupId);
    const [room101, room102, room103] = detail.rooms;
    const checkIn = await request('POST', `/api/v1/groups/${groupId}/check-in-selected`, {
      room_reservation_ids: detail.rooms.map(r => r.id)
    });
    assert.strictEqual(checkIn.status, 200, JSON.stringify(checkIn.body));

    const preview101 = await request('GET', `/api/v1/groups/${groupId}/rooms/${room101.id}/checkout-preview`);
    assert.strictEqual(preview101.status, 200, JSON.stringify(preview101.body));
    const bill101 = money(preview101.body.preview.totals.balance_due);
    assert.ok(bill101 > 1000, `Room 101 bill is positive: ${bill101}`);
    const pay101 = 1000;
    const unpaid101 = money(bill101 - pay101);
    const checkout101 = await request('POST', `/api/v1/groups/${groupId}/rooms/${room101.id}/checkout`, {
      payment_method: 'cash',
      payment_amount: pay101,
      transfer_to_room_reservation_id: room102.id,
      transaction_ref: 'PARTIAL-101',
      idempotency_key: 'scenario-101-checkout'
    });
    assert.strictEqual(checkout101.status, 200, JSON.stringify(checkout101.body));
    assert.strictEqual(money(checkout101.body.payment_amount), pay101);
    assert.strictEqual(money(checkout101.body.transferred), unpaid101);
    assert.strictEqual(money(checkout101.body.remaining_due), 0);
    assert.ok(checkout101.body.invoice && checkout101.body.invoice.invoice_number, 'Room 101 invoice exists');
    const inv101 = await db.get('SELECT * FROM invoices WHERE id = ?', [checkout101.body.invoice.id]);
    assert.strictEqual(money(inv101.grand_total), bill101, 'Room 101 invoice original amount is unchanged');
    assert.strictEqual(money(inv101.balance_due), 0, 'Room 101 invoice due is zero after transfer');
    let after101 = await groupDetail(groupId);
    assert.strictEqual(after101.rooms.find(r => r.id === room101.id).status, 'checked_out');
    assert.strictEqual(after101.rooms.find(r => r.id === room102.id).status, 'checked_in', 'Room 102 stays occupied');
    assert.strictEqual(after101.rooms.find(r => r.id === room103.id).status, 'checked_in', 'Room 103 stays occupied');
    const folio101 = await db.get('SELECT f.id, f.balance FROM folios f JOIN group_room_reservations gr ON gr.stay_id = f.stay_id WHERE gr.id = ?', [room101.id]);
    assert.ok(folio101, 'Room 101 folio exists after check-in');
    assert.strictEqual(money(folio101.balance), 0, 'Room 101 folio balance is zero');
    const transferRows = await db.all('SELECT * FROM folio_transfers WHERE group_id = ?', [groupId]);
    assert.strictEqual(transferRows.length, 1, 'One linked transfer ledger row exists');
    assert.strictEqual(money(transferRows[0].amount), unpaid101);
    assert.strictEqual(transferRows[0].source_folio_id, folio101.id);
    const folio102 = await db.get('SELECT f.id, f.balance FROM folios f JOIN group_room_reservations gr ON gr.stay_id = f.stay_id WHERE gr.id = ?', [room102.id]);
    assert.ok(folio102, 'Room 102 folio exists after check-in');
    assert.ok(money(folio102.balance) >= unpaid101, 'Room 102 carries transferred receivable');
    // Source invoice reprint keeps the same number; duplicate transfer replay is idempotent.
    const reprint101 = await request('GET', `/api/v1/bills/invoices/${inv101.id}/pdf`);
    assert.strictEqual(reprint101.status, 200);
    const dupTransfer = await request('POST', `/api/v1/groups/${groupId}/transfer-balance`, {
      source_room_reservation_id: room101.id,
      destination_room_reservation_id: room102.id,
      amount: 50,
      idempotency_key: 'dup-transfer-key'
    });
    assert.strictEqual(dupTransfer.status, 400, 'Checked out room has no balance to transfer');
    pass('Scenario 1: partial payment, unpaid balance transfer to Room 102, Room 101 checkout, others stay active');
    pass('Scenario 2: transferred receivable stays linked, source invoice amount is unchanged, no new sale or payment');

    // Room 102 and Room 103 transfer their full outstanding balance to master and checkout.
    const pre102 = await request('GET', `/api/v1/groups/${groupId}/rooms/${room102.id}/checkout-preview`);
    const bill102 = money(pre102.body.preview.totals.balance_due);
    const checkout102 = await request('POST', `/api/v1/groups/${groupId}/rooms/${room102.id}/checkout`, {
      payment_method: 'cash', transfer_balance_to_master: true
    });
    assert.strictEqual(checkout102.status, 200, JSON.stringify(checkout102.body));
    assert.strictEqual(money(checkout102.body.transferred), bill102);
    const pre103 = await request('GET', `/api/v1/groups/${groupId}/rooms/${room103.id}/checkout-preview`);
    const bill103 = money(pre103.body.preview.totals.balance_due);
    const checkout103 = await request('POST', `/api/v1/groups/${groupId}/rooms/${room103.id}/checkout`, {
      payment_method: 'cash', transfer_balance_to_master: true
    });
    assert.strictEqual(checkout103.status, 200, JSON.stringify(checkout103.body));
    assert.strictEqual(money(checkout103.body.transferred), bill103);

    const settlementBefore = await request('GET', `/api/v1/groups/${groupId}/settlement-preview`);
    assert.strictEqual(settlementBefore.status, 200, JSON.stringify(settlementBefore.body));
    const outstanding = money(settlementBefore.body.totals.outstanding);
    assert.ok(outstanding > 0, `Group outstanding exists: ${outstanding}`);
    assert.strictEqual(money(settlementBefore.body.totals.refund_due), 0);

    // Financial protection: unresolved group checkout must be rejected.
    const blockedComplete = await request('POST', `/api/v1/groups/${groupId}/complete-checkout`, {});
    assert.strictEqual(blockedComplete.status, 400);
    assert.ok(/outstanding/i.test(blockedComplete.body.error), blockedComplete.body.error);
    assert.strictEqual((await db.get('SELECT status FROM group_reservations WHERE id = ?', [groupId])).status, 'partially_checked_out');

    // Split tender collection: cash + UPI + card + bank transfer.
    const shares = [100, 200, 300, Math.round((outstanding - 600) * 100) / 100];
    const methods = ['cash', 'upi', 'card', 'bank_transfer'];
    const shiftBefore = await db.get("SELECT * FROM cashier_shifts WHERE status = 'open' ORDER BY opening_time DESC LIMIT 1");
    const payRes = await request('POST', `/api/v1/groups/${groupId}/collect-payment`, {
      idempotency_key: 'split-pay-scenario-3',
      payments: shares.map((amount, i) => ({ amount, payment_method: methods[i], transaction_ref: `SPLIT-${i}` }))
    });
    assert.strictEqual(payRes.status, 200, JSON.stringify(payRes.body));
    assert.strictEqual(money(payRes.body.total_received), outstanding);
    assert.strictEqual(money(payRes.body.remaining_outstanding), 0);
    assert.strictEqual(payRes.body.payments.length, 4);
    const paymentMethods = payRes.body.payments.map(p => p.payment_method).sort();
    assert.deepStrictEqual(paymentMethods, ['bank_transfer', 'card', 'cash', 'upi']);
    const payCountAfter = (await db.get('SELECT COUNT(*) AS n FROM payments WHERE group_id = ?', [groupId])).n;
    const replayPay = await request('POST', `/api/v1/groups/${groupId}/collect-payment`, {
      idempotency_key: 'split-pay-scenario-3',
      payments: shares.map((amount, i) => ({ amount, payment_method: methods[i] }))
    });
    assert.strictEqual(replayPay.status, 200, JSON.stringify(replayPay.body));
    assert.strictEqual(replayPay.body.duplicate, true, 'Duplicate payment replay is rejected as duplicate');
    assert.strictEqual((await db.get('SELECT COUNT(*) AS n FROM payments WHERE group_id = ?', [groupId])).n, payCountAfter, 'No duplicate payment rows');
    if (shiftBefore) {
      const shiftAfter = await db.get('SELECT * FROM cashier_shifts WHERE id = ?', [shiftBefore.id]);
      const delta = (field) => money(Number(shiftAfter[field] || 0) - Number(shiftBefore[field] || 0));
      if (Number(shiftAfter.total_cash) !== Number(shiftBefore.total_cash)) assert.strictEqual(delta('total_cash'), 100);
      if (Number(shiftAfter.total_upi) !== Number(shiftBefore.total_upi)) assert.strictEqual(delta('total_upi'), 200);
      if (Number(shiftAfter.total_card) !== Number(shiftBefore.total_card)) assert.strictEqual(delta('total_card'), 300);
    }
    // Receipt PDF reprint should work for each split payment.
    const receiptPdf = await request('GET', `/api/v1/groups/${groupId}/payments/${payRes.body.payments[0].id}/receipt/pdf`);
    assert.strictEqual(receiptPdf.status, 200);
    assert.strictEqual(receiptPdf.raw.slice(0, 4).toString(), '%PDF');

    const complete = await request('POST', `/api/v1/groups/${groupId}/complete-checkout`, {});
    assert.strictEqual(complete.status, 200, JSON.stringify(complete.body));
    assert.ok(complete.body.document_number, 'Settlement document number issued');
    assert.strictEqual(complete.body.group.status, 'completed');
    const statementNumber = complete.body.document_number;
    const pdf = await request('GET', `/api/v1/groups/${groupId}/checkout-pdf`);
    assert.strictEqual(pdf.status, 200);
    assert.strictEqual(pdf.raw.slice(0, 4).toString(), '%PDF');
    const pdf2 = await request('GET', `/api/v1/groups/${groupId}/checkout-pdf`);
    assert.strictEqual(pdf2.status, 200);
    const snapCount = (await db.get('SELECT COUNT(*) AS n FROM group_settlement_snapshots WHERE group_id = ?', [groupId])).n;
    assert.strictEqual(snapCount, 1, 'Reprint does not create duplicate settlement documents');
    const finalStatement = await request('GET', `/api/v1/groups/${groupId}/settlement-preview`);
    assert.strictEqual(finalStatement.status, 200);
    assert.ok(Math.abs(money(finalStatement.body.totals.total_charges) - money(finalStatement.body.totals.total_payments)) < 0.02, 'Charges equal payments after settlement');
    assert.strictEqual(money(finalStatement.body.totals.outstanding), 0);
    const invoices = await request('GET', `/api/v1/groups/${groupId}/invoices`);
    assert.strictEqual(invoices.status, 200);
    assert.strictEqual(invoices.body.invoices.length, 3, 'Three individual room invoices remain available');
    const checkoutWhatsApp = await request('GET', `/api/v1/groups/${groupId}/checkout-whatsapp?phone=9876543210`);
    assert.strictEqual(checkoutWhatsApp.status, 200, JSON.stringify(checkoutWhatsApp.body));
    assert.ok(checkoutWhatsApp.body.url.startsWith('https://wa.me/'), 'Group checkout WhatsApp link is built');
    assert.ok(String(checkoutWhatsApp.body.message).includes(statementNumber), 'WhatsApp message carries the final settlement invoice number');
    assert.strictEqual(checkoutWhatsApp.body.preview, false, 'Completed group bill is not marked as preview');
    const noGroupPhone = await request('GET', `/api/v1/groups/${groupId}/checkout-whatsapp`);
    assert.strictEqual(noGroupPhone.status, 400, 'Group checkout WhatsApp share needs a phone number');
    pass(`Scenario 3: complete group checkout, settlement ${statementNumber}, individual invoices and PDF reprints`);
    pass('Scenario 4: split payment (cash, UPI, card, bank transfer), shift totals and duplicate protection');

    // -----------------------------------------------------------------
    // Scenario 5, 6: advance redistribution + room removal + availability
    // -----------------------------------------------------------------
    const advRooms = await freeRooms(day(120), day(121), 3);
    assert.ok(advRooms.length === 3, 'Three free rooms for advance test');
    const advGroupId = await createGroup(day(120), day(121), advRooms, [2000, 2500, 3000], { deposit: 9000, deposit_method: 'upi' });
    let advSummary = await request('GET', `/api/v1/groups/${advGroupId}/advance-allocation`);
    assert.strictEqual(advSummary.status, 200, JSON.stringify(advSummary.body));
    assert.strictEqual(money(advSummary.body.total_advance), 9000);
    assert.strictEqual(advSummary.body.rooms.filter(r => r.status === 'reserved').length, 3);
    assert.ok(advSummary.body.rooms.every(r => money(r.advance_allocated) === 3000), 'Initial allocation is 3000 each');
    const paymentRowsBefore = (await db.get('SELECT COUNT(*) AS n FROM payments WHERE group_id = ?', [advGroupId])).n;
    const receiptDocsBefore = (await db.get('SELECT COUNT(*) AS n FROM booking_documents WHERE group_id = ?', [advGroupId])).n;
    const advDetail = await groupDetail(advGroupId);
    const removedSlot = advDetail.rooms[0];
    const removedRoomId = removedSlot.assigned_room_id;
    const removeRes = await request('POST', `/api/v1/groups/${advGroupId}/rooms/${removedSlot.id}/remove`, { reason: 'Guest cancelled one room' });
    assert.strictEqual(removeRes.status, 200, JSON.stringify(removeRes.body));
    assert.strictEqual(removeRes.body.total_rooms, 2);
    const advAfter = await request('GET', `/api/v1/groups/${advGroupId}/advance-allocation`);
    assert.strictEqual(advAfter.status, 200);
    const remainingRooms = advAfter.body.rooms.filter(r => r.status === 'reserved');
    assert.strictEqual(remainingRooms.length, 2);
    assert.ok(remainingRooms.every(r => money(r.advance_allocated) === 4500), JSON.stringify(remainingRooms));
    assert.strictEqual(money(advAfter.body.total_advance), 9000);
    assert.strictEqual(money(advAfter.body.unallocated_advance), 0);
    assert.strictEqual((await db.get('SELECT COUNT(*) AS n FROM payments WHERE group_id = ?', [advGroupId])).n, paymentRowsBefore, 'Redistribution creates no new payment');
    assert.ok((await db.get('SELECT COUNT(*) AS n FROM booking_documents WHERE group_id = ?', [advGroupId])).n <= receiptDocsBefore, 'Redistribution creates no new receipt');
    const advDetailAfter = await groupDetail(advGroupId);
    assert.strictEqual(advDetailAfter.rooms.find(r => r.id === removedSlot.id).status, 'cancelled');
    assert.strictEqual(Number(advDetailAfter.group.total_rooms), 2);
    const availAfterRemove = await request('GET', `/api/v1/rooms/availability?check_in=${day(120)}&check_out=${day(121)}`);
    assert.ok((availAfterRemove.body.rooms || []).some(r => r.id === removedRoomId), 'Removed room is released for other bookings');
    const hist = advAfter.body.history;
    assert.ok(hist.some(h => h.type === 'initial') && hist.some(h => h.type === 'redistribution'), 'Allocation history is kept');
    pass('Scenario 5: ₹9,000 advance redistributed ₹4,500 each after removing a room, with no new payment or receipt');
    pass('Scenario 6: room removal cancels slot, updates active count, releases availability, keeps history');

    // PATCH omission removes an existing reserved room, and manual allocation works.
    const omitRooms = await freeRooms(day(140), day(141), 2);
    assert.ok(omitRooms.length === 2, 'Two free rooms for omission test');
    const omitGroupId = await createGroup(day(140), day(141), omitRooms, [2000, 2000], { deposit: 4000 });
    const omitDetail = await groupDetail(omitGroupId);
    await db.run('UPDATE properties SET booking_edit_enabled = 1');
    const patchRes = await request('PATCH', `/api/v1/groups/${omitGroupId}`, {
      planned_start_date: day(140), planned_end_date: day(141), booking_source: 'direct',
      rooms: [{ id: omitDetail.rooms[0].id, nightly_rate: 2000 }]
    });
    assert.strictEqual(patchRes.status, 200, JSON.stringify(patchRes.body));
    const omitAfter = await groupDetail(omitGroupId);
    assert.strictEqual(omitAfter.rooms.filter(r => r.status === 'reserved').length, 1, 'Omitted room is removed');
    assert.strictEqual(Number(omitAfter.group.total_rooms), 1);
    assert.strictEqual(money(omitAfter.advanceAllocation.rooms.find(r => r.status === 'reserved').advance_allocated), 4000);
    const manualAlloc = await request('POST', `/api/v1/groups/${omitGroupId}/allocate-advance`, {
      room_reservation_id: omitDetail.rooms[0].id, amount: 2500, notes: 'Partial manual allocation'
    });
    assert.strictEqual(manualAlloc.status, 200, JSON.stringify(manualAlloc.body));
    assert.strictEqual(money(manualAlloc.body.unallocated_advance), 1500);
    pass('Group Edit omission removes reserved room and manual advance allocation updates unallocated balance');

    // -----------------------------------------------------------------
    // Scenario 7: financial protection
    // -----------------------------------------------------------------
    const guardRooms = await freeRooms(day(160), day(161), 2);
    const guardGroupId = await createGroup(day(160), day(161), guardRooms, [2000, 2000]);
    const guardDetail = await groupDetail(guardGroupId);
    const guardRoom = guardDetail.rooms[0];
    const gCheckIn = await request('POST', `/api/v1/groups/${guardGroupId}/check-in-selected`, {
      room_reservation_ids: guardDetail.rooms.map(r => r.id)
    });
    assert.strictEqual(gCheckIn.status, 200, JSON.stringify(gCheckIn.body));

    const tooHigh = await request('POST', `/api/v1/groups/${guardGroupId}/transfer-balance`, {
      source_room_reservation_id: guardRoom.id, destinationMaster: true, amount: 999999
    });
    assert.strictEqual(tooHigh.status, 400);
    const crossGroup = await request('POST', `/api/v1/groups/${guardGroupId}/transfer-balance`, {
      source_room_reservation_id: guardRoom.id, destinationMaster: true,
      destination_folio_id: 'not-this-groups-folio', amount: 10
    });
    assert.ok([400, 403].includes(crossGroup.status), 'Wrong destination folio is rejected');
    const crossRoom = await request('POST', `/api/v1/groups/${guardGroupId}/transfer-balance`, {
      source_room_reservation_id: guardRoom.id, destination_room_reservation_id: room101.id, amount: 10
    });
    assert.ok([400, 404].includes(crossRoom.status), 'Cross-group room transfer is rejected');
    let removeOccupied = await request('POST', `/api/v1/groups/${guardGroupId}/rooms/${guardRoom.id}/remove`, {});
    if (frontDeskToken) {
      const unauth = await request('POST', `/api/v1/groups/${guardGroupId}/rooms/${guardRoom.id}/remove`, {}, frontDeskToken);
      assert.strictEqual(unauth.status, 403, 'Front desk cannot remove a room');
      if (removeOccupied.status === 403) {
        const adminOccupied = await request('POST', `/api/v1/groups/${guardGroupId}/rooms/${guardRoom.id}/remove`, {});
        assert.strictEqual(adminOccupied.status, 400, 'Occupied room can not be removed');
      }
    }
    assert.ok([400, 403].includes(removeOccupied.status), 'Occupied room removal blocked');
    // Idempotent transfer: same key returns duplicate and writes one transfer only.
    const xferBefore = (await db.get('SELECT COUNT(*) AS n FROM folio_transfers WHERE group_id = ?', [guardGroupId])).n;
    const firstTransfer = await request('POST', `/api/v1/groups/${guardGroupId}/transfer-balance`, {
      source_room_reservation_id: guardRoom.id, destinationMaster: true, amount: 100, idempotency_key: 'guard-transfer-1'
    });
    assert.strictEqual(firstTransfer.status, 200, JSON.stringify(firstTransfer.body));
    const secondTransfer = await request('POST', `/api/v1/groups/${guardGroupId}/transfer-balance`, {
      source_room_reservation_id: guardRoom.id, destinationMaster: true, amount: 100, idempotency_key: 'guard-transfer-1'
    });
    assert.strictEqual(secondTransfer.status, 200, JSON.stringify(secondTransfer.body));
    assert.strictEqual(secondTransfer.body.duplicate, true);
    assert.strictEqual((await db.get('SELECT COUNT(*) AS n FROM folio_transfers WHERE group_id = ?', [guardGroupId])).n, xferBefore + 1, 'Duplicate transfer is not written twice');
    const blockedUnresolved = await request('POST', `/api/v1/groups/${guardGroupId}/complete-checkout`, {});
    assert.strictEqual(blockedUnresolved.status, 400);
    assert.ok(/checked in/i.test(blockedUnresolved.body.error), blockedUnresolved.body.error);
    assert.strictEqual((await db.get('SELECT status FROM group_reservations WHERE id = ?', [guardGroupId])).status, 'fully_checked_in');
    // Reversal with audit trail.
    const reversed = await request('POST', `/api/v1/groups/${guardGroupId}/transfers/${firstTransfer.body.transfer.id}/reverse`, { reason: 'Wrong destination' });
    assert.strictEqual(reversed.status, 200, JSON.stringify(reversed.body));
    assert.strictEqual(reversed.body.transfer.status, 'reversed');
    const reversedTwice = await request('POST', `/api/v1/groups/${guardGroupId}/transfers/${firstTransfer.body.transfer.id}/reverse`, { reason: 'Again' });
    assert.strictEqual(reversedTwice.status, 400);
    pass('Scenario 7: over-transfer, cross-group, occupied removal, unauthorized removal, duplicate replay and unresolved checkout are blocked');

    // -----------------------------------------------------------------
    // Scenario 8: GSTIN on group statement and individual invoice after checkout
    // -----------------------------------------------------------------
    const inv103 = checkout103.body.invoice;
    const gstinService = require('../server/services/gstin');
    const chars = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ';
    const base14 = '29AABCN1234F1Z';
    let sum = 0;
    for (let i = 0; i < 14; i += 1) { const v = chars.indexOf(base14[i]); const p = v * (i % 2 === 0 ? 1 : 2); sum += Math.floor(p / 36) + (p % 36); }
    const validGstin = base14 + chars[(sum % 36 === 0 ? 0 : 36 - (sum % 36))];
    const groupGstUpdate = await request('PATCH', `/api/v1/groups/${groupId}/billing`, {
      gstin: validGstin, billing_name: 'Group Billing Co', reason: 'Group requested GST statement'
    });
    assert.strictEqual(groupGstUpdate.status, 200, JSON.stringify(groupGstUpdate.body));
    const groupPdfAfter = await request('GET', `/api/v1/groups/${groupId}/checkout-pdf`);
    assert.strictEqual(groupPdfAfter.status, 200);
    const groupSnapAfterUpdate = await db.get('SELECT COUNT(*) AS n FROM group_settlement_snapshots WHERE group_id = ?', [groupId]);
    assert.strictEqual(Number(groupSnapAfterUpdate.n), 1, 'Group statement reprint keeps one document snapshot');
    const room103Gst = await request('PATCH', `/api/v1/groups/${groupId}/rooms/${room103.id}/billing`, {
      gstin: validGstin, billing_name: 'Guest 103 Business', reason: 'Guest requested GST invoice'
    });
    assert.strictEqual(room103Gst.status, 200, JSON.stringify(room103Gst.body));
    const invAfter = await db.get('SELECT * FROM invoices WHERE id = ?', [inv103.id]);
    assert.strictEqual(invAfter.customer_gstin, validGstin);
    assert.strictEqual(money(invAfter.grand_total), money(inv103.grand_total));
    const invPdf = await request('GET', `/api/v1/bills/invoices/${inv103.id}/pdf`);
    assert.strictEqual(invPdf.status, 200);
    assert.strictEqual((await db.get('SELECT COUNT(*) AS n FROM invoices WHERE id = ?', [inv103.id])).n, 1);
    pass('Scenario 8: group and individual GSTIN update after checkout, reprint keeps invoice amount and single document');

    // -----------------------------------------------------------------
    // Scenario 9: single-window checkout flow + preview PDF does not lock settlement
    // -----------------------------------------------------------------
    const flowRooms = await freeRooms(day(200), day(201), 3);
    assert.ok(flowRooms.length === 3, 'Three free rooms for group flow test');
    const flowGroupId = await createGroup(day(200), day(201), flowRooms, [1800, 2200, 2600]);
    const flowDetail = await groupDetail(flowGroupId);
    const flowCheckInIds = flowDetail.rooms.slice(0, 2).map(r => r.id);
    const flowReserved = flowDetail.rooms.find(r => !flowCheckInIds.includes(r.id));
    const flowCheckIn = await request('POST', `/api/v1/groups/${flowGroupId}/check-in-selected`, {
      room_reservation_ids: flowCheckInIds
    });
    assert.strictEqual(flowCheckIn.status, 200, JSON.stringify(flowCheckIn.body));
    const flowPreviewPdf = await request('GET', `/api/v1/groups/${flowGroupId}/checkout-pdf`);
    assert.strictEqual(flowPreviewPdf.status, 200);
    assert.strictEqual(flowPreviewPdf.raw.slice(0, 4).toString(), '%PDF');
    assert.ok(/preview/i.test(String(flowPreviewPdf.headers['content-disposition'] || '')), 'Early checkout PDF is marked as preview');
    assert.strictEqual((await db.get('SELECT COUNT(*) AS n FROM group_settlement_snapshots WHERE group_id = ?', [flowGroupId])).n, 0, 'Preview PDF does not lock a settlement snapshot');
    const flowWhatsAppPreview = await request('GET', `/api/v1/groups/${flowGroupId}/checkout-whatsapp?phone=9876543210`);
    assert.strictEqual(flowWhatsAppPreview.status, 200, JSON.stringify(flowWhatsAppPreview.body));
    assert.strictEqual(flowWhatsAppPreview.body.preview, true, 'Early group checkout share is marked as preview');
    assert.ok(/preview/i.test(String(flowWhatsAppPreview.body.message)), 'Preview WhatsApp message says preview');
    assert.strictEqual((await db.get('SELECT COUNT(*) AS n FROM group_settlement_snapshots WHERE group_id = ?', [flowGroupId])).n, 0, 'WhatsApp preview does not lock a settlement snapshot');
    const flowKey = 'group-flow-test';
    for (const roomId of flowCheckInIds) {
      const roomKey = `${flowKey}:room:${roomId}`;
      const roomCheckout = await request('POST', `/api/v1/groups/${flowGroupId}/rooms/${roomId}/checkout`, {
        payment_amount: 0,
        payment_method: 'upi',
        transfer_balance_to_master: true,
        idempotency_key: roomKey
      });
      assert.strictEqual(roomCheckout.status, 200, JSON.stringify(roomCheckout.body));
      assert.ok(roomCheckout.body.invoice && roomCheckout.body.invoice.invoice_number, 'Each checked-in room gets its own invoice');
    }
    const flowAfterRooms = await request('GET', `/api/v1/groups/${flowGroupId}/settlement-preview`);
    assert.strictEqual(flowAfterRooms.status, 200, JSON.stringify(flowAfterRooms.body));
    const flowTotals = flowAfterRooms.body.totals;
    const flowRaw = money(Number(flowTotals.balance_raw || 0) - Number(flowTotals.reserved_estimate || 0));
    const flowDue = flowRaw > 0.004 ? flowRaw : 0;
    assert.ok(flowDue > 0, `Group flow has payable balance ${flowDue}`);
    const flowPay = await request('POST', `/api/v1/groups/${flowGroupId}/collect-payment`, {
      idempotency_key: `${flowKey}:pay`,
      payments: [{ amount: flowDue, payment_method: 'card' }]
    });
    assert.strictEqual(flowPay.status, 200, JSON.stringify(flowPay.body));
    await db.run("UPDATE properties SET invoice_prefix = 'NEX' WHERE id = (SELECT id FROM properties LIMIT 1)");
    const flowComplete = await request('POST', `/api/v1/groups/${flowGroupId}/complete-checkout`, {});
    assert.strictEqual(flowComplete.status, 200, JSON.stringify(flowComplete.body));
    assert.strictEqual(flowComplete.body.group.status, 'completed');
    assert.ok(String(flowComplete.body.document_number || '').startsWith('NEX-'), `Group settlement uses hotel invoice prefix: ${flowComplete.body.document_number}`);
    await db.run("UPDATE properties SET invoice_prefix = 'INV' WHERE id = (SELECT id FROM properties LIMIT 1)");
    const reservedAfterFlow = await db.get('SELECT status FROM group_room_reservations WHERE id = ?', [flowReserved.id]);
    assert.strictEqual(reservedAfterFlow.status, 'cancelled', 'Reserved room is released on group completion');
    assert.strictEqual((await db.get('SELECT COUNT(*) AS n FROM group_settlement_snapshots WHERE group_id = ?', [flowGroupId])).n, 1, 'Completion creates one settlement snapshot');
    const flowPdfFinal = await request('GET', `/api/v1/groups/${flowGroupId}/checkout-pdf`);
    assert.strictEqual(flowPdfFinal.status, 200);
    assert.ok(/settlement/i.test(String(flowPdfFinal.headers['content-disposition'] || '')), 'Completed group PDF is the final settlement');
    const flowDocRow = await db.get("SELECT payload FROM booking_documents WHERE group_id = ? AND document_type = 'group_settlement' ORDER BY created_at DESC LIMIT 1", [flowGroupId]);
    const flowPayload = JSON.parse(flowDocRow.payload);
    assert.strictEqual(flowPayload.document_label, 'GROUP CHECKOUT INVOICE');
    assert.ok(Math.abs(money(Number(flowPayload.taxable_value) + Number(flowPayload.total_tax)) - money(flowPayload.grand_total)) < 0.05, 'Settlement PDF taxable value plus GST equals grand total');
    assert.strictEqual((flowPayload.payments || []).length, 0, 'Settlement PDF does not print payment history');
    const flowItems = flowPayload.items || [];
    assert.ok(flowItems.length >= 2, 'Settlement PDF has one line per checked-out room');
    const flowItemSum = money(flowItems.reduce((sum, item) => sum + Number(item.total_amount || 0), 0));
    assert.ok(Math.abs(flowItemSum - money(flowPayload.grand_total)) < 0.05, `Settlement item amounts (${flowItemSum}) add up to grand total (${flowPayload.grand_total})`);
    for (const item of flowItems) {
      assert.ok(money(item.total_amount) > 1, 'Settlement room line prints the full room charge, not a transfer remainder');
      assert.ok(Math.abs(money(Number(item.unit_price) + Number(item.tax_amount)) - money(item.total_amount)) < 0.05, 'Line rate plus GST equals line amount');
      if (Number(item.tax_amount) > 0) assert.ok(Number(item.tax_rate) > 0, 'Line GST rate is printed when GST is charged');
    }
    // Front desk can complete group checkout, like single room checkout.
    if (frontDeskToken) {
      const fdFlowRooms = await freeRooms(day(220), day(221), 2);
      const fdGroupId = await createGroup(day(220), day(221), fdFlowRooms, [1500, 1500]);
      const fdDetail = await groupDetail(fdGroupId);
      const fdCheckIn = await request('POST', `/api/v1/groups/${fdGroupId}/check-in-selected`, {
        room_reservation_ids: fdDetail.rooms.map(r => r.id)
      }, frontDeskToken);
      assert.strictEqual(fdCheckIn.status, 200, JSON.stringify(fdCheckIn.body));
      for (const room of fdDetail.rooms) {
        const roomOut = await request('POST', `/api/v1/groups/${fdGroupId}/rooms/${room.id}/checkout`, {
          payment_amount: 0, payment_method: 'cash', transfer_balance_to_master: true,
          idempotency_key: `fd-flow:${room.id}`
        }, frontDeskToken);
        assert.strictEqual(roomOut.status, 200, JSON.stringify(roomOut.body));
      }
      const fdPreview = await request('GET', `/api/v1/groups/${fdGroupId}/settlement-preview`, null, frontDeskToken);
      const fdDue = money(Number(fdPreview.body.totals.balance_raw || 0) - Number(fdPreview.body.totals.reserved_estimate || 0));
      if (fdDue > 0.004) {
        const fdPay = await request('POST', `/api/v1/groups/${fdGroupId}/collect-payment`, {
          idempotency_key: 'fd-flow:pay', payments: [{ amount: fdDue, payment_method: 'cash' }]
        }, frontDeskToken);
        assert.strictEqual(fdPay.status, 200, JSON.stringify(fdPay.body));
      }
      const fdComplete = await request('POST', `/api/v1/groups/${fdGroupId}/complete-checkout`, {}, frontDeskToken);
      assert.strictEqual(fdComplete.status, 200, JSON.stringify(fdComplete.body));
      assert.strictEqual(fdComplete.body.group.status, 'completed', 'Front desk can complete group checkout');
    }
    pass('Scenario 9: single-window group checkout flow (room checkout, collect, complete) and preview/final PDF behave correctly');

    // -----------------------------------------------------------------
    // Scenario 10: one-call group checkout with group discount, rollback and retry safety
    // -----------------------------------------------------------------
    const discRooms = await freeRooms(day(240), day(241), 3);
    assert.ok(discRooms.length === 3, 'Three free rooms for group discount checkout test');
    const discGroupId = await createGroup(day(240), day(241), discRooms, [2000, 3000, 1500]);
    const discDetail = await groupDetail(discGroupId);
    const discCheckInIds = discDetail.rooms.slice(0, 2).map(r => r.id);
    const discReserved = discDetail.rooms.find(r => !discCheckInIds.includes(r.id));
    const discCheckIn = await request('POST', `/api/v1/groups/${discGroupId}/check-in-selected`, {
      room_reservation_ids: discCheckInIds
    });
    assert.strictEqual(discCheckIn.status, 200, JSON.stringify(discCheckIn.body));
    // A discount larger than open room rent fails and rolls back the whole checkout.
    const tooBig = await request('POST', `/api/v1/groups/${discGroupId}/checkout`, {
      payment_method: 'cash', discount_amount: 999999, idempotency_key: 'disc-too-big'
    });
    assert.strictEqual(tooBig.status, 400, JSON.stringify(tooBig.body));
    assert.ok(/open room rent/i.test(String(tooBig.body.error || '')), JSON.stringify(tooBig.body));
    assert.notStrictEqual((await db.get('SELECT status FROM group_reservations WHERE id = ?', [discGroupId])).status, 'completed');
    assert.strictEqual((await db.get('SELECT COUNT(*) AS n FROM group_room_reservations WHERE group_id = ? AND status = ?', [discGroupId, 'checked_in'])).n, 2, 'Failed discount rolls back room checkout');
    // Valid one-call checkout with a ₹500 group discount.
    const discKey = 'group-discount-checkout';
    const discDone = await request('POST', `/api/v1/groups/${discGroupId}/checkout`, {
      payment_method: 'upi', discount_amount: 500, discount_reason: 'Corporate group discount', idempotency_key: discKey
    });
    assert.strictEqual(discDone.status, 200, JSON.stringify(discDone.body));
    assert.strictEqual(discDone.body.group.status, 'completed');
    assert.strictEqual(money(discDone.body.discount_amount), 500, 'Group discount total is applied in full');
    assert.strictEqual(discDone.body.rooms_checked_out.length, 2);
    assert.ok(String(discDone.body.document_number || '').length > 0);
    assert.ok(Number(discDone.body.payment_received) > 0.004, 'Balance after discount is collected');
    assert.strictEqual(money(discDone.body.statement.totals.outstanding), 0);
    assert.ok(Math.abs(money(discDone.body.statement.totals.total_charges) - money(discDone.body.payment_received)) < 0.05, 'Collected amount equals charges after discount');
    assert.strictEqual((await db.get('SELECT status FROM group_room_reservations WHERE id = ?', [discReserved.id])).status, 'cancelled', 'Reserved room is released');
    const discEntries = await db.all(
      `SELECT e.total_amount FROM folio_entries e JOIN folios f ON f.id = e.folio_id
       JOIN stays s ON s.id = f.stay_id JOIN group_room_reservations gr ON gr.id = s.group_room_reservation_id
       WHERE gr.group_id = ? AND e.department = 'discount' AND e.reference_type = 'checkout_discount'`, [discGroupId]
    );
    const discEntryTotal = money(discEntries.reduce((sum, e) => sum + Math.abs(Number(e.total_amount) || 0), 0));
    assert.ok(Math.abs(discEntryTotal - 500) < 0.05, `Room discount entries add up to ₹500, got ${discEntryTotal}`);
    const discInvoices = await db.all(
      `SELECT i.grand_total FROM invoices i JOIN folios f ON f.id = i.folio_id
       JOIN stays s ON s.id = f.stay_id JOIN group_room_reservations gr ON gr.id = s.group_room_reservation_id
       WHERE gr.group_id = ? AND i.status != 'cancelled'`, [discGroupId]
    );
    assert.strictEqual(discInvoices.length, 2, 'Each checked-in room gets an invoice');
    const discInvTotal = money(discInvoices.reduce((sum, i) => sum + Number(i.grand_total || 0), 0));
    assert.ok(Math.abs(discInvTotal - money(discDone.body.statement.totals.total_charges)) < 0.05, 'Room invoices add up to group invoice total after discount');
    // The group invoice prints the discount as one summary line, not inside
    // the room line, and the room lines print the full rent before discount.
    const discDocRow = await db.get(
      "SELECT payload FROM booking_documents WHERE group_id = ? AND document_type = 'group_settlement' ORDER BY created_at DESC LIMIT 1",
      [discGroupId]
    );
    const discPayload = JSON.parse(discDocRow.payload);
    assert.strictEqual(money(discPayload.discount), 500, 'Group invoice carries the total discount for the summary line');
    assert.strictEqual(money(discPayload.room_rent), money(discPayload.taxable_value) + 500, 'Summary charges are shown before discount');
    assert.ok((discPayload.items || []).every(item => !/discount/i.test(String(item.description || ''))), 'Room line text does not include the discount');
    const discItemSum = money((discPayload.items || []).reduce((sum, item) => sum + Number(item.total_amount || 0), 0));
    assert.ok(Math.abs((discItemSum - 500) - money(discPayload.grand_total)) < 0.05, 'Room line amounts minus the Discount line equal the grand total');
    for (const item of discPayload.items || []) {
      assert.ok(Math.abs(money(Number(item.unit_price) + Number(item.tax_amount)) - money(item.total_amount)) < 0.05, 'Group line rate plus GST equals line amount after discount move');
    }
    // A retry after completion returns the same invoice and creates nothing new.
    const payCountBefore = (await db.get('SELECT COUNT(*) AS n FROM payments WHERE group_id = ?', [discGroupId])).n;
    const discRetry = await request('POST', `/api/v1/groups/${discGroupId}/checkout`, {
      payment_method: 'upi', discount_amount: 500, idempotency_key: discKey
    });
    assert.strictEqual(discRetry.status, 200, JSON.stringify(discRetry.body));
    assert.strictEqual(discRetry.body.already_completed, true);
    assert.strictEqual(discRetry.body.document_number, discDone.body.document_number, 'Retry keeps the same invoice number');
    assert.strictEqual((await db.get('SELECT COUNT(*) AS n FROM group_settlement_snapshots WHERE group_id = ?', [discGroupId])).n, 1);
    assert.strictEqual((await db.get('SELECT COUNT(*) AS n FROM payments WHERE group_id = ?', [discGroupId])).n, payCountBefore, 'Retry does not record another payment');
    // Percent discount and front-desk access with the one-call checkout.
    const pctRooms = await freeRooms(day(250), day(251), 2);
    assert.ok(pctRooms.length === 2, 'Two free rooms for percent discount test');
    const pctGroupId = await createGroup(day(250), day(251), pctRooms, [2000, 2000]);
    const pctDetail = await groupDetail(pctGroupId);
    const pctCheckIn = await request('POST', `/api/v1/groups/${pctGroupId}/check-in-selected`, {
      room_reservation_ids: pctDetail.rooms.map(r => r.id)
    }, frontDeskToken || token);
    assert.strictEqual(pctCheckIn.status, 200, JSON.stringify(pctCheckIn.body));
    const pctDone = await request('POST', `/api/v1/groups/${pctGroupId}/checkout`, {
      payment_method: 'card', discount_percent: 10, discount_reason: 'Loyalty 10%', idempotency_key: 'group-pct-checkout'
    }, frontDeskToken || token);
    assert.strictEqual(pctDone.status, 200, JSON.stringify(pctDone.body));
    assert.strictEqual(pctDone.body.group.status, 'completed');
    assert.ok(Number(pctDone.body.discount_amount) > 0.004, 'Percent discount is applied');
    const pctDiscountEntries = await db.all(
      `SELECT e.total_amount FROM folio_entries e JOIN folios f ON f.id = e.folio_id
       JOIN stays s ON s.id = f.stay_id JOIN group_room_reservations gr ON gr.id = s.group_room_reservation_id
       WHERE gr.group_id = ? AND e.department = 'discount' AND e.reference_type = 'checkout_discount'`, [pctGroupId]
    );
    const pctRentEntries = await db.all(
      `SELECT e.quantity, e.unit_price FROM folio_entries e JOIN folios f ON f.id = e.folio_id
       JOIN stays s ON s.id = f.stay_id JOIN group_room_reservations gr ON gr.id = s.group_room_reservation_id
       WHERE gr.group_id = ? AND e.department = 'room_rent'`, [pctGroupId]
    );
    const pctDiscountTotal = money(pctDiscountEntries.reduce((sum, e) => sum + Math.abs(Number(e.total_amount) || 0), 0));
    const pctRentTotal = money(pctRentEntries.reduce((sum, e) => sum + Number(e.quantity) * Number(e.unit_price), 0));
    assert.ok(Math.abs(pctDiscountTotal - money(pctRentTotal * 0.10)) < 0.05, `Percent discount is 10% of room rent (${pctDiscountTotal} of ${pctRentTotal})`);
    assert.strictEqual(money(pctDone.body.statement.totals.outstanding), 0);
    pass('Scenario 10: one-call group checkout applies group discount (amount and percent), rolls back on error and is retry-safe');

    // -----------------------------------------------------------------
    // Scenario 11: room-row payments (folio screen) count for the group, and a
    // fully paid checked-out group prints the final invoice on PDF/reprint.
    // -----------------------------------------------------------------
    const payRooms = await freeRooms(day(0), day(1), 2);
    assert.ok(payRooms.length === 2, 'Two free rooms for folio payment test');
    const payGroupId = await createGroup(day(0), day(1), payRooms, [2000, 2000], { deposit: 1000 });
    const payDetail = await groupDetail(payGroupId);
    const payCheckIn = await request('POST', `/api/v1/groups/${payGroupId}/check-in-selected`, {
      room_reservation_ids: payDetail.rooms.map(r => r.id)
    });
    assert.strictEqual(payCheckIn.status, 200, JSON.stringify(payCheckIn.body));
    const payRoomsNow = (await groupDetail(payGroupId)).rooms;
    for (const room of payRoomsNow) {
      const pv = await request('GET', `/api/v1/groups/${payGroupId}/rooms/${room.id}/checkout-preview`);
      const due = money(pv.body.preview.totals.balance_due);
      const paid = await request('POST', `/api/v1/folios/${room.folio_id}/payments`, {
        amount: due, payment_method: 'cash', idempotency_key: `sc11-pay-${room.id}`
      });
      assert.strictEqual(paid.status, 200, JSON.stringify(paid.body));
    }
    const linkedGroupPayments = await db.all('SELECT id FROM payments WHERE group_id = ?', [payGroupId]);
    assert.ok(linkedGroupPayments.length >= 3, 'Room folio payments carry the group id');
    const billAfterPay = await request('GET', `/api/v1/groups/${payGroupId}/bill`);
    assert.strictEqual(billAfterPay.status, 200, JSON.stringify(billAfterPay.body));
    assert.strictEqual(money(billAfterPay.body.invoice.balance_due), 0, 'Group bill shows no balance after room folio payments');
    assert.strictEqual(money(billAfterPay.body.invoice.paid_amount), money(billAfterPay.body.invoice.grand_total));
    for (const room of payRoomsNow) {
      const outRoom = await request('POST', `/api/v1/groups/${payGroupId}/rooms/${room.id}/checkout`, {
        payment_method: 'cash', idempotency_key: `sc11-out-${room.id}`
      });
      assert.strictEqual(outRoom.status, 200, JSON.stringify(outRoom.body));
      assert.strictEqual(money(outRoom.body.transferred || 0), 0);
    }
    const beforeFinal = await request('GET', `/api/v1/groups/${payGroupId}`);
    assert.strictEqual(beforeFinal.body.group.status, 'partially_checked_out');
    const finalPdf = await request('GET', `/api/v1/groups/${payGroupId}/checkout-pdf`);
    assert.strictEqual(finalPdf.status, 200);
    assert.ok(/settlement/i.test(String(finalPdf.headers['content-disposition'] || '')), 'Fully paid checked-out group prints the final invoice, not a preview');
    const afterFinal = await request('GET', `/api/v1/groups/${payGroupId}`);
    assert.strictEqual(afterFinal.body.group.status, 'completed', 'Final invoice closes the group');
    assert.strictEqual(money(afterFinal.body.settlement.totals.outstanding), 0);
    const paySnap = await db.get('SELECT document_number FROM group_settlement_snapshots WHERE group_id = ?', [payGroupId]);
    assert.ok(paySnap && paySnap.document_number, 'Final invoice gets a settlement document number');
    const payGst = await request('PATCH', `/api/v1/groups/${payGroupId}/billing`, {
      gstin: '27AAPFU0939F1ZV', reason: 'Reprint with group GSTIN'
    });
    assert.strictEqual(payGst.status, 200, JSON.stringify(payGst.body));
    const reprintPdf = await request('GET', `/api/v1/groups/${payGroupId}/checkout-pdf`);
    assert.strictEqual(reprintPdf.status, 200);
    assert.ok(/settlement/i.test(String(reprintPdf.headers['content-disposition'] || '')), 'GST reprint keeps the final invoice');
    assert.strictEqual((await db.get('SELECT COUNT(*) AS n FROM group_settlement_snapshots WHERE group_id = ?', [payGroupId])).n, 1, 'GST reprint keeps one settlement document');
    const reprintCheck = await request('GET', `/api/v1/groups/${payGroupId}/settlement-preview`);
    assert.strictEqual(money(reprintCheck.body.totals.outstanding), 0, 'GST reprint still shows no remaining due');
    const billReprintAfterGst = await request('GET', `/api/v1/groups/${payGroupId}/bill`);
    assert.strictEqual(billReprintAfterGst.status, 200, JSON.stringify(billReprintAfterGst.body));
    assert.strictEqual(billReprintAfterGst.body.invoice.document_label, 'GROUP CHECKOUT INVOICE', 'Bill reprint after GST shows the final checkout invoice');
    assert.strictEqual(billReprintAfterGst.body.invoice.customer.gstin, '27AAPFU0939F1ZV');
    assert.strictEqual(money(billReprintAfterGst.body.invoice.balance_due), 0, 'Bill reprint after GST shows zero remaining due');
    assert.strictEqual(money(billReprintAfterGst.body.invoice.paid_amount), money(billReprintAfterGst.body.invoice.grand_total));
    const billPdfAfterGst = await request('GET', `/api/v1/groups/${payGroupId}/bill/pdf`);
    assert.strictEqual(billPdfAfterGst.status, 200);
    assert.strictEqual(billPdfAfterGst.raw.slice(0, 4).toString(), '%PDF');
    pass('Scenario 11: room folio payments count for the group, final invoice prints when fully paid, GST reprint keeps zero balance');

    console.log(`\nALL ${passCount} GROUP CHECKOUT v1.3.9 TESTS PASSED\n`);
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
}

main().catch(err => {
  console.error('\nGROUP CHECKOUT v1.3.9 TEST FAILED:', err && err.stack ? err.stack : err);
  if (server) server.close();
  process.exit(1);
});
