// Accounting tables and the default hotel chart of accounts.
//
// Every statement here is additive: it creates a table or an index only when
// the object does not exist, and it never changes a hotel's existing rows. The
// module runs on startup for an upgraded database and again when a new property
// is created, so an old install and a fresh install end up with the same
// accounting structure.

const { v4: uuidv4 } = require('uuid');

const TABLES = [
  `CREATE TABLE IF NOT EXISTS account_groups (
    id TEXT PRIMARY KEY,
    property_id TEXT NOT NULL,
    name TEXT NOT NULL,
    category TEXT NOT NULL,
    parent_id TEXT,
    sort_order INTEGER DEFAULT 0,
    is_system INTEGER DEFAULT 0,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    UNIQUE (property_id, name)
  )`,
  `CREATE TABLE IF NOT EXISTS chart_of_accounts (
    id TEXT PRIMARY KEY,
    property_id TEXT NOT NULL,
    account_code TEXT NOT NULL,
    account_name TEXT NOT NULL,
    group_id TEXT NOT NULL,
    account_type TEXT NOT NULL,
    opening_balance REAL DEFAULT 0,
    opening_balance_type TEXT DEFAULT 'debit',
    is_system_account INTEGER DEFAULT 0,
    is_active INTEGER DEFAULT 1,
    is_default INTEGER DEFAULT 0,
    description TEXT,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    UNIQUE (property_id, account_code)
  )`,
  `CREATE TABLE IF NOT EXISTS journal_entries (
    id TEXT PRIMARY KEY,
    property_id TEXT NOT NULL,
    voucher_number TEXT NOT NULL,
    voucher_type TEXT NOT NULL DEFAULT 'journal',
    transaction_date TEXT NOT NULL,
    financial_year TEXT,
    reference TEXT,
    narration TEXT,
    source_module TEXT,
    source_type TEXT,
    source_id TEXT,
    status TEXT NOT NULL DEFAULT 'posted',
    reversal_of TEXT,
    created_by TEXT,
    approved_by TEXT,
    posted_at DATETIME,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    UNIQUE (property_id, voucher_number)
  )`,
  `CREATE TABLE IF NOT EXISTS journal_lines (
    id TEXT PRIMARY KEY,
    journal_entry_id TEXT NOT NULL,
    property_id TEXT NOT NULL,
    account_id TEXT NOT NULL,
    debit REAL DEFAULT 0,
    credit REAL DEFAULT 0,
    description TEXT,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (journal_entry_id) REFERENCES journal_entries(id),
    FOREIGN KEY (account_id) REFERENCES chart_of_accounts(id)
  )`,
  `CREATE TABLE IF NOT EXISTS accounting_periods (
    id TEXT PRIMARY KEY,
    property_id TEXT NOT NULL,
    financial_year TEXT NOT NULL,
    start_date TEXT NOT NULL,
    end_date TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'open',
    closed_by TEXT,
    closed_at DATETIME,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    UNIQUE (property_id, financial_year)
  )`,
  `CREATE TABLE IF NOT EXISTS bank_accounts (
    id TEXT PRIMARY KEY,
    property_id TEXT NOT NULL,
    bank_name TEXT NOT NULL,
    account_name TEXT,
    masked_account_number TEXT,
    account_last4 TEXT,
    ifsc TEXT,
    branch TEXT,
    account_type TEXT DEFAULT 'current',
    opening_balance REAL DEFAULT 0,
    ledger_account_id TEXT,
    is_active INTEGER DEFAULT 1,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
  )`,
  `CREATE TABLE IF NOT EXISTS bank_statement_imports (
    id TEXT PRIMARY KEY,
    property_id TEXT NOT NULL,
    bank_account_id TEXT NOT NULL,
    filename TEXT,
    statement_from TEXT,
    statement_to TEXT,
    rows_total INTEGER DEFAULT 0,
    rows_imported INTEGER DEFAULT 0,
    rows_skipped INTEGER DEFAULT 0,
    status TEXT DEFAULT 'imported',
    imported_by TEXT,
    imported_at DATETIME DEFAULT CURRENT_TIMESTAMP
  )`,
  `CREATE TABLE IF NOT EXISTS bank_statement_transactions (
    id TEXT PRIMARY KEY,
    property_id TEXT NOT NULL,
    import_id TEXT NOT NULL,
    bank_account_id TEXT NOT NULL,
    transaction_date TEXT NOT NULL,
    value_date TEXT,
    description TEXT,
    reference_number TEXT,
    debit REAL DEFAULT 0,
    credit REAL DEFAULT 0,
    balance REAL,
    matched_journal_id TEXT,
    matched_payment_id TEXT,
    match_type TEXT,
    reconciliation_status TEXT DEFAULT 'unmatched',
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  )`,
  `CREATE TABLE IF NOT EXISTS bank_reconciliations (
    id TEXT PRIMARY KEY,
    property_id TEXT NOT NULL,
    bank_account_id TEXT NOT NULL,
    statement_import_id TEXT,
    reconciliation_date TEXT NOT NULL,
    opening_balance REAL DEFAULT 0,
    closing_balance REAL DEFAULT 0,
    matched_count INTEGER DEFAULT 0,
    unmatched_count INTEGER DEFAULT 0,
    status TEXT DEFAULT 'draft',
    created_by TEXT,
    confirmed_at DATETIME,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  )`
];

