// PDF documents for guest-facing bills.
//
// The built-in Helvetica fonts use WinAnsi encoding, which does not contain the
// Indian rupee sign. Documents therefore use the unambiguous "Rs." prefix.

const PDFDocument = require('pdfkit');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..');
const PAGE_MARGIN = 40;
const CONTENT_WIDTH = 515;
const TABLE_COLUMNS = [
  { key: 'description', label: 'Description', width: 175, align: 'left' },
  { key: 'hsn', label: 'HSN/SAC', width: 55, align: 'left' },
  { key: 'quantity', label: 'Qty', width: 35, align: 'right' },
  { key: 'rate', label: 'Rate', width: 60, align: 'right' },
  { key: 'tax_rate', label: 'GST %', width: 40, align: 'right' },
  { key: 'tax', label: 'Tax', width: 60, align: 'right' },
  { key: 'amount', label: 'Amount', width: 90, align: 'right' }
];

function text(value) {
  if (value === null || value === undefined) return '';
  return String(value).replace(/\u20b9/g, 'Rs. ');
}

function money(value) {
  return `Rs. ${(Number(value) || 0).toFixed(2)}`;
}

// Bills print dates as DD/MM/YYYY (09/12/2026). The stored value stays ISO so
// sorting and reports are unaffected.
function formatDate(value) {
  if (!value) return '';
  const raw = String(value).slice(0, 10);
  const match = raw.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) return raw;
  return `${match[3]}/${match[2]}/${match[1]}`;
}

function dateOnly(value) {
  if (!value) return formatDate(new Date().toISOString().slice(0, 10));
  return formatDate(value);
}

function tableRows(items, isRestaurant = false) {
  return (items || []).map((item) => {
    const quantity = Number(item.quantity) || 1;
    const rate = Number(item.unit_price) || 0;
    const taxAmount = Number(item.tax_amount) || 0;
    const total = item.total_amount !== undefined
      ? Number(item.total_amount) || 0
      : quantity * rate + taxAmount;
    return {
      description: text(item.description || item.item_name || 'Item'),
      hsn: text(item.hsn_sac || (isRestaurant ? '996331' : (item.department === 'restaurant' || item.department === 'room_service' ? '996331' : '996311'))),
      quantity: String(quantity),
      rate: money(rate),
      tax_rate: `${Number(item.tax_rate) || 0}%`,
      tax: money(taxAmount),
      amount: money(total)
    };
  });
}

function drawRule(doc, y) {
  doc.moveTo(PAGE_MARGIN, y).lineTo(PAGE_MARGIN + CONTENT_WIDTH, y).lineWidth(0.6).strokeColor('#cbd5e1').stroke();
}

function drawTableHeader(doc, y) {
  doc.rect(PAGE_MARGIN, y, CONTENT_WIDTH, 20).fill('#f1f5f9');
  let x = PAGE_MARGIN;
  doc.fillColor('#475569').font('Helvetica-Bold').fontSize(7);
  for (const column of TABLE_COLUMNS) {
    doc.text(column.label, x + 4, y + 6, { width: column.width - 8, align: column.align });
    x += column.width;
  }
  return y + 20;
}

function drawItemRow(doc, row, y, isLast = false) {
  let x = PAGE_MARGIN;
  const descriptionHeight = doc.font('Helvetica').fontSize(7.5)
    .heightOfString(row.description, { width: TABLE_COLUMNS[0].width - 8 });
  const rowHeight = Math.max(14, descriptionHeight + 5);

  doc.fillColor('#0f172a').font('Helvetica').fontSize(7.5);
  for (const column of TABLE_COLUMNS) {
    doc.text(row[column.key], x + 4, y + 5, {
      width: column.width - 8,
      align: column.align,
      lineBreak: column.key === 'description'
    });
    x += column.width;
  }
  if (!isLast) drawRule(doc, y + rowHeight);
  return y + rowHeight;
}

