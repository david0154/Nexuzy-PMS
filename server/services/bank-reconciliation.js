// Bank statement import and reconciliation.
//
// A hotel exports a CSV from its bank portal, imports it here, and matches each
// bank line to the journal the PMS already posted for that money movement. The
// match is only a label; it never changes a posted journal. A confirmed
// reconciliation records how much of the statement was matched.

const { v4: uuidv4 } = require('uuid');
const accounting = require('./accounting');

const BANK_CODES = ['1010', '1020', '1025'];

const HEADER_ALIASES = {
  date: ['date', 'txn date', 'transaction date', 'txn_date', 'posting date', 'book date'],
  value_date: ['value date', 'value_date', 'val date'],
  description: ['description', 'narration', 'particulars', 'details', 'remarks', 'transaction remarks'],
  reference: ['reference', 'ref', 'ref no', 'reference number', 'cheque no', 'chq no', 'chq/ref no', 'utr', 'transaction id', 'instrument'],
  debit: ['debit', 'withdrawal', 'withdrawals', 'withdrawal amt', 'dr', 'debit amount'],
  credit: ['credit', 'deposit', 'deposits', 'deposit amt', 'cr', 'credit amount'],
  balance: ['balance', 'closing balance', 'running balance']
};

function pad2(value) {
  return String(value).padStart(2, '0');
}

function money(value) {
  return accounting.money(value);
}

function parseAmount(value) {
  if (value === null || value === undefined) return 0;
  let text = String(value).trim();
  if (!text) return 0;
  const negative = /^\(.*\)$/.test(text);
  text = text.replace(/[()]/g, '').replace(/[₹$,\s]/g, '');
  if (!/^-?\d*\.?\d+$/.test(text)) return 0;
  const amount = Number(text);
  if (!Number.isFinite(amount)) return 0;
  return negative ? -Math.abs(amount) : amount;
}

// Indian bank exports use DD/MM/YYYY most of the time. A four digit first part
// is always ISO order, so both forms are read without asking the hotel.
function normaliseDate(value) {
  const text = String(value || '').trim();
  let match = text.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})/);
  if (match) return `${match[1]}-${pad2(match[2])}-${pad2(match[3])}`;
  match = text.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2,4})/);
  if (match) {
    let year = Number(match[3]);
    if (year < 100) year += 2000;
    return `${year}-${pad2(match[2])}-${pad2(match[1])}`;
  }
  return null;
}

function splitCsvLine(line, delimiter) {
  const cells = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < line.length; i += 1) {
    const char = line[i];
    if (quoted) {
      if (char === '"' && line[i + 1] === '"') { cell += '"'; i += 1; }
      else if (char === '"') quoted = false;
      else cell += char;
    } else if (char === '"') quoted = true;
    else if (char === delimiter) { cells.push(cell.trim()); cell = ''; }
    else cell += char;
  }
  cells.push(cell.trim());
  return cells;
}

function detectDelimiter(headerLine) {
  const choices = [',', ';', '\t'];
  let best = ',';
  let bestCount = -1;
  for (const delimiter of choices) {
    const count = headerLine.split(delimiter).length;
    if (count > bestCount) { best = delimiter; bestCount = count; }
  }
  return best;
}

function headerKey(value) {
  return String(value || '').toLowerCase().replace(/[^a-z0-9/]+/g, ' ').trim();
}

