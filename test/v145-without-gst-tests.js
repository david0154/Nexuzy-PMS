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

    const fs = require('fs');
    const stayRoutesSource = fs.readFileSync(path.join(__dirname, '..', 'server', 'modules', 'stays', 'routes.js'), 'utf8');
    const groupRoutesSource = fs.readFileSync(path.join(__dirname, '..', 'server', 'modules', 'groups', 'routes.js'), 'utf8');
    assert.ok(!/req\.query\.billing_mode/.test(stayRoutesSource + groupRoutesSource), 'GET routes must not read billing mode from the query string');
    pass('GET preview routes use the non-sensitive gst_mode parameter');

    const today = day(0);
    const taxBeforeRes = await request('GET', `/api/v1/reports/tax?from=${today}&to=${today}`);
    assert.strictEqual(taxBeforeRes.status, 200, JSON.stringify(taxBeforeRes.body));
    const taxBefore = Number(((taxBeforeRes.body.gst_breakdown || [])[0] || {}).total_gst || 0);
    const accBeforeRes = await request('GET', `/api/v1/accounting/dashboard?from=${today}&to=${today}`);
    assert.strictEqual(accBeforeRes.status, 200, JSON.stringify(accBeforeRes.body));
    const revenueBefore = Number(accBeforeRes.body.revenue || 0);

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

    const pvNo = await request('GET', `/api/v1/stays/${stayId}/checkout-preview?gst_mode=without_gst`);
    assert.strictEqual(pvNo.status, 200, JSON.stringify(pvNo.body));
    assert.strictEqual(pvNo.body.preview.billing_mode, 'without_gst');
    assert.strictEqual(Number(pvNo.body.preview.totals.total_tax), 0, 'Without GST preview has zero tax');
    assert.strictEqual((pvNo.body.preview.tax_breakdown || []).length, 0, 'Without GST preview has no tax breakdown');
    const noDue = money(pvNo.body.preview.totals.balance_due);
    assert.ok(Math.abs((withDue - withTax) - noDue) < 0.02, `Without GST due ${noDue} equals With GST due ${withDue} minus tax ${withTax}`);
    pass('Individual checkout preview defaults to With GST and shows zero tax for Without GST');

    // Disabled setting blocks a manual Without GST request and preview stays With GST.
    await setWithoutGst(false);
    const pvDisabled = await request('GET', `/api/v1/stays/${stayId}/checkout-preview?gst_mode=without_gst`);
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

    const invoiceJournal = await db.get(
      "SELECT id FROM journal_entries WHERE source_type = 'invoice' AND reference = ?", [inv.invoice_number]
    );
    assert.ok(invoiceJournal, 'Without GST invoice must post to accounting');
    const journalLines = await db.all(
      `SELECT a.account_code, jl.debit, jl.credit FROM journal_lines jl
       JOIN chart_of_accounts a ON a.id = jl.account_id WHERE jl.journal_entry_id = ?`,
      [invoiceJournal.id]
    );
    assert.ok(journalLines.length >= 2, 'Without GST invoice journal has debit and credit lines');
    assert.ok(journalLines.every(line => Number(line.debit || 0) === 0 || Number(line.debit || 0) > 0), 'Journal lines are readable');
    assert.ok(!journalLines.some(line => ['2200', '2201', '2202'].includes(line.account_code) && Number(line.credit || 0) > 0), 'Without GST journal has no output GST line');
    assert.ok(journalLines.some(line => line.account_code === '4000' && Math.abs(Number(line.credit || 0) - noDue) < 0.02), 'Room revenue is posted at the Without GST amount');

    const accAfterRes = await request('GET', `/api/v1/accounting/dashboard?from=${today}&to=${today}`);
    assert.strictEqual(accAfterRes.status, 200, JSON.stringify(accAfterRes.body));
    assert.ok(Math.abs((Number(accAfterRes.body.revenue || 0) - revenueBefore) - noDue) < 0.02, 'Without GST bill revenue appears in accounting');
    const taxAfterRes = await request('GET', `/api/v1/reports/tax?from=${today}&to=${today}`);
    assert.strictEqual(taxAfterRes.status, 200, JSON.stringify(taxAfterRes.body));
    const taxAfter = Number(((taxAfterRes.body.gst_breakdown || [])[0] || {}).total_gst || 0);
    assert.ok(Math.abs(taxAfter - taxBefore) < 0.02, 'Without GST bill does not add GST to the GST report');

    const gstSummary = await request('GET', `/api/v1/gst/summary?from=${today}&to=${today}`);
    assert.strictEqual(gstSummary.status, 200, JSON.stringify(gstSummary.body));
    assert.strictEqual(Number(gstSummary.body.output.total_tax || 0), 0, 'GST summary keeps Without GST tax at zero');
    assert.strictEqual(Number(gstSummary.body.output.taxable_value || 0), 0, 'GST summary does not add Without GST turnover to taxable value');
    assert.strictEqual(Number(gstSummary.body.without_gst_invoice_count || 0), 1, 'GST summary counts the Without GST bill separately');
    assert.ok(Math.abs(Number(gstSummary.body.without_gst_turnover || 0) - noDue) < 0.02, 'GST summary shows the Without GST turnover separately');

    const gstr1Zero = await request('GET', `/api/v1/gst/gstr1-export?from=${today}&to=${today}`);
    assert.strictEqual(gstr1Zero.status, 200);
    const gstr1ZeroText = String(gstr1Zero.raw || gstr1Zero.body || '');
    assert.ok(!gstr1ZeroText.includes(inv.invoice_number), 'GSTR-1 must not list a Without GST bill');
    assert.ok(!gstr1ZeroText.includes('Without GST'), 'GSTR-1 must not show Without GST bill rows');
    const gstr3bZero = await request('GET', `/api/v1/gst/gstr3b-export?from=${today}&to=${today}`);
    assert.strictEqual(gstr3bZero.status, 200);
    const gstr3bZeroText = String(gstr3bZero.raw || gstr3bZero.body || '');
    assert.ok(!gstr3bZeroText.includes('Non-GST turnover'), 'GSTR-3B must not add a Without GST row');
    assert.ok(/3\.1\(a\) Outward taxable supplies[^\n]*,0\.00,0\.00,0\.00,0\.00,0\.00,0\.00/.test(gstr3bZeroText), 'Without GST bill is not in GSTR-3B taxable supplies or tax payable');

    // Mixed bill test: room has GST, restaurant line has 0% GST. Also add a
    // 0% GST restaurant bill, a GST restaurant bill and purchase GST cases.
    const stamp = Date.now();
    const prop = await db.get('SELECT id FROM properties LIMIT 1');
    const menuRow = await db.get('SELECT id FROM menu_items LIMIT 1');
    const mixedInvNumber = `INV-MIX-${stamp}`;
    const zeroInvNumber = `INV-ZERO-${stamp}`;
    const noGstRestBill = `RB-NOGST-${stamp}`;
    const gstRestBill = `RB-GST-${stamp}`;
    const noGstExpenseRef = `NOGST-REF-${stamp}`;
    const gstExpenseRef = `GST-REF-${stamp}`;
    await db.run(
      `INSERT INTO invoices (id, invoice_number, property_id, invoice_date, subtotal, cgst_amount, sgst_amount,
        igst_amount, total_tax, grand_total, paid_amount, balance_due, invoice_type, status, document_type,
        place_of_supply, billing_mode, tax_breakdown)
       VALUES (?, ?, ?, ?, 1500, 60, 60, 0, 120, 1620, 0, 1620, 'tax_invoice', 'issued', 'tax_invoice', 'Karnataka', 'with_gst', ?)`,
      [`mix-${stamp}`, mixedInvNumber, prop.id, today,
        JSON.stringify([
          { tax_rate: 12, taxable_value: 1000, tax_amount: 120, cgst: 60, sgst: 60 },
          { tax_rate: 0, taxable_value: 500, tax_amount: 0, cgst: 0, sgst: 0 }
        ])]
    );
    await db.run(
      `INSERT INTO invoices (id, invoice_number, property_id, invoice_date, subtotal, cgst_amount, sgst_amount,
        igst_amount, total_tax, grand_total, paid_amount, balance_due, invoice_type, status, document_type,
        place_of_supply, billing_mode, tax_breakdown)
       VALUES (?, ?, ?, ?, 800, 0, 0, 0, 0, 800, 0, 800, 'tax_invoice', 'issued', 'tax_invoice', 'Karnataka', 'with_gst', ?)`,
      [`zero-${stamp}`, zeroInvNumber, prop.id, today,
        JSON.stringify([{ tax_rate: 0, taxable_value: 800, tax_amount: 0, cgst: 0, sgst: 0 }])]
    );
    await db.run(
      `INSERT INTO restaurant_orders (id, order_number, property_id, order_type, status, subtotal, tax_amount,
        total_amount, settlement_method, settled_at, bill_number, payment_status, guest_name)
       VALUES (?, ?, ?, 'dine_in', 'settled', 600, 0, 600, 'cash', ?, ?, 'paid', 'No GST Diner')`,
      [`rn-${stamp}`, `REST-NOGST-${stamp}`, prop.id, `${today} 12:00:00`, noGstRestBill]
    );
    await db.run(
      `INSERT INTO order_items (id, order_id, menu_item_id, item_name, quantity, unit_price, tax_rate, tax_amount,
        total_amount, status)
       VALUES (?, ?, ?, 'Meal', 1, 600, 0, 0, 600, 'served')`,
      [`rni-${stamp}`, `rn-${stamp}`, menuRow.id]
    );
    await db.run(
      `INSERT INTO restaurant_orders (id, order_number, property_id, order_type, status, subtotal, tax_amount,
        total_amount, settlement_method, settled_at, bill_number, payment_status, guest_name)
       VALUES (?, ?, ?, 'dine_in', 'settled', 1000, 50, 1050, 'cash', ?, ?, 'paid', 'GST Diner')`,
      [`rg-${stamp}`, `REST-GST-${stamp}`, prop.id, `${today} 12:30:00`, gstRestBill]
    );
    await db.run(
      `INSERT INTO order_items (id, order_id, menu_item_id, item_name, quantity, unit_price, tax_rate, tax_amount,
        total_amount, status)
       VALUES (?, ?, ?, 'Meal', 1, 1000, 5, 50, 1050, 'served')`,
      [`rgi-${stamp}`, `rg-${stamp}`, menuRow.id]
    );
    await db.run(
      `INSERT INTO hotel_expenses (id, property_id, expense_date, category, vendor, description, amount, tax_amount,
        payment_mode, reference, status)
       VALUES (?, ?, ?, 'Supplies', 'NoGstVendor', 'No GST purchase', 700, 0, 'cash', ?, 'posted')`,
      [`exp-nogst-${stamp}`, prop.id, today, noGstExpenseRef]
    );
    await db.run(
      `INSERT INTO hotel_expenses (id, property_id, expense_date, category, vendor, description, amount, tax_amount,
        payment_mode, reference, status)
       VALUES (?, ?, ?, 'Supplies', 'GstVendor', 'GST purchase', 1000, 180, 'cash', ?, 'posted')`,
      [`exp-gst-${stamp}`, prop.id, today, gstExpenseRef]
    );

    const gstSummaryAfter = await request('GET', `/api/v1/gst/summary?from=${today}&to=${today}`);
    assert.strictEqual(gstSummaryAfter.status, 200, JSON.stringify(gstSummaryAfter.body));
    assert.strictEqual(Number(gstSummaryAfter.body.output.taxable_value || 0), 2000, 'GST summary taxable value includes only GST lines');
    assert.strictEqual(Number(gstSummaryAfter.body.output.total_tax || 0), 170, 'GST summary output tax includes GST room and GST restaurant only');
    assert.strictEqual(Number(gstSummaryAfter.body.output.cgst || 0), 85);
    assert.strictEqual(Number(gstSummaryAfter.body.output.sgst || 0), 85);
    assert.strictEqual(Number(gstSummaryAfter.body.invoice_count || 0), 2);
    assert.strictEqual(Number(gstSummaryAfter.body.without_gst_invoice_count || 0), 1);
    assert.strictEqual(Number(gstSummaryAfter.body.zero_gst_invoice_count || 0), 2, 'Zero GST invoice and 0% restaurant bill are excluded');
    assert.ok(Math.abs(Number(gstSummaryAfter.body.zero_gst_turnover || 0) - 1400) < 0.02);
    assert.strictEqual(Number(gstSummaryAfter.body.input.total_tax || 0), 180, 'Input tax includes only GST purchases');
    assert.strictEqual(Number(gstSummaryAfter.body.input.taxable_value || 0), 1000, 'Input taxable value excludes 0% purchases');

    const gstr1 = await request('GET', `/api/v1/gst/gstr1-export?from=${today}&to=${today}`);
    assert.strictEqual(gstr1.status, 200);
    const gstr1Text = String(gstr1.raw || gstr1.body || '');
    assert.ok(gstr1Text.includes('Section,GSTIN/UIN,Receiver Name,Invoice Number,Invoice Date,Invoice Value,Place of Supply,Reverse Charge,Invoice Type,Rate,Taxable Value,Cess,CGST,SGST,IGST'), 'GSTR-1 uses clean GST return columns');
    assert.ok(!gstr1Text.includes(inv.invoice_number), 'GSTR-1 excludes the Without GST bill');
    assert.ok(!gstr1Text.includes(zeroInvNumber), 'GSTR-1 excludes a 0% GST bill');
    assert.ok(!gstr1Text.includes(noGstRestBill), 'GSTR-1 excludes restaurant sale with GST disabled');
    assert.ok(gstr1Text.includes(mixedInvNumber), 'GSTR-1 includes the GST part of a mixed bill');
    const mixedRow = gstr1Text.split(/\r?\n/).find(line => line.includes(mixedInvNumber));
    assert.ok(mixedRow && mixedRow.includes(',1120.00,') && mixedRow.includes(',1000.00,0.00,60.00,60.00,0.00'), `Mixed bill row keeps only GST line: ${mixedRow}`);
    assert.ok(!mixedRow.includes('1500.00') && !mixedRow.includes('500.00'), '0% restaurant line is not added to GSTR-1');
    assert.ok(gstr1Text.includes(gstRestBill), 'GSTR-1 includes direct restaurant bill when restaurant GST is enabled');
    const restRow = gstr1Text.split(/\r?\n/).find(line => line.includes(gstRestBill));
    assert.ok(restRow && restRow.includes(',1050.00,') && restRow.includes(',1000.00,0.00,25.00,25.00,0.00'), `Restaurant GST row: ${restRow}`);

    const gstr3b = await request('GET', `/api/v1/gst/gstr3b-export?from=${today}&to=${today}`);
    assert.strictEqual(gstr3b.status, 200);
    const gstr3bText = String(gstr3b.raw || gstr3b.body || '');
    assert.ok(!gstr3bText.includes('Non-GST turnover'), 'GSTR-3B has no non-GST turnover row');
    assert.ok(gstr3bText.includes('"3.1(a) Outward taxable supplies (other than zero rated, nil rated and exempted)",2000.00,85.00,85.00,0.00,0.00,170.00'), `GSTR-3B 3.1(a) includes only GST supplies: ${gstr3bText}`);
    assert.ok(gstr3bText.includes('3.1(e) Non-GST outward supplies,0.00,0.00,0.00,0.00,0.00,0.00'), 'GSTR-3B does not add no-GST sales');
    assert.ok(gstr3bText.includes('4A(5) Eligible input tax credit - All other ITC,1000.00,90.00,90.00,0.00,0.00,180.00'), 'GSTR-3B includes only GST purchase input tax');
    assert.ok(gstr3bText.includes('5 Net tax payable,,-5.00,-5.00,0.00,0.00,-10.00'), 'GSTR-3B net tax payable is output tax minus eligible input tax');
    assert.ok(!gstr3bText.includes(inv.invoice_number) && !gstr3bText.includes(noGstRestBill), 'GSTR-3B does not list no-GST bills');

    const gstr2b = await request('GET', `/api/v1/gst/gstr2b-export?from=${today}&to=${today}`);
    assert.strictEqual(gstr2b.status, 200);
    const gstr2bText = String(gstr2b.raw || gstr2b.body || '');
    assert.ok(gstr2bText.includes('Supplier Invoice / Reference'), 'GSTR-2B has clean GST input columns');
    assert.ok(gstr2bText.includes('GstVendor') && gstr2bText.includes(gstExpenseRef), 'GSTR-2B includes purchase with GST');
    assert.ok(gstr2bText.includes('1000.00,0.00,90.00,90.00,0.00,180.00,Yes'), 'GSTR-2B shows correct input tax split');
    assert.ok(!gstr2bText.includes('NoGstVendor') && !gstr2bText.includes(noGstExpenseRef), 'GSTR-2B excludes 0% GST purchase');
    pass('Without GST bill posts to accounting with no GST, stays out of GSTR-1, GSTR-2B and GSTR-3B');
    pass('0% GST restaurant sales and 0% purchase stay out of GSTR-1, GSTR-2B and GSTR-3B; GST sales and purchases are included');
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

    const groupPreviewNo = await request('GET', `/api/v1/groups/${groupId}/settlement-preview?gst_mode=without_gst`);
    assert.strictEqual(groupPreviewNo.status, 200, JSON.stringify(groupPreviewNo.body));
    const stNo = groupPreviewNo.body.settlement || groupPreviewNo.body;
    assert.strictEqual(stNo.billing_mode || (stNo.totals && stNo.totals.billing_mode), 'without_gst');
    assert.ok((stNo.rooms || []).every(r => Number(r.tax || 0) === 0), 'Group Without GST preview rooms have zero tax');
    const noCharges = money((groupPreviewNo.body.totals || stNo.totals).total_charges);
    assert.ok(noCharges < withCharges, `Without GST group charges ${noCharges} are lower than With GST ${withCharges}`);
    assert.strictEqual(noCharges, 5000, 'Group Without GST total equals room rent net');

    const roomPreviewNo = await request('GET', `/api/v1/groups/${groupId}/rooms/${detail.body.rooms[0].id}/checkout-preview?gst_mode=without_gst`);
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
