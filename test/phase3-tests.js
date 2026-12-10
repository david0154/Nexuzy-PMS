// Phase 3 tests: bank statement import and matching, reconciliation, hotel
// analytics, and the weather endpoint (against a local stub, so the test needs
// no internet).

const path = require('path');
process.env.NODE_ENV = 'test';
process.env.DB_PATH = process.env.DB_PATH || path.join(__dirname, '..', 'data', 'test-phase3.db');

const assert = require('assert');
const http = require('http');

const app = require('../server/app');
const db = require('../server/config/database');
const runSeed = require('../server/db/seed');
const accounting = require('../server/services/accounting');
const bank = require('../server/services/bank-reconciliation');
const { ensureAccountingSchema } = require('../server/config/accounting-schema');

let server;
let stub;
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

async function login(username, password) {
  const result = await request('POST', '/api/v1/auth/login', { username, password }, '');
  assert.strictEqual(result.status, 200, JSON.stringify(result.body));
  return result.body.token;
}

async function main() {
  await runSeed({ force: true });
  await ensureAccountingSchema(db);
  await accounting.ensureChart(db, PROPERTY);

  // Local stub for Open-Meteo so the weather test is offline and repeatable.
  stub = http.createServer((req, res) => {
    res.setHeader('Content-Type', 'application/json');
    if (req.url.startsWith('/v1/search')) {
      return res.end(JSON.stringify({ results: [{ name: 'Bengaluru', latitude: 12.9716, longitude: 77.5946 }] }));
    }
    return res.end(JSON.stringify({
      current: { temperature_2m: 27.4, apparent_temperature: 28, relative_humidity_2m: 60, weather_code: 2, wind_speed_10m: 8 },
      daily: { time: ['2026-12-10', '2026-12-11'], weather_code: [2, 61], temperature_2m_max: [29, 27], temperature_2m_min: [19, 18] }
    }));
  });
  await new Promise(resolve => stub.listen(0, '127.0.0.1', resolve));
  process.env.WEATHER_API_BASE = `http://127.0.0.1:${stub.address().port}`;
  process.env.WEATHER_GEOCODE_BASE = `http://127.0.0.1:${stub.address().port}`;

  server = app.listen(0);
  await new Promise(resolve => server.once('listening', resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
  token = await login('admin', 'admin123');

  // 1. CSV parsing handles Indian dates and a quoted description with a comma.
  const parsed = bank.parseStatementCsv([
    'Date,Narration,Ref No,Debit,Credit,Balance',
    '09/12/2026,"UPI SETTLEMENT, HOTEL",UTR123456,,5000.00,15000.00',
    '08/12/2026,ELECTRICITY BILL,BILL9988,1200.00,,10000.00',
    '07/12/2026,Opening,,,0.00,10000.00'
  ].join('\n'));
  assert.strictEqual(parsed.length, 2, 'A zero amount row is not imported');
  assert.strictEqual(parsed[0].transaction_date, '2026-12-09');
  assert.strictEqual(parsed[0].credit, 5000);
  assert.strictEqual(parsed[1].debit, 1200);
  assert.ok(parsed[0].description.includes('UPI SETTLEMENT'));
  console.log('✔ Statement CSV is read with Indian dates and quoted text');

  // 2. Bank account can be created
  const accountRes = await request('POST', '/api/v1/accounting/bank/accounts', {
    bank_name: 'HDFC Bank',
    account_name: 'Grand Nexuzy Current',
    account_last4: '4321',
    ifsc: 'HDFC0001234'
  });
  assert.strictEqual(accountRes.status, 201, JSON.stringify(accountRes.body));
  const bankAccountId = accountRes.body.id;
  console.log('✔ Bank account is saved');

  // 3. Import the statement, then the same file again
  const csv = [
    'Date,Narration,Ref No,Debit,Credit,Balance',
    '09/12/2026,"UPI SETTLEMENT, HOTEL",UTR123456,,5000.00,15000.00',
    '08/12/2026,ELECTRICITY BILL,BILL9988,1200.00,,10000.00'
  ].join('\n');
  const imported = await request('POST', '/api/v1/accounting/bank/imports', {
    bank_account_id: bankAccountId,
    filename: 'hdfc.csv',
    csv
  });
  assert.strictEqual(imported.status, 201, JSON.stringify(imported.body));
  assert.strictEqual(imported.body.rows_imported, 2);

  const again = await request('POST', '/api/v1/accounting/bank/imports', {
    bank_account_id: bankAccountId,
    filename: 'hdfc.csv',
    csv
  });
  assert.strictEqual(again.status, 201, JSON.stringify(again.body));
  assert.strictEqual(again.body.rows_imported, 0, 'A second import must not duplicate rows');
  assert.strictEqual(again.body.rows_skipped, 2);
  console.log('✔ Statement import is idempotent');

  // 4. Post the matching journals
  const accounts = (await request('GET', '/api/v1/accounting/accounts')).body.accounts;
  const bankAccount = accounts.find(a => a.account_code === '1010');
  const revenue = accounts.find(a => a.account_code === '4000');
  const electricity = accounts.find(a => a.account_code === '5010');

  const deposit = await request('POST', '/api/v1/accounting/journals', {
    voucher_type: 'receipt_voucher',
    date: '2026-12-09',
    reference: 'UTR123456',
    narration: 'UPI settlement received',
    lines: [
      { account_id: bankAccount.id, debit: 5000 },
      { account_id: revenue.id, credit: 5000 }
    ]
  });
  assert.strictEqual(deposit.status, 201, JSON.stringify(deposit.body));

  const payment = await request('POST', '/api/v1/accounting/journals', {
    voucher_type: 'payment_voucher',
    date: '2026-12-08',
    reference: 'BILL9988',
    narration: 'Electricity bill paid',
    lines: [
      { account_id: electricity.id, debit: 1200 },
      { account_id: bankAccount.id, credit: 1200 }
    ]
  });
  assert.strictEqual(payment.status, 201, JSON.stringify(payment.body));
  console.log('✔ Matching vouchers are posted');

  const matched = await request('POST', `/api/v1/accounting/bank/accounts/${bankAccountId}/match?from=2026-12-01&to=2026-12-10`);
  assert.strictEqual(matched.status, 200, JSON.stringify(matched.body));
  assert.strictEqual(matched.body.matched, 2, JSON.stringify(matched.body));
  console.log('✔ Bank lines match the posted vouchers by amount and reference');

  // 5. A statement row without a voucher stays open, and matching a wrong
  //    amount must not happen.
  const extra = await request('POST', '/api/v1/accounting/bank/imports', {
    bank_account_id: bankAccountId,
    filename: 'extra.csv',
    csv: ['Date,Narration,Ref No,Debit,Credit', '10/12/2026,UNKNOWN CHARGE,X999,250.00,'].join('\n')
  });
  assert.strictEqual(extra.status, 201, JSON.stringify(extra.body));
  const rematch = await request('POST', `/api/v1/accounting/bank/accounts/${bankAccountId}/match?from=2026-12-01&to=2026-12-10`);
  assert.strictEqual(rematch.body.matched, 0);
  assert.strictEqual(rematch.body.unmatched, 1);
  console.log('✔ A bank line with no matching voucher stays open');

  // 6. Manual match and unmatch
  const list = await request('GET', `/api/v1/accounting/bank/accounts/${bankAccountId}/transactions?from=2026-12-01&to=2026-12-10`);
  const openLine = list.body.transactions.find(row => row.reconciliation_status === 'unmatched');
  const manual = await request('POST', `/api/v1/accounting/bank/transactions/${openLine.id}/match`, {
    journal_id: payment.body.entry.id
  });
  assert.strictEqual(manual.status, 200, JSON.stringify(manual.body));
  const unmatch = await request('POST', `/api/v1/accounting/bank/transactions/${openLine.id}/unmatch`);
  assert.strictEqual(unmatch.status, 200, JSON.stringify(unmatch.body));
  console.log('✔ Manual match and unmatch work');

  // 7. Confirm reconciliation
  const confirmed = await request('POST', '/api/v1/accounting/bank/reconciliations', {
    bank_account_id: bankAccountId,
    date: '2026-12-10',
    closing_balance: 15000
  });
  assert.strictEqual(confirmed.status, 201, JSON.stringify(confirmed.body));
  assert.strictEqual(confirmed.body.matched_count, 2);
  assert.strictEqual(confirmed.body.unmatched_count, 1);
  const reconciliations = await request('GET', '/api/v1/accounting/bank/reconciliations');
  assert.strictEqual(reconciliations.body.reconciliations.length, 1);
  console.log('✔ Reconciliation is confirmed with matched and open counts');

  // 8. Analytics summary and daily trend
  const analytics = await request('GET', '/api/v1/reports/analytics?from=2026-12-01&to=2026-12-10');
  assert.strictEqual(analytics.status, 200, JSON.stringify(analytics.body));
  assert.strictEqual(analytics.body.daily.length, 10);
  assert.ok(typeof analytics.body.summary.occupancy_percentage === 'number');
  assert.ok(typeof analytics.body.summary.adr === 'number');
  assert.ok(typeof analytics.body.summary.revpar === 'number');
  assert.ok(Array.isArray(analytics.body.booking_sources));
  console.log('✔ Analytics returns occupancy, ADR, RevPAR and a daily trend');

  // 9. Weather from the stub, then an administrator sets the hotel marker
  const weather = await request('GET', '/api/v1/weather');
  assert.strictEqual(weather.status, 200, JSON.stringify(weather.body));
  assert.strictEqual(weather.body.success, true);
  assert.strictEqual(weather.body.place, 'Bengaluru');
  assert.strictEqual(weather.body.current.description, 'Partly cloudy');
  const locate = await request('PATCH', '/api/v1/weather/location', { latitude: 12.9716, longitude: 77.5946, place: 'Bengaluru' });
  assert.strictEqual(locate.status, 200, JSON.stringify(locate.body));
  console.log('✔ Weather is read for the hotel city and the location is saved');

  // 10. A non-administrator cannot move the weather marker
  const reception = await login('reception', 'admin123');
  const forbidden = await request('PATCH', '/api/v1/weather/location', { latitude: 1, longitude: 1 }, reception);
  assert.strictEqual(forbidden.status, 403, JSON.stringify(forbidden.body));
  const staffAnalytics = await request('GET', '/api/v1/reports/analytics', null, reception);
  assert.strictEqual(staffAnalytics.status, 200, JSON.stringify(staffAnalytics.body));
  console.log('✔ Only an administrator changes the weather location');

  console.log('\nAll Phase 3 tests passed.');
}

main()
  .catch((err) => {
    console.error('Phase 3 test failed:', err);
    process.exitCode = 1;
  })
  .finally(async () => {
    if (server) await new Promise(resolve => server.close(resolve));
    if (stub) await new Promise(resolve => stub.close(resolve));
    await db.close().catch(() => {});
  });
