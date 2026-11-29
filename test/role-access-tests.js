// Nexuzy PMS — role-based access, maintenance workflow and KDS handover tests.
// Runs against an isolated database so it never touches hotel data.

const path = require('path');
process.env.NODE_ENV = 'test';
process.env.DB_PATH = process.env.DB_PATH || path.join(__dirname, '..', 'data', 'test-roles.db');

const assert = require('assert');
const http = require('http');

const app = require('../server/app');
const db = require('../server/config/database');
const runSeed = require('../server/db/seed');

let server;
let baseUrl;
const tokens = {};

function request(method, urlPath, body = null, bearer = '', extraHeaders = {}) {
  return new Promise((resolve, reject) => {
    const url = new URL(urlPath, baseUrl);
    const headers = { 'Content-Type': 'application/json', ...extraHeaders };
    if (bearer) headers.Authorization = `Bearer ${bearer}`;
    const req = http.request(url, { method, headers }, (res) => {
      let data = '';
      res.on('data', chunk => data += chunk);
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

async function login(username) {
  const res = await request('POST', '/api/v1/auth/login', { username, password: 'admin123' });
  assert.strictEqual(res.status, 200, `Login for ${username} should succeed: ${JSON.stringify(res.body)}`);
  return res.body.token;
}

async function main() {
  console.log('========================================================');
  console.log('  Nexuzy PMS — Role Access & Workflow Tests             ');
  console.log('========================================================\n');

  await runSeed({ force: true });
  server = app.listen(0);
  await new Promise(resolve => server.once('listening', resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;

  try {
    for (const username of ['admin', 'reception', 'captain', 'waiter', 'chef', 'housekeeping', 'maintenance', 'store']) {
      tokens[username] = await login(username);
    }

    // ---------------------------------------------------------
    // Management screens are closed to operational roles
    // ---------------------------------------------------------
    const blockedFromDashboard = ['captain', 'waiter', 'chef', 'housekeeping', 'maintenance', 'store'];
    for (const username of blockedFromDashboard) {
      const res = await request('GET', '/api/v1/reports/dashboard', null, tokens[username]);
      assert.strictEqual(res.status, 403, `${username} must not read the management dashboard`);
    }
    const managerDashboard = await request('GET', '/api/v1/reports/dashboard', null, tokens.admin);
    assert.strictEqual(managerDashboard.status, 200, 'Admin keeps dashboard access');
    const frontDeskDashboard = await request('GET', '/api/v1/reports/dashboard', null, tokens.reception);
    assert.strictEqual(frontDeskDashboard.status, 200, 'Front desk keeps the arrivals/departures dashboard');
    console.log('✔ Dashboard is management-only (kitchen, waiter, captain, housekeeping, maintenance, store blocked)');

    // ---------------------------------------------------------
    // Bookings, groups, guest folios and night audit stay front office
    // ---------------------------------------------------------
    for (const username of ['chef', 'waiter', 'housekeeping', 'maintenance', 'store']) {
      const reservations = await request('GET', '/api/v1/reservations', null, tokens[username]);
      assert.strictEqual(reservations.status, 403, `${username} must not list reservations`);
      const groups = await request('GET', '/api/v1/groups', null, tokens[username]);
      assert.strictEqual(groups.status, 403, `${username} must not list group blocks`);
      const folio = await request('GET', '/api/v1/folios/folio-101', null, tokens[username]);
      assert.strictEqual(folio.status, 403, `${username} must not read guest folios`);
      const nightAudit = await request('GET', '/api/v1/night-audit/status', null, tokens[username]);
      assert.strictEqual(nightAudit.status, 403, `${username} must not read night audit`);
    }
    const captainReservations = await request('GET', '/api/v1/reservations', null, tokens.captain);
    assert.strictEqual(captainReservations.status, 403, 'Captain is a restaurant role and must not list reservations');
    const frontDeskReservations = await request('GET', '/api/v1/reservations', null, tokens.reception);
    assert.strictEqual(frontDeskReservations.status, 200, 'Front desk keeps reservations');
    console.log('✔ Reservations, groups, guest folios and night audit are front-office only');

    // ---------------------------------------------------------
    // Housekeeping board and store inventory
    // ---------------------------------------------------------
    const hkTasks = await request('GET', '/api/v1/housekeeping/tasks', null, tokens.housekeeping);
    assert.strictEqual(hkTasks.status, 200, 'Housekeeping reads its own tasks');
    for (const username of ['chef', 'waiter', 'maintenance', 'store']) {
      const res = await request('GET', '/api/v1/housekeeping/tasks', null, tokens[username]);
      assert.strictEqual(res.status, 403, `${username} must not read housekeeping tasks`);
    }
    const storeItems = await request('GET', '/api/v1/inventory/items', null, tokens.store);
    assert.strictEqual(storeItems.status, 200, 'Store reads inventory');
    for (const username of ['chef', 'waiter', 'housekeeping', 'maintenance']) {
      const res = await request('GET', '/api/v1/inventory/items', null, tokens[username]);
      assert.strictEqual(res.status, 403, `${username} must not read store inventory`);
    }
    console.log('✔ Housekeeping board and store inventory are limited to their own teams');

    // ---------------------------------------------------------
    // Room status can be changed by operations staff, not the kitchen
    // ---------------------------------------------------------
    const kitchenRoomStatus = await request('PATCH', '/api/v1/rooms/room-101/status', { operational_status: 'out_of_order' }, tokens.chef);
    assert.strictEqual(kitchenRoomStatus.status, 403, 'Kitchen must not block rooms');
    const hkRoomStatus = await request('PATCH', '/api/v1/rooms/room-101/status', { housekeeping_status: 'cleaning' }, tokens.housekeeping);
    assert.strictEqual(hkRoomStatus.status, 200, 'Housekeeping may change room cleaning status');
    console.log('✔ Room status changes are limited to reception, housekeeping and maintenance');

    // ---------------------------------------------------------
    // Maintenance: raising and resolving tickets actually works
    // ---------------------------------------------------------
    const kitchenTicket = await request('POST', '/api/v1/maintenance/tickets', {
      room_id: 'room-102', title: 'Kitchen should not raise this'
    }, tokens.chef);
    assert.strictEqual(kitchenTicket.status, 403, 'Kitchen must not raise maintenance tickets');

    const raised = await request('POST', '/api/v1/maintenance/tickets', {
      room_id: 'room-102',
      title: 'AC not cooling',
      description: 'Guest reports warm air only',
      category: 'hvac',
      priority: 'high',
      blocks_room: 1
    }, tokens.maintenance);
    assert.strictEqual(raised.status, 200, JSON.stringify(raised.body));
    assert.ok(raised.body.id, 'Ticket id is returned');

    const ticketRow = await db.get('SELECT * FROM maintenance_tickets WHERE id = ?', [raised.body.id]);
    assert.strictEqual(ticketRow.status, 'open');
    assert.strictEqual(ticketRow.priority, 'high');
    assert.strictEqual(ticketRow.category, 'hvac');

    const list = await request('GET', '/api/v1/maintenance/tickets', null, tokens.maintenance);
    assert.strictEqual(list.status, 200);
    assert.ok(list.body.tickets.some(t => t.id === raised.body.id), 'Raised ticket appears on the maintenance screen');

    const inProgress = await request('PATCH', `/api/v1/maintenance/tickets/${raised.body.id}`, { status: 'in_progress' }, tokens.maintenance);
    assert.strictEqual(inProgress.status, 200, JSON.stringify(inProgress.body));

    const badStatus = await request('PATCH', `/api/v1/maintenance/tickets/${raised.body.id}`, { status: 'banana' }, tokens.maintenance);
    assert.strictEqual(badStatus.status, 400, 'Unknown ticket status is rejected');

    const resolved = await request('PATCH', `/api/v1/maintenance/tickets/${raised.body.id}`, {
      status: 'completed', resolution_notes: 'Recharged gas and replaced filter'
    }, tokens.maintenance);
    assert.strictEqual(resolved.status, 200, JSON.stringify(resolved.body));

    const resolvedRow = await db.get('SELECT * FROM maintenance_tickets WHERE id = ?', [raised.body.id]);
    assert.strictEqual(resolvedRow.status, 'completed');
    assert.ok(String(resolvedRow.description).includes('Recharged gas'), 'Resolution notes are stored');
    const restoredRoom = await db.get('SELECT * FROM rooms WHERE id = ?', ['room-102']);
    assert.strictEqual(restoredRoom.operational_status, 'available', 'Blocking ticket returns the room to sale');
    assert.strictEqual(restoredRoom.maintenance_status, 'ok');

    const housekeepingResolve = await request('PATCH', `/api/v1/maintenance/tickets/${raised.body.id}`, { status: 'completed' }, tokens.housekeeping);
    assert.strictEqual(housekeepingResolve.status, 403, 'Housekeeping raises faults but does not resolve them');
    console.log('✔ Maintenance raises, tracks and resolves tickets; rooms return to sale');

    // ---------------------------------------------------------
    // KDS handover: kitchen readies, waiter serves
    // ---------------------------------------------------------
    const menu = await request('GET', '/api/v1/restaurant/menu', null, tokens.waiter);
    assert.strictEqual(menu.status, 200);
    assert.ok(menu.body.items.length > 0, 'Seed menu has items');
    const tables = await request('GET', '/api/v1/restaurant/tables', null, tokens.waiter);
    assert.strictEqual(tables.status, 200);
    assert.ok(tables.body.tables.length > 0, 'Seed has restaurant tables');

    const freeTable = tables.body.tables.find(t => !t.current_order_id) || tables.body.tables[0];
    const order = await request('POST', '/api/v1/restaurant/orders', {
      table_id: freeTable.id,
      items: [{ menu_item_id: menu.body.items[0].id, quantity: 1 }]
    }, tokens.waiter);
    assert.strictEqual(order.status, 200, JSON.stringify(order.body));

    const sent = await request('POST', `/api/v1/restaurant/orders/${order.body.orderId}/send-kitchen`, {}, tokens.waiter);
    assert.strictEqual(sent.status, 200, JSON.stringify(sent.body));

    const ticket = await db.get('SELECT * FROM kitchen_tickets WHERE order_id = ?', [order.body.orderId]);
    assert.ok(ticket, 'A KOT was created');

    const kdsForKitchen = await request('GET', '/api/v1/restaurant/kds', null, tokens.chef);
    assert.strictEqual(kdsForKitchen.status, 200);
    assert.ok(kdsForKitchen.body.tickets.some(t => t.id === ticket.id), 'Kitchen sees the new ticket');

    const ready = await request('PATCH', `/api/v1/restaurant/kds/${ticket.id}/status`, { status: 'ready' }, tokens.chef);
    assert.strictEqual(ready.status, 200, 'Kitchen marks the ticket ready');

    const kitchenServed = await request('PATCH', `/api/v1/restaurant/kds/${ticket.id}/status`, { status: 'served' }, tokens.chef);
    assert.strictEqual(kitchenServed.status, 403, 'Kitchen cannot mark food served');

    const waiterReady = await request('GET', '/api/v1/restaurant/kds', null, tokens.waiter);
    assert.ok(waiterReady.body.tickets.some(t => t.id === ticket.id && t.status === 'ready'), 'Waiter sees ready tickets for the alert');

    const served = await request('PATCH', `/api/v1/restaurant/kds/${ticket.id}/status`, { status: 'served' }, tokens.waiter);
    assert.strictEqual(served.status, 200, 'Waiter marks the ticket served');

    const afterServe = await request('GET', '/api/v1/restaurant/kds', null, tokens.chef);
    assert.ok(!afterServe.body.tickets.some(t => t.id === ticket.id), 'Served tickets leave the KDS board');
    console.log('✔ KDS handover works: kitchen marks ready, waiter marks served');

    // ---------------------------------------------------------
    // Store and kitchen stay out of each other's screens
    // ---------------------------------------------------------
    const storeKds = await request('GET', '/api/v1/restaurant/kds', null, tokens.store);
    assert.strictEqual(storeKds.status, 403, 'Store must not read the kitchen display');
    const kitchenInventory = await request('GET', '/api/v1/inventory/movements', null, tokens.chef);
    assert.strictEqual(kitchenInventory.status, 403, 'Kitchen must not read store movements');
    console.log('✔ Store and kitchen screens are separated');

    console.log('\n========================================================');
    console.log('  ALL ROLE ACCESS & WORKFLOW TESTS PASSED               ');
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
