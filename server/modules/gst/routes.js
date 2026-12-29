// GST working papers for India.
//
// These reports read the tax already stored on each invoice and expense. They
// are working papers for the accountant to review and file; the app never files
// a return and never claims that a return is filed.

const express = require('express');
const router = express.Router();
const db = require('../../config/database');
const { authenticateToken, requireRoles } = require('../../middleware/auth');

const GST_ROLES = ['admin', 'general_manager', 'accountant'];

function validDate(value) {
  return /^\d{4}-\d{2}-\d{2}$/.test(String(value || ''));
}

function money(value) {
  return Math.round((Number(value) + Number.EPSILON) * 100) / 100;
}

function monthStart() {
  return `${new Date().toISOString().slice(0, 7)}-01`;
}

function range(req) {
  const from = validDate(req.query.from) ? req.query.from : monthStart();
  const to = validDate(req.query.to) ? req.query.to : new Date().toISOString().slice(0, 10);
  return { from, to };
}

function csvCell(value) {
  const text = value === null || value === undefined ? '' : String(value);
  return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

function toCsv(headers, rows) {
  const lines = [headers.map(csvCell).join(',')];
  for (const row of rows) lines.push(row.map(csvCell).join(','));
  return `${lines.join('\r\n')}\r\n`;
}

function sendCsv(res, filename, content) {
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
  // The byte-order mark makes Excel read the file as UTF-8. Without it, rupee
  // signs and Indian names can arrive as broken characters.
  res.send(`\uFEFF${content}`);
}

// GSTR-1 working papers use a day-first date. Excel also needs a real date
// value, not a timestamp with a time zone.
function exportDate(value) {
  const text = String(value || '').trim();
  const match = text.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (match) return `${match[3]}/${match[2]}/${match[1]}`;
  return text;
}

async function salesRows(propertyId, from, to) {
  return db.all(
    `SELECT i.id, i.invoice_number, i.invoice_date, i.subtotal, i.cgst_amount, i.sgst_amount,
            i.igst_amount, i.total_tax, i.grand_total, i.place_of_supply, i.tax_breakdown,
            i.invoice_type, i.document_type, i.billing_mode, i.paid_amount, i.balance_due,
            COALESCE(g.first_name || ' ' || COALESCE(g.last_name, ''), g.company_name, 'Guest') AS guest_name,
            g.company_name, g.gstin AS guest_gstin, g.address AS guest_address,
            g.city AS guest_city, g.state AS guest_state,
            p.state AS hotel_state
     FROM invoices i
     LEFT JOIN guests g ON g.id = i.guest_id
     LEFT JOIN properties p ON p.id = i.property_id
     WHERE i.property_id = ? AND i.status != 'cancelled'
       AND date(i.invoice_date) BETWEEN date(?) AND date(?)
     ORDER BY date(i.invoice_date) ASC, i.invoice_number ASC`,
    [propertyId, from, to]
  );
}

// Taxable value is the invoice subtotal minus any tax line, read from the saved
// tax snapshot so an old invoice keeps its original rate.
function taxableOf(invoice) {
  const total = money(invoice.grand_total);
  return money(total - Number(invoice.total_tax || 0));
}

// A Without GST bill is a valid guest bill and stays in general accounting,
// but it is not a GST tax invoice. GST returns show it separately and never
// count it in taxable supplies or GST payable.
function isWithoutGst(invoice) {
  return String((invoice && invoice.billing_mode) || '').toLowerCase() === 'without_gst';
}

router.get('/summary', authenticateToken, requireRoles(...GST_ROLES), async (req, res) => {
  try {
    const { from, to } = range(req);
    const id = req.user.property_id;
    const sales = await salesRows(id, from, to);
    const purchases = await db.all(
      `SELECT * FROM hotel_expenses
       WHERE property_id = ? AND status = 'posted'
         AND date(expense_date) BETWEEN date(?) AND date(?)`,
      [id, from, to]
    );

    const gstSales = sales.filter(row => !isWithoutGst(row));
    const withoutGstSales = sales.filter(isWithoutGst);
    const withoutGstTurnover = money(withoutGstSales.reduce((sum, row) => sum + Number(row.grand_total || 0), 0));

    const output = gstSales.reduce((acc, row) => ({
      taxable_value: money(acc.taxable_value + taxableOf(row)),
      cgst: money(acc.cgst + Number(row.cgst_amount || 0)),
      sgst: money(acc.sgst + Number(row.sgst_amount || 0)),
      igst: money(acc.igst + Number(row.igst_amount || 0)),
      total_tax: money(acc.total_tax + Number(row.total_tax || 0)),
      invoice_total: money(acc.invoice_total + Number(row.grand_total || 0))
    }), { taxable_value: 0, cgst: 0, sgst: 0, igst: 0, total_tax: 0, invoice_total: 0 });

    const input = purchases.reduce((acc, row) => {
      const tax = money(row.tax_amount || 0);
      const half = money(tax / 2);
      return {
        taxable_value: money(acc.taxable_value + Number(row.amount || 0)),
        cgst: money(acc.cgst + half),
        sgst: money(acc.sgst + (tax - half)),
        total_tax: money(acc.total_tax + tax)
      };
    }, { taxable_value: 0, cgst: 0, sgst: 0, total_tax: 0 });

    const property = await db.get('SELECT name, gstin, state FROM properties WHERE id = ?', [id]);

    res.json({
      success: true,
      from,
      to,
      property,
      output,
      input,
      net_payable: money(output.total_tax - input.total_tax),
      invoice_count: gstSales.length,
      expense_count: purchases.length,
      without_gst_invoice_count: withoutGstSales.length,
      without_gst_turnover: withoutGstTurnover,
      note: 'Working paper for review. This report does not file a GST return. Without GST bills stay in general accounting but are excluded from GST tax totals.'
    });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

router.get('/sales-register', authenticateToken, requireRoles(...GST_ROLES), async (req, res) => {
  try {
    const { from, to } = range(req);
    const rows = await salesRows(req.user.property_id, from, to);
    const register = rows.map(row => ({
      invoice_number: row.invoice_number,
      invoice_date: row.invoice_date,
      guest_name: row.guest_name,
      guest_gstin: row.guest_gstin,
      place_of_supply: row.place_of_supply,
      taxable_value: taxableOf(row),
      cgst: money(row.cgst_amount),
      sgst: money(row.sgst_amount),
      igst: money(row.igst_amount),
      total_tax: money(row.total_tax),
      invoice_total: money(row.grand_total)
    }));
    res.json({ success: true, from, to, invoices: register, count: register.length });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

router.get('/purchase-register', authenticateToken, requireRoles(...GST_ROLES), async (req, res) => {
  try {
    const { from, to } = range(req);
    const rows = await db.all(
      `SELECT e.expense_date, e.vendor, e.description, e.category, e.amount, e.tax_amount,
              e.payment_mode, e.reference
       FROM hotel_expenses e
       WHERE e.property_id = ? AND e.status = 'posted'
         AND date(e.expense_date) BETWEEN date(?) AND date(?)
       ORDER BY date(e.expense_date) ASC`,
      [req.user.property_id, from, to]
    );
    const purchases = rows.map(row => {
      const tax = money(row.tax_amount);
      return {
        purchase_date: row.expense_date,
        supplier: row.vendor || '—',
        description: row.description,
        category: row.category,
        taxable_value: money(row.amount),
        cgst: money(tax / 2),
        sgst: money(tax - tax / 2),
        total_tax: tax,
        total: money(Number(row.amount) + tax),
        payment_mode: row.payment_mode,
        reference: row.reference
      };
    });
    res.json({ success: true, from, to, purchases, count: purchases.length });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// Rate-wise summary. Room and restaurant supplies carry SAC 9963 in the
// working paper; the hotel can map other services later.
router.get('/hsn-summary', authenticateToken, requireRoles(...GST_ROLES), async (req, res) => {
  try {
    const { from, to } = range(req);
    const sales = (await salesRows(req.user.property_id, from, to)).filter(row => !isWithoutGst(row));
    const byRate = new Map();
    for (const invoice of sales) {
      let breakdown = [];
      try { breakdown = JSON.parse(invoice.tax_breakdown || '[]'); } catch (err) { breakdown = []; }
      if (!breakdown.length) {
        breakdown = [{ tax_rate: 0, taxable_value: taxableOf(invoice), tax_amount: Number(invoice.total_tax || 0) }];
      }
      for (const line of breakdown) {
        const rate = Number(line.tax_rate || 0);
        const key = String(rate);
        const current = byRate.get(key) || { tax_rate: rate, taxable_value: 0, cgst: 0, sgst: 0, total_tax: 0 };
        current.taxable_value = money(current.taxable_value + Number(line.taxable_value || 0));
        current.cgst = money(current.cgst + Number(line.cgst || 0));
        current.sgst = money(current.sgst + Number(line.sgst || 0));
        current.total_tax = money(current.total_tax + Number(line.tax_amount || 0));
        byRate.set(key, current);
      }
    }
    const rows = [...byRate.values()]
      .sort((a, b) => a.tax_rate - b.tax_rate)
      .map(row => ({ sac: '9963', ...row }));
    res.json({ success: true, from, to, rows, note: 'SAC 9963 covers hotel and restaurant service. Without GST bills are not part of GST tax totals. Review before filing.' });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

router.get('/gstr1-export', authenticateToken, requireRoles(...GST_ROLES), async (req, res) => {
  try {
    const { from, to } = range(req);
    const rows = await salesRows(req.user.property_id, from, to);
    const exportRows = [];

    for (const invoice of rows) {
      let breakdown = [];
      try { breakdown = JSON.parse(invoice.tax_breakdown || '[]'); } catch (err) { breakdown = []; }
      if (!breakdown.length) {
        breakdown = [{ tax_rate: 0, taxable_value: taxableOf(invoice), tax_amount: Number(invoice.total_tax || 0) }];
      }
      const isIgst = Number(invoice.igst_amount || 0) > 0;
      const withoutGst = isWithoutGst(invoice);
      for (const line of breakdown) {
        const rate = withoutGst ? 0 : Number(line.tax_rate || 0);
        const tax = withoutGst ? 0 : money(line.tax_amount || 0);
        const cgst = isIgst ? 0 : money(tax / 2);
        const sgst = isIgst ? 0 : money(tax - cgst);
        exportRows.push([
          invoice.invoice_number,
          exportDate(invoice.invoice_date),
          withoutGst ? 'without_gst_bill' : (invoice.document_type || invoice.invoice_type || 'tax_invoice'),
          withoutGst ? 'Without GST' : 'With GST',
          invoice.guest_gstin ? 'B2B' : 'B2C',
          invoice.guest_name,
          invoice.company_name || '',
          invoice.guest_gstin || '',
          invoice.guest_address || '',
          invoice.guest_city || '',
          invoice.guest_state || '',
          invoice.place_of_supply || '',
          '9963',
          rate.toFixed(2),
          money(line.taxable_value !== undefined ? line.taxable_value : taxableOf(invoice)).toFixed(2),
          isIgst ? '0.00' : (rate / 2).toFixed(2),
          cgst.toFixed(2),
          isIgst ? '0.00' : (rate / 2).toFixed(2),
          sgst.toFixed(2),
          isIgst ? rate.toFixed(2) : '0.00',
          isIgst ? money(tax).toFixed(2) : '0.00',
          money(tax).toFixed(2),
          money(invoice.grand_total).toFixed(2),
          money(invoice.paid_amount).toFixed(2),
          money(invoice.balance_due).toFixed(2)
        ]);
      }
    }

    const csv = toCsv(
      ['Invoice number', 'Invoice date', 'Document type', 'Bill type', 'Supply type', 'Guest', 'Company',
        'Guest GSTIN', 'Guest address', 'Guest city', 'Guest state', 'Place of supply', 'HSN/SAC',
        'Tax rate %', 'Taxable value', 'CGST rate %', 'CGST', 'SGST rate %', 'SGST',
        'IGST rate %', 'IGST', 'Total tax', 'Invoice total', 'Paid', 'Balance due'],
      exportRows
    );
    sendCsv(res, `GSTR1-working-paper-${from}-to-${to}.csv`, csv);
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

router.get('/gstr3b-export', authenticateToken, requireRoles(...GST_ROLES), async (req, res) => {
  try {
    const { from, to } = range(req);
    const id = req.user.property_id;
    const sales = await salesRows(id, from, to);
    const purchases = await db.all(
      `SELECT amount, tax_amount FROM hotel_expenses
       WHERE property_id = ? AND status = 'posted'
         AND date(expense_date) BETWEEN date(?) AND date(?)`,
      [id, from, to]
    );
    const gstSales = sales.filter(row => !isWithoutGst(row));
    const withoutGstSales = sales.filter(isWithoutGst);
    const nonGstTurnover = money(withoutGstSales.reduce((sum, row) => sum + taxableOf(row), 0));
    const outTaxable = money(gstSales.reduce((sum, row) => sum + taxableOf(row), 0));
    const outCgst = money(gstSales.reduce((sum, row) => sum + Number(row.cgst_amount || 0), 0));
    const outSgst = money(gstSales.reduce((sum, row) => sum + Number(row.sgst_amount || 0), 0));
    const outIgst = money(gstSales.reduce((sum, row) => sum + Number(row.igst_amount || 0), 0));
    const inTaxable = money(purchases.reduce((sum, row) => sum + Number(row.amount || 0), 0));
    const inTax = money(purchases.reduce((sum, row) => sum + Number(row.tax_amount || 0), 0));
    const inCgst = money(inTax / 2);
    const inSgst = money(inTax - inCgst);
    const csv = toCsv(
      ['Section', 'Taxable value', 'CGST', 'SGST', 'IGST', 'Total tax'],
      [
        ['3.1 Outward taxable supplies', outTaxable.toFixed(2), outCgst.toFixed(2), outSgst.toFixed(2), outIgst.toFixed(2), money(outCgst + outSgst + outIgst).toFixed(2)],
        ['Non-GST turnover - Without GST bills (not in GST payable)', nonGstTurnover.toFixed(2), '0.00', '0.00', '0.00', '0.00'],
        ['4 Eligible input tax credit', inTaxable.toFixed(2), inCgst.toFixed(2), inSgst.toFixed(2), '0.00', inTax.toFixed(2)],
        ['5 Net tax payable', '', money(outCgst - inCgst).toFixed(2), money(outSgst - inSgst).toFixed(2), outIgst.toFixed(2), money(outCgst + outSgst + outIgst - inTax).toFixed(2)]
      ]
    );
    sendCsv(res, `GSTR3B-working-paper-${from}-to-${to}.csv`, csv);
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

module.exports = router;