const INDEXES = [
  'CREATE INDEX IF NOT EXISTS idx_account_groups_property ON account_groups(property_id, category)',
  'CREATE INDEX IF NOT EXISTS idx_coa_property ON chart_of_accounts(property_id, account_code)',
  'CREATE INDEX IF NOT EXISTS idx_coa_group ON chart_of_accounts(group_id)',
  'CREATE INDEX IF NOT EXISTS idx_journal_property_date ON journal_entries(property_id, transaction_date)',
  'CREATE INDEX IF NOT EXISTS idx_journal_source ON journal_entries(property_id, source_type, source_id)',
  'CREATE INDEX IF NOT EXISTS idx_journal_lines_entry ON journal_lines(journal_entry_id)',
  'CREATE INDEX IF NOT EXISTS idx_journal_lines_account ON journal_lines(property_id, account_id)',
  'CREATE INDEX IF NOT EXISTS idx_bank_accounts_property ON bank_accounts(property_id, is_active)',
  'CREATE INDEX IF NOT EXISTS idx_bank_imports_property ON bank_statement_imports(property_id, bank_account_id)',
  'CREATE INDEX IF NOT EXISTS idx_bank_txn_property ON bank_statement_transactions(property_id, transaction_date)',
  'CREATE INDEX IF NOT EXISTS idx_bank_txn_import ON bank_statement_transactions(import_id)',
  // One journal per source transaction: a retried request or a second workflow
  // cannot post the same invoice, payment or expense twice.
  `CREATE UNIQUE INDEX IF NOT EXISTS uq_journal_source
     ON journal_entries(property_id, source_type, source_id)
     WHERE source_id IS NOT NULL AND status != 'reversed' AND status != 'cancelled'`
];

// The default chart. Codes are stable because automatic postings look accounts
// up by code; names can be edited by the hotel without breaking a posting.
const DEFAULT_GROUPS = [
  ['Assets', 'asset', 10],
  ['Liabilities', 'liability', 20],
  ["Owner's Equity", 'equity', 30],
  ['Income', 'income', 40],
  ['Expenses', 'expense', 50]
];

const DEFAULT_ACCOUNTS = [
  // code, name, group, type, system, default
  ['1000', 'Cash in Hand', 'Assets', 'asset', 1, 1],
  ['1010', 'Bank Accounts', 'Assets', 'asset', 1, 0],
  ['1020', 'UPI Clearing', 'Assets', 'asset', 1, 1],
  ['1025', 'Card Clearing', 'Assets', 'asset', 1, 1],
  ['1100', 'Guest Receivables', 'Assets', 'asset', 1, 1],
  ['1200', 'Inventory', 'Assets', 'asset', 1, 0],
  ['1300', 'Supplier Advances', 'Assets', 'asset', 0, 0],
  ['1310', 'GST Input CGST', 'Assets', 'asset', 1, 0],
  ['1311', 'GST Input SGST', 'Assets', 'asset', 1, 0],
  ['1312', 'GST Input IGST', 'Assets', 'asset', 1, 0],
  ['1500', 'Fixed Assets', 'Assets', 'asset', 0, 0],
  ['1900', 'Other Current Assets', 'Assets', 'asset', 0, 0],
  ['2000', 'Supplier Payables', 'Liabilities', 'liability', 1, 1],
  ['2100', 'Guest Advances', 'Liabilities', 'liability', 1, 1],
  ['2200', 'GST Output CGST', 'Liabilities', 'liability', 1, 0],
  ['2201', 'GST Output SGST', 'Liabilities', 'liability', 1, 0],
  ['2202', 'GST Output IGST', 'Liabilities', 'liability', 1, 0],
  ['2300', 'TDS Payable', 'Liabilities', 'liability', 0, 0],
  ['2400', 'Outstanding Expenses', 'Liabilities', 'liability', 0, 0],
  ['2900', 'Other Current Liabilities', 'Liabilities', 'liability', 0, 0],
  ['3000', "Owner's Capital", "Owner's Equity", 'equity', 1, 0],
  ['4000', 'Room Revenue', 'Income', 'income', 1, 0],
  ['4010', 'Restaurant Revenue', 'Income', 'income', 1, 0],
  ['4020', 'Bar Revenue', 'Income', 'income', 1, 0],
  ['4030', 'Laundry Revenue', 'Income', 'income', 1, 0],
  ['4040', 'Room Service Revenue', 'Income', 'income', 1, 0],
  ['4050', 'Other Hotel Revenue', 'Income', 'income', 1, 0],
  ['4090', 'Other Operating Income', 'Income', 'income', 0, 0],
  ['5000', 'Salary', 'Expenses', 'expense', 1, 0],
  ['5010', 'Electricity', 'Expenses', 'expense', 1, 0],
  ['5020', 'Water', 'Expenses', 'expense', 1, 0],
  ['5030', 'Food Purchases', 'Expenses', 'expense', 1, 0],
  ['5040', 'Housekeeping', 'Expenses', 'expense', 1, 0],
  ['5050', 'Maintenance', 'Expenses', 'expense', 1, 0],
  ['5060', 'Laundry', 'Expenses', 'expense', 1, 0],
  ['5070', 'Rent', 'Expenses', 'expense', 1, 0],
  ['5080', 'Marketing', 'Expenses', 'expense', 1, 0],
  ['5090', 'Commission', 'Expenses', 'expense', 1, 0],
  ['5100', 'Bank Charges', 'Expenses', 'expense', 0, 0],
  ['5190', 'Other Operating Expenses', 'Expenses', 'expense', 1, 0]
];

