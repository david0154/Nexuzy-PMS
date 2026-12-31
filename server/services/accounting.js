// Double-entry accounting engine.
//
// Every posted journal has balanced debit and credit lines, belongs to one
// property, and points back to the hotel transaction that caused it. A source
// transaction can be posted only once (idempotency), and a posted journal is
// corrected by a reversal, never by an edit.

const { v4: uuidv4 } = require('uuid');
const { nextDocumentNumber } = require('./documents');
const {
  seedDefaultAccounts,
  EXPENSE_ACCOUNT_BY_CATEGORY,
  CASH_ACCOUNT_CODES
} = require('../config/accounting-schema');

const VOUCHER_TYPES = {
  journal: { label: 'Journal Voucher', prefix: 'JV' },
  payment_voucher: { label: 'Payment Voucher', prefix: 'PV' },
  receipt_voucher: { label: 'Receipt Voucher', prefix: 'RV' },
  contra: { label: 'Contra Voucher', prefix: 'CV' },
  credit_note: { label: 'Credit Note', prefix: 'CN' },
  debit_note: { label: 'Debit Note', prefix: 'DN' },
  reversal: { label: 'Reversal Voucher', prefix: 'REV' }
};

// Fixed account codes used by the automatic postings.
const CODE = {
  CASH: '1000',
  BANK: '1010',
  UPI: '1020',
  CARD: '1025',
  RECEIVABLE: '1100',
  INVENTORY: '1200',
  INPUT_CGST: '1310',
  INPUT_SGST: '1311',
  INPUT_IGST: '1312',
  PAYABLE: '2000',
  GUEST_ADVANCE: '2100',
  OUTPUT_CGST: '2200',
  OUTPUT_SGST: '2201',
  OUTPUT_IGST: '2202',
  CAPITAL: '3000',
  ROOM_REVENUE: '4000',
  RESTAURANT_REVENUE: '4010',
  BAR_REVENUE: '4020',
  LAUNDRY_REVENUE: '4030',
  ROOM_SERVICE_REVENUE: '4040',
  OTHER_REVENUE: '4050'
};

const DEPARTMENT_REVENUE = {
  room_rent: CODE.ROOM_REVENUE,
  room: CODE.ROOM_REVENUE,
  // Including GST moves embedded GST out of the payable room rent. Post it
  // against room revenue so the day book shows the net room tariff, not a
  // separate department or an inflated gross room sale.
  gst_inclusive_adjustment: CODE.ROOM_REVENUE,
  restaurant: CODE.RESTAURANT_REVENUE,
  bar: CODE.BAR_REVENUE,
  laundry: CODE.LAUNDRY_REVENUE,
  room_service: CODE.ROOM_SERVICE_REVENUE,
  extra_bed: CODE.ROOM_REVENUE,
  other: CODE.OTHER_REVENUE
};

const PAYMENT_METHOD_ACCOUNT = {
  cash: CODE.CASH,
  upi: CODE.UPI,
  card: CODE.CARD,
  bank_transfer: CODE.BANK,
  bank: CODE.BANK,
  netbanking: CODE.BANK,
  cheque: CODE.BANK,
  credit: CODE.PAYABLE
};

function round2(value) {
  return Math.round((Number(value) + Number.EPSILON) * 100) / 100;
}

function money(value) {
  return round2(value);
}

// Indian financial year: 1 April to 31 March, for example 2026-27.
function financialYear(date = new Date()) {
  const day = date instanceof Date ? date : new Date(`${String(date).slice(0, 10)}T00:00:00Z`);
  const year = day.getUTCFullYear();
  const month = day.getUTCMonth() + 1;
  const start = month >= 4 ? year : year - 1;
  return `${start}-${String((start + 1) % 100).padStart(2, '0')}`;
}

function today() {
  return new Date().toISOString().slice(0, 10);
}

function validDate(value) {
  return /^\d{4}-\d{2}-\d{2}$/.test(String(value || ''));
}

async function ensureChart(conn, propertyId) {
  return seedDefaultAccounts(conn, propertyId);
}

async function accountMap(conn, propertyId) {
  const rows = await conn.all(
    'SELECT * FROM chart_of_accounts WHERE property_id = ?',
    [propertyId]
  );
  return { rows, byCode: new Map(rows.map(row => [row.account_code, row])), byId: new Map(rows.map(row => [row.id, row])) };
}

function paymentAccountCode(method) {
  return PAYMENT_METHOD_ACCOUNT[String(method || '').toLowerCase()] || CODE.CASH;
}

// Checks whether the given date falls in a closed accounting period.
async function assertPeriodOpen(conn, propertyId, date) {
  const period = await conn.get(
    `SELECT * FROM accounting_periods
     WHERE property_id = ? AND status = 'closed'
       AND date(?) BETWEEN date(start_date) AND date(end_date)`,
    [propertyId, date]
  );
  if (period) {
    throw new Error(`Accounting period ${period.financial_year} is closed. Posting into a closed period is not allowed.`);
  }
}

/**
 * Posts one balanced journal.
 *
 * lines: [{ account_id | code, debit, credit, description }]
 * source_type / source_id: the hotel transaction this journal belongs to.
 */
