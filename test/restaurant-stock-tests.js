// Restaurant dish to store stock link, automatic stock cut on serve and the
// manual stock adjustment. Runs on its own database.

const path = require('path');
process.env.NODE_ENV = 'test';
process.env.DB_PATH = process.env.DB_PATH || path.join(__dirname, '..', 'data', 'test-restaurant-stock.db');

const assert = require('assert');
const http = require('http');
const app = require('../server/app');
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

let passCount = 0;
function pass(label) {
  passCount += 1;
  console.log(`✔ ${label}`);
}

async function main() {
  console.log('======================================================');
  console.log('  Nexuzy PMS — Restaurant Stock Link Tests           ');
  console.log('======================================================\n');

  await runSeed({ force: true });
  server = app.listen(0);
  await new Promise(resolve => server.once('listening', resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;

  try {
    const login = await request('POST', '/api/v1/auth/login', { username: 'admin', password: 'admin123' }, '');
    assert.strictEqual(login.status, 200, 'Admin login');
    token = login.body.token;

    // 1. A new stock item gets its own store code.
    const stock = await request('POST', '/api/v1/inventory/items', {
      name: 'Mineral Water 1L',
      category: 'beverages',
      unit: 'bottle',
      current_stock: 10,
      min_stock: 2,
      cost_price: 12
    });
    assert.strictEqual(stock.status, 201, JSON.stringify(stock.body));
    const stockItemId = stock.body.id;
    assert.ok(/^STK-\d+$/.test(stock.body.code), stock.body.code);
    pass(`A stock item gets a store code (${stock.body.code})`);

    // 2. A bar drink can point at that stock item.
    const manage = await request('GET', '/api/v1/restaurant/menu/manage');
    assert.strictEqual(manage.status, 200);
    const category = manage.body.categories[0];
    const drink = await request('POST', '/api/v1/restaurant/menu/items', {
      category_id: category.id,
      name: 'Water Bottle Sale',
      price: 20,
      station: 'bar',
      inventory_item_id: stockItemId,
      stock_per_unit: 1
    });
    assert.strictEqual(drink.status, 201, JSON.stringify(drink.body));
    const dishId = drink.body.id;

    // A kitchen dish can link store stock too, for example 0.5 kg of rice for
    // two thalis. Every station has the same store option.
    const food = await request('POST', '/api/v1/restaurant/menu/items', {
      category_id: category.id,
      name: 'Kitchen Fish Thali',
      price: 350,
      station: 'kitchen',
      inventory_item_id: stockItemId,
      stock_per_unit: 0.5
    });
    assert.strictEqual(food.status, 201, JSON.stringify(food.body));
    const foodId = food.body.id;
    const foodRow = (await request('GET', '/api/v1/restaurant/menu/manage')).body.items
      .find(item => item.id === foodId);
    assert.strictEqual(foodRow.inventory_item_id, stockItemId);
    assert.strictEqual(Number(foodRow.stock_per_unit), 0.5);
    pass('A kitchen food dish can link store stock too');

    // An edit that does not touch the stock fields keeps the saved link.
    const patched = await request('PATCH', `/api/v1/restaurant/menu/items/${foodId}`, { price: 360 });
    assert.strictEqual(patched.status, 200, JSON.stringify(patched.body));
    const patchedRow = (await request('GET', '/api/v1/restaurant/menu/manage')).body.items
      .find(item => item.id === foodId);
    assert.strictEqual(patchedRow.inventory_item_id, stockItemId);
    assert.strictEqual(Number(patchedRow.stock_per_unit), 0.5);
    pass('Editing a kitchen dish keeps its store link');

    // The bakery station has the same store option.
    const baked = await request('POST', '/api/v1/restaurant/menu/items', {
      category_id: category.id,
      name: 'Bakery Bun',
      price: 40,
      station: 'bakery',
      inventory_item_id: stockItemId,
      stock_per_unit: 0.25
    });
    assert.strictEqual(baked.status, 201, JSON.stringify(baked.body));
    pass('A bakery item can link store stock too');

    const dish = { status: drink.status, body: drink.body };
    const linked = (await request('GET', '/api/v1/restaurant/menu/manage')).body.items
      .find(item => item.id === dishId);
    assert.strictEqual(linked.inventory_item_id, stockItemId);
    assert.strictEqual(linked.inventory_code, stock.body.code);
    pass('A dish links to a stock item and shows its store code');

    const stockList = await request('GET', '/api/v1/inventory/items');
    const itemRow = stockList.body.items.find(item => item.id === stockItemId);
    assert.strictEqual(Number(itemRow.restaurant_items), 3);
    pass('The store item shows every dish that uses it (bar, kitchen, bakery)');

    // 3. Serving the dish cuts the stock once.
    const tables = await request('GET', '/api/v1/restaurant/tables');
    const table = (tables.body.tables || []).find(t => !t.current_order_id);
    assert.ok(table, 'A free restaurant table');
    const order = await request('POST', '/api/v1/restaurant/orders', {
      table_id: table.id,
      order_type: 'dine_in',
      items: [{ menu_item_id: dishId, quantity: 2 }]
    });
    assert.strictEqual(order.status, 200, JSON.stringify(order.body));
    const orderId = order.body.orderId;
    assert.ok(/^ORD-\d{8}-\d+$/.test(order.body.orderNumber), order.body.orderNumber);

    // Two orders never share a number. The old time-only number repeated.
    const secondNumberCheck = await request('POST', '/api/v1/restaurant/orders', {
      order_type: 'takeaway',
      items: [{ menu_item_id: dishId, quantity: 1 }]
    });
    assert.strictEqual(secondNumberCheck.status, 200, JSON.stringify(secondNumberCheck.body));
    assert.notStrictEqual(secondNumberCheck.body.orderNumber, order.body.orderNumber);
    pass('Every order gets its own order number');

    const kot = await request('POST', `/api/v1/restaurant/orders/${orderId}/send-kitchen`, {});
    assert.strictEqual(kot.status, 200, JSON.stringify(kot.body));

    const kds = await request('GET', '/api/v1/restaurant/kds');
    const ticket = (kds.body.tickets || []).find(t => t.order_id === orderId);
    assert.ok(ticket, 'The KOT is on the kitchen screen');

    const served = await request('PATCH', `/api/v1/restaurant/kds/${ticket.id}/status`, { status: 'served' });
    assert.strictEqual(served.status, 200, JSON.stringify(served.body));
    assert.ok(served.body.stock_deducted.length === 1, JSON.stringify(served.body));

    let afterServe = (await request('GET', '/api/v1/inventory/items')).body.items
      .find(item => item.id === stockItemId);
    assert.strictEqual(Number(afterServe.current_stock), 8);
    pass('Serving 2 dishes cuts 2 bottles from the store');

    // 4. A second "served" tap must not cut the stock again.
    await request('PATCH', `/api/v1/restaurant/kds/${ticket.id}/status`, { status: 'served' });
    afterServe = (await request('GET', '/api/v1/inventory/items')).body.items
      .find(item => item.id === stockItemId);
    assert.strictEqual(Number(afterServe.current_stock), 8);
    pass('A repeated serve does not deduct the stock twice');

    // 5. A bill settled without the serve step still cuts the store, and the
    // settled first order does not cut again.
    const settledFirst = await request('POST', `/api/v1/restaurant/orders/${orderId}/settle`, { payment_method: 'cash' });
    assert.strictEqual(settledFirst.status, 200, JSON.stringify(settledFirst.body));
    let stockNow = (await request('GET', '/api/v1/inventory/items')).body.items
      .find(item => item.id === stockItemId);
    assert.strictEqual(Number(stockNow.current_stock), 8, 'A settled served order must not deduct twice');

    const secondTable = (await request('GET', '/api/v1/restaurant/tables')).body.tables
      .find(t => !t.current_order_id);
    assert.ok(secondTable, 'A free table for the second order');
    const secondOrder = await request('POST', '/api/v1/restaurant/orders', {
      table_id: secondTable.id,
      order_type: 'dine_in',
      items: [{ menu_item_id: dishId, quantity: 1 }]
    });
    assert.strictEqual(secondOrder.status, 200, JSON.stringify(secondOrder.body));
    const settledSecond = await request('POST', `/api/v1/restaurant/orders/${secondOrder.body.orderId}/settle`, { payment_method: 'upi' });
    assert.strictEqual(settledSecond.status, 200, JSON.stringify(settledSecond.body));
    assert.ok(settledSecond.body.stock_deducted.length === 1, JSON.stringify(settledSecond.body));
    stockNow = (await request('GET', '/api/v1/inventory/items')).body.items
      .find(item => item.id === stockItemId);
    assert.strictEqual(Number(stockNow.current_stock), 7);
    pass('Settling a bill without the serve step cuts the stock once');

    const ledger = await request('GET', `/api/v1/inventory/items/${stockItemId}/movements`);
    const sale = (ledger.body.movements || []).find(m => m.movement_type === 'issue' && /KOT/.test(m.reference || ''));
    assert.ok(sale, 'The sale is written to the stock ledger');
    assert.strictEqual(Number(sale.quantity), 2);
    pass('The restaurant sale appears in the stock ledger');

    // 6. An open order can be cleared. The table becomes free and a served bar
    // drink puts its stock back on the shelf.
    const clearTable = (await request('GET', '/api/v1/restaurant/tables')).body.tables
      .find(t => !t.current_order_id);
    assert.ok(clearTable, 'A free table to clear');
    const openOrder = await request('POST', '/api/v1/restaurant/orders', {
      table_id: clearTable.id,
      order_type: 'dine_in',
      items: [{ menu_item_id: dishId, quantity: 2 }]
    });
    assert.strictEqual(openOrder.status, 200, JSON.stringify(openOrder.body));
    const openKot = await request('POST', `/api/v1/restaurant/orders/${openOrder.body.orderId}/send-kitchen`, {});
    assert.strictEqual(openKot.status, 200, JSON.stringify(openKot.body));
    const openTicket = (await request('GET', '/api/v1/restaurant/kds')).body.tickets
      .find(t => t.order_id === openOrder.body.orderId);
    assert.ok(openTicket, 'The open order is on the kitchen screen');
    await request('PATCH', `/api/v1/restaurant/kds/${openTicket.id}/status`, { status: 'served' });
    stockNow = (await request('GET', '/api/v1/inventory/items')).body.items.find(item => item.id === stockItemId);
    assert.strictEqual(Number(stockNow.current_stock), 5);
    pass('Serving the open order cuts 2 bottles');

    const cleared = await request('POST', `/api/v1/restaurant/orders/${openOrder.body.orderId}/cancel`, { reason: 'Guest left without paying' });
    assert.strictEqual(cleared.status, 200, JSON.stringify(cleared.body));
    stockNow = (await request('GET', '/api/v1/inventory/items')).body.items.find(item => item.id === stockItemId);
    assert.strictEqual(Number(stockNow.current_stock), 7);
    const freedTable = (await request('GET', '/api/v1/restaurant/tables')).body.tables.find(t => t.id === clearTable.id);
    assert.strictEqual(freedTable.current_order_id, null);
    assert.notStrictEqual(freedTable.status, 'occupied');
    pass('Clearing an open order frees the table and puts the stock back');

    const again = await request('POST', `/api/v1/restaurant/orders/${openOrder.body.orderId}/cancel`, {});
    assert.strictEqual(again.status, 400);
    const closedCancel = await request('POST', `/api/v1/restaurant/orders/${orderId}/cancel`, {});
    assert.strictEqual(closedCancel.status, 400);
    pass('A closed order cannot be cancelled');

    // 7. A manual stock count adjustment changes the stock.
    const adjust = await request('POST', '/api/v1/inventory/movements', {
      stock_item_id: stockItemId,
      movement_type: 'adjustment',
      quantity: 3,
      direction: 'decrease',
      reason: 'Breakage at the bar'
    });
    assert.strictEqual(adjust.status, 200, JSON.stringify(adjust.body));
    assert.strictEqual(Number(adjust.body.newStock), 4);
    pass('A manual stock adjustment lowers the counted stock');

    // 8. A dish cannot link a stock item of another hotel.
    const badLink = await request('POST', '/api/v1/restaurant/menu/items', {
      category_id: category.id,
      name: 'Ghost Dish',
      price: 50,
      station: 'bar',
      inventory_item_id: 'not-a-real-item',
      stock_per_unit: 1
    });
    assert.strictEqual(badLink.status, 400);
    pass('A dish cannot link a stock item that does not exist');

    // 9. Serving a kitchen dish takes its linked stock by the saved portion.
    const kitchenTable = (await request('GET', '/api/v1/restaurant/tables')).body.tables
      .find(t => !t.current_order_id);
    assert.ok(kitchenTable, 'A free table for the kitchen dish');
    const kitchenOrder = await request('POST', '/api/v1/restaurant/orders', {
      table_id: kitchenTable.id,
      order_type: 'dine_in',
      items: [{ menu_item_id: foodId, quantity: 2 }]
    });
    assert.strictEqual(kitchenOrder.status, 200, JSON.stringify(kitchenOrder.body));
    await request('POST', `/api/v1/restaurant/orders/${kitchenOrder.body.orderId}/send-kitchen`, {});
    const kitchenTicket = (await request('GET', '/api/v1/restaurant/kds')).body.tickets
      .find(t => t.order_id === kitchenOrder.body.orderId);
    assert.ok(kitchenTicket, 'The kitchen dish is on the kitchen screen');
    const kitchenServed = await request('PATCH', `/api/v1/restaurant/kds/${kitchenTicket.id}/status`, { status: 'served' });
    assert.strictEqual(kitchenServed.status, 200, JSON.stringify(kitchenServed.body));
    assert.strictEqual(kitchenServed.body.stock_deducted.length, 1, JSON.stringify(kitchenServed.body));
    stockNow = (await request('GET', '/api/v1/inventory/items')).body.items.find(item => item.id === stockItemId);
    assert.strictEqual(Number(stockNow.current_stock), 3);
    pass('Serving 2 kitchen thalis cuts 1 kg of linked stock');

    console.log(`\n  ALL ${passCount} RESTAURANT STOCK TESTS PASSED\n`);
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
}

main().catch(err => {
  console.error('\n✖ Restaurant stock test failed:', err.message);
  if (server) server.close();
  process.exit(1);
});