// Reads a statement and returns clean rows. It refuses a file without a date or
// an amount column instead of importing zeros that would never match.
function parseStatementCsv(csv) {
  const text = String(csv || '').replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  const lines = text.split('\n').filter(line => line.trim() !== '');
  if (lines.length < 2) throw new Error('The statement file has no transaction rows.');

  const delimiter = detectDelimiter(lines[0]);
  const header = splitCsvLine(lines[0], delimiter).map(headerKey);
  const columns = {};
  for (const [field, aliases] of Object.entries(HEADER_ALIASES)) {
    const index = header.findIndex(cell => aliases.includes(cell));
    if (index >= 0) columns[field] = index;
  }
  if (columns.date === undefined) throw new Error('The statement file has no date column.');
  if (columns.credit === undefined && columns.debit === undefined && columns.balance === undefined) {
    throw new Error('The statement file has no debit or credit column.');
  }

  const rows = [];
  for (const line of lines.slice(1)) {
    const cells = splitCsvLine(line, delimiter);
    const date = normaliseDate(cells[columns.date]);
    if (!date) continue;
    const credit = columns.credit === undefined ? 0 : Math.abs(parseAmount(cells[columns.credit]));
    const debit = columns.debit === undefined ? 0 : Math.abs(parseAmount(cells[columns.debit]));
    if (debit === 0 && credit === 0) continue;
    rows.push({
      transaction_date: date,
      value_date: columns.value_date === undefined ? null : normaliseDate(cells[columns.value_date]),
      description: columns.description === undefined ? null : (cells[columns.description] || null),
      reference_number: columns.reference === undefined ? null : (cells[columns.reference] || null),
      debit: money(debit),
      credit: money(credit),
      balance: columns.balance === undefined ? null : money(parseAmount(cells[columns.balance]))
    });
  }
  if (!rows.length) throw new Error('The statement file has no transaction with a date and an amount.');
  return rows;
}

async function getBankAccount(conn, propertyId, bankAccountId) {
  return conn.get(
    'SELECT * FROM bank_accounts WHERE id = ? AND property_id = ?',
    [bankAccountId, propertyId]
  );
}

// Stores a statement. A row already present for the same bank account (same
// date, amount and description) is skipped, so importing the same file twice
// does not double the ledger entries.
async function importStatement(conn, { propertyId, bankAccountId, filename, csv, rows = null, userId = null }) {
  const account = await getBankAccount(conn, propertyId, bankAccountId);
  if (!account) throw new Error('Bank account not found for this hotel.');

  const parsed = Array.isArray(rows) ? rows : parseStatementCsv(csv);
  if (!parsed.length) throw new Error('The statement has no transaction rows.');

  const importId = uuidv4();
  let imported = 0;
  let skipped = 0;
  for (const row of parsed) {
    const duplicate = await conn.get(
      `SELECT id FROM bank_statement_transactions
       WHERE property_id = ? AND bank_account_id = ? AND transaction_date = ?
         AND debit = ? AND credit = ? AND COALESCE(description, '') = ?
       LIMIT 1`,
      [
        propertyId, bankAccountId, row.transaction_date,
        money(row.debit), money(row.credit), row.description || ''
      ]
    );
    if (duplicate) { skipped += 1; continue; }

    await conn.run(
      `INSERT INTO bank_statement_transactions
       (id, property_id, import_id, bank_account_id, transaction_date, value_date,
        description, reference_number, debit, credit, balance, reconciliation_status)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'unmatched')`,
      [
        uuidv4(), propertyId, importId, bankAccountId, row.transaction_date,
        row.value_date || null, row.description || null, row.reference_number || null,
        money(row.debit), money(row.credit),
        row.balance === null || row.balance === undefined ? null : money(row.balance)
      ]
    );
    imported += 1;
  }

  const dates = parsed.map(row => row.transaction_date).sort();
  await conn.run(
    `INSERT INTO bank_statement_imports
     (id, property_id, bank_account_id, filename, statement_from, statement_to,
      rows_total, rows_imported, rows_skipped, status, imported_by)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'imported', ?)`,
    [
      importId, propertyId, bankAccountId, filename || null, dates[0], dates[dates.length - 1],
      parsed.length, imported, skipped, userId
    ]
  );

  return {
    import_id: importId,
    rows_total: parsed.length,
    rows_imported: imported,
    rows_skipped: skipped,
    from: dates[0],
    to: dates[dates.length - 1]
  };
}