function drawMetaBlock(doc, entries, x, y, width = 215) {
  doc.font('Helvetica').fontSize(8);
  let cursor = y;
  for (const [label, value] of entries) {
    if (!value) continue;
    doc.fillColor('#64748b').text(`${label}:`, x, cursor, { width: 70, continued: false });
    doc.fillColor('#0f172a').text(text(value), x + 70, cursor, { width: width - 70 });
    // A wrapped value must push the next row down, so the guest metadata
    // never overlaps itself or the item table beneath it.
    doc.font('Helvetica').fontSize(8);
    const labelHeight = doc.heightOfString(`${label}:`, { width: 70 });
    const valueHeight = doc.heightOfString(text(value), { width: width - 70 });
    cursor += Math.max(13, Math.max(labelHeight, valueHeight) + 4);
  }
  return cursor;
}

// Resolves a stored logo_url ('/uploads/...' or '/logo.png') to a readable file.
function resolveLogoPath(logoUrl) {
  if (!logoUrl) return null;
  const raw = String(logoUrl);
  const candidates = [];
  if (path.isAbsolute(raw)) candidates.push(raw);
  const relative = raw.replace(/^[/\\]+/, '');
  // Uploads live beside the database. The database can sit outside the app
  // folder (a read-only install), so its own folder is checked first.
  if (process.env.DB_PATH) candidates.push(path.join(path.dirname(process.env.DB_PATH), relative));
  candidates.push(path.join(ROOT, 'data', relative));
  candidates.push(path.join(ROOT, 'public', relative));
  for (const candidate of candidates) {
    try {
      if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) return candidate;
    } catch (err) {
      // Ignore unreadable logo candidates and fall back to text branding.
    }
  }
  return null;
}

function newDocument() {
  return new PDFDocument({
    size: 'A4',
    bufferPages: true,
    margins: { top: PAGE_MARGIN, bottom: PAGE_MARGIN, left: PAGE_MARGIN, right: PAGE_MARGIN },
    info: { Creator: 'Nexuzy PMS', Producer: 'Nexuzy PMS' }
  });
}

const APP_FOOTER = 'Generated by Nexuzy PMS';

// Application branding belongs on every page of every bill, while the hotel's
// own logo remains the primary header branding. Stamping after the content is
// built keeps the footer out of the way and guarantees it on multi-page bills.
function stampPdfFooters(doc) {
  const range = doc.bufferedPageRange();
  for (let index = 0; index < range.count; index += 1) {
    doc.switchToPage(range.start + index);
    const bottom = doc.page.height - 52;
    doc.moveTo(PAGE_MARGIN, bottom - 8)
      .lineTo(PAGE_MARGIN + CONTENT_WIDTH, bottom - 8)
      .lineWidth(0.4)
      .strokeColor('#e2e8f0')
      .stroke();
    doc.font('Helvetica').fontSize(7).fillColor('#94a3b8')
      .text(APP_FOOTER, PAGE_MARGIN, bottom, { width: CONTENT_WIDTH - 80, align: 'left' })
      .text(`Page ${index + 1} of ${range.count}`, PAGE_MARGIN + CONTENT_WIDTH - 80, bottom, { width: 80, align: 'right' });
  }
}

