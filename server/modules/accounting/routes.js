// Accounting API: chart of accounts, vouchers, ledgers and financial reports.
//
// Every endpoint is property-scoped from the signed-in user. A hotel can never
// read or post into another property's books.

const express = require('express');
const router = express.Router();
const { v4: uuidv4 } = require('uuid');
const db = require('../../config/database');
const { authenticateToken, requireRoles } = require('../../middleware/auth');
const { logAudit } = require('../../middleware/audit');
const accounting = require('../../services/accounting');
const { seedDefaultAccounts } = require('../../config/accounting-schema');
const bankRoutes = require('./bank-routes');

const ACCOUNTING_ROLES = ['admin', 'general_manager', 'accountant'];
const FULL_ROLES = ['admin', 'accountant'];

const TYPE_BY_CATEGORY = {
  asset: 'asset',
  liability: 'liability',
  equity: 'equity',
  income: 'income',
  expense: 'expense'
};

function propertyId(req) {
  return req.user.property_id;
}

function validDate(value) {
  return /^\d{4}-\d{2}-\d{2}$/.test(String(value || ''));
}

function monthStart() {
  const now = new Date();
  return `${now.toISOString().slice(0, 7)}-01`;
}

function range(req) {
  const from = validDate(req.query.from) ? req.query.from : monthStart();
  const to = validDate(req.query.to) ? req.query.to : new Date().toISOString().slice(0, 10);
  return { from, to };
}

function paging(req) {
  const limit = Math.max(1, Math.min(1000, Number(req.query.limit) || 200));
  const offset = Math.max(0, Number(req.query.offset) || 0);
  return { limit, offset };
}

async function ensureChart(req) {
  await seedDefaultAccounts(db, propertyId(req));
}

// Bank book, statement import and reconciliation.
router.use('/bank', bankRoutes);

// --------------------------------------------------------------- accounts

