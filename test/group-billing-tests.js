// Group booking bill, optional guest names and group cancel.
// Runs on its own database.

const path = require('path');
process.env.NODE_ENV = 'test';
process.env.DB_PATH = process.env.DB_PATH || path.join(__dirname, '..', 'data', 'test-group-billing.db');

const assert = require('assert');
const http = require('http');
const app = require('../server/app');
const db = require('../server/config/database');
const runSeed = require('../server/db/seed');

let server;
let baseUrl;
let token = '';

function request(method, urlPath, body = null, bearer = token) {
  return new Promise((resolve, reject) => {
    const url = new URL(urlPath, baseUrl);
    const headers = { 'Content-Type': 'application/json' };
    if (bearer) headers.Authorization = `Bearer ${bearer}`;
    const req = http.request(url, { method, headers }, (res) => {
      const chunks = [];
      res.on('data', chunk => chunks.push(chunk));
      res.on('end', () => {
        const data = Buffer.concat(chunks);
        const type = res.headers['content-type'] || '';
        if (type.includes('application/pdf')) return resolve({ status: res.statusCode, buffer: data, type });
        try { resolve({ status: res.statusCode, body: JSON.parse(data.toString()) }); }
        catch (err) { resolve({ status: res.statusCode, body: data.toString() }); }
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

let passCount = 0;
function pass(label) {
  passCount += 1;
  console.log(`✔ ${label}`);
}

async function main() {
  console.log('========================================================');
  console.log('  Nexuzy PMS — Group Booking Bill & Cancel Tests        ');
  console.log('========================================================\n');

  await runSeed({ force: true });
  server = app.listen(0);
  await new Promise(resolve => server.once('listening', resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;

  try {
    const login = await request('POST', '/api/v1/auth/login', { username: 'admin', password: 'admin123' }, '');
    assert.strictEqual(login.status, 200, 'Admin login');
    token = login.body.token;

    const types = await request('GET', '/api/v1/rooms/types');
    assert.strictEqual(types.status, 200);
    const type = types.body.roomTypes[0];

    const availability = await request('GET', `/api/v1/rooms/availability?check_in=${day(40)}&check_out=${day(42)}`);
    assert.strictEqual(availability.status, 200);
    const free = (availability.body.rooms || []).filter(room => room.room_type_id === type.id).slice(0, 2);
    assert.ok(free.length === 2, 'Two free rooms for the group dates');

    // 1. No guest names and no contact name or phone: the group is still made.
    const created = await request('POST', '/api/v1/groups', {
      group_name: 'Optional Names Group',
      planned_start_date: day(40),
      planned_end_date: day(42),
      deposit_amount: 4000,
      deposit_method: 'upi',
      rooms: free.map(room => ({
        room_type_id: type.id,
        assigned_room_id: room.id,
        ac_type: room.cooling_capability === 'non_ac' ? 'non_ac' : 'ac',
        guest_name: '',
        nightly_rate: 2000
      }))
    });
    assert.strictEqual(created.status, 200, JSON.stringify(created.body));
    const groupId = created.body.groupId;
    pass('A group booking is created with no contact name and no guest names');

    const detail = await request('GET', `/api/v1/groups/${groupId}`);
    assert.strictEqual(detail.status, 200);
    assert.strictEqual(detail.body.rooms.length, 2);
    assert.ok(detail.body.rooms.every(room => room.guest_name === 'Optional Names Group'));
    pass('A room with no guest name shows the group name');

    // 2. The advance bill lists every room and the advance received.
    const bill = await request('GET', `/api/v1/groups/${groupId}/bill`);
    assert.strictEqual(bill.status, 200, JSON.stringify(bill.body));
    const invoice = bill.body.invoice;
    assert.strictEqual(invoice.items.length, 2);
    assert.strictEqual(invoice.paid_amount, 4000);
    const roomTotal = invoice.items.reduce((sum, item) => sum + item.total_amount, 0);
    assert.ok(Math.abs(roomTotal - invoice.grand_total) < 0.02, 'Items add up to the grand total');
    assert.ok(Math.abs(invoice.balance_due - (invoice.grand_total - 4000)) < 0.02);
    assert.ok(/GROUP BOOKING BILL/i.test(invoice.document_label));
    assert.ok(invoice.payments.length === 1 && invoice.payments[0].receipt_number);
    pass('The group advance bill lists every room, the receipt and the balance');

    // The bill carries a real document number from Settings, not the group
    // booking number, and a reprint keeps the same number.
    assert.notStrictEqual(invoice.invoice_number, created.body.groupBookingNumber);
    assert.ok(/^[A-Z]+-\d{8}-\d{3}$/.test(invoice.invoice_number), invoice.invoice_number);
    const settings = await request('GET', '/api/v1/settings');
    const customPrefix = String((settings.body.property && settings.body.property.invoice_prefix) || '').trim();
    if (customPrefix && customPrefix.toUpperCase() !== 'INV') {
      assert.ok(invoice.invoice_number.startsWith(`${customPrefix.toUpperCase()}-`), invoice.invoice_number);
    }
    const reprint = await request('GET', `/api/v1/groups/${groupId}/bill`);
    assert.strictEqual(reprint.body.invoice.invoice_number, invoice.invoice_number);
    pass('The group bill uses the Settings invoice number and keeps it on a reprint');

    const pdf = await request('GET', `/api/v1/groups/${groupId}/bill/pdf`);
    assert.strictEqual(pdf.status, 200);
    assert.strictEqual(pdf.buffer.slice(0, 4).toString(), '%PDF');
    pass('The group advance bill downloads as a PDF');

    // 3. WhatsApp share needs a phone, then builds the message link.
    const noPhone = await request('GET', `/api/v1/groups/${groupId}/whatsapp`);
    assert.strictEqual(noPhone.status, 400);
    const share = await request('GET', `/api/v1/groups/${groupId}/whatsapp?phone=9876543210`);
    assert.strictEqual(share.status, 200, JSON.stringify(share.body));
    assert.ok(share.body.url.startsWith('https://wa.me/'));
    assert.ok(share.body.message.includes(created.body.groupBookingNumber));
    pass('The group bill shares on WhatsApp');

    // 4. Cancel the whole group.
    const cancelled = await request('POST', `/api/v1/groups/${groupId}/cancel`, { reason: 'Event moved' });
    assert.strictEqual(cancelled.status, 200, JSON.stringify(cancelled.body));
    assert.strictEqual(cancelled.body.groupStatus, 'cancelled');
    assert.strictEqual(cancelled.body.refund_required, true);
    const afterCancel = await request('GET', `/api/v1/groups/${groupId}`);
    assert.strictEqual(afterCancel.body.group.status, 'cancelled');
    assert.ok(afterCancel.body.rooms.every(room => room.status === 'cancelled'));
    pass('Cancel group closes every reserved room and flags the advance refund');

    const twice = await request('POST', `/api/v1/groups/${groupId}/cancel`, {});
    assert.strictEqual(twice.status, 400);
    pass('A cancelled group cannot be cancelled twice');

    // 5. A group with a checked-in room cannot be cancelled as a whole.
    // Pick a room the seed leaves free: Room 101 already has a guest in house.
    const roomList = await request('GET', '/api/v1/rooms');
    const freeNow = (roomList.body.rooms || []).filter(room =>
      room.room_type_id === type.id && room.operational_status !== 'occupied'
    );
    assert.ok(freeNow.length > 0, 'A free room for the check-in test');
    const second = await request('POST', '/api/v1/groups', {
      group_name: 'Occupied Group',
      contact_name: 'Desk Contact',
      contact_phone: '9876500000',
      planned_start_date: day(60),
      planned_end_date: day(62),
      deposit_amount: 0,
      rooms: [{
        room_type_id: type.id,
        assigned_room_id: freeNow[0].id,
        guest_name: 'Guest One',
        nightly_rate: 2000
      }]
    });
    assert.strictEqual(second.status, 200, JSON.stringify(second.body));

    // 6. The hotel invoice prefix from Settings prints on the group bill, the
    // same series a reservation bill uses.
    const prefixSave = await request('PATCH', '/api/v1/settings/property', { invoice_prefix: 'NEX' });
    assert.strictEqual(prefixSave.status, 200, JSON.stringify(prefixSave.body));
    const prefixedBill = await request('GET', `/api/v1/groups/${second.body.groupId}/bill`);
    assert.strictEqual(prefixedBill.status, 200, JSON.stringify(prefixedBill.body));
    assert.ok(prefixedBill.body.invoice.invoice_number.startsWith('NEX-'), prefixedBill.body.invoice.invoice_number);
    pass('The group bill prints the hotel invoice prefix from Settings');

    const checkIn = await request('POST', `/api/v1/groups/${second.body.groupId}/check-in-selected`, {
      room_reservation_ids: (await request('GET', `/api/v1/groups/${second.body.groupId}`)).body.rooms.map(room => room.id)
    });
    assert.strictEqual(checkIn.status, 200, JSON.stringify(checkIn.body));
    const blocked = await request('POST', `/api/v1/groups/${second.body.groupId}/cancel`, {});
    assert.strictEqual(blocked.status, 400, JSON.stringify(blocked.body));
    assert.ok(/checked in/i.test(blocked.body.error), blocked.body.error);
    pass('A group with a checked-in room is not cancelled as a whole');

    // 7. A direct group needs no event or group name, and keeps its address.
    const later = await request('GET', `/api/v1/rooms/availability?check_in=${day(70)}&check_out=${day(72)}`);
    assert.strictEqual(later.status, 200);
    const freeLater = (later.body.rooms || []).find(room => room.room_type_id === type.id);
    assert.ok(freeLater, 'A free room for the direct group');
    const directGroup = await request('POST', '/api/v1/groups', {
      booking_source: 'direct',
      address: '12 MG Road',
      city: 'Bengaluru',
      state: 'Karnataka',
      country: 'India',
      planned_start_date: day(70),
      planned_end_date: day(72),
      deposit_amount: 0,
      rooms: [{ room_type_id: type.id, assigned_room_id: freeLater.id, nightly_rate: 2000 }]
    });
    assert.strictEqual(directGroup.status, 200, JSON.stringify(directGroup.body));
    const directDetail = await request('GET', `/api/v1/groups/${directGroup.body.groupId}`);
    assert.ok(/^Direct group GRP-/.test(directDetail.body.group.group_name), directDetail.body.group.group_name);
    assert.strictEqual(directDetail.body.group.address, '12 MG Road');
    assert.strictEqual(directDetail.body.group.country, 'India');
    pass('A direct group is created with no event name and keeps its address');

    const directBill = await request('GET', `/api/v1/groups/${directGroup.body.groupId}/bill`);
    assert.strictEqual(directBill.status, 200, JSON.stringify(directBill.body));
    assert.strictEqual(directBill.body.invoice.customer.address, '12 MG Road');
    assert.strictEqual(directBill.body.invoice.customer.city, 'Bengaluru');
    pass('The group bill prints the organizer address');

    const unnamed = await request('POST', '/api/v1/groups', {
      booking_source: 'corporate',
      planned_start_date: day(74),
      planned_end_date: day(76),
      rooms: [{ room_type_id: type.id, assigned_room_id: freeLater.id, nightly_rate: 2000 }]
    });
    assert.strictEqual(unnamed.status, 400, JSON.stringify(unnamed.body));
    pass('A corporate group still needs a group or event name');

    // 8. Group room checkout bill: remaining nights, discount, UPI payment,
    // final invoice and payment record.
    const todayAvail = await request('GET', `/api/v1/rooms/availability?check_in=${day(0)}&check_out=${day(1)}`);
    assert.strictEqual(todayAvail.status, 200, JSON.stringify(todayAvail.body));
    const checkoutRoom = (todayAvail.body.rooms || []).find(room => room.operational_status !== 'occupied');
    assert.ok(checkoutRoom, 'A free room is available for the group room checkout test');
    const checkoutType = (await request('GET', '/api/v1/rooms/types')).body.roomTypes.find(t => t.id === checkoutRoom.room_type_id);
    assert.ok(checkoutType, 'Room category exists for checkout room');
    const checkoutGroup = await request('POST', '/api/v1/groups', {
      booking_source: 'direct',
      planned_start_date: day(0),
      planned_end_date: day(1),
      deposit_amount: 1000,
      deposit_method: 'cash',
      rooms: [{
        room_type_id: checkoutType.id,
        assigned_room_id: checkoutRoom.id,
        ac_type: checkoutRoom.cooling_capability === 'non_ac' ? 'non_ac' : 'ac',
        guest_name: 'Group Checkout Guest',
        nightly_rate: 2000
      }]
    });
    assert.strictEqual(checkoutGroup.status, 200, JSON.stringify(checkoutGroup.body));
    const checkoutGroupId = checkoutGroup.body.groupId;
    const checkoutGroupRows = (await request('GET', `/api/v1/groups/${checkoutGroupId}`)).body.rooms;
    const checkInRoom = await request('POST', `/api/v1/groups/${checkoutGroupId}/check-in-selected`, {
      room_reservation_ids: [checkoutGroupRows[0].id]
    });
    assert.strictEqual(checkInRoom.status, 200, JSON.stringify(checkInRoom.body));
    const preview = await request('GET', `/api/v1/groups/${checkoutGroupId}/rooms/${checkoutGroupRows[0].id}/checkout-preview`);
    assert.strictEqual(preview.status, 200, JSON.stringify(preview.body));
    assert.ok(preview.body.preview.totals.gross_charges > 0, 'Checkout preview includes the room charge');
    const roomCheckout = await request('POST', `/api/v1/groups/${checkoutGroupId}/rooms/${checkoutGroupRows[0].id}/checkout`, {
      payment_method: 'upi',
      transaction_ref: 'UPI-GRP-001',
      discount_amount: 100,
      discount_reason: 'Desk goodwill'
    });
    assert.strictEqual(roomCheckout.status, 200, JSON.stringify(roomCheckout.body));
    assert.strictEqual(roomCheckout.body.discount_amount, 100);
    assert.ok(roomCheckout.body.payment && roomCheckout.body.payment.receipt_number, 'Checkout records a payment receipt');
    assert.ok(roomCheckout.body.invoice && roomCheckout.body.invoice.invoice_number, 'Checkout issues the final tax invoice');
    const afterRoomCheckout = await request('GET', `/api/v1/groups/${checkoutGroupId}`);
    assert.strictEqual(afterRoomCheckout.body.rooms[0].status, 'checked_out');
    assert.ok(afterRoomCheckout.body.payments.some(p => p.payment_method === 'upi' && Number(p.amount) > 0), 'UPI payment is saved in the group payment record');
    const freedRoom = await db.get('SELECT operational_status FROM rooms WHERE id = ?', [checkoutRoom.id]);
    assert.strictEqual(freedRoom.operational_status, 'available', 'Room is released after group checkout');
    pass('Group room checkout shows the bill, applies discount, records UPI payment and issues invoice');

    // 9. Cancel group with advance refund records a credit note in the ledger.
    const refundGroup = await request('POST', '/api/v1/groups', {
      booking_source: 'direct',
      planned_start_date: day(80),
      planned_end_date: day(82),
      deposit_amount: 2500,
      deposit_method: 'cash',
      rooms: [{ room_type_id: type.id, nightly_rate: 2000 }]
    });
    assert.strictEqual(refundGroup.status, 200, JSON.stringify(refundGroup.body));
    const refundCancel = await request('POST', `/api/v1/groups/${refundGroup.body.groupId}/cancel`, {
      reason: 'Plan cancelled',
      record_refund: true,
      refund_amount: 2500,
      refund_method: 'upi',
      transaction_ref: 'REFUND-UPI-001'
    });
    assert.strictEqual(refundCancel.status, 200, JSON.stringify(refundCancel.body));
    assert.ok(refundCancel.body.refund && refundCancel.body.refund.receipt_number, 'Cancel records a refund receipt');
    assert.strictEqual(refundCancel.body.refund.amount, 2500);
    const refundDetail = await request('GET', `/api/v1/groups/${refundGroup.body.groupId}`);
    assert.strictEqual(refundDetail.body.refunds.length, 1, 'Refund is saved against the group');
    assert.strictEqual(refundDetail.body.refunds[0].refund_method, 'upi');
    pass('Group cancel with refund records a UPI credit note and payment record');

    // 10. Admin/general manager can edit group details and rooming list.
    await db.run('UPDATE properties SET booking_edit_enabled = 1');
    const editGroup = await request('POST', '/api/v1/groups', {
      booking_source: 'direct',
      planned_start_date: day(84),
      planned_end_date: day(86),
      rooms: [{ room_type_id: type.id, guest_name: 'First Guest', nightly_rate: 2000 }]
    });
    assert.strictEqual(editGroup.status, 200, JSON.stringify(editGroup.body));
    const editDetail = await request('GET', `/api/v1/groups/${editGroup.body.groupId}`);
    const editPatch = await request('PATCH', `/api/v1/groups/${editGroup.body.groupId}`, {
      booking_source: 'direct',
      contact_phone: '9876501234',
      adult_count: 3,
      child_count: 1,
      planned_start_date: day(84),
      planned_end_date: day(86),
      rooms: [{ id: editDetail.body.rooms[0].id, guest_name: 'Edited Guest', nightly_rate: 2300 }]
    });
    assert.strictEqual(editPatch.status, 200, JSON.stringify(editPatch.body));
    const editedDetail = await request('GET', `/api/v1/groups/${editGroup.body.groupId}`);
    assert.strictEqual(editedDetail.body.group.contact_phone, '9876501234');
    assert.strictEqual(Number(editedDetail.body.group.adult_count), 3);
    assert.strictEqual(editedDetail.body.rooms[0].guest_name, 'Edited Guest');
    assert.strictEqual(Number(editedDetail.body.rooms[0].nightly_rate), 2300);
    // Adding one more room during edit must be saved and shown in group details.
    const addRoomPatch = await request('PATCH', `/api/v1/groups/${editGroup.body.groupId}`, {
      booking_source: 'direct',
      planned_start_date: day(84),
      planned_end_date: day(86),
      rooms: [
        { id: editDetail.body.rooms[0].id, guest_name: 'Edited Guest', nightly_rate: 2300 },
        { room_type_id: type.id, guest_name: 'Added Guest', nightly_rate: 2100 }
      ]
    });
    assert.strictEqual(addRoomPatch.status, 200, JSON.stringify(addRoomPatch.body));
    const addedDetail = await request('GET', `/api/v1/groups/${editGroup.body.groupId}`);
    assert.strictEqual(addedDetail.body.rooms.length, 2, 'New room added during edit is saved');
    assert.ok(addedDetail.body.rooms.some(room => room.guest_name === 'Added Guest'), 'Added room shows in group details');
    assert.strictEqual(Number(addedDetail.body.group.total_rooms), 2, 'Group total rooms is updated');
    pass('Admin / GM can edit group details and room guest / rate');
    pass('Admin / GM can add a room while editing a group and it shows in details');

    // 11. Reservation edit: setting gate, dates, room, name and manual rate.
    const resAvail = await request('GET', `/api/v1/rooms/availability?check_in=${day(90)}&check_out=${day(92)}`);
    const resRoom = (resAvail.body.rooms || []).find(room => room.operational_status !== 'occupied');
    assert.ok(resRoom, 'A free room for the reservation edit test');
    const createdRes = await request('POST', '/api/v1/reservations', {
      guest_data: { first_name: 'Old', last_name: 'Guest', phone: '9000000001' },
      check_in_date: day(90), check_out_date: day(92),
      room_type_id: resRoom.room_type_id, assigned_room_id: resRoom.id,
      rate_per_night: 2000, booking_source: 'direct'
    });
    assert.strictEqual(createdRes.status, 200, JSON.stringify(createdRes.body));
    const resId = createdRes.body.reservationId;
    await db.run('UPDATE properties SET booking_edit_enabled = 0');
    const blockedResEdit = await request('PATCH', `/api/v1/reservations/${resId}`, { check_out_date: day(94), confirm_change: true });
    assert.strictEqual(blockedResEdit.status, 403, 'Reservation edit must be blocked when the setting is off');
    await db.run('UPDATE properties SET booking_edit_enabled = 1');
    const resAvail2 = await request('GET', `/api/v1/rooms/availability?check_in=${day(90)}&check_out=${day(94)}&room_type_id=${resRoom.room_type_id}`);
    const newRoom = (resAvail2.body.rooms || []).find(room => room.id !== resRoom.id);
    const resEdit = await request('PATCH', `/api/v1/reservations/${resId}`, {
      check_in_date: day(90), check_out_date: day(94),
      room_type_id: resRoom.room_type_id, assigned_room_id: newRoom ? newRoom.id : resRoom.id,
      rate_per_night: 2600,
      guest_data: { first_name: 'New', last_name: 'Name', phone: '9000000002' },
      confirm_change: true
    });
    assert.strictEqual(resEdit.status, 200, JSON.stringify(resEdit.body));
    const resDetail = await request('GET', `/api/v1/reservations/${resId}`);
    assert.strictEqual(resDetail.body.reservation.check_out_date, day(94));
    assert.strictEqual(Number(resDetail.body.reservation.rate_per_night), 2600);
    assert.strictEqual(resDetail.body.reservation.guest_name.trim(), 'New Name');
    assert.strictEqual(resDetail.body.reservation.guest_phone, '9000000002');
    if (newRoom) assert.strictEqual(resDetail.body.reservation.assigned_room_id, newRoom.id);
    pass('Admin / GM reservation edit works with setting, dates, room, name and manual rate');

    // 12. Instant walk-in edit after check-in: dates, room, name and rate.
    const walkAvail = await request('GET', `/api/v1/rooms/availability?check_in=${day(0)}&check_out=${day(1)}`);
    const walkRoom = (walkAvail.body.rooms || []).find(room => room.operational_status !== 'occupied');
    assert.ok(walkRoom, 'A free room for the instant booking edit test');
    const walkIn = await request('POST', '/api/v1/stays/walk-in', {
      first_name: 'Walk', last_name: 'Guest', phone: '9000000003',
      room_id: walkRoom.id, nights: 1, rate_per_night: 2000
    });
    assert.strictEqual(walkIn.status, 200, JSON.stringify(walkIn.body));
    const stayId = walkIn.body.stayId;
    const info = await request('GET', `/api/v1/stays/${stayId}/edit-info`);
    assert.strictEqual(info.status, 200, JSON.stringify(info.body));
    const moveRoom = (info.body.rooms || []).find(room => room.id !== walkRoom.id
      && room.operational_status !== 'occupied'
      && !['out_of_order', 'out_of_service', 'blocked'].includes(room.operational_status));
    const stayEdit = await request('PATCH', `/api/v1/stays/${stayId}/edit`, {
      check_in_date: day(0), check_out_date: day(3),
      room_id: moveRoom ? moveRoom.id : walkRoom.id,
      nightly_rate: 2500,
      guest_data: { first_name: 'Edited', last_name: 'Walkin', phone: '9000000004' }
    });
    assert.strictEqual(stayEdit.status, 200, JSON.stringify(stayEdit.body));
    const editedStay = await db.get(
      `SELECT s.*, g.first_name, g.last_name, g.phone, f.id AS folio_id
       FROM stays s JOIN guests g ON g.id = s.primary_guest_id
       LEFT JOIN folios f ON f.stay_id = s.id WHERE s.id = ?`, [stayId]
    );
    assert.strictEqual(editedStay.expected_check_out, day(3));
    assert.strictEqual(Number(editedStay.nightly_rate), 2500);
    assert.strictEqual(editedStay.first_name, 'Edited');
    assert.strictEqual(editedStay.phone, '9000000004');
    if (moveRoom) assert.strictEqual(editedStay.room_id, moveRoom.id);
    const rentRows = await db.all("SELECT * FROM folio_entries WHERE folio_id = ? AND department = 'room_rent'", [editedStay.folio_id]);
    assert.strictEqual(rentRows.length, 3, 'Three nights are posted after the instant booking edit');
    assert.ok(rentRows.every(row => Number(row.unit_price) === 2500), 'All room nights use the edited manual rate');
    pass('Admin / GM instant booking edit after check-in works with dates, room, name and manual rate');

    console.log(`\n  ALL ${passCount} GROUP BILLING TESTS PASSED\n`);
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
}

main().catch(err => {
  console.error('\n✖ Group billing test failed:', err.message);
  if (server) server.close();
  process.exit(1);
});