function buildInvoiceDocument(doc, invoice, signatory = null, billNote = '', billTerms = '') {
  const property = invoice.property || {};
  const customer = invoice.customer || {};
  const title = invoice.document_label || 'TAX INVOICE';
  let y = PAGE_MARGIN;
  let textX = PAGE_MARGIN;

  // Hotel branding uploaded in Settings is printed on every guest document.
  const logo = invoice.logo_path || resolveLogoPath(property.logo_url);
  if (logo) {
    try {
      doc.image(logo, PAGE_MARGIN, y, { fit: [42, 42] });
      textX = PAGE_MARGIN + 50;
    } catch (err) {
      textX = PAGE_MARGIN;
    }
  }
  const headerWidth = 310 - (textX - PAGE_MARGIN);

  // Every header line can wrap on narrow widths or long hotel details. Move
  // the next line down by the real text height so address, contact and GSTIN
  // never print on top of each other when the address has two or more lines.
  const headerLine = (value, minAdvance) => {
    if (!value) return;
    doc.text(value, textX, y, { width: headerWidth });
    y += Math.max(minAdvance, doc.heightOfString(value, { width: headerWidth }) + 3);
  };
  doc.fillColor('#0f172a').font('Helvetica-Bold').fontSize(18);
  headerLine(text(property.name || 'Hotel'), 24);
  doc.font('Helvetica').fontSize(8).fillColor('#475569');
  const address = [property.address, property.city, property.state].filter(Boolean).join(', ');
  headerLine(text(address), 12);
  const contact = [
    property.phone && `Phone: ${property.phone}`,
    property.email && `Email: ${property.email}`
  ].filter(Boolean).join('  |  ');
  headerLine(text(contact), 12);
  // Optional hotel website name and URL. Each line uses the real wrapped text
  // height, so a long link or name never overlaps the GSTIN line or the table.
  const websiteName = text(String(property.website_name || '').trim());
  const websiteUrl = text(String(property.website_url || '').trim());
  if (websiteName) {
    doc.font('Helvetica').fillColor('#475569');
    headerLine(`Website: ${websiteName}`, 12);
  }
  if (websiteUrl) {
    doc.font('Helvetica').fillColor('#475569');
    headerLine(websiteUrl, 12);
  }
  doc.font('Helvetica-Bold').fillColor('#334155');
  headerLine(`GSTIN: ${text(property.gstin || 'Unregistered / Exempt')}`, 12);

  doc.roundedRect(PAGE_MARGIN + 350, PAGE_MARGIN, 165, 24, 4).fill('#eef2ff');
  doc.fillColor('#4338ca').font('Helvetica-Bold').fontSize(10)
    .text(title.toUpperCase(), PAGE_MARGIN + 350, PAGE_MARGIN + 7, { width: 165, align: 'center' });
  doc.fillColor('#475569').font('Helvetica').fontSize(8)
    .text(`Number: ${text(invoice.invoice_number || invoice.bill_number || invoice.order_number || '—')}`, PAGE_MARGIN + 350, PAGE_MARGIN + 32, { width: 165, align: 'right' })
    .text(`Date: ${dateOnly(invoice.date || invoice.settled_at)}`, PAGE_MARGIN + 350, PAGE_MARGIN + 44, { width: 165, align: 'right' });

  y = Math.max(y + 12, PAGE_MARGIN + 62);
  drawRule(doc, y);
  y += 12;

  doc.fillColor('#64748b').font('Helvetica-Bold').fontSize(7).text('BILLED TO', PAGE_MARGIN, y);
  doc.fillColor('#0f172a').font('Helvetica-Bold').fontSize(11)
    .text(text(customer.name || 'Guest'), PAGE_MARGIN, y + 11, { width: 280 });
  let customerY = y + 26;
  doc.font('Helvetica').fontSize(8).fillColor('#475569');
  if (customer.company) { doc.text(text(customer.company), PAGE_MARGIN, customerY, { width: 280 }); customerY += 11; }
  if (customer.gstin) { doc.text(`GSTIN: ${text(customer.gstin)}`, PAGE_MARGIN, customerY, { width: 280 }); customerY += 11; }
  if (customer.phone) { doc.text(`Phone: ${text(customer.phone)}`, PAGE_MARGIN, customerY, { width: 280 }); customerY += 11; }
  // Group advance bills print the organizer address when the desk filled it.
  const customerAddress = [customer.address, customer.city, customer.state].filter(Boolean).join(', ');
  if (customerAddress) {
    doc.text(text(customerAddress), PAGE_MARGIN, customerY, { width: 280 });
    customerY += Math.max(11, doc.heightOfString(text(customerAddress), { width: 280 }) + 3);
  }

  const meta = [];
  if (invoice.booking_reference) meta.push(['Booking', invoice.booking_reference]);
  if (invoice.folio_number) meta.push(['Folio', invoice.folio_number]);
  if (invoice.stay_number) meta.push(['Stay', invoice.stay_number]);
  if (invoice.order_number) meta.push(['Order', invoice.order_number]);
  if (invoice.table_number) meta.push(['Table', invoice.table_number]);
  if (invoice.room_number) meta.push(['Room', invoice.room_number]);
  if (invoice.room_category) meta.push(['Room type', invoice.room_category]);
  if (invoice.check_in_date) meta.push(['Check-in', dateOnly(invoice.check_in_date)]);
  if (invoice.check_out_date) meta.push(['Check-out', dateOnly(invoice.check_out_date)]);
  if (invoice.guest_count) meta.push(['Guests', invoice.guest_count]);
  if (invoice.place_of_supply) meta.push(['Place of supply', invoice.place_of_supply]);
  if (invoice.amendment_number) meta.push(['Amended by', invoice.amendment_number]);
  if (invoice.payment_method) meta.push(['Payment', String(invoice.payment_method).replace(/_/g, ' ')]);
  const metaEndY = drawMetaBlock(doc, meta, PAGE_MARGIN + 300, y, 215);

  // Start the item table below both the guest block and the full metadata
  // block. Generated bills carry extra fields (stay, room type, place of
  // supply), so a fixed 52px gap let the table print over those rows.
  y = Math.max(customerY, metaEndY) + 8;
  y = drawTableHeader(doc, y);
  // Discounts print as one summary line after the room total, never as item rows.
  const isDiscountItem = (item) => {
    if (!item) return false;
    if (item.department === 'discount' && !Number(item.is_transferred)) return true;
    const description = String(item.description || '').trim();
    return /^(loyalty|checkout)\s+discount/i.test(description) || /^discount$/i.test(description);
  };
  const printableItems = (invoice.items || []).filter(item => !isDiscountItem(item));
  const rows = tableRows(printableItems, Boolean(invoice.is_restaurant_bill));

  for (let index = 0; index < rows.length; index += 1) {
    if (y > doc.page.height - 64) {
      doc.addPage();
      y = PAGE_MARGIN;
      y = drawTableHeader(doc, y);
    }
    y = drawItemRow(doc, rows[index], y, index === rows.length - 1);
  }

  if (!rows.length) {
    doc.fillColor('#64748b').font('Helvetica-Oblique').fontSize(8)
      .text('No charge lines on this document.', PAGE_MARGIN, y + 8, { width: CONTENT_WIDTH, align: 'center' });
    y += 28;
  }

  // Restaurant orders are already itemised as food lines in the table above.
  // One compact reference line keeps the bill traceable without reprinting the
  // order totals and pushing the document onto a second page.
  const restaurantOrders = invoice.is_restaurant_bill ? [] : (invoice.restaurant_orders || []);
  if (restaurantOrders.length) {
    const references = restaurantOrders
      .map(order => [
        order.order_number,
        order.stay_number ? `Stay ${order.stay_number}` : null,
        order.booking_reference ? `Ref ${order.booking_reference}` : null
      ].filter(Boolean).join(' · '))
      .filter(Boolean);
    if (references.length) {
      y += 3;
      doc.fillColor('#64748b').font('Helvetica').fontSize(6.5)
        .text(`Restaurant bills: ${references.join('  |  ')}`, PAGE_MARGIN, y, { width: CONTENT_WIDTH });
      y += 11;
    }
  }

  if (y > doc.page.height - 104) {
    doc.addPage();
    y = PAGE_MARGIN;
  }

  const totalsX = PAGE_MARGIN + 300;
  const totalsWidth = CONTENT_WIDTH - 300;
  const subtotal = invoice.subtotal !== undefined ? invoice.subtotal : 0;
  const tax = invoice.total_tax !== undefined ? invoice.total_tax : (Number(invoice.cgst || 0) + Number(invoice.sgst || 0));
  const withoutGst = invoice.billing_mode === 'without_gst';
  const includingGst = invoice.billing_mode === 'including_gst';
  const grand = invoice.grand_total !== undefined ? invoice.grand_total : invoice.total_amount;
  const paid = invoice.paid_amount;
  const balance = invoice.balance_due !== undefined ? invoice.balance_due : (Number(grand) - Number(paid || 0));

  y += 7;
  const totalLine = (label, value, bold = false) => {
    doc.font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(bold ? 10 : 8)
      .fillColor(bold ? '#0f172a' : '#475569')
      .text(label, totalsX, y, { width: totalsWidth / 2, align: 'left' });
    doc.font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(bold ? 10 : 8)
      .fillColor(bold ? '#4338ca' : '#0f172a')
      .text(money(value), totalsX + totalsWidth / 2, y, { width: totalsWidth / 2, align: 'right' });
    y += bold ? 16 : 12;
  };
  const roomRent = Number(invoice.room_rent || 0);
  const totalDiscount = Math.round((
    Number(invoice.loyalty_discount || 0) +
    Number(invoice.other_discount || 0) +
    Number(invoice.discount || 0)
  ) * 100) / 100;
  if (roomRent > 0 && totalDiscount > 0.004) {
    totalLine(invoice.room_rent_label || 'Room Rent', roomRent);
    totalLine('Discount', -totalDiscount);
  }
  if (withoutGst) {
    totalLine('Subtotal (No GST)', invoice.subtotal !== undefined ? invoice.subtotal : subtotal);
  } else {
    totalLine('Taxable Value', invoice.taxable_value !== undefined ? invoice.taxable_value : subtotal);
    // CGST/SGST for an intra-state supply, IGST for an inter-state one. A bill
    // with only one of them prints only the taxes that apply.
    if (invoice.is_tax_invoice || includingGst) {
      if (Number(invoice.igst || 0) > 0) {
        totalLine('IGST', invoice.igst || 0);
      } else {
        totalLine('CGST', invoice.cgst || 0);
        totalLine('SGST', invoice.sgst || 0);
      }
    } else if (Number(tax || 0) > 0.004) {
      totalLine('GST', tax);
    }
  }
  drawRule(doc, y + 1);
  y += 7;
  totalLine('Grand Total', grand, true);
  // A checkout bill shows the advance already received and the amount still
  // payable, so the desk never enters the advance by hand.
  if (invoice.advance_paid !== undefined && Number(invoice.advance_paid) > 0) {
    // paid_amount already includes the advance, so never subtract the advance
    // again from it. Show the advance and the payment collected at checkout
    // as separate, non-overlapping amounts.
    const advancePaid = Number(invoice.advance_paid);
    totalLine('Advance Received', advancePaid);
    const paidAtCheckout = Number(paid || 0) - advancePaid;
    if (paidAtCheckout > 0.004) totalLine('Paid at Checkout', paidAtCheckout);
    totalLine('Remaining Due', balance, true);
  } else {
    if (paid !== undefined) totalLine('Amount Paid', paid);
    if (invoice.is_tax_invoice || Number(balance || 0) > 0) {
      totalLine(invoice.is_tax_invoice ? 'Balance Due' : 'Remaining Due', balance, true);
    }
  }

  if (withoutGst) {
    doc.fillColor('#64748b').font('Helvetica-Oblique').fontSize(6.5)
      .text('Without GST bill. No GST is charged on this bill.', totalsX, y + 2, { width: totalsWidth });
    y += 14;
  } else if (includingGst) {
    doc.fillColor('#64748b').font('Helvetica-Oblique').fontSize(6.5)
      .text('Room rent is inclusive of GST. GST shown is included in the room rent and not added on top. Reverse charge: No.', totalsX, y + 2, { width: totalsWidth });
    y += 22;
  } else if (invoice.is_tax_invoice) {
    doc.fillColor('#64748b').font('Helvetica').fontSize(6.5)
      .text('Reverse charge: No  |  Computer-generated tax invoice', totalsX, y + 2, { width: totalsWidth });
    y += 14;
  }

  const hasLocalTax = (invoice.items || []).some((item) => item.department === 'local_tax');
  if (hasLocalTax) {
    doc.fillColor('#64748b').font('Helvetica-Oblique').fontSize(6.5)
      .text('Local tax is a separate non-GST levy and is not included in the taxable value above.', totalsX, y + 2, { width: totalsWidth, align: 'left' });
    y += 16;
  }

  // Payment history: every advance and later payment already on record, with no
  // new payment row created by this bill.
  const paymentRows = Array.isArray(invoice.payments) ? invoice.payments : [];
  if (paymentRows.length) {
    if (y > doc.page.height - 150) {
      doc.addPage();
      y = PAGE_MARGIN;
    }
    y += 12;
    doc.fillColor('#64748b').font('Helvetica-Bold').fontSize(7)
      .text('PAYMENT HISTORY', PAGE_MARGIN, y);
    y += 11;
    for (const payment of paymentRows) {
      if (y > doc.page.height - 72) {
        doc.addPage();
        y = PAGE_MARGIN;
      }
      const label = [
        payment.receipt_number || 'Payment',
        payment.created_at ? dateOnly(payment.created_at) : null,
        String(payment.payment_method || '').replace(/_/g, ' '),
        String(payment.payment_type || '').replace(/_/g, ' ')
      ].filter(Boolean).join(' · ');
      doc.fillColor('#334155').font('Helvetica').fontSize(7.5)
        .text(text(label), PAGE_MARGIN, y, { width: CONTENT_WIDTH - 115 });
      doc.fillColor('#0f172a').font('Helvetica-Bold').fontSize(7.5)
        .text(money(payment.amount), PAGE_MARGIN + CONTENT_WIDTH - 105, y, { width: 105, align: 'right' });
      y += 11;
    }
  }

  const detailsY = y + 8;
  doc.fillColor('#64748b').font('Helvetica-Bold').fontSize(7)
    .text('PAYMENT DETAILS', PAGE_MARGIN, detailsY);
  doc.font('Helvetica').fontSize(8).fillColor('#334155');
  const bankLines = [
    property.bank_name ? `Bank: ${property.bank_name}` : null,
    property.bank_account_number ? `A/C: ${property.bank_account_number}` : null,
    property.bank_ifsc ? `IFSC: ${property.bank_ifsc}` : null,
    property.upi_id ? `UPI: ${property.upi_id}` : null
  ].filter(Boolean);
  if (bankLines.length) {
    doc.text(bankLines.join('\n'), PAGE_MARGIN, detailsY + 11, { width: 270, lineGap: 2 });
    y = Math.max(y, detailsY + 11 + bankLines.length * 11);
  } else {
    y = Math.max(y, detailsY + 11);
  }

  const signature = signatory && (signatory.path || signatory.name) ? signatory : null;

  // The hotel's own note from Settings (free text, optional) prints on every
  // bill: advance receipt, tax invoice, checkout bill and restaurant bill. A
  // note passed with the document wins, so one bill can carry its own text.
  const noteText = text(String(billNote || invoice.note || '').trim());
  let notesY = y + 14;
  if (noteText) {
    if (notesY > doc.page.height - 150) {
      doc.addPage();
      notesY = PAGE_MARGIN;
    }
    doc.fillColor('#0f172a').font('Helvetica-Bold').fontSize(7)
      .text('NOTE', PAGE_MARGIN, notesY, { width: CONTENT_WIDTH - 170 });
    doc.font('Helvetica').fontSize(7.5).fillColor('#334155');
    const noteHeight = doc.heightOfString(noteText, { width: CONTENT_WIDTH - 170 });
    doc.text(noteText, PAGE_MARGIN, notesY + 10, { width: CONTENT_WIDTH - 170 });
    notesY += 10 + noteHeight + 8;
  }

  if (invoice.disclaimer) {
    doc.fillColor('#64748b').font('Helvetica-Oblique').fontSize(7)
      .text(text(invoice.disclaimer), PAGE_MARGIN, notesY, { width: CONTENT_WIDTH - 170 });
    notesY += 12;
  }
  // Hotel terms and conditions from Settings. They print on advance bills and
  // checkout bills, and a long list is wrapped instead of cut off.
  const termsText = text(String(invoice.terms || billTerms || '').trim());
  let termsY = notesY + 8;
  if (termsText) {
    if (termsY > doc.page.height - 150) {
      doc.addPage();
      termsY = PAGE_MARGIN;
    }
    doc.fillColor('#0f172a').font('Helvetica-Bold').fontSize(7)
      .text('TERMS & CONDITIONS', PAGE_MARGIN, termsY, { width: CONTENT_WIDTH - 170 });
    doc.font('Helvetica').fontSize(6.8).fillColor('#475569');
    const termsHeight = doc.heightOfString(termsText, { width: CONTENT_WIDTH - 170 });
    doc.text(termsText, PAGE_MARGIN, termsY + 10, { width: CONTENT_WIDTH - 170, lineGap: 1 });
    termsY += 10 + termsHeight + 8;
  }

  doc.fillColor('#475569').font('Helvetica').fontSize(7)
    .text(
      signature
        ? 'Computer generated document. Signed for the hotel as shown on the right.'
        : 'Computer generated document. Valid without a physical signature.',
      PAGE_MARGIN,
      termsY,
      { width: CONTENT_WIDTH - 170 }
    );

  // The hotel's own signature block keeps its place at the bottom right. It is
  // moved to a new page rather than printed off the edge of a long bill.
  const signWidth = 150;
  const signX = PAGE_MARGIN + CONTENT_WIDTH - signWidth;
  let signTop = y + 12;
  if (signTop + 64 > doc.page.height - PAGE_MARGIN) {
    doc.addPage();
    signTop = PAGE_MARGIN + 8;
  }
  if (signature && signature.path) {
    try {
      doc.image(signature.path, signX + 5, signTop, { fit: [signWidth - 10, 34] });
    } catch (err) {
      // A missing or unreadable signature file must never block a bill.
    }
  }
  const lineY = signTop + 38;
  doc.moveTo(signX, lineY).lineTo(signX + signWidth, lineY).lineWidth(0.5).strokeColor('#94a3b8').stroke();
  doc.fillColor('#0f172a').font('Helvetica-Bold').fontSize(8)
    .text(signature && signature.name ? signature.name : 'Authorised Signatory', signX, lineY + 4, { width: signWidth, align: 'center' });
  if (signature && signature.title) {
    doc.fillColor('#64748b').font('Helvetica').fontSize(7)
      .text(signature.title, signX, lineY + 15, { width: signWidth, align: 'center' });
  }
}