router.get('/groups', authenticateToken, requireRoles(...ACCOUNTING_ROLES), async (req, res) => {
  try {
    await ensureChart(req);
    const groups = await db.all(
      `SELECT g.*, COUNT(a.id) AS account_count
       FROM account_groups g
       LEFT JOIN chart_of_accounts a ON a.group_id = g.id AND a.property_id = g.property_id
       WHERE g.property_id = ?
       GROUP BY g.id
       ORDER BY g.sort_order ASC, g.name ASC`,
      [propertyId(req)]
    );
    res.json({ success: true, groups });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

router.get('/accounts', authenticateToken, requireRoles(...ACCOUNTING_ROLES), async (req, res) => {
  try {
    await ensureChart(req);
    const where = ['a.property_id = ?'];
    const params = [propertyId(req)];
    if (req.query.include_inactive !== 'true') where.push('a.is_active = 1');
    if (req.query.category) { where.push('g.category = ?'); params.push(req.query.category); }
    if (req.query.search) {
      where.push('(a.account_name LIKE ? OR a.account_code LIKE ?)');
      const term = `%${req.query.search}%`;
      params.push(term, term);
    }
    const accounts = await db.all(
      `SELECT a.*, g.name AS group_name, g.category
       FROM chart_of_accounts a
       JOIN account_groups g ON g.id = a.group_id
       WHERE ${where.join(' AND ')}
       ORDER BY a.account_code ASC`,
      params
    );
    res.json({ success: true, accounts });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

router.post('/accounts', authenticateToken, requireRoles(...FULL_ROLES), async (req, res) => {
  try {
    await ensureChart(req);
    const body = req.body || {};
    const code = String(body.account_code || '').trim();
    const name = String(body.account_name || '').trim();
    if (!code || !/^[0-9A-Za-z-]{2,20}$/.test(code)) {
      return res.status(400).json({ success: false, error: 'Account code must be 2 to 20 letters, digits or dashes.' });
    }
    if (!name) return res.status(400).json({ success: false, error: 'Account name is required' });

    const group = await db.get(
      'SELECT * FROM account_groups WHERE id = ? AND property_id = ?',
      [body.group_id, propertyId(req)]
    );
    if (!group) return res.status(400).json({ success: false, error: 'Choose an account group of this hotel' });
    if (!TYPE_BY_CATEGORY[group.category]) {
      return res.status(400).json({ success: false, error: 'The chosen group has an unknown category' });
    }
    const exists = await db.get(
      'SELECT id FROM chart_of_accounts WHERE property_id = ? AND account_code = ?',
      [propertyId(req), code]
    );
    if (exists) return res.status(409).json({ success: false, error: `Account code ${code} is already in use` });

    const opening = accounting.money(body.opening_balance || 0);
    if (opening < 0) return res.status(400).json({ success: false, error: 'Opening balance cannot be negative' });

    const id = uuidv4();
    await db.run(
      `INSERT INTO chart_of_accounts
       (id, property_id, account_code, account_name, group_id, account_type,
        opening_balance, opening_balance_type, is_system_account, is_active, is_default, description)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?)`,
      [
        id, propertyId(req), code, name, group.id, TYPE_BY_CATEGORY[group.category],
        opening, body.opening_balance_type === 'credit' ? 'credit' : 'debit',
        body.is_active === false ? 0 : 1, body.is_default ? 1 : 0,
        body.description || null
      ]
    );
    await logAudit({
      propertyId: propertyId(req),
      userId: req.user.id,
      action: 'accounting.account_created',
      entityType: 'chart_of_account',
      entityId: id,
      details: { code, name },
      req
    });
    const account = await db.get('SELECT * FROM chart_of_accounts WHERE id = ?', [id]);
    res.status(201).json({ success: true, account });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

router.patch('/accounts/:id', authenticateToken, requireRoles(...FULL_ROLES), async (req, res) => {
  try {
    const account = await db.get(
      'SELECT * FROM chart_of_accounts WHERE id = ? AND property_id = ?',
      [req.params.id, propertyId(req)]
    );
    if (!account) return res.status(404).json({ success: false, error: 'Account not found for this hotel' });
    const body = req.body || {};

    let groupId = account.group_id;
    let accountType = account.account_type;
    if (body.group_id && body.group_id !== account.group_id) {
      const group = await db.get(
        'SELECT * FROM account_groups WHERE id = ? AND property_id = ?',
        [body.group_id, propertyId(req)]
      );
      if (!group) return res.status(400).json({ success: false, error: 'Choose an account group of this hotel' });
      groupId = group.id;
      accountType = TYPE_BY_CATEGORY[group.category] || accountType;
    }

    const code = body.account_code !== undefined ? String(body.account_code).trim() : account.account_code;
    if (!/^[0-9A-Za-z-]{2,20}$/.test(code)) {
      return res.status(400).json({ success: false, error: 'Account code must be 2 to 20 letters, digits or dashes.' });
    }
    if (code !== account.account_code) {
      const clash = await db.get(
        'SELECT id FROM chart_of_accounts WHERE property_id = ? AND account_code = ? AND id != ?',
        [propertyId(req), code, account.id]
      );
      if (clash) return res.status(409).json({ success: false, error: `Account code ${code} is already in use` });
    }

    await db.run(
      `UPDATE chart_of_accounts SET account_code = ?, account_name = ?, group_id = ?, account_type = ?,
         opening_balance = ?, opening_balance_type = ?, is_active = ?, description = ?,
         updated_at = CURRENT_TIMESTAMP
       WHERE id = ? AND property_id = ?`,
      [
        code,
        body.account_name !== undefined ? String(body.account_name).trim() : account.account_name,
        groupId,
        accountType,
        body.opening_balance !== undefined ? accounting.money(body.opening_balance) : Number(account.opening_balance),
        ['debit', 'credit'].includes(body.opening_balance_type) ? body.opening_balance_type : account.opening_balance_type,
        body.is_active !== undefined ? (body.is_active ? 1 : 0) : account.is_active,
        body.description !== undefined ? body.description : account.description,
        account.id,
        propertyId(req)
      ]
    );
    await logAudit({
      propertyId: propertyId(req),
      userId: req.user.id,
      action: 'accounting.account_updated',
      entityType: 'chart_of_account',
      entityId: account.id,
      details: Object.keys(body),
      req
    });
    res.json({
      success: true,
      account: await db.get('SELECT * FROM chart_of_accounts WHERE id = ?', [account.id])
    });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

router.delete('/accounts/:id', authenticateToken, requireRoles('admin'), async (req, res) => {
  try {
    const account = await db.get(
      'SELECT * FROM chart_of_accounts WHERE id = ? AND property_id = ?',
      [req.params.id, propertyId(req)]
    );
    if (!account) return res.status(404).json({ success: false, error: 'Account not found for this hotel' });
    if (account.is_system_account) {
      return res.status(400).json({ success: false, error: 'A system account cannot be deleted. Deactivate it instead.' });
    }
    const used = await db.get(
      'SELECT COUNT(*) AS count FROM journal_lines WHERE account_id = ?',
      [account.id]
    );
    if (Number(used.count) > 0) {
      return res.status(400).json({ success: false, error: 'This account has transactions. Deactivate it instead of deleting it.' });
    }
    await db.run('DELETE FROM chart_of_accounts WHERE id = ? AND property_id = ?', [account.id, propertyId(req)]);
    await logAudit({
      propertyId: propertyId(req),
      userId: req.user.id,
      action: 'accounting.account_deleted',
      entityType: 'chart_of_account',
      entityId: account.id,
      details: { code: account.account_code, name: account.account_name },
      req
    });
    res.json({ success: true, message: 'Account deleted' });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// --------------------------------------------------------------- vouchers

router.get('/journals', authenticateToken, requireRoles(...ACCOUNTING_ROLES), async (req, res) => {
  try {
    const { from, to } = range(req);
    const { limit, offset } = paging(req);
    const where = ['je.property_id = ?', 'je.transaction_date BETWEEN date(?) AND date(?)'];
    const params = [propertyId(req), from, to];
    if (req.query.voucher_type) { where.push('je.voucher_type = ?'); params.push(req.query.voucher_type); }
    if (req.query.status) { where.push('je.status = ?'); params.push(req.query.status); }
    if (req.query.search) {
      where.push('(je.voucher_number LIKE ? OR je.reference LIKE ? OR je.narration LIKE ?)');
      const term = `%${req.query.search}%`;
      params.push(term, term, term);
    }
    const entries = await db.all(
      `SELECT je.*, u.full_name AS created_by_name,
              (SELECT COALESCE(SUM(debit), 0) FROM journal_lines WHERE journal_entry_id = je.id) AS total,
              (SELECT COUNT(*) FROM journal_lines WHERE journal_entry_id = je.id) AS line_count
       FROM journal_entries je
       LEFT JOIN users u ON u.id = je.created_by
       WHERE ${where.join(' AND ')}
       ORDER BY je.transaction_date DESC, je.created_at DESC
       LIMIT ? OFFSET ?`,
      [...params, limit, offset]
    );
    const total = await db.get(
      `SELECT COUNT(*) AS count FROM journal_entries je WHERE ${where.join(' AND ')}`,
      params
    );
    res.json({ success: true, from, to, entries, total: Number(total.count), limit, offset });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

router.get('/journals/:id', authenticateToken, requireRoles(...ACCOUNTING_ROLES), async (req, res) => {
  try {
    const entry = await db.get(
      'SELECT * FROM journal_entries WHERE id = ? AND property_id = ?',
      [req.params.id, propertyId(req)]
    );
    if (!entry) return res.status(404).json({ success: false, error: 'Voucher not found for this hotel' });
    const lines = await db.all(
      `SELECT jl.*, a.account_code, a.account_name
       FROM journal_lines jl
       JOIN chart_of_accounts a ON a.id = jl.account_id
       WHERE jl.journal_entry_id = ?
       ORDER BY jl.created_at ASC`,
      [entry.id]
    );
    res.json({ success: true, entry: { ...entry, lines } });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

router.post('/journals', authenticateToken, requireRoles(...FULL_ROLES), async (req, res) => {
  try {
    const body = req.body || {};
    const voucherType = body.voucher_type || 'journal';
    const date = validDate(body.date) ? body.date : new Date().toISOString().slice(0, 10);
    const draft = body.draft === true || body.status === 'draft';
    const lines = Array.isArray(body.lines) ? body.lines : [];

    const result = await db.transaction((conn) => accounting.postJournal(conn, {
      propertyId: propertyId(req),
      voucherType,
      date,
      reference: body.reference || null,
      narration: body.narration || null,
      sourceModule: 'accounting',
      lines: lines.map(line => ({
        account_id: line.account_id || null,
        code: line.code || null,
        debit: line.debit || 0,
        credit: line.credit || 0,
        description: line.description || null
      })),
      userId: req.user.id,
      status: draft ? 'draft' : 'posted'
    }));

    await logAudit({
      propertyId: propertyId(req),
      userId: req.user.id,
      action: draft ? 'accounting.voucher_drafted' : 'accounting.voucher_posted',
      entityType: 'journal_entry',
      entityId: result.entry.id,
      details: { voucher_number: result.entry.voucher_number, total: result.entry.total },
      req
    });
    res.status(201).json({ success: true, entry: result.entry });
  } catch (err) {
    const validation = /not balanced|needs exactly|at least one debit|Unknown voucher|does not exist|inactive|negative|must be in YYYY|closed/i.test(err.message);
    res.status(validation ? 400 : 500).json({ success: false, error: err.message });
  }
});

router.post('/journals/:id/post', authenticateToken, requireRoles(...FULL_ROLES), async (req, res) => {
  try {
    const entry = await db.get(
      'SELECT * FROM journal_entries WHERE id = ? AND property_id = ?',
      [req.params.id, propertyId(req)]
    );
    if (!entry) return res.status(404).json({ success: false, error: 'Voucher not found for this hotel' });
    if (entry.status !== 'draft') {
      return res.status(400).json({ success: false, error: 'Only a draft voucher can be posted' });
    }
    const lines = await db.all('SELECT * FROM journal_lines WHERE journal_entry_id = ?', [entry.id]);
    const debit = accounting.money(lines.reduce((sum, line) => sum + Number(line.debit), 0));
    const credit = accounting.money(lines.reduce((sum, line) => sum + Number(line.credit), 0));
    if (Math.abs(debit - credit) > 0.004 || debit <= 0) {
      return res.status(400).json({ success: false, error: 'This draft is not balanced and cannot be posted' });
    }
    await db.run(
      "UPDATE journal_entries SET status = 'posted', posted_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP WHERE id = ?",
      [entry.id]
    );
    await logAudit({
      propertyId: propertyId(req),
      userId: req.user.id,
      action: 'accounting.voucher_posted',
      entityType: 'journal_entry',
      entityId: entry.id,
      details: { voucher_number: entry.voucher_number },
      req
    });
    res.json({ success: true, message: 'Voucher posted', entry: { ...entry, status: 'posted' } });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

router.post('/journals/:id/reverse', authenticateToken, requireRoles(...FULL_ROLES), async (req, res) => {
  try {
    const body = req.body || {};
    const reversal = await db.transaction((conn) => accounting.reverseJournal(conn, {
      propertyId: propertyId(req),
      journalId: req.params.id,
      userId: req.user.id,
      date: validDate(body.date) ? body.date : new Date().toISOString().slice(0, 10),
      narration: body.narration || null
    }));
    await logAudit({
      propertyId: propertyId(req),
      userId: req.user.id,
      action: 'accounting.voucher_reversed',
      entityType: 'journal_entry',
      entityId: req.params.id,
      details: { reversal: reversal.voucher_number },
      req
    });
    res.json({ success: true, message: 'Reversal posted', reversal });
  } catch (err) {
    res.status(400).json({ success: false, error: err.message });
  }
});

// ------------------------------------------------------------- audit trail

// One place to follow a PMS transaction into the books. It lists the action
// recorded by the PMS and the voucher that was posted for it, with the source
// document (invoice, folio, expense, purchase order) when one exists.
router.get('/audit-trail', authenticateToken, requireRoles(...ACCOUNTING_ROLES), async (req, res) => {
  try {
    const { from, to } = range(req);
    const { limit } = paging(req);
    const rows = await db.all(
      `SELECT al.id, al.action, al.entity_type, al.entity_id, al.details,
              al.before_value, al.after_value, al.created_at,
              u.full_name AS user_name, u.role AS user_role,
              je.voucher_number, je.voucher_type,
              (SELECT COALESCE(SUM(debit), 0) FROM journal_lines WHERE journal_entry_id = je.id) AS total_amount,
              je.source_type, je.source_id, je.status AS voucher_status
       FROM audit_logs al
       LEFT JOIN users u ON u.id = al.user_id
       LEFT JOIN journal_entries je
         ON je.property_id = al.property_id
        AND (
          (al.entity_type = 'journal_entry' AND je.id = al.entity_id)
          OR (je.source_type = al.entity_type AND je.source_id = al.entity_id)
        )
       WHERE al.property_id = ?
         AND date(al.created_at) BETWEEN date(?) AND date(?)
       ORDER BY al.created_at DESC
       LIMIT ?`,
      [propertyId(req), from, to, limit]
    );
    const entries = rows.map(row => {
      let details = row.details;
      let before = row.before_value;
      let after = row.after_value;
      try { details = details ? JSON.parse(details) : null; } catch (err) { /* keep text */ }
      try { before = before ? JSON.parse(before) : null; } catch (err) { /* keep text */ }
      try { after = after ? JSON.parse(after) : null; } catch (err) { /* keep text */ }
      return { ...row, details, before_value: before, after_value: after };
    });

    const posted = await db.get(
      `SELECT COUNT(*) AS count, COALESCE(SUM(jl.debit), 0) AS total
       FROM journal_entries je
       LEFT JOIN journal_lines jl ON jl.journal_entry_id = je.id
       WHERE je.property_id = ? AND je.status = 'posted'
         AND date(je.transaction_date) BETWEEN date(?) AND date(?)`,
      [propertyId(req), from, to]
    );

    res.json({
      success: true,
      from,
      to,
      entries,
      posted_vouchers: Number(posted.count),
      posted_total: accounting.money(posted.total)
    });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// ---------------------------------------------------------------- reports

router.get('/ledger', authenticateToken, requireRoles(...ACCOUNTING_ROLES), async (req, res) => {
  try {
    await ensureChart(req);
    const { from, to } = range(req);
    const accountId = req.query.account_id;
    if (!accountId) return res.status(400).json({ success: false, error: 'Choose an account' });
    const { limit, offset } = paging(req);
    const result = await accounting.ledger(db, propertyId(req), { accountId, from, to, limit, offset });
    res.json({ success: true, from, to, ...result });
  } catch (err) {
    res.status(err.message.includes('not found') ? 404 : 500).json({ success: false, error: err.message });
  }
});

router.get('/trial-balance', authenticateToken, requireRoles(...ACCOUNTING_ROLES), async (req, res) => {
  try {
    await ensureChart(req);
    const { from, to } = range(req);
    res.json({ success: true, from, to, ...(await accounting.trialBalance(db, propertyId(req), { from, to })) });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

router.get('/profit-loss', authenticateToken, requireRoles(...ACCOUNTING_ROLES), async (req, res) => {
  try {
    await ensureChart(req);
    const { from, to } = range(req);
    res.json({ success: true, ...(await accounting.profitLoss(db, propertyId(req), { from, to })) });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

router.get('/balance-sheet', authenticateToken, requireRoles(...ACCOUNTING_ROLES), async (req, res) => {
  try {
    await ensureChart(req);
    const asOf = validDate(req.query.as_of) ? req.query.as_of : new Date().toISOString().slice(0, 10);
    res.json({ success: true, ...(await accounting.balanceSheet(db, propertyId(req), { asOf })) });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

router.get('/day-book', authenticateToken, requireRoles(...ACCOUNTING_ROLES), async (req, res) => {
  try {
    const { from, to } = range(req);
    const { limit, offset } = paging(req);
    const entries = await accounting.dayBook(db, propertyId(req), { from, to, limit, offset });
    res.json({ success: true, from, to, entries });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

router.get('/cash-flow', authenticateToken, requireRoles(...ACCOUNTING_ROLES), async (req, res) => {
  try {
    const { from, to } = range(req);
    res.json({ success: true, ...(await accounting.cashFlow(db, propertyId(req), { from, to })) });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// Cash book and bank book are the same ledger filtered to the money accounts.
router.get('/cash-book', authenticateToken, requireRoles(...ACCOUNTING_ROLES), async (req, res) => {
  try {
    await ensureChart(req);
    const { from, to } = range(req);
    const codes = ['1000'];
    const accounts = await db.all(
      `SELECT * FROM chart_of_accounts WHERE property_id = ? AND account_code IN (${codes.map(() => '?').join(', ')})`,
      [propertyId(req), ...codes]
    );
    res.json({ success: true, from, to, accounts });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

router.get('/receivables', authenticateToken, requireRoles(...ACCOUNTING_ROLES), async (req, res) => {
  try {
    const rows = await db.all(
      `SELECT i.id, i.invoice_number, i.invoice_date, i.grand_total, i.paid_amount, i.balance_due,
              i.status, i.folio_id,
              COALESCE(g.first_name || ' ' || COALESCE(g.last_name, ''), g.company_name, 'Guest') AS guest_name,
              g.phone AS guest_phone
       FROM invoices i
       LEFT JOIN guests g ON g.id = i.guest_id
       WHERE i.property_id = ? AND i.status != 'cancelled' AND i.balance_due > 0.004
       ORDER BY date(i.invoice_date) ASC`,
      [propertyId(req)]
    );
    const today = new Date().toISOString().slice(0, 10);
    const buckets = { not_due: 0, days_1_30: 0, days_31_60: 0, days_61_90: 0, days_90_plus: 0 };
    const withAge = rows.map((row) => {
      const age = Math.max(0, Math.floor((new Date(today) - new Date(row.invoice_date)) / 86400000));
      const amount = accounting.money(row.balance_due);
      if (age === 0) buckets.not_due = accounting.money(buckets.not_due + amount);
      else if (age <= 30) buckets.days_1_30 = accounting.money(buckets.days_1_30 + amount);
      else if (age <= 60) buckets.days_31_60 = accounting.money(buckets.days_31_60 + amount);
      else if (age <= 90) buckets.days_61_90 = accounting.money(buckets.days_61_90 + amount);
      else buckets.days_90_plus = accounting.money(buckets.days_90_plus + amount);
      return { ...row, age_days: age };
    });
    const total = accounting.money(withAge.reduce((sum, row) => sum + Number(row.balance_due), 0));
    res.json({ success: true, invoices: withAge, buckets, total });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

router.get('/payables', authenticateToken, requireRoles(...ACCOUNTING_ROLES), async (req, res) => {
  try {
    const suppliers = await db.all(
      `SELECT s.id, s.name, s.company, s.phone, s.gstin, s.payment_terms,
              COALESCE(s.outstanding_balance, 0) AS payable
       FROM suppliers s
       WHERE s.property_id = ? AND s.status = 'active'
       ORDER BY payable DESC, s.name ASC`,
      [propertyId(req)]
    );
    const orders = await db.all(
      `SELECT po.id, po.po_number, po.order_date, po.expected_date, po.status,
              po.total_amount, s.name AS supplier_name
       FROM purchase_orders po
       JOIN suppliers s ON s.id = po.supplier_id
       WHERE po.property_id = ? AND po.status NOT IN ('draft', 'cancelled')
       ORDER BY date(po.order_date) DESC
       LIMIT 200`,
      [propertyId(req)]
    );
    const payments = await db.all(
      `SELECT sp.id, sp.amount, sp.payment_method, sp.reference, sp.notes, sp.created_at,
              sp.purchase_order_id, s.name AS supplier_name, po.po_number
       FROM supplier_payments sp
       JOIN suppliers s ON s.id = sp.supplier_id
       LEFT JOIN purchase_orders po ON po.id = sp.purchase_order_id
       WHERE sp.property_id = ?
       ORDER BY sp.created_at DESC
       LIMIT 100`,
      [propertyId(req)]
    );
    const total = accounting.money(suppliers.reduce((sum, row) => sum + Number(row.payable), 0));
    res.json({ success: true, suppliers, orders, payments, total });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

router.get('/dashboard', authenticateToken, requireRoles(...ACCOUNTING_ROLES), async (req, res) => {
  try {
    await ensureChart(req);
    const { from, to } = range(req);
    const id = propertyId(req);
    const [pnl, trial, receivable, payable, recent] = await Promise.all([
      accounting.profitLoss(db, id, { from, to }),
      accounting.trialBalance(db, id, { from, to }),
      db.get(
        "SELECT COALESCE(SUM(balance_due), 0) AS total FROM invoices WHERE property_id = ? AND status != 'cancelled' AND balance_due > 0",
        [id]
      ),
      db.get(
        "SELECT COALESCE(SUM(outstanding_balance), 0) AS total FROM suppliers WHERE property_id = ? AND status = 'active'",
        [id]
      ),
      db.all(
        `SELECT je.*, (SELECT COALESCE(SUM(debit), 0) FROM journal_lines WHERE journal_entry_id = je.id) AS total
         FROM journal_entries je
         WHERE je.property_id = ? AND je.status = 'posted'
         ORDER BY je.created_at DESC LIMIT 10`,
        [id]
      )
    ]);
    res.json({
      success: true,
      from,
      to,
      revenue: pnl.total_income,
      expenses: pnl.total_expenses,
      net_profit: pnl.net_profit,
      receivables: accounting.money(receivable.total),
      payables: accounting.money(payable.total),
      trial_balanced: trial.balanced,
      recent_entries: recent
    });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// Supplier account: goods received, payments made and the balance still owed.
router.get('/suppliers/:id/statement', authenticateToken, requireRoles(...ACCOUNTING_ROLES), async (req, res) => {
  try {
    const supplier = await db.get(
      'SELECT * FROM suppliers WHERE id = ? AND property_id = ?',
      [req.params.id, propertyId(req)]
    );
    if (!supplier) return res.status(404).json({ success: false, error: 'Supplier not found for this hotel' });

    const orders = await db.all(
      `SELECT id, po_number, order_date, status, subtotal, tax_amount, total_amount, received_at
       FROM purchase_orders
       WHERE property_id = ? AND supplier_id = ? AND status IN ('received', 'partially_received')
       ORDER BY date(order_date) ASC`,
      [propertyId(req), supplier.id]
    );
    const payments = await db.all(
      `SELECT id, amount, payment_method, reference, notes, created_at
       FROM supplier_payments
       WHERE property_id = ? AND supplier_id = ?
       ORDER BY created_at ASC`,
      [propertyId(req), supplier.id]
    );
    const purchased = accounting.money(orders.reduce((sum, row) => sum + Number(row.total_amount || 0), 0));
    const paid = accounting.money(payments.reduce((sum, row) => sum + Number(row.amount || 0), 0));
    res.json({
      success: true,
      supplier: { id: supplier.id, name: supplier.name, company: supplier.company, gstin: supplier.gstin, payment_terms: supplier.payment_terms },
      orders,
      payments,
      total_purchased: purchased,
      total_paid: paid,
      balance: accounting.money(purchased - paid),
      ledger_balance: accounting.money(supplier.outstanding_balance)
    });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// ------------------------------------------------------------- periods

router.get('/periods', authenticateToken, requireRoles(...ACCOUNTING_ROLES), async (req, res) => {
  try {
    const periods = await db.all(
      'SELECT * FROM accounting_periods WHERE property_id = ? ORDER BY start_date DESC',
      [propertyId(req)]
    );
    res.json({ success: true, periods });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

router.post('/periods/close', authenticateToken, requireRoles('admin', 'accountant'), async (req, res) => {
  try {
    const body = req.body || {};
    if (!validDate(body.from) || !validDate(body.to) || body.from >= body.to) {
      return res.status(400).json({ success: false, error: 'Give a valid start date and end date' });
    }
    const fy = accounting.financialYear(body.from);
    const existing = await db.get(
      'SELECT * FROM accounting_periods WHERE property_id = ? AND financial_year = ?',
      [propertyId(req), fy]
    );
    if (existing) {
      await db.run(
        "UPDATE accounting_periods SET status = 'closed', closed_by = ?, closed_at = CURRENT_TIMESTAMP WHERE id = ?",
        [req.user.id, existing.id]
      );
    } else {
      await db.run(
        `INSERT INTO accounting_periods
         (id, property_id, financial_year, start_date, end_date, status, closed_by, closed_at)
         VALUES (?, ?, ?, ?, ?, 'closed', ?, CURRENT_TIMESTAMP)`,
        [uuidv4(), propertyId(req), fy, body.from, body.to, req.user.id]
      );
    }
    await logAudit({
      propertyId: propertyId(req),
      userId: req.user.id,
      action: 'accounting.period_closed',
      entityType: 'accounting_period',
      entityId: fy,
      details: { from: body.from, to: body.to },
      req
    });
    res.json({ success: true, message: `Accounting period ${fy} closed` });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

module.exports = router;
