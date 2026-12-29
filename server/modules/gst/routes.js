// GST working papers for India.
//
// These reports read the tax already stored on each invoice and expense. They
// are working papers for the accountant to review and file; the app never files
// a return and never claims that a return is filed.
//
// Rule for every GST return (GSTR-1, GSTR-2B and GSTR-3B): only supplies with
// real GST are included. Without GST bills, 0% GST sales and restaurant sales
// made while restaurant GST is disabled stay in general accounting only and
// never appear in a GST return.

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

// GSTR working papers use a day-first date. Excel also needs a real date
// value, not a timestamp with a time zone.
function exportDate(value) {
  const text = String(value || '').trim();
  const match = text.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (match) return `${match[3]}/${match[2]}/${match[1]}`;
  return text;
}

function dateOnly(value) {
  const match = String(value || '').trim().match(/^(\d{4}-\d{2}-\d{2})/);
  return match ? match[1] : '';
}

function parseTaxBreakdown(invoice) {
  try {
    const parsed = JSON.parse(invoice.tax_breakdown || '[]');
    return Array.isArray(parsed) ? parsed : [];
  } catch (err) {
    return [];
  }
}

// Taxable value is the invoice subtotal minus any tax line, read from the saved
// tax snapshot so an old invoice keeps its original rate.
function taxableOf(invoice) {
  const total = money(invoice.grand_total);
  return money(total - Number(invoice.total_tax || 0));
}

// A Without GST bill is a valid guest bill and stays in general accounting,
// but it is not a GST tax invoice and never goes into a GST return.
function isWithoutGst(invoice) {
  return String((invoice && invoice.billing_mode) || '').toLowerCase() === 'without_gst';
}

// Return only the invoice tax lines that carry real GST (rate > 0 and tax > 0).
// A mixed bill can have a room line with GST and a restaurant line with 0% GST
// when restaurant GST is disabled. The 0% line must not reach GSTR-1 or GSTR-3B.
function invoiceGstLines(invoice) {
  if (!invoice || isWithoutGst(invoice)) return [];
  const totalTax = money(invoice.total_tax || 0);
  if (!(totalTax > 0)) return [];
  let breakdown = parseTaxBreakdown(invoice);
  if (!breakdown.length) {
    const taxable = taxableOf(invoice);
    const derivedRate = taxable > 0 ? money((totalTax / taxable) * 100) : 0;
    if (derivedRate > 0) {
      breakdown = [{ tax_rate: derivedRate, taxable_value: taxable, tax_amount: totalTax }];
    }
  }
  const lines = [];
  for (const line of breakdown) {
    const rate = Number(line.tax_rate || 0);
    const tax = money(line.tax_amount);
    if (!(rate > 0) || !(tax > 0)) continue;
    lines.push({
      tax_rate: rate,
      taxable_value: money(line.taxable_value !== undefined ? line.taxable_value : 0),
      tax_amount: tax
    });
  }
  return lines;
}

async function salesRows(propertyId, from, to) {
  return db.all(
    `SELECT i.id, i.invoice_number, i.invoice_date, i.subtotal, i.cgst_amount, i.sgst_amount,
            i.igst_amount, i.total_tax, i.grand_total, i.place_of_supply, i.tax_breakdown,
            i.invoice_type, i.document_type, i.billing_mode, i.paid_amount, i.balance_due,
            COALESCE(g.first_name || ' ' || COALESCE(g.last_name, ''), g.company_name, i.customer_name, 'Guest') AS guest_name,
            COALESCE(g.company_name, i.customer_company) AS company_name,
            COALESCE(g.gstin, i.customer_gstin) AS guest_gstin,
            COALESCE(g.address, i.billing_address) AS guest_address,
            COALESCE(g.city, i.billing_city) AS guest_city,
            COALESCE(g.state, i.billing_state) AS guest_state,
            p.state AS hotel_state
     FROM invoices i
     LEFT JOIN guests g ON g.id = i.guest_id
     LEFT JOIN properties p ON p.id = i.property_id
     WHERE i.property_id = ? AND i.status != 'cancelled' AND i.invoice_type = 'tax_invoice'
       AND date(i.invoice_date) BETWEEN date(?) AND date(?)
     ORDER BY date(i.invoice_date) ASC, i.invoice_number ASC`,
    [propertyId, from, to]
  );
}