// Looks up the owner/manager signature saved in Settings. Every bill, tax
// invoice, advance receipt and restaurant bill passes through this document
// builder, so one lookup covers them all, including documents whose payload
// was built before the signature existed.
async function resolveSignatory(invoice) {
  const property = invoice.property || {};
  let url = invoice.signature_url || property.signature_url || '';
  let name = String(property.signatory_name || invoice.signatory_name || '').trim();
  let title = String(property.signatory_title || invoice.signatory_title || '').trim();

  if (!url || !name) {
    try {
      const db = require('../config/database');
      const row = await db.get(
        'SELECT signature_url, signatory_name, signatory_title FROM properties ORDER BY created_at LIMIT 1'
      );
      if (row) {
        url = url || row.signature_url || '';
        name = name || String(row.signatory_name || '').trim();
        title = title || String(row.signatory_title || '').trim();
      }
    } catch (err) {
      // Documents must print even when the property row cannot be read.
    }
  }

  return { url, name, title, path: resolveLogoPath(url) };
}

// The optional bill note and terms come from Settings. They are read for every
// bill, so a document rendered from an older payload still prints the current
// note and terms.
async function resolveBillNote(invoice) {
  const property = invoice.property || {};
  const own = String(invoice.note || property.bill_note || '').trim();
  if (own) return own;
  try {
    const db = require('../config/database');
    const row = property.id
      ? await db.get('SELECT bill_note FROM properties WHERE id = ?', [property.id])
      : await db.get('SELECT bill_note FROM properties ORDER BY created_at LIMIT 1');
    return String((row && row.bill_note) || '').trim();
  } catch (err) {
    // A bill must print even when the property row cannot be read.
    return '';
  }
}

