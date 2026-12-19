// v1.3.9 Optional guest GSTIN, post-checkout update and invoice reprint tests.
const path = require('path');
process.env.NODE_ENV = 'test';
process.env.DB_PATH = process.env.DB_PATH || path.join(__dirname, '..', 'data', 'test-gstin.db');
const assert = require('assert');
const http = require('http');
const app = require('../server/app');
const db = require('../server/config/database');
const runSeed = require('../server/db/seed');
const gstin = require('../server/services/gstin');

let server, baseUrl, token = '';
let passCount = 0;
function pass(label) { passCount += 1; console.log(`PASS ${label}`); }
const CHARS = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ';
function makeGstin(base14) {
  let sum = 0;
  for (let i = 0; i < 14; i += 1) {
    const v = CHARS.indexOf(base14[i]);
    const p = v * (i % 2 === 0 ? 1 : 2);
    sum += Math.floor(p / 36) + (p % 36);
  }
  const check = sum % 36 === 0 ? 0 : 36 - (sum % 36);
  return base14 + CHARS[check];
}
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
const today = () => new Date().toISOString().slice(0, 10);
const plusDay = n => { const d = new Date(); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const GST_VALID = makeGstin('29AABCN1234F1Z');
const GST_VALID_2 = makeGstin('27AACCP1234F1Z');
const GST_VALID_3 = makeGstin('33AADCS1234F1Z');

async function main() {
  await runSeed({ force: true });
  server = app.listen(0);
  await new Promise(r => server.once('listening', r));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
  try {
    // Unit validation: optional, format and checksum.
    assert.strictEqual(gstin.validateGstin('').valid, true);
    assert.strictEqual(gstin.validateGstin(GST_VALID).valid, true);
    assert.strictEqual(gstin.validateGstin('29AABCN1234F1Z0').valid, false);
    assert.strictEqual(gstin.validateGstin('INVALIDGST').valid, false);
    assert.strictEqual(gstin.validateGstin('99AABCN1234F1Z5').valid, false);
    const spaced = gstin.validateGstin(` ${GST_VALID.slice(0, 2)}-${GST_VALID.slice(2, 7)} ${GST_VALID.slice(7).toLowerCase()} `);
    assert.strictEqual(spaced.valid, true, JSON.stringify(spaced));
    assert.strictEqual(spaced.gstin, GST_VALID, 'Spaces, hyphens and lowercase are normalized');
    assert.strictEqual(gstin.validateGstin('27AAPFU0939F1ZV').valid, true, 'Standard valid GSTIN passes');
    const badCheck = gstin.validateGstin(makeGstin('29AABCN1234F1Z').slice(0, 14) + (GST_VALID.endsWith('0') ? '1' : '0'));
    assert.strictEqual(badCheck.valid, false);
    assert.ok(/last character should be/i.test(badCheck.error), 'Check digit error tells the expected last character');
    pass('GSTIN validation allows empty, normalizes spacing and checks format, state code and checksum');

    const login = await request('POST', '/api/v1/auth/login', { username: 'admin', password: 'admin123' }, '');
    assert.strictEqual(login.status, 200, JSON.stringify(login.body));
    token = login.body.token;
    const hkLogin = await request('POST', '/api/v1/auth/login', { username: 'housekeeping', password: 'admin123' }, '');
    const hkToken = hkLogin.body.token;

    // Checkout without GSTIN on the seeded in-house stay.
    const stay = await db.get(
      `SELECT s.id, s.reservation_id, s.primary_guest_id, f.id AS folio_id, r.room_number
       FROM stays s JOIN folios f ON f.stay_id = s.id JOIN rooms r ON r.id = s.room_id
       WHERE s.status = 'occupied' AND s.id = 'stay-ind-101' LIMIT 1`
    );
    assert.ok(stay, 'Seeded in-house stay exists');
    let res = await request('GET', `/api/v1/stays/${stay.id}/checkout-preview`);
    assert.strictEqual(res.status, 200, JSON.stringify(res.body));
    res = await request('POST', `/api/v1/stays/${stay.id}/checkout-preview/confirm`, { gstin: 'NOT-A-GSTIN' });
    assert.strictEqual(res.status, 400, JSON.stringify(res.body));
    assert.strictEqual((await db.get('SELECT status FROM stays WHERE id = ?', [stay.id])).status, 'occupied');
    pass('Malformed GSTIN at checkout is rejected and stay stays occupied');

    res = await request('POST', `/api/v1/stays/${stay.id}/checkout-preview/confirm`, {});
    assert.strictEqual(res.status, 200, JSON.stringify(res.body));
    const payBefore = await db.get('SELECT COUNT(*) AS n FROM payments WHERE folio_id = ?', [stay.folio_id]);
    res = await request('POST', `/api/v1/stays/${stay.id}/checkout-payment`, {
      payment_method: 'cash', refund_acknowledged: true, billing_name: 'Walk Customer', billing_address: 'MG Road', billing_city: 'Bengaluru', billing_state: 'Karnataka'
    });
    assert.strictEqual(res.status, 200, JSON.stringify(res.body));
    assert.ok(res.body.invoice && res.body.invoice.id, 'Invoice created at checkout');
    const invoiceId = res.body.invoice.id;
    const invoiceNumber = res.body.invoice.invoice_number;
    const invoiceAmount = Number(res.body.invoice.grand_total);
    const paymentCount = Number((await db.get('SELECT COUNT(*) AS n FROM payments WHERE folio_id = ?', [stay.folio_id])).n);
    const guestAfter = await db.get('SELECT gstin FROM guests WHERE id = ?', [stay.primary_guest_id]);
    assert.strictEqual(guestAfter.gstin || null, null);
    assert.strictEqual((await db.get('SELECT status FROM stays WHERE id = ?', [stay.id])).status, 'checked_out');
    pass('Checkout without GSTIN completes and issues invoice');

    // Add GSTIN after checkout from completed folio.
    res = await request('PATCH', `/api/v1/folios/${stay.folio_id}/billing`, {
      gstin: GST_VALID.toLowerCase(), billing_name: 'Acme Traders', billing_address: '12 MG Road',
      billing_city: 'Bengaluru', billing_state: 'Karnataka', reason: 'Guest requested GST invoice'
    });
    assert.strictEqual(res.status, 200, JSON.stringify(res.body));
    assert.strictEqual(res.body.billing.gstin, GST_VALID);
    assert.ok(res.body.amendment && /^AMD-/.test(res.body.amendment.amendment_number), JSON.stringify(res.body));
    const afterInv = await db.get('SELECT * FROM invoices WHERE id = ?', [invoiceId]);
    assert.strictEqual(afterInv.invoice_number, invoiceNumber);
    assert.strictEqual(Number(afterInv.grand_total), invoiceAmount);
    assert.strictEqual((await db.get('SELECT COUNT(*) AS n FROM payments WHERE folio_id = ?', [stay.folio_id])).n, paymentCount);
    assert.strictEqual((await db.get('SELECT status FROM stays WHERE id = ?', [stay.id])).status, 'checked_out');
    assert.strictEqual(afterInv.customer_gstin, GST_VALID);
    pass('Post-checkout GSTIN added from completed folio; invoice, amount, payments and status unchanged');

    // Reprint PDF and no duplicate invoices.
    const invCountBefore = (await db.get('SELECT COUNT(*) AS n FROM invoices WHERE folio_id = ?', [stay.folio_id])).n;
    res = await request('GET', `/api/v1/folios/${stay.folio_id}/invoice/pdf`);
    assert.strictEqual(res.status, 200);
    assert.ok(String(res.headers['content-type'] || '').includes('pdf'));
    res = await request('GET', `/api/v1/bills/invoices/${invoiceId}/pdf`);
    assert.strictEqual(res.status, 200);
    res = await request('GET', `/api/v1/bills/invoices/${invoiceId}/pdf`);
    assert.strictEqual(res.status, 200);
    assert.strictEqual((await db.get('SELECT COUNT(*) AS n FROM invoices WHERE folio_id = ?', [stay.folio_id])).n, invCountBefore);
    res = await request('GET', `/api/v1/bills/invoices`);
    assert.strictEqual(res.status, 200);
    assert.ok(res.body.invoices.some(i => i.id === invoiceId && i.customer_gstin === GST_VALID));
    pass('Final invoice reprints with GSTIN and creates no duplicate invoice or payment');

    // Update GSTIN again; audit trail and amendment 2.
    res = await request('PATCH', `/api/v1/folios/${stay.folio_id}/billing`, { gstin: GST_VALID_2, reason: 'Corrected GSTIN' });
    assert.strictEqual(res.status, 200, JSON.stringify(res.body));
    assert.ok(/^AMD-/.test(res.body.amendment.amendment_number));
    const audit = await db.all('SELECT * FROM gstin_audit_log WHERE folio_id = ? ORDER BY created_at ASC, rowid ASC', [stay.folio_id]);
    assert.ok(audit.length >= 2);
    assert.ok(audit.some(a => a.previous_gstin === GST_VALID && a.new_gstin === GST_VALID_2 && a.amendment_ref));
    pass('GSTIN update writes amendment reference and audit history');

    // Security: invalid GSTIN, unauthorised role, no token.
    res = await request('PATCH', `/api/v1/folios/${stay.folio_id}/billing`, { gstin: 'BAD' });
    assert.strictEqual(res.status, 400);
    res = await request('PATCH', `/api/v1/folios/${stay.folio_id}/billing`, { gstin: GST_VALID }, hkToken);
    assert.strictEqual(res.status, 403);
    res = await request('PATCH', `/api/v1/folios/${stay.folio_id}/billing`, { gstin: GST_VALID }, '');
    assert.strictEqual(res.status, 401);
    pass('Backend blocks malformed, unauthorised and anonymous GSTIN updates');

    // Active reservation: checkout with valid GSTIN, then update after checkout.
    const rt = await db.get('SELECT id FROM room_types WHERE property_id = ? LIMIT 1', [login.body.user.property_id]);
    const booking = await request('POST', '/api/v1/reservations', {
      guest_data: { first_name: 'Riya', last_name: 'Shah', phone: '9000011111' },
      room_type_id: rt.id, check_in_date: today(), check_out_date: plusDay(2), rate_per_night: 2000
    });
    assert.ok([200, 201].includes(booking.status), JSON.stringify(booking.body));
    const resId = booking.body.reservationId;
    const checkIn = await request('POST', '/api/v1/stays/check-in-reservation', { reservation_id: resId, auto_assign: true });
    assert.ok([200, 201].includes(checkIn.status), JSON.stringify(checkIn.body));
    const stayId2 = checkIn.body.stayId || checkIn.body.stay_id || (checkIn.body.stay && checkIn.body.stay.id);
    assert.ok(stayId2, JSON.stringify(checkIn.body));

    res = await request('GET', `/api/v1/stays/${stayId2}/checkout-preview`);
    assert.strictEqual(res.status, 200, JSON.stringify(res.body));
    res = await request('POST', `/api/v1/stays/${stayId2}/checkout-preview/confirm`, { gstin: GST_VALID, billing_name: 'Riya Enterprises' });
    assert.strictEqual(res.status, 200, JSON.stringify(res.body));
    res = await request('POST', `/api/v1/stays/${stayId2}/checkout-payment`, { payment_method: 'upi', refund_acknowledged: true });
    assert.strictEqual(res.status, 200, JSON.stringify(res.body));
    const inv2 = res.body.invoice;
    assert.strictEqual(inv2.customer.gstin, GST_VALID);
    const inv2Amount = Number(inv2.grand_total);
    pass('Checkout with valid GSTIN stores it on the final invoice');

    res = await request('GET', `/api/v1/reservations/${resId}/billing`);
    assert.strictEqual(res.status, 200, JSON.stringify(res.body));
    assert.strictEqual(res.body.billing.gstin, GST_VALID);
    res = await request('PATCH', `/api/v1/reservations/${resId}/billing`, { gstin: GST_VALID_2, place_of_supply: 'Maharashtra' });
    assert.strictEqual(res.status, 200, JSON.stringify(res.body));
    assert.ok(res.body.amendment);
    assert.strictEqual((await db.get('SELECT status FROM reservations WHERE id = ?', [resId])).status, 'checked_out');
    assert.strictEqual(Number((await db.get('SELECT grand_total FROM invoices WHERE id = ?', [inv2.id])).grand_total), inv2Amount);
    res = await request('GET', `/api/v1/reservations/${resId}/bill/pdf`);
    assert.strictEqual(res.status, 200);
    pass('Completed reservation allows post-checkout GSTIN update and reprint without reopening');

    // Property isolation: a second property user cannot read or update this folio.
    const otherProp = 'prop-other-gst';
    await db.run('INSERT INTO properties (id, name, code, business_date) VALUES (?, ?, ?, ?)', [otherProp, 'Other Hotel', 'OTHGST', today()]);
    const adminHash = await db.get("SELECT password_hash FROM users WHERE id = 'usr-admin'");
    await db.run("INSERT INTO users (id, property_id, username, password_hash, full_name, role) VALUES ('usr-admin-other', ?, 'admin2', ?, 'Other Admin', 'admin')", [otherProp, adminHash.password_hash]);
    const otherLogin = await request('POST', '/api/v1/auth/login', { username: 'admin2', password: 'admin123' }, '');
    const otherToken = otherLogin.body.token;
    res = await request('PATCH', `/api/v1/folios/${stay.folio_id}/billing`, { gstin: GST_VALID_3 }, otherToken);
    assert.strictEqual(res.status, 404, JSON.stringify(res.body));
    res = await request('GET', `/api/v1/bills/invoices/${invoiceId}/pdf`, null, otherToken);
    assert.strictEqual(res.status, 404);
    pass('Property isolation blocks cross-property GSTIN access and invoice reprint');

    // Group billing and individual group guest GSTIN isolation.
    const group = await db.get('SELECT * FROM group_reservations WHERE property_id = ? LIMIT 1', [login.body.user.property_id]);
    assert.ok(group, 'Seeded group exists');
    res = await request('PATCH', `/api/v1/groups/${group.id}/billing`, { gstin: GST_VALID, billing_name: 'Acme Corp', billing_state: 'Karnataka' });
    assert.strictEqual(res.status, 200, JSON.stringify(res.body));
    res = await request('GET', `/api/v1/groups/${group.id}/bill`);
    assert.strictEqual(res.status, 200, JSON.stringify(res.body));
    assert.strictEqual(res.body.invoice.customer.gstin, GST_VALID);
    res = await request('GET', `/api/v1/groups/${group.id}/bill/pdf`);
    assert.strictEqual(res.status, 200);
    pass('Group consolidated bill takes group GSTIN and reprints');

    const rooms = await db.all("SELECT gr.id, gr.guest_id, gr.stay_id, f.id AS folio_id FROM group_room_reservations gr JOIN group_reservations g ON g.id = gr.group_id LEFT JOIN stays s ON s.id = gr.stay_id LEFT JOIN folios f ON f.stay_id = s.id WHERE gr.group_id = ? AND gr.status IN ('checked_in','checked_out') ORDER BY gr.rowid LIMIT 2", [group.id]);
    assert.ok(rooms.length >= 1, 'Group has checked-in or checked-out room');
    if (rooms[0].stay_id) {
      res = await request('PATCH', `/api/v1/groups/${group.id}/rooms/${rooms[0].id}/billing`, { gstin: GST_VALID_2, billing_name: 'Guest One' });
      assert.strictEqual(res.status, 200, JSON.stringify(res.body));
      const g1 = await db.get('SELECT gstin FROM guests WHERE id = (SELECT primary_guest_id FROM stays WHERE id = ?)', [rooms[0].stay_id]);
      assert.strictEqual(g1.gstin, GST_VALID_2);
      if (rooms[1] && rooms[1].stay_id) {
        const g2 = await db.get('SELECT gstin FROM guests WHERE id = (SELECT primary_guest_id FROM stays WHERE id = ?)', [rooms[1].stay_id]);
        assert.notStrictEqual(g2.gstin, GST_VALID_2, 'Second guest GSTIN must not be copied');
      }
      pass('Individual group guest GSTIN is isolated from other guests');
    }

    // Migration metadata and additive schema.
    const migration = require('../server/config/migrations');
    const flat = JSON.stringify(migration.COLUMNS);
    ['customer_gstin', 'billing_gstin', 'billing_name', 'billing_address'].forEach(col => assert.ok(flat.includes(col), col));
    assert.ok(await db.get("SELECT name FROM sqlite_master WHERE type='table' AND name='gstin_audit_log'"));
    assert.ok(await db.get("SELECT name FROM sqlite_master WHERE type='table' AND name='invoice_amendments'"));
    pass('Additive migration and audit tables exist');

    console.log(`ALL ${passCount} GSTIN TESTS PASSED`);
  } finally {
    server.close();
  }
}
main().catch(err => {
  console.error('GSTIN test failed:', err.message);
  if (err.stack) console.error(err.stack.split('\n').slice(0, 8).join('\n'));
  process.exitCode = 1;
}).then(() => setTimeout(() => process.exit(process.exitCode || 0), 200));