// Expense category (hotel_expenses) to ledger code.
const EXPENSE_ACCOUNT_BY_CATEGORY = {
  salary: '5000',
  utilities: '5010',
  groceries: '5030',
  food: '5030',
  housekeeping: '5040',
  maintenance: '5050',
  laundry: '5060',
  rent: '5070',
  marketing: '5080',
  commission: '5090',
  transport: '5190',
  licenses: '5190',
  miscellaneous: '5190'
};

const CASH_ACCOUNT_CODES = ['1000', '1010', '1020', '1025'];

async function tableExists(conn, table) {
  const row = await conn.get(
    "SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?",
    [table]
  );
  return Boolean(row);
}

async function ensureAccountingSchema(conn) {
  for (const sql of TABLES) await conn.exec(sql);
  for (const sql of INDEXES) {
    try {
      await conn.run(sql);
    } catch (err) {
      if (!/already exists/i.test(err.message)) throw err;
    }
  }
}

// Gives one property the default groups and accounts. Existing accounts are
// never touched, so an upgrade keeps every name, code and opening balance the
// hotel already entered.
async function seedDefaultAccounts(conn, propertyId) {
  if (!propertyId) return { created: 0 };
  const existing = await conn.get(
    'SELECT COUNT(*) AS count FROM chart_of_accounts WHERE property_id = ?',
    [propertyId]
  );
  if (Number(existing.count) > 0) return { created: 0 };

  const groupIds = new Map();
  for (const [name, category, sortOrder] of DEFAULT_GROUPS) {
    const id = uuidv4();
    await conn.run(
      `INSERT INTO account_groups (id, property_id, name, category, sort_order, is_system)
       VALUES (?, ?, ?, ?, ?, 1)
       ON CONFLICT(property_id, name) DO NOTHING`,
      [id, propertyId, name, category, sortOrder]
    );
    const row = await conn.get(
      'SELECT id FROM account_groups WHERE property_id = ? AND name = ?',
      [propertyId, name]
    );
    groupIds.set(name, row.id);
  }

  let created = 0;
  for (const [code, name, group, type, system, isDefault] of DEFAULT_ACCOUNTS) {
    await conn.run(
      `INSERT INTO chart_of_accounts
       (id, property_id, account_code, account_name, group_id, account_type,
        opening_balance, opening_balance_type, is_system_account, is_active, is_default)
       VALUES (?, ?, ?, ?, ?, ?, 0, 'debit', ?, 1, ?)
       ON CONFLICT(property_id, account_code) DO NOTHING`,
      [uuidv4(), propertyId, code, name, groupIds.get(group), type, system, isDefault]
    );
    created += 1;
  }
  return { created };
}

async function ensureAllProperties(conn) {
  const properties = await conn.all('SELECT id FROM properties');
  let created = 0;
  for (const property of properties) {
    const result = await seedDefaultAccounts(conn, property.id);
    created += result.created;
  }
  return created;
}

module.exports = {
  TABLES,
  INDEXES,
  DEFAULT_GROUPS,
  DEFAULT_ACCOUNTS,
  EXPENSE_ACCOUNT_BY_CATEGORY,
  CASH_ACCOUNT_CODES,
  ensureAccountingSchema,
  seedDefaultAccounts,
  ensureAllProperties,
  tableExists
};