function makeSupply({ source, invoiceNumber, invoiceDate, guestName, companyName, guestGstin, guestAddress, guestCity, guestState, placeOfSupply, invoiceType, lines }) {
  const isIgst = lines.some(line => Number(line.igst || 0) > 0);
  const normalizedLines = lines.map(line => {
    const rate = Number(line.tax_rate || 0);
    const tax = money(line.tax_amount !== undefined ? line.tax_amount : (line.cgst + line.sgst + line.igst));
    if (line.igst !== undefined || line.cgst !== undefined || line.sgst !== undefined) {
      const igst = money(line.igst || 0);
      const cgst = money(line.cgst || 0);
      const sgst = money(line.sgst || 0);
      return { tax_rate: rate, taxable_value: money(line.taxable_value), cgst, sgst, igst, tax_amount: money(cgst + sgst + igst || tax) };
    }
    const cgst = isIgst ? 0 : money(tax / 2);
    const sgst = isIgst ? 0 : money(tax - cgst);
    return { tax_rate: rate, taxable_value: money(line.taxable_value), cgst, sgst, igst: isIgst ? tax : 0, tax_amount: tax };
  }).filter(line => line.tax_rate > 0 && line.tax_amount > 0);
  if (!normalizedLines.length) return null;
  const totals = normalizedLines.reduce((acc, line) => ({
    taxable_value: money(acc.taxable_value + line.taxable_value),
    cgst: money(acc.cgst + line.cgst),
    sgst: money(acc.sgst + line.sgst),
    igst: money(acc.igst + line.igst),
    total_tax: money(acc.total_tax + line.tax_amount),
    invoice_value: money(acc.invoice_value + line.taxable_value + line.tax_amount)
  }), { taxable_value: 0, cgst: 0, sgst: 0, igst: 0, total_tax: 0, invoice_value: 0 });
  return {
    source,
    invoice_number: invoiceNumber,
    invoice_date: invoiceDate,
    guest_name: guestName || 'Guest',
    company_name: companyName || '',
    guest_gstin: guestGstin || '',
    guest_address: guestAddress || '',
    guest_city: guestCity || '',
    guest_state: guestState || '',
    place_of_supply: placeOfSupply || guestState || '',
    invoice_type: invoiceType || 'tax_invoice',
    section: guestGstin ? 'B2B' : 'B2C',
    reverse_charge: 'N',
    lines: normalizedLines,
    totals
  };
}

function invoiceSupply(invoice) {
  const lines = invoiceGstLines(invoice);
  if (!lines.length) return null;
  const isIgst = Number(invoice.igst_amount || 0) > 0;
  return makeSupply({
    source: 'tax_invoice',
    invoiceNumber: invoice.invoice_number,
    invoiceDate: invoice.invoice_date,
    guestName: invoice.guest_name,
    companyName: invoice.company_name,
    guestGstin: invoice.guest_gstin,
    guestAddress: invoice.guest_address,
    guestCity: invoice.guest_city,
    guestState: invoice.guest_state,
    placeOfSupply: invoice.place_of_supply || invoice.guest_state || invoice.hotel_state || '',
    invoiceType: invoice.document_type || invoice.invoice_type || 'tax_invoice',
    lines: lines.map(line => {
      const tax = money(line.tax_amount);
      const cgst = isIgst ? 0 : money(tax / 2);
      const sgst = isIgst ? 0 : money(tax - cgst);
      return {
        tax_rate: line.tax_rate,
        taxable_value: line.taxable_value,
        cgst,
        sgst,
        igst: isIgst ? tax : 0,
        tax_amount: tax
      };
    })
  });
}

