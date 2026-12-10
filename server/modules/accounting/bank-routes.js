// Bank book endpoints: bank accounts, statement import, matching and
// reconciliation. Mounted under /api/v1/accounting/bank.

const express = require('express');
const router = express.Router();
const { v4: uuidv4 } = require('uuid');
const db = require('../../config/database');
const { authenticateToken, requireRoles } = require('../../middleware/auth');
const { logAudit } = require('../../middleware/audit');
const accounting = require('../../services/accounting');
const bank = require('../../services/bank-reconciliation');

const VIEW_ROLES = ['admin', 'general_manager', 'accountant'];
const EDIT_ROLES = ['admin', 'accountant'];

function propertyId(req) {
  return req.user.property_id;
}

function validDate(value) {
  return /^\d{4}-\d{2}-\d{2}$/.test(String(value || ''));
}

function range(req) {
  const today = new Date().toISOString().slice(0, 10);
  return {
    from: validDate(req.query.from) ? req.query.from : `${today.slice(0, 7)}-01`,
    to: validDate(req.query.to) ? req.query.to : today
  };
}

router.get('/accounts', authenticateToken, requireRoles(...VIEW_ROLES), async (req, res) => {
  try {
    const accounts = await db.all(
      'SELECT * FROM bank_accounts WHERE property_id = ? ORDER BY is_active DESC, bank_name ASC',
      [propertyId(req)]
    );
    const rows = [];
    for (const account of accounts) {
      const ledger = await bank.ledgerBalance(db, propertyId(req), account);
      const lastImport = await db.get(
        `SELECT * FROM bank_statement_imports WHERE property_id = ? AND bank_account_id = ?
         ORDER BY imported_at DESC LIMIT 1`,
        [propertyId(req), account.id]
      );
      rows.push({
        ...account,
        ledger_account_code: ledger.account ? ledger.account.code : null,
        ledger_balance: ledger.balance,
        last_import: lastImport || null
      });
    }
    res.json({ success: true, accounts: rows });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

router.post('/accounts', authenticateToken, requireRoles(...EDIT_ROLES), async (req, res) => {
  try {
    const body = req.body || {};
    const bankName = String(body.bank_name || '').trim();
    if (!bankName) return res.status(400).json({ success: false, error: 'Bank name is required' });

    let ledgerAccountId = null;
    if (body.ledger_account_id) {
      const ledger = await db.get(
        'SELECT id FROM chart_of_accounts WHERE id = ? AND property_id = ?',
        [body.ledger_account_id, propertyId(req)]
      );
      if (!ledger) return res.status(400).json({ success: false, error: 'Choose a ledger account of this hotel' });
      ledgerAccountId = ledger.id;
    }
    const last4 = String(body.account_last4 || '').replace(/\D/g, '').slice(-4) || null;
    const id = uuidv4();
    await db.run(
      `INSERT INTO bank_accounts
       (id, property_id, bank_name, account_name, masked_account_number, account_last4,
        ifsc, branch, account_type, opening_balance, ledger_account_id, is_active)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)`,
      [
        id, propertyId(req), bankName, body.account_name || null,
        body.masked_account_number || (last4 ? `XXXX${last4}` : null), last4,
        body.ifsc || null, body.branch || null, body.account_type || 'current',
        accounting.money(body.opening_balance || 0), ledgerAccountId
      ]
    );
    await logAudit({
      propertyId: propertyId(req),
      userId: req.user.id,
      action: 'accounting.bank_account_created',
      entityType: 'bank_account',
      entityId: id,
      details: { bank_name: bankName },
      req
    });
    res.status(201).json({ success: true, message: 'Bank account saved', id });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

router.patch('/accounts/:id', authenticateToken, requireRoles(...EDIT_ROLES), async (req, res) => {
  try {
    const account = await db.get(
      'SELECT * FROM bank_accounts WHERE id = ? AND property_id = ?',
      [req.params.id, propertyId(req)]
    );
    if (!account) return res.status(404).json({ success: false, error: 'Bank account not found for this hotel' });
    const body = req.body || {};
    await db.run(
      `UPDATE bank_accounts
       SET bank_name = COALESCE(?, bank_name),
           account_name = COALESCE(?, account_name),
           masked_account_number = COALESCE(?, masked_account_number),
           ifsc = COALESCE(?, ifsc),
           branch = COALESCE(?, branch),
           account_type = COALESCE(?, account_type),
           ledger_account_id = COALESCE(?, ledger_account_id),
           is_active = COALESCE(?, is_active),
           updated_at = CURRENT_TIMESTAMP
       WHERE id = ?`,
      [
        body.bank_name || null, body.account_name || null, body.masked_account_number || null,
        body.ifsc || null, body.branch || null, body.account_type || null,
        body.ledger_account_id || null,
        body.is_active === undefined ? null : (body.is_active ? 1 : 0),
        account.id
      ]
    );
    res.json({ success: true, message: 'Bank account updated' });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

router.get('/accounts/:id/transactions', authenticateToken, requireRoles(...VIEW_ROLES), async (req, res) => {
  try {
    const account = await db.get(
      'SELECT * FROM bank_accounts WHERE id = ? AND property_id = ?',
      [req.params.id, propertyId(req)]
    );
    if (!account) return res.status(404).json({ success: false, error: 'Bank account not found for this hotel' });
    const { from, to } = range(req);
    const where = [
      't.property_id = ?', 't.bank_account_id = ?',
      'date(t.transaction_date) BETWEEN date(?) AND date(?)'
    ];
    const params = [propertyId(req), account.id, from, to];
    if (['matched', 'unmatched', 'reconciled'].includes(req.query.status)) {
      where.push('t.reconciliation_status = ?');
      params.push(req.query.status);
    }
    const transactions = await db.all(
      `SELECT t.*, je.voucher_number, je.voucher_type, je.narration AS journal_narration
       FROM bank_statement_transactions t
       LEFT JOIN journal_entries je ON je.id = t.matched_journal_id
       WHERE ${where.join(' AND ')}
       ORDER BY date(t.transaction_date) DESC, t.created_at DESC`,
      params
    );
    const totals = await db.get(
      `SELECT COUNT(*) AS total,
              SUM(CASE WHEN reconciliation_status = 'matched' THEN 1 ELSE 0 END) AS matched,
              SUM(CASE WHEN reconciliation_status != 'matched' THEN 1 ELSE 0 END) AS unmatched,
              COALESCE(SUM(debit), 0) AS debits,
              COALESCE(SUM(credit), 0) AS credits
       FROM bank_statement_transactions
       WHERE property_id = ? AND bank_account_id = ?
         AND date(transaction_date) BETWEEN date(?) AND date(?)`,
      [propertyId(req), account.id, from, to]
    );
    res.json({
      success: true,
      from,
      to,
      account: { id: account.id, bank_name: account.bank_name, account_last4: account.account_last4 },
      transactions,
      totals: {
        total: Number(totals.total) || 0,
        matched: Number(totals.matched) || 0,
        unmatched: Number(totals.unmatched) || 0,
        debits: accounting.money(totals.debits),
        credits: accounting.money(totals.credits)
      }
    });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// Accepts CSV text. The file is small, so it travels in the JSON body and does
// not need a multipart upload dependency.
router.post('/imports', authenticateToken, requireRoles(...EDIT_ROLES), async (req, res) => {
  try {
    const body = req.body || {};
    if (!body.bank_account_id) {
      return res.status(400).json({ success: false, error: 'Choose a bank account' });
    }
    if (!body.csv || String(body.csv).trim().length < 5) {
      return res.status(400).json({ success: false, error: 'Paste the statement CSV or choose a file.' });
    }
    const result = await db.transaction((conn) => bank.importStatement(conn, {
      propertyId: propertyId(req),
      bankAccountId: body.bank_account_id,
      filename: body.filename || null,
      csv: body.csv,
      userId: req.user.id
    }));
    await logAudit({
      propertyId: propertyId(req),
      userId: req.user.id,
      action: 'accounting.bank_statement_imported',
      entityType: 'bank_statement_import',
      entityId: result.import_id,
      details: { imported: result.rows_imported, skipped: result.rows_skipped },
      req
    });
    res.status(201).json({
      success: true,
      message: `${result.rows_imported} transactions imported, ${result.rows_skipped} already present.`,
      ...result
    });
  } catch (err) {
    res.status(400).json({ success: false, error: err.message });
  }
});

router.post('/accounts/:id/match', authenticateToken, requireRoles(...EDIT_ROLES), async (req, res) => {
  try {
    const { from, to } = range(req);
    const result = await db.transaction((conn) => bank.autoMatch(conn, {
      propertyId: propertyId(req),
      bankAccountId: req.params.id,
      from,
      to
    }));
    await logAudit({
      propertyId: propertyId(req),
      userId: req.user.id,
      action: 'accounting.bank_auto_matched',
      entityType: 'bank_account',
      entityId: req.params.id,
      details: result,
      req
    });
    res.json({
      success: true,
      message: `${result.matched} of ${result.total} bank lines matched automatically.`,
      ...result
    });
  } catch (err) {
    res.status(400).json({ success: false, error: err.message });
  }
});

router.post('/transactions/:id/match', authenticateToken, requireRoles(...EDIT_ROLES), async (req, res) => {
  try {
    const journalId = (req.body || {}).journal_id;
    if (!journalId) return res.status(400).json({ success: false, error: 'Choose a voucher to match' });
    const result = await db.transaction((conn) => bank.matchManual(conn, {
      propertyId: propertyId(req),
      transactionId: req.params.id,
      journalId
    }));
    res.json({ success: true, message: 'Bank line matched', ...result });
  } catch (err) {
    res.status(400).json({ success: false, error: err.message });
  }
});

router.post('/transactions/:id/unmatch', authenticateToken, requireRoles(...EDIT_ROLES), async (req, res) => {
  try {
    const result = await db.transaction((conn) => bank.unmatch(conn, {
      propertyId: propertyId(req),
      transactionId: req.params.id
    }));
    res.json({ success: true, message: 'Bank line unmatched', ...result });
  } catch (err) {
    res.status(400).json({ success: false, error: err.message });
  }
});

router.post('/reconciliations', authenticateToken, requireRoles(...EDIT_ROLES), async (req, res) => {
  try {
    const body = req.body || {};
    if (!body.bank_account_id) {
      return res.status(400).json({ success: false, error: 'Choose a bank account' });
    }
    const date = validDate(body.date) ? body.date : new Date().toISOString().slice(0, 10);
    const result = await db.transaction((conn) => bank.confirmReconciliation(conn, {
      propertyId: propertyId(req),
      bankAccountId: body.bank_account_id,
      importId: body.import_id || null,
      date,
      openingBalance: body.opening_balance || 0,
      closingBalance: body.closing_balance || 0,
      userId: req.user.id
    }));
    await logAudit({
      propertyId: propertyId(req),
      userId: req.user.id,
      action: 'accounting.bank_reconciled',
      entityType: 'bank_reconciliation',
      entityId: result.id,
      details: { date, matched: result.matched_count, unmatched: result.unmatched_count },
      req
    });
    res.status(201).json({
      success: true,
      message: `Reconciliation confirmed: ${result.matched_count} matched, ${result.unmatched_count} open.`,
      ...result
    });
  } catch (err) {
    res.status(400).json({ success: false, error: err.message });
  }
});

router.get('/reconciliations', authenticateToken, requireRoles(...VIEW_ROLES), async (req, res) => {
  try {
    const rows = await db.all(
      `SELECT r.*, b.bank_name, b.account_last4
       FROM bank_reconciliations r
       JOIN bank_accounts b ON b.id = r.bank_account_id
       WHERE r.property_id = ?
       ORDER BY date(r.reconciliation_date) DESC, r.created_at DESC
       LIMIT 100`,
      [propertyId(req)]
    );
    res.json({ success: true, reconciliations: rows });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

module.exports = router;
