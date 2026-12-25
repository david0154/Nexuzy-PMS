// Document numbering and booking document generation.
// Every externally visible number (quotation, confirmation, advance receipt,
// payment receipt, tax invoice, credit note) comes from a per-property,
// per-document-type sequence so it is unique, traceable and gap-free.

const { v4: uuidv4 } = require('uuid');
const db = require('../config/database');
const pricing = require('./pricing');

const PREFIXES = {
  booking_quotation: 'QTN',
  booking_confirmation: 'CNF',
  booking_bill: 'BILL',
  advance_receipt: 'ADV',
  payment_receipt: 'RCP',
  tax_invoice: 'INV',
  proforma: 'PRO',
  credit_note: 'CRN',
  restaurant_bill: 'RST',
  restaurant_booking: 'RBK',
  group_settlement: 'GSS'
};

function fiscalYear(date = new Date()) {
  const year = date.getMonth() + 1 >= 4 ? date.getFullYear() : date.getFullYear() - 1;
  return `${year}-${String((year + 1) % 100).padStart(2, '0')}`;
}

async function ensureSequence(conn, propertyId, documentType, prefix) {
  const id = `seq-${propertyId}-${documentType}`;
  await conn.run(
    `INSERT OR IGNORE INTO document_sequences (id, property_id, document_type, prefix, next_number, padding)
     VALUES (?, ?, ?, ?, 1, 5)`,
    [id, propertyId, documentType, prefix]
  );
  const row = await conn.get(
    'SELECT * FROM document_sequences WHERE property_id = ? AND document_type = ?',
    [propertyId, documentType]
  );
  return row;
}

const RESET_MODES = ['daily', 'monthly', 'yearly', 'never'];

// "never" keeps one running series; every other mode restarts the sequence in
// its own period, so the number never repeats inside that period.
function periodKey(mode, date = new Date()) {
  const iso = date.toISOString().slice(0, 10);
  if (mode === 'monthly') return iso.slice(0, 7);
  if (mode === 'yearly') return iso.slice(0, 4);
  if (mode === 'never') return 'all';
  return iso;
}

// The date part of PREFIX-DATE-SEQUENCE. Default is DDMMYYYY (09122026).
function datePart(format, date = new Date()) {
  const iso = date.toISOString().slice(0, 10);
  const [year, month, day] = iso.split('-');
  switch (String(format || 'DDMMYYYY').toUpperCase()) {
    case 'YYYYMMDD': return `${year}${month}${day}`;
    case 'DD-MM-YYYY': return `${day}-${month}-${year}`;
    case 'YYYY-MM-DD': return iso;
    default: return `${day}${month}${year}`;
  }
}

// Must be called inside a write transaction for gap-free numbering.
async function nextDocumentNumber(conn, propertyId, documentType, options = {}) {
  const prop = await conn.get(
    'SELECT invoice_prefix, invoice_date_format, invoice_sequence_padding, invoice_reset, invoice_start_number FROM properties WHERE id = ?',
    [propertyId]
  ).catch(() => null);

  let prefix = options.prefix || PREFIXES[documentType] || 'DOC';
  // The custom invoice number from Settings prints on every money document the
  // hotel hands to a guest: booking bill, advance receipt, payment receipt, tax
  // invoice and credit note. The default 'INV' prefix means "not customised",
  // so the document keeps its own short series (ADV, RCP, ...).
  const customPrefix = String((prop && prop.invoice_prefix) || '').trim().toUpperCase();
  const customPrefixTypes = ['tax_invoice', 'booking_bill', 'advance_receipt', 'payment_receipt', 'credit_note', 'proforma', 'group_settlement'];
  const useCustomPrefix = !options.prefix && customPrefix && customPrefix !== 'INV' && customPrefixTypes.includes(documentType);
  if (useCustomPrefix) prefix = customPrefix;

  const padding = Math.min(8, Math.max(2, Number(prop && prop.invoice_sequence_padding) || 3));
  const resetMode = RESET_MODES.includes(String(prop && prop.invoice_reset)) ? String(prop.invoice_reset) : 'daily';
  const period = periodKey(resetMode);
  const start = Math.max(1, Number(prop && prop.invoice_start_number) || 1);

  const seq = await ensureSequence(conn, propertyId, documentType, prefix);
  // A series created before the prefix was customised keeps its old prefix in
  // the row. Move it to the configured prefix so new numbers follow Settings.
  if (useCustomPrefix && String(seq.prefix || '') !== prefix) {
    await conn.run('UPDATE document_sequences SET prefix = ? WHERE id = ?', [prefix, seq.id]);
    seq.prefix = prefix;
  }
  let number = Number(seq.next_number) || 1;
  if (String(seq.period_key || '') !== period) {
    number = start;
    await conn.run(
      'UPDATE document_sequences SET next_number = ?, period_key = ? WHERE id = ?',
      [number, period, seq.id]
    );
  }

  // A number can already be on a payment or a document when a series was
  // reset, a backup was restored, or two clicks raced on the same counter.
  // Skip every used number, so payments.receipt_number (UNIQUE) never rejects
  // a receipt.
  const dateStamp = datePart(prop && prop.invoice_date_format);
  let candidate = null;
  for (let attempt = 0; attempt < 200; attempt += 1) {
    candidate = `${seq.prefix || prefix}-${dateStamp}-${String(number).padStart(padding, '0')}`;
    if (!(await numberAlreadyIssued(conn, candidate))) break;
    number += 1;
  }
  await conn.run(
    'UPDATE document_sequences SET next_number = ? WHERE id = ?',
    [number + 1, seq.id]
  );
  return candidate;
}