// Restaurant bills settled directly in the outlet are not guest invoices. They
// still need to enter GSTR-1 and GSTR-3B when restaurant GST is enabled and the
// bill carries real GST. Orders posted to a room are already in that guest
// invoice, so only settled direct orders are read here.
async function restaurantGstData(propertyId, from, to) {
  const orders = await db.all(
    `SELECT o.*, p.state AS hotel_state
     FROM restaurant_orders o
     LEFT JOIN properties p ON p.id = o.property_id
     WHERE o.property_id = ? AND o.status = 'settled'
       AND date(COALESCE(o.settled_at, o.created_at)) BETWEEN date(?) AND date(?)
     ORDER BY date(COALESCE(o.settled_at, o.created_at)) ASC, o.order_number ASC`,
    [propertyId, from, to]
  );
  const supplies = [];
  const nonTaxable = [];
  for (const order of orders) {
    const items = await db.all(
      "SELECT tax_rate, quantity, unit_price, tax_amount FROM order_items WHERE order_id = ? AND status != 'cancelled'",
      [order.id]
    );
    let lines = items
      .filter(item => Number(item.tax_rate || 0) > 0 && money(item.tax_amount) > 0)
      .map(item => ({
        tax_rate: Number(item.tax_rate || 0),
        taxable_value: money(Number(item.quantity || 0) * Number(item.unit_price || 0)),
        tax_amount: money(item.tax_amount)
      }));
    if (!lines.length && money(order.tax_amount) > 0) {
      const taxable = money(order.subtotal);
      const rate = taxable > 0 ? money((Number(order.tax_amount) / taxable) * 100) : 0;
      if (rate > 0) lines = [{ tax_rate: rate, taxable_value: taxable, tax_amount: money(order.tax_amount) }];
    }
    const supply = makeSupply({
      source: 'restaurant_bill',
      invoiceNumber: order.bill_number || order.order_number,
      invoiceDate: dateOnly(order.settled_at || order.created_at),
      guestName: order.guest_name || 'Walk-in Guest',
      companyName: '',
      guestGstin: '',
      guestAddress: '',
      guestCity: '',
      guestState: '',
      placeOfSupply: order.hotel_state || '',
      invoiceType: 'restaurant_bill',
      lines
    });
    if (supply) supplies.push(supply);
    else nonTaxable.push({ order_number: order.order_number, bill_number: order.bill_number, total_amount: money(order.total_amount) });
  }
  return { supplies, nonTaxable };
}

async function gstSalesData(propertyId, from, to) {
  const rows = await salesRows(propertyId, from, to);
  const supplies = [];
  const excludedInvoices = [];
  for (const row of rows) {
    const supply = invoiceSupply(row);
    if (supply) supplies.push(supply);
    else excludedInvoices.push(row);
  }
  const restaurant = await restaurantGstData(propertyId, from, to);
  supplies.push(...restaurant.supplies);
  supplies.sort((a, b) => String(a.invoice_date).localeCompare(String(b.invoice_date)) || String(a.invoice_number).localeCompare(String(b.invoice_number)));
  return {
    supplies,
    excludedInvoices,
    withoutGstInvoices: excludedInvoices.filter(isWithoutGst),
    zeroGstInvoices: excludedInvoices.filter(row => !isWithoutGst(row)),
    nonTaxableRestaurant: restaurant.nonTaxable
  };
}

// Purchases are eligible for GSTR-2B and GSTR-3B input tax credit only when the
// expense carries real input GST. A 0% GST purchase stays in accounting only.
async function eligiblePurchaseRows(propertyId, from, to) {
  const rows = await db.all(
    `SELECT e.expense_date, e.vendor, e.description, e.category, e.amount, e.tax_amount,
            e.payment_mode, e.reference
     FROM hotel_expenses e
     WHERE e.property_id = ? AND e.status = 'posted' AND e.tax_amount > 0
       AND date(e.expense_date) BETWEEN date(?) AND date(?)
     ORDER BY date(e.expense_date) ASC, e.created_at ASC`,
    [propertyId, from, to]
  );
  return rows.map(row => {
    const taxable = money(row.amount);
    const tax = money(row.tax_amount);
    const cgst = money(tax / 2);
    const sgst = money(tax - cgst);
    return {
      purchase_date: row.expense_date,
      supplier: row.vendor || '—',
      description: row.description,
      category: row.category,
      taxable_value: taxable,
      cgst,
      sgst,
      igst: 0,
      total_tax: tax,
      total: money(taxable + tax),
      payment_mode: row.payment_mode,
      reference: row.reference
    };
  });
}