async function resolveBillTerms(invoice) {
  const property = invoice.property || {};
  const own = String(invoice.terms || property.invoice_terms || '').trim();
  if (own) return own;
  try {
    const db = require('../config/database');
    const row = property.id
      ? await db.get('SELECT invoice_terms FROM properties WHERE id = ?', [property.id])
      : await db.get('SELECT invoice_terms FROM properties ORDER BY created_at LIMIT 1');
    return String((row && row.invoice_terms) || '').trim();
  } catch (err) {
    return '';
  }
}

function generateInvoicePdf(invoice) {
  return new Promise((resolve, reject) => {
    const doc = newDocument();
    const chunks = [];
    doc.on('data', (chunk) => chunks.push(chunk));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
    try {
      const built = Promise.all([
        resolveSignatory(invoice).catch(() => null),
        resolveBillNote(invoice),
        resolveBillTerms(invoice)
      ]).then(([signatory, note, terms]) => {
        buildInvoiceDocument(doc, invoice, signatory, note, terms);
        stampPdfFooters(doc);
        doc.end();
      });
      built.catch(reject);
    } catch (err) {
      reject(err);
    }
  });
}

async function sendInvoicePdf(res, invoice, filename) {
  const buffer = await generateInvoicePdf(invoice);
  const safeName = String(filename || `invoice-${invoice.invoice_number || 'document'}.pdf`).replace(/[^a-zA-Z0-9._-]/g, '-');
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `attachment; filename="${safeName}"`);
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Content-Length', buffer.length);
  res.end(buffer);
}

module.exports = {
  generateInvoicePdf,
  sendInvoicePdf,
  formatBillDate: formatDate,
  resolveLogoPath,
  resolveSignatory,
  money,
  text
};
