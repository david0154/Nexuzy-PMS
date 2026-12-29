// Accounting engine tests: balanced posting, rejection of unbalanced vouchers,
// idempotency, reversal, invoice revenue/tax split, expense posting, and
// agreement between the ledger and the trial balance.

const path = require('path');
process.env.NODE_ENV = 'test';
process.env.DB_PATH = process.env.DB_PATH || path.join(__dirname, '..', 'data', 'test-accounting.db');

const assert = require('assert');
const http = require('http');

const app = require('../server/app');
const db = require('../server/config/database');
const runSeed = require('../server/db/seed');
const accounting = require('../server/services/accounting');
const { ensureAccountingSchema } = require('../server/config/accounting-schema');

let server;
let baseUrl;
let token = '';
const PROPERTY = 'prop-nexuzy-01';

function request(method, urlPath, body = null, bearer = token) {
  return new Promise((resolve, reject) => {
    const url = new URL(urlPath, baseUrl);
    const headers = { 'Content-Type': 'application/json' };
    if (bearer) headers.Authorization = `Bearer ${bearer}`;
    const req = http.request(url, { method, headers }, (res) => {
      let data = '';
      res.on('data', chunk => { data += chunk; });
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

async function journalFor(sourceType, sourceId) {
  return db.get(
    `SELECT * FROM journal_entries WHERE property_id = ? AND source_type = ? AND source_id = ?
     ORDER BY created_at ASC LIMIT 1`,
    [PROPERTY, sourceType, sourceId]
  );
}

async function linesOf(entryId) {
  return db.all(
    `SELECT jl.*, a.account_code, a.account_name
     FROM journal_lines jl JOIN chart_of_accounts a ON a.id = jl.account_id
     WHERE jl.journal_entry_id = ? ORDER BY jl.created_at ASC`,
    [entryId]
  );
}

function assertBalanced(lines, label) {
  const debit = accounting.money(lines.reduce((sum, line) => sum + Number(line.debit), 0));
  const credit = accounting.money(lines.reduce((sum, line) => sum + Number(line.credit), 0));
  assert.strictEqual(debit, credit, `${label}: debit ${debit} must equal credit ${credit}`);
  return debit;
}

async function main() {
  await runSeed({ force: true });
  await ensureAccountingSchema(db);
  await accounting.ensureChart(db, PROPERTY);

  server = app.listen(0);
  await new Promise(resolve => server.once('listening', resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;

  const login = await request('POST', '/api/v1/auth/login', { username: 'admin', password: 'admin123' }, '');
  assert.strictEqual(login.status, 200, JSON.stringify(login.body));
  token = login.body.token;

  // 1. Default chart of accounts
  const accountsRes = await request('GET', '/api/v1/accounting/accounts');
  assert.strictEqual(accountsRes.status, 200, JSON.stringify(accountsRes.body));
  const codes = new Set(accountsRes.body.accounts.map(a => a.account_code));
  for (const code of ['1000', '1010', '1020', '1100', '2100', '4000', '4010', '5000']) {
    assert.ok(codes.has(code), `Default chart must contain account ${code}`);
  }
  console.log('✔ Default hotel chart of accounts is created');

  // 2. Unbalanced voucher is refused
  const accounts = accountsRes.body.accounts;
  const cash = accounts.find(a => a.account_code === '1000');
  const otherIncome = accounts.find(a => a.account_code === '4090');
  const revenue = accounts.find(a => a.account_code === '4000');

  const unbalanced = await request('POST', '/api/v1/accounting/journals', {
    voucher_type: 'journal',
    date: '2026-12-10',
    narration: 'Unbalanced test',
    lines: [
      { account_id: cash.id, debit: 100 },
      { account_id: revenue.id, credit: 90 }
    ]
  });
  assert.strictEqual(unbalanced.status, 400, JSON.stringify(unbalanced.body));
  console.log('✔ An unbalanced journal is rejected');

  // 3. Balanced journal posts and reaches the ledger and trial balance
  const balanced = await request('POST', '/api/v1/accounting/journals', {
    voucher_type: 'journal',
    date: '2026-12-10',
    reference: 'MANUAL-1',
    narration: 'Manual test entry',
    lines: [
      { account_id: cash.id, debit: 500 },
      { account_id: otherIncome.id, credit: 500 }
    ]
  });
  assert.strictEqual(balanced.status, 201, JSON.stringify(balanced.body));
  const voucherNo = balanced.body.entry.voucher_number;
  assert.ok(voucherNo, 'A voucher number must be generated');

  const ledger = await request('GET', `/api/v1/accounting/ledger?account_id=${cash.id}&from=2026-12-01&to=2026-12-31`);
  assert.strictEqual(ledger.status, 200, JSON.stringify(ledger.body));
  assert.ok(ledger.body.lines.some(line => line.voucher_number === voucherNo), 'The ledger must show the voucher');

  const trial = await request('GET', '/api/v1/accounting/trial-balance?from=2026-12-01&to=2026-12-31');
  assert.strictEqual(trial.status, 200, JSON.stringify(trial.body));
  assert.strictEqual(trial.body.balanced, true, `Trial balance must balance: ${JSON.stringify(trial.body.totals)}`);
  console.log('✔ Balanced voucher posts, appears in the ledger and the trial balance agrees');

  // 4. Idempotency: the same source transaction posts once
  const first = await db.transaction((conn) => accounting.postJournal(conn, {
    propertyId: PROPERTY,
    voucherType: 'journal',
    date: '2026-12-10',
    sourceModule: 'test',
    sourceType: 'test_source',
    sourceId: 'src-1',
    lines: [{ code: '1000', debit: 250 }, { code: '4090', credit: 250 }]
  }));
  const second = await db.transaction((conn) => accounting.postJournal(conn, {
    propertyId: PROPERTY,
    voucherType: 'journal',
    date: '2026-12-10',
    sourceModule: 'test',
    sourceType: 'test_source',
    sourceId: 'src-1',
    lines: [{ code: '1000', debit: 250 }, { code: '4090', credit: 250 }]
  }));
  assert.strictEqual(second.duplicate, true, 'A repeated source must not post twice');
  const count = await db.get(
    "SELECT COUNT(*) AS count FROM journal_entries WHERE source_type = 'test_source' AND source_id = 'src-1'"
  );
  assert.strictEqual(Number(count.count), 1);
  console.log('✔ A repeated source transaction posts only once');

  // 5. Reversal keeps the original and mirrors the amount
  const reversed = await request('POST', `/api/v1/accounting/journals/${first.entry.id}/reverse`, { date: '2026-12-10' });
  assert.strictEqual(reversed.status, 200, JSON.stringify(reversed.body));
  const original = await db.get('SELECT * FROM journal_entries WHERE id = ?', [first.entry.id]);
  assert.strictEqual(original.status, 'reversed');
  const reversalLines = await linesOf(reversed.body.reversal.id);
  assertBalanced(reversalLines, 'Reversal');
  assert.ok(reversalLines.some(line => line.account_code === '1000' && Number(line.credit) === 250));
  const trialAfterReversal = await request('GET', '/api/v1/accounting/trial-balance?from=2026-12-01&to=2026-12-31');
  assert.strictEqual(trialAfterReversal.body.balanced, true);
  console.log('✔ Reversal mirrors the original journal and the trial balance still agrees');

  // 6. Guest invoice: receivable, revenue and output GST
  const invoiceEntry = await db.transaction((conn) => accounting.postGuestInvoice(conn, {
    propertyId: PROPERTY,
    invoice: {
      id: 'test-invoice-1',
      invoice_number: 'TEST-INV-1',
      invoice_date: '2026-12-10',
      grand_total: 11200,
      cgst: 600,
      sgst: 600,
      igst: 0,
      total_tax: 1200
    },
    entries: [{ department: 'room_rent', quantity: 2, unit_price: 5000, tax_amount: 1200 }]
  }));
  const invoiceLines = await linesOf(invoiceEntry.entry.id);
  assertBalanced(invoiceLines, 'Guest invoice');
  const byCode = new Map(invoiceLines.map(line => [line.account_code, line]));
  assert.strictEqual(Number(byCode.get('1100').debit), 11200, 'Guest receivable must be the invoice total');
  assert.strictEqual(Number(byCode.get('4000').credit), 10000, 'Room revenue must be the taxable value');
  assert.strictEqual(Number(byCode.get('2200').credit), 600, 'CGST must be posted separately');
  assert.strictEqual(Number(byCode.get('2201').credit), 600, 'SGST must be posted separately');

  const pnl = await request('GET', '/api/v1/accounting/profit-loss?from=2026-12-01&to=2026-12-31');
  assert.strictEqual(pnl.status, 200);
  const roomRow = pnl.body.income.find(row => row.account_code === '4000');
  assert.strictEqual(roomRow.amount, 10000, 'Room revenue must be the taxable value only');
  assert.ok(!pnl.body.income.some(row => ['2200', '2201', '2202'].includes(row.account_code)), 'GST accounts are not revenue');
  assert.ok(!pnl.body.expenses.some(row => ['2200', '2201', '2202'].includes(row.account_code)), 'GST accounts are not expenses');
  console.log('✔ Guest invoice splits taxable revenue from CGST and SGST');

  // 7. Expense posting through the expenses screen
  const expense = await request('POST', '/api/v1/expenses', {
    expense_date: '2026-12-10',
    category: 'utilities',
    vendor: 'Power Board',
    description: 'Electricity bill',
    amount: 1000,
    tax_amount: 180,
    payment_mode: 'cash'
  });
  assert.strictEqual(expense.status, 201, JSON.stringify(expense.body));
  const expenseEntry = await journalFor('expense', expense.body.expense.id);
  assert.ok(expenseEntry, 'An expense must create a journal');
  const expenseLines = await linesOf(expenseEntry.id);
  assertBalanced(expenseLines, 'Expense');
  const expenseByCode = new Map(expenseLines.map(line => [line.account_code, line]));
  assert.strictEqual(Number(expenseByCode.get('5010').debit), 1000);
  assert.strictEqual(Number(expenseByCode.get('1310').debit), 90);
  assert.strictEqual(Number(expenseByCode.get('1311').debit), 90);
  assert.strictEqual(Number(expenseByCode.get('1000').credit), 1180);

  // Voiding the expense reverses the journal.
  const voided = await request('POST', `/api/v1/expenses/${expense.body.expense.id}/void`, { reason: 'Wrong bill' });
  assert.strictEqual(voided.status, 200, JSON.stringify(voided.body));
  const voidedEntry = await db.get('SELECT * FROM journal_entries WHERE id = ?', [expenseEntry.id]);
  assert.strictEqual(voidedEntry.status, 'reversed', 'A voided expense must reverse its journal');
  console.log('✔ Expense posts expense + input GST and a void reverses it');

  // 8. A reservation advance becomes a receipt voucher against guest advances
  const reservation = await request('POST', '/api/v1/reservations', {
    guest_data: { first_name: 'Ledger', phone: '+91 90000 12345' },
    check_in_date: '2026-12-20',
    check_out_date: '2026-12-22',
    room_type_id: 'rt-std-deluxe',
    rate_per_night: 3000,
    room_count: 1,
    adult_count: 2
  });
  assert.strictEqual(reservation.status, 200, JSON.stringify(reservation.body));
  const advance = await request('POST', `/api/v1/reservations/${reservation.body.reservationId}/advances`, {
    amount: 1000,
    payment_method: 'upi'
  });
  assert.strictEqual(advance.status, 200, JSON.stringify(advance.body));
  const paymentId = advance.body.receipt ? advance.body.receipt.id : advance.body.paymentId;
  const paymentRow = await db.get(
    'SELECT * FROM payments WHERE reservation_id = ? ORDER BY created_at DESC LIMIT 1',
    [reservation.body.reservationId]
  );
  const paymentEntry = await journalFor('payment', paymentRow.id);
  assert.ok(paymentEntry, 'An advance must create a receipt voucher');
  const paymentLines = await linesOf(paymentEntry.id);
  assertBalanced(paymentLines, 'Advance');
  const paymentByCode = new Map(paymentLines.map(line => [line.account_code, line]));
  assert.strictEqual(Number(paymentByCode.get('1020').debit), 1000, 'UPI advance debits UPI clearing');
  assert.strictEqual(Number(paymentByCode.get('2100').credit), 1000, 'An advance is a guest advance liability');

  // 9. Day book and balance sheet are consistent
  const dayBook = await request('GET', '/api/v1/accounting/day-book?from=2026-12-10&to=2026-12-10');
  assert.strictEqual(dayBook.status, 200);
  assert.ok(dayBook.body.entries.length >= 2);
  for (const entry of dayBook.body.entries) {
    assertBalanced(entry.lines, `Day book ${entry.voucher_number}`);
  }

  const sheet = await request('GET', '/api/v1/accounting/balance-sheet?as_of=2026-12-31');
  assert.strictEqual(sheet.status, 200, JSON.stringify(sheet.body));
  assert.strictEqual(sheet.body.balanced, true, `Balance sheet must balance: ${JSON.stringify(sheet.body)}`);
  console.log('✔ Day book entries balance and the balance sheet balances');

  // 10. Supplier purchase: stock + input GST against supplier payable
  const supplierRes = await request('POST', '/api/v1/purchasing/suppliers', {
    name: 'GST Test Supplier',
    gstin: '29ABCDE1234F1Z5',
    payment_terms: '15 days'
  });
  assert.strictEqual(supplierRes.status, 201, JSON.stringify(supplierRes.body));
  const supplierId = supplierRes.body.id;
  const stock = await db.get('SELECT * FROM stock_items WHERE property_id = ? LIMIT 1', [PROPERTY]);
  assert.ok(stock, 'Seed data needs one stock item');

  const poRes = await request('POST', '/api/v1/purchasing/purchase-orders', {
    supplier_id: supplierId,
    order_date: '2026-12-10',
    items: [{ stock_item_id: stock.id, quantity: 10, unit_cost: 100, tax_rate: 18 }]
  });
  assert.strictEqual(poRes.status, 201, JSON.stringify(poRes.body));
  const poId = poRes.body.id;
  assert.ok(poId, 'Purchase order id must be returned');
  await request('POST', `/api/v1/purchasing/purchase-orders/${poId}/approve`, {});
  const poDetail = await request('GET', `/api/v1/purchasing/purchase-orders/${poId}`);
  const poItem = poDetail.body.purchase_order.items[0];
  const receive = await request('POST', `/api/v1/purchasing/purchase-orders/${poId}/receive`, {
    items: [{ id: poItem.id, received_quantity: 10 }]
  });
  assert.strictEqual(receive.status, 200, JSON.stringify(receive.body));

  const receiptEntries = await db.all(
    "SELECT * FROM journal_entries WHERE property_id = ? AND source_type = 'purchase_receipt'",
    [PROPERTY]
  );
  assert.strictEqual(receiptEntries.length, 1, 'Goods received must create one journal');
  const receiptLines = await linesOf(receiptEntries[0].id);
  assertBalanced(receiptLines, 'Purchase receipt');
  const receiptCodes = new Map(receiptLines.map(line => [line.account_code, line]));
  assert.strictEqual(Number(receiptCodes.get('1200').debit), 1000, 'Stock is an asset');
  assert.strictEqual(Number(receiptCodes.get('1310').debit), 90, 'Input CGST is claimable');
  assert.strictEqual(Number(receiptCodes.get('1311').debit), 90, 'Input SGST is claimable');
  assert.strictEqual(Number(receiptCodes.get('2000').credit), 1180, 'Supplier is owed the total');

  const supplierPayment = await request('POST', `/api/v1/purchasing/suppliers/${supplierId}/payments`, {
    amount: 500,
    payment_method: 'cash',
    reference: 'CASH-1'
  });
  assert.strictEqual(supplierPayment.status, 200, JSON.stringify(supplierPayment.body));
  const paymentJournal = await journalFor('supplier_payment', supplierPayment.body.id);
  assert.ok(paymentJournal, 'A supplier payment must create a journal');
  const paymentJournalLines = await linesOf(paymentJournal.id);
  assertBalanced(paymentJournalLines, 'Supplier payment');
  const supplierPayCodes = new Map(paymentJournalLines.map(line => [line.account_code, line]));
  assert.strictEqual(Number(supplierPayCodes.get('2000').debit), 500);
  assert.strictEqual(Number(supplierPayCodes.get('1000').credit), 500);

  const statement = await request('GET', `/api/v1/accounting/suppliers/${supplierId}/statement`);
  assert.strictEqual(statement.status, 200, JSON.stringify(statement.body));
  assert.strictEqual(statement.body.total_purchased, 1180);
  assert.strictEqual(statement.body.total_paid, 500);
  assert.strictEqual(statement.body.balance, 680);
  console.log('✔ Supplier goods create stock, input GST and payable; payment clears the payable');

  // 11. GST working papers
  await db.run(
    `INSERT INTO invoices
     (id, invoice_number, property_id, invoice_date, subtotal, cgst_amount, sgst_amount, igst_amount,
      total_tax, grand_total, paid_amount, balance_due, invoice_type, status, place_of_supply, tax_breakdown)
     VALUES ('gst-test-invoice', 'TEST-GST-1', ?, '2026-12-10', 10000, 600, 600, 0, 1200, 11200, 0, 11200,
             'tax_invoice', 'issued', 'Karnataka', ?)`,
    [PROPERTY, JSON.stringify([{ tax_rate: 12, taxable_value: 10000, tax_amount: 1200, cgst: 600, sgst: 600 }])]
  );
  const gstSummary = await request('GET', '/api/v1/gst/summary?from=2026-12-01&to=2026-12-31');
  assert.strictEqual(gstSummary.status, 200, JSON.stringify(gstSummary.body));
  assert.strictEqual(gstSummary.body.output.total_tax, 1200, 'Output tax must match the invoice');
  assert.strictEqual(gstSummary.body.output.taxable_value, 10000, 'Taxable value excludes GST');
  assert.ok(gstSummary.body.note.includes('does not file'), 'The report must say it is a working paper');

  const hsn = await request('GET', '/api/v1/gst/hsn-summary?from=2026-12-01&to=2026-12-31');
  const rateRow = hsn.body.rows.find(row => row.tax_rate === 12);
  assert.ok(rateRow, 'The 12% rate must appear in the rate summary');
  assert.strictEqual(rateRow.taxable_value, 10000);

  const gstr1 = await request('GET', '/api/v1/gst/gstr1-export?from=2026-12-01&to=2026-12-31');
  assert.strictEqual(gstr1.status, 200);
  assert.ok(String(gstr1.body).includes('TEST-GST-1'), 'The export must list the invoice');
  assert.ok(String(gstr1.body).includes('Taxable Value'), 'The export must have a header row');

  const gstr2b = await request('GET', '/api/v1/gst/gstr2b-export?from=2026-12-01&to=2026-12-31');
  assert.strictEqual(gstr2b.status, 200);
  assert.ok(String(gstr2b.body).includes('Supplier Invoice / Reference'), 'GSTR-2B must have a clean header row');
  assert.ok(String(gstr2b.body).includes('Total Tax'), 'GSTR-2B must show input tax totals');

  const gstr3b = await request('GET', '/api/v1/gst/gstr3b-export?from=2026-12-01&to=2026-12-31');
  assert.strictEqual(gstr3b.status, 200);
  assert.ok(String(gstr3b.body).includes('3.1(a) Outward taxable supplies'));
  console.log('✔ GST summary, rate summary and working-paper exports work');

  // 12. Only an administrator can change the hotel theme
  const themeChange = await request('PATCH', '/api/v1/properties/current', { ui_theme: 'flat' });
  assert.strictEqual(themeChange.status, 200, JSON.stringify(themeChange.body));
  assert.strictEqual(themeChange.body.property.ui_theme, 'flat');

  const cashierLogin = await request('POST', '/api/v1/auth/login', { username: 'cashier', password: 'admin123' }, '');
  assert.strictEqual(cashierLogin.status, 200, JSON.stringify(cashierLogin.body));
  const cashierTheme = await request('PATCH', '/api/v1/properties/current', { ui_theme: 'glass' }, cashierLogin.body.token);
  assert.strictEqual(cashierTheme.status, 403, 'A cashier must not change the theme');
  const savedTheme = await db.get('SELECT ui_theme FROM properties WHERE id = ?', [PROPERTY]);
  assert.strictEqual(savedTheme.ui_theme, 'flat', 'The rejected change must not save');
  console.log('✔ The hotel theme is saved once by the administrator and refused for a cashier');

  console.log('\n========================================================');
  console.log('  ALL ACCOUNTING TESTS PASSED                           ');
  console.log('========================================================');
}

main()
  .then(async () => {
    await new Promise(resolve => server.close(resolve));
    await db.close();
    process.exit(0);
  })
  .catch(async (err) => {
    console.error('\n✘ ACCOUNTING TEST FAILURE:', err.message);
    console.error(err.stack);
    try { await new Promise(resolve => server.close(resolve)); } catch (closeErr) { /* ignore */ }
    try { await db.close(); } catch (closeErr) { /* ignore */ }
    process.exit(1);
  });