// True when a payment receipt or a booking document already carries the number.
async function numberAlreadyIssued(conn, number) {
  const payment = await conn.get(
    'SELECT id FROM payments WHERE receipt_number = ? LIMIT 1',
    [number]
  ).catch(() => null);
  if (payment) return true;
  const document = await conn.get(
    'SELECT id FROM booking_documents WHERE document_number = ? LIMIT 1',
    [number]
  ).catch(() => null);
  return Boolean(document);
}

async function insertDocument(conn, {
  propertyId,
  reservationId = null,
  groupId = null,
  folioId = null,
  documentType,
  documentNumber,
  version = 1,
  status = 'issued',
  deliveryStatus = 'not_sent',
  deliveryNote = null,
  payload,
  totalAmount = 0,
  balanceAmount = 0,
  issuedBy = null
}) {
  const id = uuidv4();
  await conn.run(
    `INSERT INTO booking_documents
     (id, property_id, reservation_id, group_id, folio_id, document_type, document_number,
      version, status, delivery_status, delivery_note, payload, total_amount, balance_amount, issued_by)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      id, propertyId, reservationId, groupId, folioId, documentType, documentNumber,
      version, status, deliveryStatus, deliveryNote,
      payload ? JSON.stringify(payload) : null,
      Number(totalAmount) || 0, Number(balanceAmount) || 0, issuedBy
    ]
  );
  return id;
}

async function getBookingContext(conn, reservationId) {
  const reservation = await conn.get(
    `SELECT res.*,
            g.first_name || ' ' || COALESCE(g.last_name, '') AS guest_name,
            g.first_name AS guest_first_name, g.last_name AS guest_last_name,
            g.phone AS guest_phone, g.email AS guest_email, g.address AS guest_address,
            g.city AS guest_city, g.state AS guest_state, g.country AS guest_country,
            g.gstin AS guest_gstin, g.company_name AS guest_company,
            rt.name AS room_type_name, rt.tax_rate AS room_tax_rate, rt.hsn_sac,
            r.room_number,
            p.name AS property_name, p.address AS property_address, p.city AS property_city,
            p.state AS property_state, p.gstin AS property_gstin, p.phone AS property_phone,
            p.email AS property_email, p.website_name AS property_website_name,
            p.website_url AS property_website_url, p.currency_symbol, p.logo_url,
            p.advance_bill_show_room, p.group_advance_bill_show_room,
            p.bank_name, p.bank_account_number, p.bank_ifsc, p.upi_id, p.phone_country_code
     FROM reservations res
     JOIN guests g ON res.guest_id = g.id
     JOIN room_types rt ON res.room_type_id = rt.id
     LEFT JOIN rooms r ON res.assigned_room_id = r.id
     JOIN properties p ON res.property_id = p.id
     WHERE res.id = ?`,
    [reservationId]
  );
  if (!reservation) return null;

  // Every room actually assigned to the booking, not only the primary
  // assigned_room_id, so a 2- or 3-room booking lists all of its rooms.
  const allocatedRooms = await conn.all(
    `SELECT DISTINCT rm.room_number, rm.ac_type, rm.cooling_capability FROM room_allocations ra
     JOIN rooms rm ON rm.id = ra.room_id
     WHERE ra.reservation_id = ? AND ra.allocation_status IN ('assigned', 'checked_in')
     ORDER BY rm.room_number COLLATE NOCASE`,
    [reservationId]
  ).catch(() => []);
  const roomNumbers = allocatedRooms.map(row => row.room_number).filter(Boolean);
  reservation.room_numbers = roomNumbers.length ? roomNumbers.join(', ') : (reservation.room_number || null);
  reservation.allocated_rooms = roomNumbers;

  // AC / Non-AC on a bill is the type the guest booked and paid for. A room set
  // to Both keeps 'ac' as its own default, so reading the room alone printed
  // 'AC' on a Non-AC booking. The booked choice wins when the room can serve it.
  const bookedAc = pricing.normalizeAcType(reservation.ac_preference);
  const sellingAcFor = (row) => {
    const capability = pricing.normalizeCoolingCapability(row.cooling_capability, row.ac_type);
    if (bookedAc && pricing.capabilitySupports(capability, bookedAc)) return bookedAc;
    return pricing.normalizeAcType(row.ac_type) || 'ac';
  };
  const roomTypes = allocatedRooms.map(sellingAcFor);
  const acTypes = [...new Set(roomTypes)];
  // A booking that is not assigned yet still prints the type its rate is for.
  if (!acTypes.length && bookedAc) acTypes.push(bookedAc);
  reservation.ac_type = acTypes.length === 1 ? acTypes[0] : (acTypes.length > 1 ? 'mixed' : '');
  reservation.ac_label = reservation.ac_type === 'non_ac'
    ? 'Non-AC'
    : (reservation.ac_type === 'ac'
      ? 'AC'
      : (reservation.ac_type === 'mixed' ? 'AC + Non-AC' : ''));
  reservation.room_details = allocatedRooms.map(row => {
    const selling = sellingAcFor(row);
    return {
      room_number: row.room_number,
      ac_type: selling,
      ac_label: pricing.acLabel(selling)
    };
  });

  const payments = await conn.all(
         `SELECT p.*,
             (SELECT bd.id FROM booking_documents bd WHERE bd.document_number = p.receipt_number AND bd.reservation_id = p.reservation_id LIMIT 1) AS receipt_document_id
      FROM payments p
      WHERE p.reservation_id = ? AND COALESCE(p.status, 'posted') = 'posted'
      ORDER BY p.created_at ASC`,
    [reservationId]
  );
  const refunds = await conn.all(
    'SELECT * FROM payment_refunds WHERE reservation_id = ? ORDER BY created_at ASC',
    [reservationId]
  ).catch(() => []);

  const nights = Math.max(1, Math.round(
    (new Date(reservation.check_out_date) - new Date(reservation.check_in_date)) / 86400000
  ));
  const advance = payments
    .filter(p => p.payment_type === 'advance_deposit')
    .reduce((sum, p) => sum + Number(p.amount || 0), 0);
  const refunded = refunds.reduce((sum, r) => sum + Number(r.amount || 0), 0);
  const total = Number(reservation.total_amount) ||
    (Number(reservation.rate_per_night) * nights);

  return {
    reservation,
    payments,
    refunds,
    nights,
    totals: {
      total_amount: total,
      advance_received: advance,
      refunded,
      net_advance: advance - refunded,
      balance_due: total - advance + refunded
    }
  };
}

async function buildBookingDocumentPayload(conn, reservationId, documentType) {
  const ctx = await getBookingContext(conn, reservationId);
  if (!ctx) throw new Error('Reservation not found');
  const r = ctx.reservation;
  const docLabel = {
    booking_quotation: 'BOOKING QUOTATION / PRO FORMA ESTIMATE',
    booking_confirmation: 'BOOKING CONFIRMATION',
    proforma: 'PRO FORMA INVOICE'
  }[documentType] || 'BOOKING DOCUMENT';

  return {
    document_label: docLabel,
    is_tax_invoice: false,
    disclaimer: documentType === 'booking_confirmation'
      ? 'This confirmation records reservation conditions. It is not a tax invoice and does not by itself acknowledge payment.'
      : 'This is an estimate only. It is not a tax invoice and is not proof of payment.',
    property: {
      name: r.property_name,
      address: r.property_address,
      city: r.property_city,
      state: r.property_state,
      gstin: r.property_gstin,
      phone: r.property_phone,
      email: r.property_email,
      website_name: r.property_website_name || null,
      website_url: r.property_website_url || null,
      logo_url: r.logo_url
    },
    guest: {
      name: r.guest_name,
      phone: r.guest_phone,
      email: r.guest_email,
      gstin: r.guest_gstin,
      company: r.guest_company,
      address: r.guest_address || null,
      city: r.guest_city || null,
      state: r.guest_state || null,
      country: r.guest_country || null
    },
    booking: {
      reference: r.booking_reference,
      status: r.status,
      check_in_date: r.check_in_date,
      check_out_date: r.check_out_date,
      nights: ctx.nights,
      room_type: r.room_type_name,
      ac_type: r.ac_type || null,
      ac_label: r.ac_label || '',
      room_number: r.room_numbers || r.room_number,
      adults: r.adult_count,
      children: r.child_count,
      rate_per_night: r.rate_per_night,
      rate_plan: r.rate_plan,
      special_requests: r.special_requests
    },
    price_summary: {
      room_charge_label: `Room rent${r.ac_label ? ` (${r.ac_label})` : ''}`,
      room_total: Number(r.rate_per_night) * ctx.nights,
      taxes: Math.max(0, ctx.totals.total_amount - Number(r.rate_per_night) * ctx.nights),
      total_amount: ctx.totals.total_amount,
      advance_required: Number(r.advance_required || 0),
      advance_received: ctx.totals.advance_received,
      balance_due: ctx.totals.balance_due,
      currency_symbol: r.currency_symbol || '₹'
    },
    cancellation_policy: {
      summary: 'Advance refunds and forfeiture follow the property cancellation policy and require authorised approval.',
      advance_due_date: r.advance_due_date || null
    },
    payments: ctx.payments.map(p => ({
      receipt_number: p.receipt_number,
      amount: p.amount,
      payment_method: p.payment_method,
      payment_type: p.payment_type,
      created_at: p.created_at
    })),
    contact: {
      phone: r.property_phone,
      email: r.property_email
    }
  };
}

module.exports = {
  PREFIXES,
  fiscalYear,
  ensureSequence,
  nextDocumentNumber,
  insertDocument,
  getBookingContext,
  buildBookingDocumentPayload
};