function normaliseText(value) {
  return String(value || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
}

function referenceHits(transaction, entry) {
  const haystack = normaliseText([
    entry.reference, entry.narration, entry.voucher_number, entry.source_id
  ].filter(Boolean).join(' '));
  if (!haystack) return false;
  const needles = [transaction.reference_number, transaction.description]
    .map(normaliseText)
    .filter(text => text.length >= 4);
  return needles.some(needle => haystack.includes(needle) || needle.includes(haystack.slice(0, 8)));
}

function dayDistance(a, b) {
  return Math.abs(Math.round((new Date(`${a}T00:00:00Z`) - new Date(`${b}T00:00:00Z`)) / 86400000));
}

// Finds journal lines that moved the same amount on a nearby date. A bank
// deposit (statement credit) is a debit to the bank ledger; a withdrawal
// (statement debit) is a credit to the bank ledger.
async function matchCandidates(conn, { propertyId, account, from, to }) {
  const codes = account.ledger_account_id ? [] : BANK_CODES;
  let sql = `SELECT jl.id AS line_id, jl.debit, jl.credit, jl.description AS line_description,
                    je.id AS journal_id, je.voucher_number, je.transaction_date,
                    je.reference, je.narration, je.source_id, a.account_code
             FROM journal_lines jl
             JOIN journal_entries je ON je.id = jl.journal_entry_id
             JOIN chart_of_accounts a ON a.id = jl.account_id
             WHERE jl.property_id = ? AND je.status = 'posted'
               AND date(je.transaction_date) BETWEEN date(?) AND date(?)`;
  const params = [propertyId, from, to];
  if (account.ledger_account_id) {
    sql += ' AND a.id = ?';
    params.push(account.ledger_account_id);
  } else {
    sql += ` AND a.account_code IN (${codes.map(() => '?').join(', ')})`;
    params.push(...codes);
  }
  return conn.all(sql, params);
}

async function autoMatch(conn, { propertyId, bankAccountId, from, to }) {
  const account = await getBankAccount(conn, propertyId, bankAccountId);
  if (!account) throw new Error('Bank account not found for this hotel.');

  const statementRows = await conn.all(
    `SELECT * FROM bank_statement_transactions
     WHERE property_id = ? AND bank_account_id = ? AND reconciliation_status != 'matched'
       AND date(transaction_date) BETWEEN date(?) AND date(?)
     ORDER BY transaction_date ASC, created_at ASC`,
    [propertyId, bankAccountId, from, to]
  );
  const candidates = await matchCandidates(conn, { propertyId, account, from, to });

  const usedJournalIds = new Set(
    (await conn.all(
      "SELECT matched_journal_id FROM bank_statement_transactions WHERE property_id = ? AND matched_journal_id IS NOT NULL",
      [propertyId]
    )).map(row => row.matched_journal_id)
  );

  let matched = 0;
  for (const transaction of statementRows) {
    const deposit = Number(transaction.credit) > 0;
    const amount = money(deposit ? transaction.credit : transaction.debit);
    const options = candidates
      .filter(line => !usedJournalIds.has(line.journal_id))
      .filter(line => money(deposit ? line.debit : line.credit) === amount)
      .filter(line => dayDistance(line.transaction_date, transaction.transaction_date) <= 7)
      .map(line => ({
        line,
        score: (referenceHits(transaction, line) ? 100 : 0) +
          (line.transaction_date === transaction.transaction_date ? 10 : 0) -
          dayDistance(line.transaction_date, transaction.transaction_date)
      }))
      .sort((a, b) => b.score - a.score);

    if (!options.length) continue;
    const best = options[0].line;
    usedJournalIds.add(best.journal_id);
    await conn.run(
      `UPDATE bank_statement_transactions
       SET matched_journal_id = ?, match_type = ?, reconciliation_status = 'matched'
       WHERE id = ?`,
      [best.journal_id, referenceHits(transaction, best) ? 'reference' : 'amount_date', transaction.id]
    );
    matched += 1;
  }

  return {
    matched,
    unmatched: statementRows.length - matched,
    total: statementRows.length
  };
}

async function matchManual(conn, { propertyId, transactionId, journalId }) {
  const transaction = await conn.get(
    'SELECT * FROM bank_statement_transactions WHERE id = ? AND property_id = ?',
    [transactionId, propertyId]
  );
  if (!transaction) throw new Error('Bank transaction not found for this hotel.');
  const journal = await conn.get(
    "SELECT * FROM journal_entries WHERE id = ? AND property_id = ? AND status = 'posted'",
    [journalId, propertyId]
  );
  if (!journal) throw new Error('Posted voucher not found for this hotel.');

  await conn.run(
    `UPDATE bank_statement_transactions
     SET matched_journal_id = ?, match_type = 'manual', reconciliation_status = 'matched'
     WHERE id = ?`,
    [journal.id, transaction.id]
  );
  return { transaction_id: transaction.id, journal_id: journal.id, voucher_number: journal.voucher_number };
}

async function unmatch(conn, { propertyId, transactionId }) {
  const transaction = await conn.get(
    'SELECT * FROM bank_statement_transactions WHERE id = ? AND property_id = ?',
    [transactionId, propertyId]
  );
  if (!transaction) throw new Error('Bank transaction not found for this hotel.');
  await conn.run(
    `UPDATE bank_statement_transactions
     SET matched_journal_id = NULL, matched_payment_id = NULL, match_type = NULL, reconciliation_status = 'unmatched'
     WHERE id = ?`,
    [transaction.id]
  );
  return { transaction_id: transaction.id };
}

// Confirms a reconciliation for a date. It records the matched and unmatched
// counts; the statement rows keep their own per-line status.
async function confirmReconciliation(conn, {
  propertyId, bankAccountId, date, openingBalance = 0, closingBalance = 0, importId = null, userId = null
}) {
  const account = await getBankAccount(conn, propertyId, bankAccountId);
  if (!account) throw new Error('Bank account not found for this hotel.');
  const counts = await conn.get(
    `SELECT COUNT(*) AS total,
            SUM(CASE WHEN reconciliation_status = 'matched' THEN 1 ELSE 0 END) AS matched
     FROM bank_statement_transactions
     WHERE property_id = ? AND bank_account_id = ? AND date(transaction_date) <= date(?)`,
    [propertyId, bankAccountId, date]
  );
  const total = Number(counts.total) || 0;
  const matched = Number(counts.matched) || 0;
  const id = uuidv4();
  await conn.run(
    `INSERT INTO bank_reconciliations
     (id, property_id, bank_account_id, statement_import_id, reconciliation_date,
      opening_balance, closing_balance, matched_count, unmatched_count, status, created_by, confirmed_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'confirmed', ?, CURRENT_TIMESTAMP)`,
    [
      id, propertyId, bankAccountId, importId, date,
      money(openingBalance), money(closingBalance), matched, total - matched, userId
    ]
  );
  await conn.run(
    "UPDATE bank_statement_transactions SET reconciliation_status = 'reconciled' WHERE property_id = ? AND bank_account_id = ? AND date(transaction_date) <= date(?) AND reconciliation_status = 'matched'",
    [propertyId, bankAccountId, date]
  );
  return {
    id,
    matched_count: matched,
    unmatched_count: total - matched,
    status: 'confirmed'
  };
}

// Ledger balance of the account the bank book posts to.
async function ledgerBalance(conn, propertyId, account) {
  let accountRow = null;
  if (account.ledger_account_id) {
    accountRow = await conn.get(
      'SELECT * FROM chart_of_accounts WHERE id = ? AND property_id = ?',
      [account.ledger_account_id, propertyId]
    );
  }
  if (!accountRow) {
    accountRow = await conn.get(
      "SELECT * FROM chart_of_accounts WHERE property_id = ? AND account_code = '1010'",
      [propertyId]
    );
  }
  if (!accountRow) return { balance: 0, account: null };
  const sums = await conn.get(
    `SELECT COALESCE(SUM(debit), 0) AS debit, COALESCE(SUM(credit), 0) AS credit
     FROM journal_lines WHERE property_id = ? AND account_id = ?`,
    [propertyId, accountRow.id]
  );
  return {
    balance: money(Number(sums.debit) - Number(sums.credit)),
    account: { id: accountRow.id, code: accountRow.account_code, name: accountRow.account_name }
  };
}

module.exports = {
  BANK_CODES,
  parseStatementCsv,
  normaliseDate,
  parseAmount,
  importStatement,
  autoMatch,
  matchManual,
  unmatch,
  confirmReconciliation,
  ledgerBalance
};