function sumSupplies(supplies) {
  return supplies.reduce((acc, supply) => ({
    taxable_value: money(acc.taxable_value + supply.totals.taxable_value),
    cgst: money(acc.cgst + supply.totals.cgst),
    sgst: money(acc.sgst + supply.totals.sgst),
    igst: money(acc.igst + supply.totals.igst),
    total_tax: money(acc.total_tax + supply.totals.total_tax),
    invoice_total: money(acc.invoice_total + supply.totals.invoice_value)
  }), { taxable_value: 0, cgst: 0, sgst: 0, igst: 0, total_tax: 0, invoice_total: 0 });
}

router.get('/summary', authenticateToken, requireRoles(...GST_ROLES), async (req, res) => {
  try {
    const { from, to } = range(req);
    const id = req.user.property_id;
    const gstSales = await gstSalesData(id, from, to);
    const purchases = await eligiblePurchaseRows(id, from, to);
    const output = sumSupplies(gstSales.supplies);
    const withoutGstTurnover = money(gstSales.withoutGstInvoices.reduce((sum, row) => sum + Number(row.grand_total || 0), 0));
    const zeroGstInvoiceTurnover = money(gstSales.zeroGstInvoices.reduce((sum, row) => sum + Number(row.grand_total || 0), 0));
    const zeroGstRestaurantTurnover = money(gstSales.nonTaxableRestaurant.reduce((sum, row) => sum + Number(row.total_amount || 0), 0));
    const zeroGstTurnover = money(zeroGstInvoiceTurnover + zeroGstRestaurantTurnover);
    const zeroGstCount = gstSales.zeroGstInvoices.length + gstSales.nonTaxableRestaurant.length;

    const input = purchases.reduce((acc, row) => ({
      taxable_value: money(acc.taxable_value + row.taxable_value),
      cgst: money(acc.cgst + row.cgst),
      sgst: money(acc.sgst + row.sgst),
      total_tax: money(acc.total_tax + row.total_tax)
    }), { taxable_value: 0, cgst: 0, sgst: 0, total_tax: 0 });

    const property = await db.get('SELECT name, gstin, state FROM properties WHERE id = ?', [id]);

    res.json({
      success: true,
      from,
      to,
      property,
      output,
      input,
      net_payable: money(output.total_tax - input.total_tax),
      invoice_count: gstSales.supplies.length,
      expense_count: purchases.length,
      without_gst_invoice_count: gstSales.withoutGstInvoices.length,
      without_gst_turnover: withoutGstTurnover,
      zero_gst_invoice_count: zeroGstCount,
      zero_gst_turnover: zeroGstTurnover,
      not_in_gst_invoice_count: gstSales.withoutGstInvoices.length + zeroGstCount,
      not_in_gst_turnover: money(withoutGstTurnover + zeroGstTurnover),
      note: 'Working paper for review. This report does not file a GST return. GSTR-1, GSTR-2B and GSTR-3B include only taxable supplies, purchases and bills that carry real GST. Without GST bills, 0% GST sales and restaurant sales made with GST disabled stay in accounting only.'
    });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

router.get('/sales-register', authenticateToken, requireRoles(...GST_ROLES), async (req, res) => {
  try {
    const { from, to } = range(req);
    const data = await gstSalesData(req.user.property_id, from, to);
    const register = data.supplies.map(supply => ({
      invoice_number: supply.invoice_number,
      invoice_date: supply.invoice_date,
      guest_name: supply.guest_name,
      guest_gstin: supply.guest_gstin,
      place_of_supply: supply.place_of_supply,
      source: supply.source,
      taxable_value: supply.totals.taxable_value,
      cgst: supply.totals.cgst,
      sgst: supply.totals.sgst,
      igst: supply.totals.igst,
      total_tax: supply.totals.total_tax,
      invoice_total: supply.totals.invoice_value
    }));
    res.json({ success: true, from, to, invoices: register, count: register.length });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

router.get('/purchase-register', authenticateToken, requireRoles(...GST_ROLES), async (req, res) => {
  try {
    const { from, to } = range(req);
    const purchases = await eligiblePurchaseRows(req.user.property_id, from, to);
    res.json({ success: true, from, to, purchases, count: purchases.length });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// Rate-wise HSN/SAC summary from GST-bearing supply lines only.
router.get('/hsn-summary', authenticateToken, requireRoles(...GST_ROLES), async (req, res) => {
  try {
    const { from, to } = range(req);
    const data = await gstSalesData(req.user.property_id, from, to);
    const byRate = new Map();
    for (const supply of data.supplies) {
      for (const line of supply.lines) {
        const key = String(line.tax_rate);
        const current = byRate.get(key) || { tax_rate: line.tax_rate, taxable_value: 0, cgst: 0, sgst: 0, total_tax: 0 };
        current.taxable_value = money(current.taxable_value + line.taxable_value);
        current.cgst = money(current.cgst + line.cgst);
        current.sgst = money(current.sgst + line.sgst);
        current.total_tax = money(current.total_tax + line.tax_amount);
        byRate.set(key, current);
      }
    }
    const rows = [...byRate.values()]
      .sort((a, b) => a.tax_rate - b.tax_rate)
      .map(row => ({ sac: '9963', ...row }));
    res.json({
      success: true,
      from,
      to,
      rows,
      note: 'SAC 9963 covers hotel and restaurant service. Only GST-bearing lines are shown. Without GST bills and 0% GST sales are not part of GST returns. Review before filing.'
    });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

router.get('/gstr1-export', authenticateToken, requireRoles(...GST_ROLES), async (req, res) => {
  try {
    const { from, to } = range(req);
    const data = await gstSalesData(req.user.property_id, from, to);
    const exportRows = [];
    let totalInvoiceValue = 0;
    let totalTaxable = 0;
    let totalCgst = 0;
    let totalSgst = 0;
    let totalIgst = 0;
    for (const supply of data.supplies) {
      totalInvoiceValue = money(totalInvoiceValue + supply.totals.invoice_value);
      totalTaxable = money(totalTaxable + supply.totals.taxable_value);
      totalCgst = money(totalCgst + supply.totals.cgst);
      totalSgst = money(totalSgst + supply.totals.sgst);
      totalIgst = money(totalIgst + supply.totals.igst);
      for (const line of supply.lines) {
        exportRows.push([
          supply.section,
          supply.guest_gstin,
          supply.guest_name,
          supply.invoice_number,
          exportDate(supply.invoice_date),
          supply.totals.invoice_value.toFixed(2),
          supply.place_of_supply,
          'N',
          supply.invoice_type === 'restaurant_bill' ? 'Restaurant Bill' : 'Regular',
          line.tax_rate.toFixed(2),
          line.taxable_value.toFixed(2),
          '0.00',
          line.cgst.toFixed(2),
          line.sgst.toFixed(2),
          line.igst.toFixed(2)
        ]);
      }
    }
    exportRows.push([
      'TOTAL', '', '', '', '', totalInvoiceValue.toFixed(2), '', '', '', '',
      totalTaxable.toFixed(2), '0.00', totalCgst.toFixed(2), totalSgst.toFixed(2), totalIgst.toFixed(2)
    ]);
    const csv = toCsv(
      ['Section', 'GSTIN/UIN', 'Receiver Name', 'Invoice Number', 'Invoice Date', 'Invoice Value',
        'Place of Supply', 'Reverse Charge', 'Invoice Type', 'Rate', 'Taxable Value', 'Cess',
        'CGST', 'SGST', 'IGST'],
      exportRows
    );
    sendCsv(res, `GSTR1-working-paper-${from}-to-${to}.csv`, csv);
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

async function sendGstr2b(req, res) {
  const { from, to } = range(req);
  const purchases = await eligiblePurchaseRows(req.user.property_id, from, to);
  const totals = purchases.reduce((acc, row) => ({
    taxable_value: money(acc.taxable_value + row.taxable_value),
    cgst: money(acc.cgst + row.cgst),
    sgst: money(acc.sgst + row.sgst),
    igst: money(acc.igst + row.igst),
    total_tax: money(acc.total_tax + row.total_tax)
  }), { taxable_value: 0, cgst: 0, sgst: 0, igst: 0, total_tax: 0 });
  const rows = purchases.map(row => [
    'ITC Available - Inward Supplies',
    '',
    row.supplier,
    row.reference || '',
    exportDate(row.purchase_date),
    row.category || '',
    row.description || '',
    row.taxable_value.toFixed(2),
    row.igst.toFixed(2),
    row.cgst.toFixed(2),
    row.sgst.toFixed(2),
    '0.00',
    row.total_tax.toFixed(2),
    'Yes'
  ]);
  rows.push([
    'TOTAL', '', '', '', '', '', '', totals.taxable_value.toFixed(2), totals.igst.toFixed(2),
    totals.cgst.toFixed(2), totals.sgst.toFixed(2), '0.00', totals.total_tax.toFixed(2), ''
  ]);
  const csv = toCsv(
    ['Section', 'Supplier GSTIN', 'Supplier / Vendor', 'Supplier Invoice / Reference', 'Invoice Date',
      'Expense Category', 'Description', 'Taxable Value', 'IGST', 'CGST', 'SGST', 'Cess',
      'Total Tax', 'ITC Availability'],
    rows
  );
  sendCsv(res, `GSTR2B-working-paper-${from}-to-${to}.csv`, csv);
}

router.get('/gstr2b-export', authenticateToken, requireRoles(...GST_ROLES), async (req, res) => {
  try {
    await sendGstr2b(req, res);
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// GSTR-2 is the old purchase return. Keep this alias so old links download the
// same clean input tax working paper as GSTR-2B.
router.get('/gstr2-export', authenticateToken, requireRoles(...GST_ROLES), async (req, res) => {
  try {
    await sendGstr2b(req, res);
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

router.get('/gstr3b-export', authenticateToken, requireRoles(...GST_ROLES), async (req, res) => {
  try {
    const { from, to } = range(req);
    const id = req.user.property_id;
    const data = await gstSalesData(id, from, to);
    const purchases = await eligiblePurchaseRows(id, from, to);
    const out = sumSupplies(data.supplies);
    const input = purchases.reduce((acc, row) => ({
      taxable_value: money(acc.taxable_value + row.taxable_value),
      cgst: money(acc.cgst + row.cgst),
      sgst: money(acc.sgst + row.sgst),
      igst: money(acc.igst + row.igst),
      total_tax: money(acc.total_tax + row.total_tax)
    }), { taxable_value: 0, cgst: 0, sgst: 0, igst: 0, total_tax: 0 });
    const zero = '0.00';
    const netCgst = money(out.cgst - input.cgst);
    const netSgst = money(out.sgst - input.sgst);
    const netIgst = money(out.igst - input.igst);
    const csv = toCsv(
      ['Section', 'Taxable Value', 'CGST', 'SGST', 'IGST', 'Cess', 'Total Tax'],
      [
        ['3.1(a) Outward taxable supplies (other than zero rated, nil rated and exempted)', out.taxable_value.toFixed(2), out.cgst.toFixed(2), out.sgst.toFixed(2), out.igst.toFixed(2), zero, out.total_tax.toFixed(2)],
        ['3.1(b) Outward taxable supplies (zero rated)', zero, zero, zero, zero, zero, zero],
        ['3.1(c) Other outward supplies (nil rated, exempted)', zero, zero, zero, zero, zero, zero],
        ['3.1(d) Inward supplies (liable to reverse charge)', zero, zero, zero, zero, zero, zero],
        ['3.1(e) Non-GST outward supplies', zero, zero, zero, zero, zero, zero],
        ['4A(5) Eligible input tax credit - All other ITC', input.taxable_value.toFixed(2), input.cgst.toFixed(2), input.sgst.toFixed(2), input.igst.toFixed(2), zero, input.total_tax.toFixed(2)],
        ['5 Net tax payable', '', netCgst.toFixed(2), netSgst.toFixed(2), netIgst.toFixed(2), zero, money(netCgst + netSgst + netIgst).toFixed(2)]
      ]
    );
    sendCsv(res, `GSTR3B-working-paper-${from}-to-${to}.csv`, csv);
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

module.exports = router;