async function postJournal(conn, {
  propertyId,
  voucherType = 'journal',
  date = today(),
  reference = null,
  narration = null,
  sourceModule = null,
  sourceType = null,
  sourceId = null,
  lines = [],
  userId = null,
  approvedBy = null,
  status = 'posted'
}) {
  if (!propertyId) throw new Error('Property is required for a journal entry');
  if (!VOUCHER_TYPES[voucherType]) throw new Error(`Unknown voucher type: ${voucherType}`);
  if (!validDate(date)) throw new Error('Journal date must be in YYYY-MM-DD format');
  if (!Array.isArray(lines) || lines.length < 2) throw new Error('A journal needs at least one debit and one credit line');
  if (sourceId) {
    if (!sourceType) throw new Error('Source type is required when a source id is given');
    const existing = await conn.get(
      `SELECT * FROM journal_entries
       WHERE property_id = ? AND source_type = ? AND source_id = ?
         AND status NOT IN ('reversed', 'cancelled')
       ORDER BY created_at ASC LIMIT 1`,
      [propertyId, sourceType, sourceId]
    );
    if (existing) return { entry: existing, duplicate: true };
  }

  await ensureChart(conn, propertyId);
  const accounts = await accountMap(conn, propertyId);

  const resolved = lines.map((line) => {
    const account = line.account_id ? accounts.byId.get(line.account_id) : accounts.byCode.get(String(line.code || ''));
    if (!account) throw new Error(`Account ${line.code || line.account_id} does not exist for this hotel`);
    if (!Number(account.is_active)) throw new Error(`Account ${account.account_name} is inactive`);
    const debit = money(line.debit || 0);
    const credit = money(line.credit || 0);
    if (debit < 0 || credit < 0) throw new Error('A journal line cannot be negative. Use the opposite side.');
    if ((debit > 0 && credit > 0) || (debit === 0 && credit === 0)) {
      throw new Error(`Line for ${account.account_name} needs exactly one of debit or credit`);
    }
    return {
      account_id: account.id,
      debit,
      credit,
      description: line.description || narration || null
    };
  });

  const totalDebit = money(resolved.reduce((sum, line) => sum + line.debit, 0));
  const totalCredit = money(resolved.reduce((sum, line) => sum + line.credit, 0));
  if (Math.abs(totalDebit - totalCredit) > 0.004) {
    throw new Error(`Journal is not balanced: debit ${totalDebit} does not equal credit ${totalCredit}`);
  }
  if (totalDebit <= 0) throw new Error('Journal total must be more than zero');

  await assertPeriodOpen(conn, propertyId, date);

  const meta = VOUCHER_TYPES[voucherType];
  const voucherNumber = await nextDocumentNumber(conn, propertyId, `voucher_${voucherType}`, { prefix: meta.prefix });
  const id = uuidv4();
  const fy = financialYear(date);

  await conn.run(
    `INSERT INTO journal_entries
     (id, property_id, voucher_number, voucher_type, transaction_date, financial_year,
      reference, narration, source_module, source_type, source_id, status,
      created_by, approved_by, posted_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)`,
    [
      id, propertyId, voucherNumber, voucherType, date, fy,
      reference, narration, sourceModule, sourceType, sourceId, status,
      userId, approvedBy
    ]
  );

  for (const line of resolved) {
    await conn.run(
      `INSERT INTO journal_lines
       (id, journal_entry_id, property_id, account_id, debit, credit, description)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [uuidv4(), id, propertyId, line.account_id, line.debit, line.credit, line.description]
    );
  }

  const entry = await conn.get('SELECT * FROM journal_entries WHERE id = ?', [id]);
  return { entry: { ...entry, lines: resolved, total: totalDebit }, duplicate: false };
}

// Reverses a posted journal by posting the mirror image and marking the first
// entry reversed. The original stays readable and keeps all its references.
async function reverseJournal(conn, { propertyId, journalId, userId = null, date = today(), narration = null }) {
  const original = await conn.get(
    'SELECT * FROM journal_entries WHERE id = ? AND property_id = ?',
    [journalId, propertyId]
  );
  if (!original) throw new Error('Journal entry not found for this hotel');
  if (original.status === 'reversed') throw new Error('This journal is already reversed');
  if (original.status === 'cancelled') throw new Error('A cancelled journal cannot be reversed');

  const lines = await conn.all(
    'SELECT * FROM journal_lines WHERE journal_entry_id = ? ORDER BY created_at ASC',
    [journalId]
  );
  if (!lines.length) throw new Error('This journal has no lines');

  const mirror = lines.map(line => ({
    account_id: line.account_id,
    debit: money(line.credit),
    credit: money(line.debit),
    description: line.description
  }));

  const result = await postJournal(conn, {
    propertyId,
    voucherType: 'reversal',
    date,
    reference: original.voucher_number,
    narration: narration || `Reversal of ${original.voucher_number}${original.narration ? ` — ${original.narration}` : ''}`,
    sourceModule: 'accounting',
    sourceType: 'journal_reversal',
    sourceId: journalId,
    lines: mirror,
    userId
  });

  await conn.run(
    "UPDATE journal_entries SET reversal_of = ?, status = 'reversed', updated_at = CURRENT_TIMESTAMP WHERE id = ?",
    [result.entry.id, journalId]
  );
  await conn.run(
    "UPDATE journal_entries SET reversal_of = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?",
    [journalId, result.entry.id]
  );

  return result.entry;
}

async function cancelJournal(conn, { propertyId, journalId, userId = null }) {
  const entry = await conn.get(
    'SELECT * FROM journal_entries WHERE id = ? AND property_id = ?',
    [journalId, propertyId]
  );
  if (!entry) throw new Error('Journal entry not found for this hotel');
  if (entry.status !== 'draft') throw new Error('Only a draft journal can be cancelled. Post a reversal for a posted journal.');
  await conn.run(
    "UPDATE journal_entries SET status = 'cancelled', approved_by = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?",
    [userId, journalId]
  );
  return { ...entry, status: 'cancelled' };
}

// ---------------------------------------------------------------- reports

function openingNet(account) {
  const value = money(account.opening_balance || 0);
  if (!value) return 0;
  return String(account.opening_balance_type || 'debit').toLowerCase() === 'credit' ? -value : value;
}

async function accountMovement(conn, propertyId, { from, to, asOf = null }) {
  const rows = await conn.all(
    `SELECT a.id, a.account_code, a.account_name, a.account_type, a.opening_balance,
            a.opening_balance_type, g.name AS group_name, g.category, g.sort_order AS group_order
     FROM chart_of_accounts a
     JOIN account_groups g ON g.id = a.group_id
     WHERE a.property_id = ?
     ORDER BY g.sort_order ASC, a.account_code ASC`,
    [propertyId]
  );
  const periodFrom = from || '1900-01-01';
  const periodTo = to || '2999-12-31';
  // Opening and period totals are read separately so each statement keeps a
  // small, clear parameter list.
  const opening = await conn.all(
    `SELECT jl.account_id,
            COALESCE(SUM(jl.debit), 0) AS open_debit,
            COALESCE(SUM(jl.credit), 0) AS open_credit
     FROM journal_lines jl
     JOIN journal_entries je ON je.id = jl.journal_entry_id AND je.status IN ('posted', 'reversed')
     WHERE je.property_id = ? AND je.transaction_date < date(?)
     GROUP BY jl.account_id`,
    [propertyId, periodFrom]
  );
  const period = await conn.all(
    `SELECT jl.account_id,
            COALESCE(SUM(jl.debit), 0) AS period_debit,
            COALESCE(SUM(jl.credit), 0) AS period_credit
     FROM journal_lines jl
     JOIN journal_entries je ON je.id = jl.journal_entry_id AND je.status IN ('posted', 'reversed')
     WHERE je.property_id = ? AND je.transaction_date BETWEEN date(?) AND date(?)
     GROUP BY jl.account_id`,
    [propertyId, periodFrom, periodTo]
  );
  const sums = new Map();
  for (const row of opening) {
    sums.set(row.account_id, { ...row, period_debit: 0, period_credit: 0 });
  }
  for (const row of period) {
    const current = sums.get(row.account_id) || { account_id: row.account_id, open_debit: 0, open_credit: 0 };
    sums.set(row.account_id, { ...current, period_debit: row.period_debit, period_credit: row.period_credit });
  }
  const map = sums;
  const result = rows.map((account) => {
    const sum = map.get(account.id) || { open_debit: 0, open_credit: 0, period_debit: 0, period_credit: 0 };
    const ob = openingNet(account);
    const openNet = money(ob + Number(sum.open_debit || 0) - Number(sum.open_credit || 0));
    const periodDebit = money(sum.period_debit);
    const periodCredit = money(sum.period_credit);
    const closingNet = money(openNet + periodDebit - periodCredit);
    const base = {
      account_id: account.id,
      account_code: account.account_code,
      account_name: account.account_name,
      account_type: account.account_type,
      group_name: account.group_name,
      category: account.category,
      opening_net: openNet,
      period_debit: periodDebit,
      period_credit: periodCredit,
      closing_net: closingNet
    };
    if (asOf) {
      return {
        ...base,
        period_debit: 0,
        period_credit: 0,
        closing_net: money(openNet + periodDebit - periodCredit)
      };
    }
    return {
      ...base,
      opening_debit: openNet > 0 ? openNet : 0,
      opening_credit: openNet < 0 ? -openNet : 0,
      closing_debit: closingNet > 0 ? closingNet : 0,
      closing_credit: closingNet < 0 ? -closingNet : 0
    };
  });
  return result;
}

async function trialBalance(conn, propertyId, { from, to }) {
  const rows = await accountMovement(conn, propertyId, { from, to });
  const totals = rows.reduce((acc, row) => ({
    opening_debit: money(acc.opening_debit + row.opening_debit),
    opening_credit: money(acc.opening_credit + row.opening_credit),
    period_debit: money(acc.period_debit + row.period_debit),
    period_credit: money(acc.period_credit + row.period_credit),
    closing_debit: money(acc.closing_debit + row.closing_debit),
    closing_credit: money(acc.closing_credit + row.closing_credit)
  }), { opening_debit: 0, opening_credit: 0, period_debit: 0, period_credit: 0, closing_debit: 0, closing_credit: 0 });
  totals.difference = money(totals.closing_debit - totals.closing_credit);
  return { rows, totals, balanced: Math.abs(totals.difference) < 0.01 };
}

async function ledger(conn, propertyId, { accountId, from, to, limit = 500, offset = 0 }) {
  const account = await conn.get(
    `SELECT a.*, g.name AS group_name, g.category
     FROM chart_of_accounts a JOIN account_groups g ON g.id = a.group_id
     WHERE a.id = ? AND a.property_id = ?`,
    [accountId, propertyId]
  );
  if (!account) throw new Error('Account not found for this hotel');

  const before = await conn.get(
    `SELECT COALESCE(SUM(jl.debit), 0) AS debit, COALESCE(SUM(jl.credit), 0) AS credit
     FROM journal_lines jl
     JOIN journal_entries je ON je.id = jl.journal_entry_id AND je.status IN ('posted', 'reversed')
     WHERE jl.account_id = ? AND je.property_id = ? AND je.transaction_date < date(?)`,
    [accountId, propertyId, from || '1900-01-01']
  );
  const opening = money(openingNet(account) + Number(before.debit) - Number(before.credit));

  const rows = await conn.all(
    `SELECT jl.id, jl.debit, jl.credit, jl.description, je.transaction_date, je.voucher_number,
            je.voucher_type, je.reference, je.narration, je.source_module, je.source_type,
            je.source_id, je.status, u.full_name AS created_by_name
     FROM journal_lines jl
     JOIN journal_entries je ON je.id = jl.journal_entry_id AND je.status IN ('posted', 'reversed')
     LEFT JOIN users u ON u.id = je.created_by
     WHERE jl.account_id = ? AND je.property_id = ?
       AND je.transaction_date BETWEEN date(?) AND date(?)
     ORDER BY je.transaction_date ASC, je.created_at ASC
     LIMIT ? OFFSET ?`,
    [accountId, propertyId, from || '1900-01-01', to || '2999-12-31', limit, offset]
  );

  let running = opening;
  const lines = rows.map((row) => {
    running = money(running + Number(row.debit) - Number(row.credit));
    return { ...row, balance: running };
  });

  return {
    account,
    opening_balance: opening,
    closing_balance: running,
    lines
  };
}

async function profitLoss(conn, propertyId, { from, to }) {
  const rows = await accountMovement(conn, propertyId, { from, to });
  const incomeRows = [];
  const expenseRows = [];
  for (const row of rows) {
    const net = money(row.period_credit - row.period_debit);
    if (row.category === 'income' && (row.period_debit || row.period_credit)) {
      incomeRows.push({ ...row, amount: net });
    }
    if (row.category === 'expense' && (row.period_debit || row.period_credit)) {
      expenseRows.push({ ...row, amount: money(row.period_debit - row.period_credit) });
    }
  }
  const income = money(incomeRows.reduce((sum, row) => sum + row.amount, 0));
  const expenses = money(expenseRows.reduce((sum, row) => sum + row.amount, 0));
  return {
    from,
    to,
    income: incomeRows,
    expenses: expenseRows,
    total_income: income,
    total_expenses: expenses,
    net_profit: money(income - expenses)
  };
}

async function balanceSheet(conn, propertyId, { asOf }) {
  const rows = await accountMovement(conn, propertyId, { from: '1900-01-01', to: asOf, asOf });
  const assets = [];
  const liabilities = [];
  const equity = [];
  let income = 0;
  let expense = 0;

  for (const row of rows) {
    if (row.category === 'income') { income = money(income + row.closing_net); continue; }
    if (row.category === 'expense') { expense = money(expense + row.closing_net); continue; }
    if (!row.closing_net) continue;
    if (row.category === 'asset') {
      assets.push({ ...row, amount: money(row.closing_net) });
    } else if (row.category === 'liability') {
      liabilities.push({ ...row, amount: money(-row.closing_net) });
    } else if (row.category === 'equity') {
      equity.push({ ...row, amount: money(-row.closing_net) });
    }
  }

  const currentResult = money(-(income - expense));
  const totalAssets = money(assets.reduce((sum, row) => sum + row.amount, 0));
  const totalLiabilities = money(liabilities.reduce((sum, row) => sum + row.amount, 0));
  const totalEquity = money(equity.reduce((sum, row) => sum + row.amount, 0) + currentResult);

  return {
    as_of: asOf,
    assets,
    liabilities,
    equity,
    current_period_result: currentResult,
    total_assets: totalAssets,
    total_liabilities: totalLiabilities,
    total_equity: totalEquity,
    balanced: Math.abs(totalAssets - (totalLiabilities + totalEquity)) < 0.01,
    difference: money(totalAssets - (totalLiabilities + totalEquity))
  };
}

async function dayBook(conn, propertyId, { from, to, limit = 400, offset = 0 }) {
  const entries = await conn.all(
    `SELECT je.*, u.full_name AS created_by_name
     FROM journal_entries je
     LEFT JOIN users u ON u.id = je.created_by
     WHERE je.property_id = ? AND je.transaction_date BETWEEN date(?) AND date(?)
       AND je.status IN ('posted', 'reversed')
     ORDER BY je.transaction_date DESC, je.created_at DESC
     LIMIT ? OFFSET ?`,
    [propertyId, from, to, limit, offset]
  );
  if (!entries.length) return [];
  const placeholders = entries.map(() => '?').join(', ');
  const lines = await conn.all(
    `SELECT jl.*, a.account_code, a.account_name
     FROM journal_lines jl
     JOIN chart_of_accounts a ON a.id = jl.account_id
     WHERE jl.journal_entry_id IN (${placeholders})
     ORDER BY jl.created_at ASC`,
    entries.map(entry => entry.id)
  );
  const byEntry = new Map();
  for (const line of lines) {
    if (!byEntry.has(line.journal_entry_id)) byEntry.set(line.journal_entry_id, []);
    byEntry.get(line.journal_entry_id).push(line);
  }
  return entries.map(entry => ({ ...entry, lines: byEntry.get(entry.id) || [] }));
}

async function cashFlow(conn, propertyId, { from, to }) {
  const cashRows = await conn.all(
    `SELECT je.id AS entry_id, je.source_type, jl.account_id, SUM(jl.debit - jl.credit) AS net
     FROM journal_lines jl
     JOIN journal_entries je ON je.id = jl.journal_entry_id AND je.status IN ('posted', 'reversed')
     JOIN chart_of_accounts a ON a.id = jl.account_id
     WHERE je.property_id = ? AND a.account_code IN (${CASH_ACCOUNT_CODES.map(() => '?').join(', ')})
       AND je.transaction_date BETWEEN date(?) AND date(?)
     GROUP BY je.id, jl.account_id`,
    [propertyId, ...CASH_ACCOUNT_CODES, from, to]
  );
  const entryIds = [...new Set(cashRows.map(row => row.entry_id))];
  let investing = 0;
  let financing = 0;
  if (entryIds.length) {
    const others = await conn.all(
      `SELECT jl.journal_entry_id, a.account_code, a.account_type, SUM(jl.debit - jl.credit) AS net
       FROM journal_lines jl
       JOIN chart_of_accounts a ON a.id = jl.account_id
       WHERE jl.journal_entry_id IN (${entryIds.map(() => '?').join(', ')})
         AND a.account_code NOT IN (${CASH_ACCOUNT_CODES.map(() => '?').join(', ')})
       GROUP BY jl.journal_entry_id, a.account_code`,
      [...entryIds, ...CASH_ACCOUNT_CODES]
    );
    const byEntry = new Map();
    for (const row of others) {
      if (!byEntry.has(row.journal_entry_id)) byEntry.set(row.journal_entry_id, []);
      byEntry.get(row.journal_entry_id).push(row);
    }
    for (const entryId of entryIds) {
      const net = money(cashRows.filter(row => row.entry_id === entryId).reduce((sum, row) => sum + Number(row.net), 0));
      const counterparts = byEntry.get(entryId) || [];
      if (counterparts.some(row => row.account_code === '1500')) investing = money(investing + net);
      else if (counterparts.some(row => row.account_type === 'equity' || row.account_code === '3000')) financing = money(financing + net);
      else financing = financing; // operating stays in the remainder
    }
  }
  const total = money(cashRows.reduce((sum, row) => sum + Number(row.net), 0));
  const operating = money(total - investing - financing);

  // Opening cash is every cash/bank/clearing movement before the period plus
  // the opening balance entered on those accounts.
  const before = await conn.get(
    `SELECT COALESCE(SUM(jl.debit - jl.credit), 0) AS net
     FROM journal_lines jl
     JOIN journal_entries je ON je.id = jl.journal_entry_id AND je.status IN ('posted', 'reversed')
     JOIN chart_of_accounts a ON a.id = jl.account_id
     WHERE je.property_id = ? AND a.account_code IN (${CASH_ACCOUNT_CODES.map(() => '?').join(', ')})
       AND je.transaction_date < date(?)`,
    [propertyId, ...CASH_ACCOUNT_CODES, from]
  );
  const openingAccounts = await conn.all(
    `SELECT account_code, opening_balance, opening_balance_type FROM chart_of_accounts
     WHERE property_id = ? AND account_code IN (${CASH_ACCOUNT_CODES.map(() => '?').join(', ')})`,
    [propertyId, ...CASH_ACCOUNT_CODES]
  );
  const openingBalance = openingAccounts.reduce((sum, row) => {
    const value = Number(row.opening_balance || 0);
    return sum + (String(row.opening_balance_type) === 'credit' ? -value : value);
  }, 0);
  const openingCash = money(openingBalance + Number(before.net || 0));
  return {
    from,
    to,
    operating,
    investing,
    financing,
    net_change: total,
    opening_cash: openingCash,
    closing_cash: money(openingCash + total),
    reconciled: Math.abs(money(openingCash + total) - money(openingCash + operating + investing + financing)) < 0.01
  };
}

// ------------------------------------------------------ automatic postings

function revenueCode(department) {
  return DEPARTMENT_REVENUE[String(department || '').toLowerCase()] || CODE.OTHER_REVENUE;
}

// A transfer entry reallocates a receivable. It is never department revenue.
function isTransferEntry(entry) {
  return Boolean(entry) && (String(entry.department || '').toLowerCase() === 'transfer' || entry.reference_type === 'folio_transfer');
}

// Guest room, restaurant and other folio charges become a tax invoice:
// Debit guest receivable, credit each revenue account and the output GST.
async function postGuestInvoice(conn, { propertyId, invoice, entries = [], userId = null, appliedAdvance = 0 }) {
  if (!invoice || !propertyId) return null;
  const accounts = await accountMap(conn, propertyId);
  const fullGrand = money(invoice.grand_total);
  if (!(fullGrand > 0)) return null;
  // Incoming transferred receivable is moved by its own linked transfer
  // journal, so this invoice posts only its own original charges and tax.
  const incomingTransfer = money((entries || [])
    .filter(entry => isTransferEntry(entry) && Number(entry.total_amount) > 0)
    .reduce((sum, entry) => sum + Number(entry.total_amount || 0), 0));
  const grand = money(fullGrand - incomingTransfer);
  if (!(grand > 0)) return null;

  const taxEntries = entries.filter(entry => String(entry.department) === 'tax');
  // Transfer entries are posted only when the destination invoice is raised.
  // They are receivable reallocations, not new department revenue, so they are
  // kept out of revenue distribution.
  const chargeEntries = entries.filter(entry => String(entry.department) !== 'tax' && !isTransferEntry(entry));
  const chargeBase = money(chargeEntries.reduce((sum, entry) => sum + Number(entry.quantity) * Number(entry.unit_price), 0));
  const totalTax = money(invoice.total_tax || 0);
  const revenueTotal = money(grand - totalTax);
  const base = chargeBase > 0 ? chargeBase : revenueTotal;

  const byDepartment = new Map();
  for (const entry of chargeEntries) {
    const code = revenueCode(entry.department);
    const amount = Number(entry.quantity) * Number(entry.unit_price);
    byDepartment.set(code, money((byDepartment.get(code) || 0) + amount));
  }
  const lines = [{ code: CODE.RECEIVABLE, debit: grand, description: `Invoice ${invoice.invoice_number}` }];

  let allocated = 0;
  for (const [code, amount] of byDepartment) {
    if (!accounts.byCode.get(code)) continue;
    const share = base > 0 ? money(revenueTotal * (amount / base)) : 0;
    if (share > 0) {
      lines.push({ code, credit: share, description: `${code === CODE.ROOM_REVENUE ? 'Room' : 'Department'} revenue ${invoice.invoice_number}` });
      allocated = money(allocated + share);
    } else if (share < 0) {
      // A checkout discount reduces revenue with a debit, so the journal line
      // never becomes negative.
      lines.push({ code, debit: Math.abs(share), description: `Discount / reversal ${invoice.invoice_number}` });
      allocated = money(allocated + share);
    }
  }
  const remainder = money(revenueTotal - allocated);
  if (remainder !== 0) lines.push({ code: CODE.OTHER_REVENUE, credit: remainder, description: `Revenue ${invoice.invoice_number}` });
  if (taxEntries.length && taxEntries.every(entry => Number(entry.unit_price) >= 0)) {
    // Tax lines are already part of total_tax, so they are added once here.
  }
  const cgst = money(invoice.cgst || 0);
  const sgst = money(invoice.sgst || 0);
  const igst = money(invoice.igst || 0);
  if (cgst > 0) lines.push({ code: CODE.OUTPUT_CGST, credit: cgst, description: `CGST ${invoice.invoice_number}` });
  if (sgst > 0) lines.push({ code: CODE.OUTPUT_SGST, credit: sgst, description: `SGST ${invoice.invoice_number}` });
  if (igst > 0) lines.push({ code: CODE.OUTPUT_IGST, credit: igst, description: `IGST ${invoice.invoice_number}` });

  // An advance already received sits in Guest Advances. Move the applied part
  // to the guest receivable so the two accounts show the real balance.
  const applied = money(Math.min(Number(appliedAdvance) || 0, grand));
  if (applied > 0) {
    lines.push({ code: CODE.GUEST_ADVANCE, debit: applied, description: `Advance adjusted ${invoice.invoice_number}` });
    lines.push({ code: CODE.RECEIVABLE, credit: applied, description: `Advance adjusted ${invoice.invoice_number}` });
  }

  return postJournal(conn, {
    propertyId,
    voucherType: 'journal',
    date: invoice.invoice_date || today(),
    reference: invoice.invoice_number,
    narration: `Guest invoice ${invoice.invoice_number}`,
    sourceModule: 'folios',
    sourceType: 'invoice',
    sourceId: invoice.id,
    lines,
    userId
  });
}

// Money received from a guest: debit cash/bank/clearing and reduce either the
// guest advance liability or the guest receivable.
async function postGuestPayment(conn, { propertyId, payment, userId = null, bookingReference = null }) {
  if (!payment || !propertyId) return null;
  const amount = money(payment.amount);
  if (!(amount > 0)) return null;
  if (payment.status && payment.status !== 'posted') return null;
  const isAdvance = String(payment.payment_type || '') === 'advance_deposit';
  if (!isAdvance && !payment.folio_id && !payment.reservation_id && !payment.group_id) return null;

  const lines = [
    { code: paymentAccountCode(payment.payment_method), debit: amount, description: `Receipt ${payment.receipt_number}` },
    {
      code: isAdvance ? CODE.GUEST_ADVANCE : CODE.RECEIVABLE,
      credit: amount,
      description: `${isAdvance ? 'Advance' : 'Guest payment'} ${payment.receipt_number}`
    }
  ];

  return postJournal(conn, {
    propertyId,
    voucherType: 'receipt_voucher',
    date: String(payment.created_at || today()).slice(0, 10),
    reference: payment.receipt_number,
    narration: `${isAdvance ? 'Advance received' : 'Guest payment'}${bookingReference ? ` — ${bookingReference}` : ''}`,
    sourceModule: 'folios',
    sourceType: 'payment',
    sourceId: payment.id,
    lines,
    userId
  });
}

// Hotel expense paid in cash, by bank/UPI or on credit.
async function postExpense(conn, { propertyId, expense, userId = null }) {
  if (!propertyId || !expense) return null;
  if (expense.status && expense.status !== 'posted') return null;
  const base = money(expense.amount);
  const tax = money(expense.tax_amount || 0);
  const total = money(base + tax);
  if (!(total > 0)) return null;

  const accounts = await accountMap(conn, propertyId);
  const expenseCode = EXPENSE_ACCOUNT_BY_CATEGORY[String(expense.category || '').toLowerCase()] || '5190';
  const creditCode = expense.payment_mode === 'credit' ? CODE.PAYABLE : paymentAccountCode(expense.payment_mode);
  const lines = [{ code: expenseCode, debit: base, description: expense.description || 'Hotel expense' }];
  if (tax > 0) {
    const half = money(tax / 2);
    lines.push({ code: CODE.INPUT_CGST, debit: half, description: `Input CGST ${expense.description || ''}`.trim() });
    lines.push({ code: CODE.INPUT_SGST, debit: money(tax - half), description: `Input SGST ${expense.description || ''}`.trim() });
  }
  lines.push({
    code: accounts.byCode.get(creditCode) ? creditCode : CODE.CASH,
    credit: total,
    description: `Paid ${expense.payment_mode || 'cash'}`
  });

  return postJournal(conn, {
    propertyId,
    voucherType: expense.payment_mode === 'credit' ? 'journal' : 'payment_voucher',
    date: String(expense.expense_date || today()).slice(0, 10),
    reference: expense.reference || expense.id,
    narration: expense.description || 'Hotel expense',
    sourceModule: 'expenses',
    sourceType: 'expense',
    sourceId: expense.id,
    lines,
    userId
  });
}

// Goods received against a purchase order: stock becomes an asset, the
// eligible supplier GST becomes input tax, and the supplier is owed the total.
async function postSupplierReceipt(conn, { propertyId, order, lines = [], receiptId, userId = null, date = null }) {
  if (!propertyId || !order) return null;
  let net = 0;
  let tax = 0;
  for (const line of lines) {
    const value = Number(line.quantity) * Number(line.unit_cost || 0);
    net = money(net + value);
    tax = money(tax + value * (Number(line.tax_rate || 0) / 100));
  }
  const total = money(net + tax);
  if (!(total > 0)) return null;

  const half = money(tax / 2);
  const journalLines = [
    { code: CODE.INVENTORY, debit: net, description: `Goods received ${order.po_number}` },
    { code: CODE.PAYABLE, credit: total, description: `Supplier invoice ${order.po_number}` }
  ];
  if (tax > 0) {
    journalLines.push({ code: CODE.INPUT_CGST, debit: half, description: `Input CGST ${order.po_number}` });
    journalLines.push({ code: CODE.INPUT_SGST, debit: money(tax - half), description: `Input SGST ${order.po_number}` });
  }

  return postJournal(conn, {
    propertyId,
    voucherType: 'journal',
    date: date || today(),
    reference: order.po_number,
    narration: `Purchase received from ${order.supplier_name || 'supplier'}`,
    sourceModule: 'purchasing',
    sourceType: 'purchase_receipt',
    sourceId: receiptId || order.id,
    lines: journalLines,
    userId
  });
}

// A supplier payment clears part of the payable from cash or bank.
async function postSupplierPayment(conn, { propertyId, payment, reference = null, userId = null, date = null }) {
  if (!propertyId || !payment) return null;
  const amount = money(payment.amount);
  if (!(amount > 0)) return null;
  return postJournal(conn, {
    propertyId,
    voucherType: 'payment_voucher',
    date: date || String(payment.created_at || today()).slice(0, 10),
    reference: reference || payment.reference || payment.id,
    narration: `Payment to supplier${payment.supplier_name ? ` ${payment.supplier_name}` : ''}`,
    sourceModule: 'purchasing',
    sourceType: 'supplier_payment',
    sourceId: payment.id,
    lines: [
      { code: CODE.PAYABLE, debit: amount, description: payment.reference || 'Supplier payment' },
      { code: paymentAccountCode(payment.payment_method), credit: amount, description: `Paid by ${payment.payment_method || 'cash'}` }
    ],
    userId
  });
}

// Cumulative billing state for one folio or bill scope. Used to post only the
// difference when a guest asks for a later bill after more charges or payments.
function invoiceState(entries = [], payments = [], refunds = []) {
  const departmentBases = {};
  let grandTotal = 0;
  let totalTax = 0;
  for (const entry of entries || []) {
    const quantity = Number(entry.quantity) || 0;
    const unit = Number(entry.unit_price) || 0;
    const base = money(quantity * unit);
    const department = String(entry.department || 'other');
    if (department !== 'tax') {
      departmentBases[department] = money((departmentBases[department] || 0) + base);
    }
    grandTotal = money(grandTotal + Number(entry.total_amount !== undefined ? entry.total_amount : base + (Number(entry.tax_amount) || 0)));
    totalTax = money(totalTax + (Number(entry.tax_amount) || 0));
  }
  const advancePaid = money((payments || [])
    .filter(p => String(p.payment_type || '') === 'advance_deposit')
    .reduce((sum, p) => sum + Number(p.amount || 0), 0));
  return {
    grand_total: grandTotal,
    total_tax: totalTax,
    department_bases: departmentBases,
    advance_applied: money(Math.min(advancePaid, Math.max(grandTotal, 0)))
  };
}

// Posts the difference between the previous billing state and the current one.
// A first bill posts the full invoice. A later bill after more charges posts only
// the new charges, so revenue, GST and receivable never double count.
async function postGuestInvoiceDelta(conn, { propertyId, invoice, userId = null, previousState = null, currentState }) {
  if (!invoice || !propertyId || !currentState) return null;
  const prev = previousState || { grand_total: 0, total_tax: 0, department_bases: {}, advance_applied: 0 };
  const prevBases = prev.department_bases || {};
  const curBases = currentState.department_bases || {};
  const deltaGrand = money((Number(currentState.grand_total) || 0) - (Number(prev.grand_total) || 0));
  const deltaTax = money((Number(currentState.total_tax) || 0) - (Number(prev.total_tax) || 0));
  const deltaApplied = money((Number(currentState.advance_applied) || 0) - (Number(prev.advance_applied) || 0));
  const departments = new Set([...Object.keys(prevBases), ...Object.keys(curBases)]);
  const deltas = {};
  let hasDeptDelta = false;
  for (const dept of departments) {
    const value = money((curBases[dept] || 0) - (prevBases[dept] || 0));
    if (Math.abs(value) > 0.004) {
      deltas[dept] = value;
      hasDeptDelta = true;
    }
  }
  if (Math.abs(deltaGrand) <= 0.004 && Math.abs(deltaTax) <= 0.004 && Math.abs(deltaApplied) <= 0.004 && !hasDeptDelta) {
    return null;
  }

  if (deltaGrand > 0) {
    const synthetic = Object.entries(deltas).map(([department, base]) => ({
      department, quantity: 1, unit_price: base, tax_rate: 0, tax_amount: 0, total_amount: base
    }));
    if (!synthetic.length) {
      synthetic.push({ department: 'other', quantity: 1, unit_price: money(deltaGrand - deltaTax), tax_rate: 0, tax_amount: 0, total_amount: money(deltaGrand - deltaTax) });
    }
    const cgst = money(deltaTax / 2);
    const sgst = money(deltaTax - cgst);
    return postGuestInvoice(conn, {
      propertyId,
      invoice: {
        id: invoice.id,
        invoice_number: invoice.invoice_number,
        invoice_date: invoice.invoice_date,
        grand_total: deltaGrand,
        total_tax: deltaTax,
        cgst,
        sgst,
        igst: 0
      },
      entries: synthetic,
      userId,
      appliedAdvance: Math.max(0, deltaApplied)
    });
  }

  const lines = [];
  const reduction = money(Math.abs(deltaGrand));
  lines.push({ code: CODE.RECEIVABLE, credit: reduction, description: `Bill revision ${invoice.invoice_number}` });
  for (const [dept, base] of Object.entries(deltas)) {
    const code = revenueCode(dept);
    if (base > 0) lines.push({ code, credit: base, description: `Revenue correction ${invoice.invoice_number}` });
    if (base < 0) lines.push({ code, debit: Math.abs(base), description: `Revenue correction ${invoice.invoice_number}` });
  }
  if (deltaTax < 0) {
    const half = money(Math.abs(deltaTax) / 2);
    lines.push({ code: CODE.OUTPUT_CGST, debit: half, description: `CGST reversal ${invoice.invoice_number}` });
    lines.push({ code: CODE.OUTPUT_SGST, debit: money(Math.abs(deltaTax) - half), description: `SGST reversal ${invoice.invoice_number}` });
  } else if (deltaTax > 0) {
    const half = money(deltaTax / 2);
    lines.push({ code: CODE.OUTPUT_CGST, credit: half, description: `CGST ${invoice.invoice_number}` });
    lines.push({ code: CODE.OUTPUT_SGST, credit: money(deltaTax - half), description: `SGST ${invoice.invoice_number}` });
  }
  if (deltaApplied < 0) {
    lines.push({ code: CODE.RECEIVABLE, debit: Math.abs(deltaApplied), description: `Advance adjustment ${invoice.invoice_number}` });
    lines.push({ code: CODE.GUEST_ADVANCE, credit: Math.abs(deltaApplied), description: `Advance adjustment ${invoice.invoice_number}` });
  } else if (deltaApplied > 0) {
    lines.push({ code: CODE.GUEST_ADVANCE, debit: deltaApplied, description: `Advance adjusted ${invoice.invoice_number}` });
    lines.push({ code: CODE.RECEIVABLE, credit: deltaApplied, description: `Advance adjusted ${invoice.invoice_number}` });
  }
  const debit = money(lines.reduce((sum, line) => sum + Number(line.debit || 0), 0));
  const credit = money(lines.reduce((sum, line) => sum + Number(line.credit || 0), 0));
  const imbalance = money(debit - credit);
  if (imbalance > 0) lines.push({ code: CODE.OTHER_REVENUE, credit: imbalance, description: `Rounding ${invoice.invoice_number}` });
  if (imbalance < 0) lines.push({ code: CODE.OTHER_REVENUE, debit: Math.abs(imbalance), description: `Rounding ${invoice.invoice_number}` });
  return postJournal(conn, {
    propertyId,
    voucherType: 'journal',
    date: invoice.invoice_date || today(),
    reference: invoice.invoice_number,
    narration: `Guest invoice revision ${invoice.invoice_number}`,
    sourceModule: 'folios',
    sourceType: 'invoice',
    sourceId: invoice.id,
    lines,
    userId
  });
}

module.exports = {
  CODE,
  VOUCHER_TYPES,
  PAYMENT_METHOD_ACCOUNT,
  round2,
  money,
  financialYear,
  validDate,
  today,
  ensureChart,
  accountMap,
  paymentAccountCode,
  postJournal,
  reverseJournal,
  cancelJournal,
  trialBalance,
  ledger,
  profitLoss,
  balanceSheet,
  dayBook,
  cashFlow,
  postGuestInvoice,
  postGuestInvoiceDelta,
  invoiceState,
  postGuestPayment,
  postExpense,
  postSupplierReceipt,
  postSupplierPayment
};
