// Generate Bill without checkout. These routes only read the ledger and save an
// immutable bill snapshot. They never change stay, room, folio or checkout state.
const express = require('express');
const router = express.Router();
const db = require('../../config/database');
const { authenticateToken, requireRoles } = require('../../middleware/auth');
const { logAudit } = require('../../middleware/audit');
const bills = require('../../services/generate-bill');
const { sendInvoicePdf } = require('../../services/pdf');

const BILL_ROLES = ['admin', 'general_manager', 'front_desk', 'cashier'];

async function generateBillEnabled(propertyId) {
  const prop = await db.get('SELECT generate_bill_enabled FROM properties WHERE id = ?', [propertyId]);
  return !prop || Number(prop.generate_bill_enabled === 0) !== 1;
}

function cleanScope(value) {
  const scope = String(value || '').trim().toLowerCase();
  return ['stay', 'reservation', 'group', 'folio'].includes(scope) ? scope : null;
}

router.get('/preview', authenticateToken, requireRoles(...BILL_ROLES), async (req, res) => {
  try {
    const scope = cleanScope(req.query.scope);
    const id = String(req.query.id || '').trim();
    if (!scope || !id) return res.status(400).json({ success: false, error: 'Choose a booking or folio to bill.' });
    const bill = await bills.previewBill(db, { scope, id, propertyId: req.user.property_id });
    if (!bill) return res.status(404).json({ success: false, error: 'Booking or folio not found for this property.' });
    res.json({ success: true, preview: bill });
  } catch (err) {
    res.status(err.statusCode || 400).json({ success: false, error: err.message });
  }
});

router.get('/history', authenticateToken, requireRoles(...BILL_ROLES), async (req, res) => {
  try {
    const scope = cleanScope(req.query.scope);
    const id = String(req.query.id || '').trim();
    if (!scope || !id) return res.status(400).json({ success: false, error: 'Choose a booking or folio.' });
    const history = await bills.listGeneratedBills(db, { scope, id, propertyId: req.user.property_id });
    res.json({ success: true, bills: history });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

router.post('/generate', authenticateToken, requireRoles(...BILL_ROLES), async (req, res) => {
  try {
    if (!(await generateBillEnabled(req.user.property_id))) {
      return res.status(403).json({ success: false, error: 'Generate Bill option is disabled in Settings.' });
    }
    const scope = cleanScope(req.body.scope);
    const id = String(req.body.id || '').trim();
    if (!scope || !id) return res.status(400).json({ success: false, error: 'Choose a booking or folio to bill.' });
    const result = await db.transaction(async (conn) => bills.generateBill(conn, {
      scope,
      id,
      propertyId: req.user.property_id,
      userId: req.user.id
    }));
    if (!result) return res.status(404).json({ success: false, error: 'Booking or folio not found for this property.' });

    if (!result.duplicate) {
      await logAudit({
        propertyId: req.user.property_id,
        userId: req.user.id,
        action: 'GENERATE_BILL_WITHOUT_CHECKOUT',
        entityType: scope,
        entityId: id,
        details: {
          bill_id: result.bill.id,
          bill_number: result.bill.invoice_number,
          grand_total: result.bill.grand_total,
          paid_amount: result.bill.paid_amount,
          balance_due: result.bill.balance_due,
          is_tax_invoice: result.bill.is_tax_invoice
        },
        req
      });
    }

    res.json({
      success: true,
      duplicate: result.duplicate,
      message: result.duplicate
        ? `No new charges or payments since bill ${result.bill.invoice_number}. The existing bill is unchanged.`
        : `Bill ${result.bill.invoice_number} generated. The guest remains checked in.`,
      bill: result.bill
    });
  } catch (err) {
    res.status(err.statusCode || 400).json({ success: false, error: err.message });
  }
});

router.get('/:id/pdf', authenticateToken, requireRoles(...BILL_ROLES), async (req, res) => {
  try {
    const bill = await bills.getGeneratedBill(db, req.params.id, req.user.property_id);
    if (!bill) return res.status(404).json({ success: false, error: 'Bill not found for this property.' });
    await sendInvoicePdf(res, bill, `${bill.invoice_number || 'guest-bill'}.pdf`);
  } catch (err) {
    if (!res.headersSent) res.status(500).json({ success: false, error: err.message });
  }
});

module.exports = router;
