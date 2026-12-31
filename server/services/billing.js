// Financial posting rules shared by reservations, folios, checkout and restaurant.
// Posted financial rows are never edited: corrections are new reversal/refund
// rows. Folio balances are always recomputed from the ledger so retries and
// concurrent devices cannot drift the stored totals.

const { v4: uuidv4 } = require('uuid');
const { nextDocumentNumber, insertDocument } = require('./documents');
const accounting = require('./accounting');
const bookingTypes = require('./booking-types');

function round2(value) {
  return Math.round((Number(value) || 0) * 100) / 100;
}

function dateOnly(value) {
  const text = String(value || '').slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(text) ? text : null;
}

function addDays(isoDate, days) {
  const date = new Date(`${isoDate}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

function nightsBetweenDates(from, to) {
  const start = Date.parse(`${from}T00:00:00Z`);
  const end = Date.parse(`${to}T00:00:00Z`);
  if (!Number.isFinite(start) || !Number.isFinite(end)) return 0;
  return Math.round((end - start) / 86400000);
}

// Nights that can be billed. The booked departure sets the default; an earlier
// requested check-out date shortens the stay, and it can never bill past the
// booked departure.
function billableNights(stay, checkoutDate = null) {
  const checkIn = dateOnly(stay.check_in_time);
  const expectedOut = dateOnly(stay.expected_check_out);
  if (!checkIn || !expectedOut) return 1;
  const booked = Math.max(1, nightsBetweenDates(checkIn, expectedOut));
  const requested = dateOnly(checkoutDate);
  if (!requested) return booked;
  return Math.min(booked, Math.max(1, nightsBetweenDates(checkIn, requested)));
}

// The room-rent rate already on the folio wins, so a late-night projection is
// priced exactly like the night audit rows that will replace it.
function roomRentRates(entries, stay) {
  const posted = (entries || []).filter(e => e.department === 'room_rent' && Number(e.total_amount) > 0);
  const last = posted[posted.length - 1] || {};
  const rate = Number(last.unit_price !== undefined ? last.unit_price : (stay.nightly_rate || 0)) || 0;
  const taxRate = Number(
    last.tax_rate !== undefined
      ? last.tax_rate
      : (stay.room_tax_rate !== undefined ? stay.room_tax_rate : (stay.default_room_tax_rate || 0))
  ) || 0;
  return {
    rate,
    taxRate,
    postedNights: posted.reduce((sum, e) => sum + Number(e.quantity || 0), 0)
  };
}

async function recalcFolio(conn, folioId) {
  const charges = await conn.get(
    'SELECT COALESCE(SUM(total_amount), 0) AS total FROM folio_entries WHERE folio_id = ?',
    [folioId]
  );
  const payments = await conn.get(
    `SELECT COALESCE(SUM(amount), 0) AS total FROM payments
     WHERE folio_id = ? AND COALESCE(status, 'posted') = 'posted'`,
    [folioId]
  );
  const refunds = await conn.get(
    'SELECT COALESCE(SUM(amount), 0) AS total FROM payment_refunds WHERE folio_id = ?',
    [folioId]
  ).catch(() => ({ total: 0 }));

  const totalCharges = round2(charges.total);
  const totalPayments = round2(Number(payments.total) - Number(refunds.total));
  const balance = round2(totalCharges - totalPayments);

  await conn.run(
    `UPDATE folios
     SET total_charges = ?, total_payments = ?, balance = ?,
         status = CASE
           WHEN status = 'closed' THEN 'closed'
           WHEN ? > 0 THEN 'open'
           ELSE 'settled'
         END
     WHERE id = ?`,
    [totalCharges, totalPayments, balance, Math.abs(balance) > 0.004 ? 1 : 0, folioId]
  );

  return { totalCharges, totalPayments, balance };
}

async function findDuplicatePayment(conn, propertyId, idempotencyKey) {
  if (!idempotencyKey) return null;
  return conn.get(
    `SELECT * FROM payments
     WHERE property_id = ? AND idempotency_key = ?
     ORDER BY created_at ASC LIMIT 1`,
    [propertyId, idempotencyKey]
  );
}

// Records a payment exactly once. Returns duplicate:true instead of posting a
// second charge when the same idempotency key is replayed by a retrying device.
async function recordPayment(conn, {
  propertyId,
  folioId = null,
  reservationId = null,
  groupId = null,
  restaurantOrderId = null,
  restaurantBookingId = null,
  amount,
  paymentMethod,
  paymentType = 'settlement',
  cashierId,
  transactionRef = null,
  notes = null,
  idempotencyKey = null,
  device = null,
  receiptType = 'payment_receipt',
  receiptPayload = null
}) {
  const duplicate = await findDuplicatePayment(conn, propertyId, idempotencyKey);
  if (duplicate) return { payment: duplicate, duplicate: true };

  const payAmount = round2(amount);
  if (!(payAmount > 0)) throw new Error('Valid payment amount required');
  if (!paymentMethod) throw new Error('Payment method is required');

  const paymentId = uuidv4();
  let receiptNo = null;
  // Two clicks close together can read the same counter value. When the
  // payment row rejects a repeated receipt number, take the next number in the
  // series instead of failing the money entry.
  for (let attempt = 0; ; attempt += 1) {
    receiptNo = await nextDocumentNumber(conn, propertyId, receiptType);
    try {
      await conn.run(
        `INSERT INTO payments
         (id, receipt_number, property_id, folio_id, reservation_id, group_id, amount,
          payment_method, payment_type, cashier_id, transaction_ref, notes, status,
          idempotency_key, restaurant_order_id, restaurant_booking_id, device)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'posted', ?, ?, ?, ?)`,
        [
          paymentId, receiptNo, propertyId, folioId, reservationId, groupId, payAmount,
          paymentMethod, paymentType, cashierId || null, transactionRef, notes,
          idempotencyKey, restaurantOrderId, restaurantBookingId, device
        ]
      );
      break;
    } catch (err) {
      const clash = /UNIQUE constraint failed: payments\.receipt_number/i.test(String(err.message || ''));
      if (!clash || attempt >= 4) throw err;
    }
  }

  let receiptDocumentId = null;
  if (receiptType === 'advance_receipt' || receiptType === 'payment_receipt') {
    receiptDocumentId = await insertDocument(conn, {
      propertyId,
      reservationId,
      groupId,
      folioId,
      documentType: receiptType,
      documentNumber: receiptNo,
      payload: receiptPayload || {
        document_label: receiptType === 'advance_receipt' ? 'ADVANCE PAYMENT RECEIPT' : 'PAYMENT RECEIPT',
        is_tax_invoice: false,
        disclaimer: 'This document acknowledges money received. It is not a tax invoice.',
        amount: payAmount,
        payment_method: paymentMethod,
        transaction_ref: transactionRef,
        received_at: new Date().toISOString()
      },
      totalAmount: payAmount,
      issuedBy: cashierId
    });
  }

  // A receipt is also a book entry: cash/bank on one side, guest advance or
  // guest receivable on the other. A posting problem must not lose the money
  // record, so the failure is reported and the payment stays saved.
  try {
    await accounting.postGuestPayment(conn, {
      propertyId,
      payment: {
        id: paymentId,
        receipt_number: receiptNo,
        amount: payAmount,
        payment_method: paymentMethod,
        payment_type: paymentType,
        folio_id: folioId,
        reservation_id: reservationId,
        group_id: groupId,
        status: 'posted',
        created_at: new Date().toISOString()
      },
      userId: cashierId,
      bookingReference: transactionRef
    });
  } catch (err) {
    console.warn(`Accounting: payment ${receiptNo} was saved but not posted: ${err.message}`);
  }

  if (folioId) await recalcFolio(conn, folioId);

  if (reservationId) {
    const advance = await conn.get(
      `SELECT COALESCE(SUM(amount), 0) AS total FROM payments
       WHERE reservation_id = ? AND payment_type = 'advance_deposit'
         AND COALESCE(status, 'posted') = 'posted'`,
      [reservationId]
    );
    const refunded = await conn.get(
      'SELECT COALESCE(SUM(amount), 0) AS total FROM payment_refunds WHERE reservation_id = ?',
      [reservationId]
    ).catch(() => ({ total: 0 }));
    const netAdvance = round2(Number(advance.total) - Number(refunded.total));
    const reservation = await conn.get('SELECT * FROM reservations WHERE id = ?', [reservationId]);
    if (reservation) {
      const total = Number(reservation.total_amount) || 0;
      const paymentStatus = netAdvance <= 0
        ? 'unpaid'
        : (total > 0 && netAdvance >= total - 0.004 ? 'fully_prepaid' : 'partially_paid');
      const autoConfirm = ['awaiting_advance', 'tentative'].includes(reservation.status) &&
        Number(reservation.advance_required || 0) > 0 &&
        netAdvance >= Number(reservation.advance_required) - 0.004;
      await conn.run(
        `UPDATE reservations
         SET deposit_paid = ?, payment_status = ?, updated_at = CURRENT_TIMESTAMP,
             status = CASE WHEN ? = 1 THEN 'confirmed' ELSE status END,
             confirmed_at = CASE WHEN ? = 1 THEN CURRENT_TIMESTAMP ELSE confirmed_at END
         WHERE id = ?`,
        [netAdvance, paymentStatus, autoConfirm ? 1 : 0, autoConfirm ? 1 : 0, reservationId]
      );
    }
  }

  return {
    payment: {
      id: paymentId,
      receipt_number: receiptNo,
      amount: payAmount,
      payment_method: paymentMethod,
      receipt_document_id: receiptDocumentId
    },
    duplicate: false
  };
}

// A real bill discount (loyalty, checkout or manual). Folio transfers also use
// the discount department, but they stay itemised as transfer lines.
function isSaleDiscountEntry(entry) {
  return Boolean(entry) && entry.department === 'discount' && !Number(entry.is_transferred);
}

// Without GST billing: a settlement adjustment row removes the GST already
// charged on the folio, so the bill totals equal the net charges only.
function isWithoutGstEntry(entry) {
  return Boolean(entry) && (entry.department === 'gst_adjustment' || entry.reference_type === 'without_gst');
}

// Including GST billing: room rent is treated as a GST-inclusive tariff. An
// adjustment row moves the embedded GST out of the payable room rent while
// keeping it visible in the tax breakup, so room price + included GST equals
// the room price on the bill (GST is not added on top).
function isIncludingGstEntry(entry) {
  return Boolean(entry) && (entry.department === 'gst_inclusive_adjustment' || entry.reference_type === 'including_gst');
}

function isGstAdjustmentEntry(entry) {
  return isWithoutGstEntry(entry) || isIncludingGstEntry(entry);
}

function hasWithoutGstAdjustment(entries) {
  return (entries || []).some(isWithoutGstEntry);
}

function hasIncludingGstAdjustment(entries) {
  return (entries || []).some(isIncludingGstEntry);
}

function requestedBillingMode(value) {
  if (value === true || value === 1 || value === '1') return 'without_gst';
  const mode = String(value || '').trim().toLowerCase();
  if (['without_gst', 'without-gst', 'nogst', 'no_gst'].includes(mode)) return 'without_gst';
  if (['including_gst', 'including-gst', 'inclusive', 'gst_inclusive', 'gst-inclusive', 'including'].includes(mode)) return 'including_gst';
  return 'with_gst';
}

function includedTaxOn(net, rate) {
  const amount = Number(net) || 0;
  const percent = Number(rate) || 0;
  if (!(percent > 0)) return 0;
  return round2(amount * (percent / (100 + percent)));
}

// Converts a room-rent entry to an inclusive-GST line: the tariff (quantity ×
// unit_price) is the final amount, split into taxable value plus embedded GST.
function inclusiveRoomEntry(entry) {
  if (!entry || entry.department !== 'room_rent') return entry;
  const quantity = Number(entry.quantity) || 0;
  const tariff = round2(quantity * (Number(entry.unit_price) || 0));
  const rate = Number(entry.tax_rate) || 0;
  const tax = includedTaxOn(tariff, rate);
  const taxable = round2(tariff - tax);
  return {
    ...entry,
    unit_price: quantity ? taxable / quantity : taxable,
    tax_amount: tax,
    total_amount: tariff
  };
}

// Preview/bill entries for a hypothetical or already-applied billing mode.
// Adjustment rows are hidden; the original charges are transformed instead.
function entriesForBillingMode(entries, mode) {
  const source = (entries || []).filter(entry => !isGstAdjustmentEntry(entry));
  if (mode === 'without_gst') {
    return source.map(entry => ({
      ...entry,
      tax_rate: 0,
      tax_amount: 0,
      total_amount: round2(Number(entry.quantity || 0) * Number(entry.unit_price || 0))
    }));
  }
  if (mode === 'including_gst') {
    return source.map(entry => inclusiveRoomEntry(entry));
  }
  return source;
}

// Applies the Without GST choice to a live folio. The original charge rows are
// kept; one adjustment row removes their GST so every later bill, invoice and
// settlement report reads the same net amount. Idempotent for retries.
async function applyWithoutGstAdjustment(conn, {
  propertyId,
  folioId,
  stayId = null,
  keyScope = null,
  userId = null
}) {
  const property = await conn.get('SELECT * FROM properties WHERE id = ?', [propertyId]);
  if (!property) throw new Error('Property not found');
  if (Number(property.without_gst_billing_enabled ?? 1) === 0) {
    const error = new Error('Without GST billing is disabled in Settings. Enable it before using a Without GST bill.');
    error.statusCode = 400;
    throw error;
  }
  const entries = await conn.all('SELECT * FROM folio_entries WHERE folio_id = ?', [folioId]);
  if (hasIncludingGstAdjustment(entries)) {
    const error = new Error('This bill is already set to Including GST. Cancel the checkout and start again to change the bill type.');
    error.statusCode = 400;
    throw error;
  }
  const chargedTax = round2(entries
    .filter(entry => !isWithoutGstEntry(entry))
    .reduce((sum, entry) => sum + Number(entry.tax_amount || 0), 0));
  const existingAdjustment = round2(entries
    .filter(isWithoutGstEntry)
    .reduce((sum, entry) => sum + Number(entry.tax_amount || 0), 0));
  const delta = round2(-chargedTax - existingAdjustment);
  if (Math.abs(delta) <= 0.004) {
    return { applied: false, mode: 'without_gst', removed_tax: 0 };
  }
  const scope = keyScope || stayId || folioId;
  const key = `without-gst:${scope}:${Math.round(chargedTax * 100)}:${Math.round(existingAdjustment * 100)}`;
  const duplicate = await conn.get(
    'SELECT id FROM folio_entries WHERE folio_id = ? AND idempotency_key = ?',
    [folioId, key]
  );
  if (duplicate) return { applied: false, mode: 'without_gst', removed_tax: 0 };
  await conn.run(
    `INSERT INTO folio_entries
     (id, folio_id, date, department, description, quantity, unit_price, tax_rate, tax_amount,
      total_amount, reference_id, reference_type, created_by, idempotency_key)
     VALUES (?, ?, date('now'), 'gst_adjustment', 'Without GST bill - GST removed', 1, 0, 0, ?, ?, ?, 'without_gst', ?, ?)`,
    [uuidv4(), folioId, delta, delta, stayId || scope, userId, key]
  );
  await recalcFolio(conn, folioId);
  return { applied: true, mode: 'without_gst', removed_tax: Math.abs(delta) };
}

// Applies Including GST to room rent on a live folio. The original room charge
// rows stay untouched; one or more adjustment rows move the embedded GST out
// of the payable total while keeping it in the tax breakup. Idempotent for
// retries and recalculates if a room charge is added later.
async function applyIncludingGstAdjustment(conn, {
  propertyId,
  folioId,
  stayId = null,
  keyScope = null,
  userId = null
}) {
  const entries = await conn.all('SELECT * FROM folio_entries WHERE folio_id = ?', [folioId]);
  if (hasWithoutGstAdjustment(entries)) {
    const error = new Error('This bill is already set to Without GST. Cancel the checkout and start again to change the bill type.');
    error.statusCode = 400;
    throw error;
  }
  const targets = new Map();
  for (const entry of entries) {
    if (entry.department !== 'room_rent' || isGstAdjustmentEntry(entry)) continue;
    const rate = Number(entry.tax_rate) || 0;
    if (!(rate > 0)) continue;
    const net = round2((Number(entry.quantity) || 0) * (Number(entry.unit_price) || 0));
    if (Math.abs(net) < 0.005) continue;
    const included = includedTaxOn(net, rate);
    const originalTax = round2(entry.tax_amount);
    const current = targets.get(rate) || { rate, base: 0, tax: 0, total: 0 };
    current.base = round2(current.base - included);
    current.tax = round2(current.tax + (included - originalTax));
    current.total = round2(current.total - originalTax);
    targets.set(rate, current);
  }
  const existing = new Map();
  for (const entry of entries) {
    if (!isIncludingGstEntry(entry)) continue;
    const rate = Number(entry.tax_rate) || 0;
    const current = existing.get(rate) || { base: 0, tax: 0, total: 0 };
    current.base = round2(current.base + (Number(entry.quantity) || 0) * (Number(entry.unit_price) || 0));
    current.tax = round2(current.tax + Number(entry.tax_amount || 0));
    current.total = round2(current.total + Number(entry.total_amount || 0));
    existing.set(rate, current);
  }
  const scope = keyScope || stayId || folioId;
  let appliedAny = false;
  let includedTotal = 0;
  for (const [rate, target] of targets) {
    const already = existing.get(rate) || { base: 0, tax: 0, total: 0 };
    const baseDelta = round2(target.base - already.base);
    const taxDelta = round2(target.tax - already.tax);
    const totalDelta = round2(target.total - already.total);
    includedTotal = round2(includedTotal + Math.abs(target.base));
    if (Math.abs(baseDelta) <= 0.004 && Math.abs(taxDelta) <= 0.004 && Math.abs(totalDelta) <= 0.004) continue;
    const key = `including-gst:${scope}:${rate}:${Math.round(baseDelta * 100)}:${Math.round(taxDelta * 100)}:${Math.round(totalDelta * 100)}`;
    const duplicate = await conn.get(
      'SELECT id FROM folio_entries WHERE folio_id = ? AND idempotency_key = ?',
      [folioId, key]
    );
    if (duplicate) continue;
    await conn.run(
      `INSERT INTO folio_entries
       (id, folio_id, date, department, description, quantity, unit_price, tax_rate, tax_amount,
        total_amount, reference_id, reference_type, created_by, idempotency_key)
       VALUES (?, ?, date('now'), 'gst_inclusive_adjustment', 'Including GST bill - GST included in room rent', 1, ?, ?, ?, ?, ?, 'including_gst', ?, ?)`,
      [uuidv4(), folioId, baseDelta, rate, taxDelta, totalDelta, stayId || scope, userId, key]
    );
    appliedAny = true;
  }
  if (appliedAny) await recalcFolio(conn, folioId);
  return { applied: appliedAny, mode: 'including_gst', included_tax: includedTotal };
}

function saleDiscountTotal(entries) {
  return round2((entries || [])
    .filter(isSaleDiscountEntry)
    .reduce((sum, entry) => sum + Math.abs(Number(entry.total_amount) || 0), 0));
}

function netRoomRent(entries) {
  return round2((entries || [])
    .filter(entry => entry.department === 'room_rent')
    .reduce((sum, entry) => sum + Number(entry.quantity) * Number(entry.unit_price), 0));
}

function taxBreakdown(entries) {
  // A Without GST bill has no GST breakup at all.
  if (hasWithoutGstAdjustment(entries)) return [];
  const map = new Map();
  for (const entry of entries) {
    const rate = Number(entry.tax_rate || 0);
    const current = map.get(rate) || { tax_rate: rate, taxable_value: 0, tax_amount: 0 };
    current.taxable_value = round2(current.taxable_value + Number(entry.quantity) * Number(entry.unit_price));
    current.tax_amount = round2(current.tax_amount + Number(entry.tax_amount || 0));
    map.set(rate, current);
  }
  return Array.from(map.values())
    .map(row => ({
      ...row,
      cgst: round2(row.tax_amount / 2),
      sgst: round2(row.tax_amount - round2(row.tax_amount / 2))
    }))
    .sort((a, b) => a.tax_rate - b.tax_rate);
}

async function buildCheckoutPreview(conn, stayId, propertyId = null, options = {}) {
  const scopeParams = [stayId];
  let propertyScope = '';
  if (propertyId) {
    propertyScope = ' AND s.property_id = ?';
    scopeParams.push(propertyId);
  }
  const stay = await conn.get(
    `SELECT s.*, r.room_number, r.floor, rt.name AS room_type_name, rt.tax_rate AS room_tax_rate,
            g.first_name || ' ' || COALESCE(g.last_name, '') AS guest_name,
            g.phone AS guest_phone, g.email AS guest_email, g.address AS guest_address,
            g.city AS guest_city, g.state AS guest_state, g.country AS guest_country,
            g.gstin AS guest_gstin, g.company_name AS guest_company,
            f.id AS folio_id, f.folio_number, f.status AS folio_status, f.invoice_id,
            p.name AS property_name, p.address AS property_address, p.city AS property_city,
            p.state AS property_state, p.gstin AS property_gstin, p.phone AS property_phone,
            p.email AS property_email, p.website_name AS property_website_name,
            p.website_url AS property_website_url, p.currency_symbol, p.default_room_tax_rate,
            p.default_restaurant_tax_rate, p.restaurant_tax_enabled, p.without_gst_billing_enabled, p.local_tax_enabled,
            p.local_tax_name, p.local_tax_amount, p.local_tax_max_guests,
            p.local_tax_calculation_type, p.local_tax_rounding_mode, p.rounding_enabled,
            p.logo_url, p.upi_id, p.phone_country_code,
            res.booking_reference
     FROM stays s
     JOIN rooms r ON s.room_id = r.id
     JOIN room_types rt ON r.room_type_id = rt.id
     JOIN guests g ON s.primary_guest_id = g.id
     LEFT JOIN folios f ON f.stay_id = s.id
     LEFT JOIN reservations res ON s.reservation_id = res.id
     JOIN properties p ON s.property_id = p.id
     WHERE s.id = ?${propertyScope}`,
    scopeParams
  );
  if (!stay) return null;
  if (!stay.folio_id) throw new Error('Active folio not found for this stay');

  const postedEntries = await conn.all(
    'SELECT * FROM folio_entries WHERE folio_id = ? ORDER BY date ASC, created_at ASC',
    [stay.folio_id]
  );
  const payments = await conn.all(
    `SELECT p.*, u.full_name AS cashier_name FROM payments p
     LEFT JOIN users u ON p.cashier_id = u.id
     WHERE p.folio_id = ? AND COALESCE(p.status, 'posted') = 'posted'
     ORDER BY p.created_at ASC`,
    [stay.folio_id]
  );
  const refunds = await conn.all(
    'SELECT * FROM payment_refunds WHERE folio_id = ? ORDER BY created_at ASC',
    [stay.folio_id]
  ).catch(() => []);

  const postedRestaurant = await conn.all(
    `SELECT DISTINCT ro.id, ro.order_number, ro.order_type, ro.total_amount, ro.status,
            ro.settled_at, fe.id AS folio_entry_id, fe.total_amount AS folio_charge,
            fe.description
     FROM folio_entries fe
     JOIN restaurant_orders ro ON fe.reference_id = ro.id
     WHERE fe.folio_id = ? AND fe.reference_type = 'restaurant_order'
     ORDER BY ro.settled_at DESC`,
    [stay.folio_id]
  );

  // Bills paid directly in the outlet are shown for transparency only. They are
  // excluded from payable charges because they never entered this folio.
  const separateRestaurant = await conn.all(
    `SELECT id, order_number, order_type, total_amount, settlement_method, bill_number, settled_at
     FROM restaurant_orders
     WHERE status = 'settled'
       AND (
         (room_id = ? AND date(settled_at) >= date(?) AND date(settled_at) <= date(?))
         OR stay_id = ?
       )
     ORDER BY settled_at DESC`,
    [stay.room_id, stay.check_in_time, stay.actual_check_out_time || stay.expected_check_out, stayId]
  );

  const existingInvoice = await conn.get(
    "SELECT * FROM invoices WHERE folio_id = ? AND status != 'cancelled' ORDER BY created_at DESC LIMIT 1",
    [stay.folio_id]
  );
  const confirmedSnapshot = await conn.get(
    "SELECT * FROM checkout_snapshots WHERE stay_id = ? AND status = 'confirmed' ORDER BY confirmed_at DESC LIMIT 1",
    [stayId]
  );

  const checkInDate = dateOnly(stay.check_in_time);
  const bookingType = stay.booking_type || 'overnight';
  const isOvernight = bookingType === 'overnight';
  const nights = isOvernight ? Math.max(1, nightsBetweenDates(checkInDate, dateOnly(stay.expected_check_out))) : 1;
  const { rate: roomRate, taxRate: roomTaxRate, postedNights } = roomRentRates(postedEntries, stay);
  // Non-overnight stays are already on the ledger for their whole duration.
  // Treat the posted quantity as the target so no night is projected or
  // reversed for them.
  const targetNights = isOvernight ? billableNights(stay, options.checkout_date) : Math.max(1, postedNights);
  const pendingNights = Math.max(0, targetNights - postedNights);
  const excessNights = Math.max(0, postedNights - targetNights);
  const nightTax = round2(roomRate * (roomTaxRate / 100));

  // The night audit posts one night at a time, so a two-night booking often sits
  // on the folio with a single night of rent. The bill previews the nights not
  // yet posted, and shows an early-check-out credit for nights not stayed, so
  // the payable amount always covers the stay being settled.
  let entries = postedEntries.slice();
  if (pendingNights > 0) {
    entries.push({
      id: `projected-room-${stay.id}`,
      folio_id: stay.folio_id,
      date: null,
      department: 'room_rent',
      description: `Room rent - ${pendingNights} night(s) of ${targetNights}-night stay`,
      quantity: pendingNights,
      unit_price: roomRate,
      tax_rate: roomTaxRate,
      tax_amount: round2(nightTax * pendingNights),
      total_amount: round2((roomRate + nightTax) * pendingNights),
      pending: true
    });
  }
  if (excessNights > 0) {
    const credit = round2((roomRate + nightTax) * excessNights);
    entries.push({
      id: `early-checkout-adjust-${stay.id}`,
      folio_id: stay.folio_id,
      date: null,
      department: 'room_rent',
      description: `Early check-out adjustment - ${excessNights} night(s) not stayed`,
      quantity: 1,
      unit_price: -round2(roomRate * excessNights),
      tax_rate: roomTaxRate,
      tax_amount: -round2(nightTax * excessNights),
      total_amount: -credit,
      pending: true
    });
  }

  // Bill type: an existing adjustment on the ledger fixes the mode. An
  // earlier preview can also ask for a hypothetical Without GST or Including
  // GST estimate; Without GST is honoured only while the hotel option is on.
  const withoutGstEnabled = Number(stay.without_gst_billing_enabled ?? 1) !== 0;
  const existingWithoutGst = hasWithoutGstAdjustment(postedEntries);
  const existingIncludingGst = hasIncludingGstAdjustment(postedEntries);
  const requestedMode = requestedBillingMode(options.billing_mode);
  let billingMode = 'with_gst';
  if (existingWithoutGst) billingMode = 'without_gst';
  else if (existingIncludingGst) billingMode = 'including_gst';
  else if (requestedMode === 'without_gst' && withoutGstEnabled) billingMode = 'without_gst';
  else if (requestedMode === 'including_gst') billingMode = 'including_gst';
  const withoutGst = billingMode === 'without_gst';
  const includingGst = billingMode === 'including_gst';
  if (billingMode !== 'with_gst') {
    entries = entriesForBillingMode(entries, billingMode);
  }

  // Food names for each posted order, shown under the order in the bill preview.
  const postedRestaurantDetails = await restaurantOrderDetails(conn, stay.folio_id);
  const itemsByOrder = new Map(postedRestaurantDetails.map(o => [o.order_number, o.items]));

  const totals = entries.reduce((acc, e) => {
    acc.gross = round2(acc.gross + Number(e.total_amount || 0));
    acc.tax = round2(acc.tax + Number(e.tax_amount || 0));
    acc.net = round2(acc.net + Number(e.quantity) * Number(e.unit_price));
    if (Number(e.total_amount) < 0) acc.adjustments = round2(acc.adjustments + Number(e.total_amount));
    return acc;
  }, { gross: 0, tax: 0, net: 0, adjustments: 0 });

  const paid = round2(payments.reduce((s, p) => s + Number(p.amount || 0), 0));
  const refunded = round2(refunds.reduce((s, r) => s + Number(r.amount || 0), 0));
  const balance = round2(totals.gross - paid + refunded);

  const restaurantEntries = entries.filter(e => ['restaurant', 'room_service'].includes(e.department));
  const roomEntries = entries.filter(e => e.department === 'room_rent');
  const localTaxEntries = entries.filter(e => e.department === 'local_tax');
  const roundingEntries = entries.filter(e => e.department === 'rounding');
  const settledOther = entries.filter(e => !['room_rent', 'restaurant', 'room_service', 'local_tax', 'rounding'].includes(e.department));
  const advancePaid = round2(payments
    .filter(p => p.payment_type === 'advance_deposit')
    .reduce((sum, p) => sum + Number(p.amount || 0), 0));
  const settlementPaid = round2(payments
    .filter(p => p.payment_type !== 'advance_deposit')
    .reduce((sum, p) => sum + Number(p.amount || 0), 0));
  const netBalance = round2(totals.gross - paid + refunded);
  const localTaxRoundingMode = stay.local_tax_rounding_mode
    || (Number(stay.rounding_enabled) === 1 ? 'round_final' : 'none');
  const roundingEnabled = localTaxRoundingMode === 'round_final';
  const roundingPreview = roundingEnabled && netBalance > 0.004
    ? { enabled: true, rounded_payable: Math.round(netBalance), adjustment: round2(Math.round(netBalance) - netBalance) }
    : { enabled: roundingEnabled, rounded_payable: netBalance, adjustment: 0 };

  return {
    stay: {
      id: stay.id,
      stay_number: stay.stay_number,
      booking_reference: stay.booking_reference,
      room_number: stay.room_number,
      room_type_name: stay.room_type_name,
      floor: stay.floor,
      check_in_time: stay.check_in_time,
      expected_check_out: stay.expected_check_out,
      booking_type: bookingType,
      booking_type_label: bookingTypes.LABELS[bookingType] || bookingTypes.LABELS.overnight,
      check_in_at: stay.check_in_time,
      check_out_at: stay.check_out_at || stay.expected_check_out_at || stay.expected_check_out,
      expected_check_out_at: stay.expected_check_out_at || null,
      hourly_hours: stay.hourly_hours || null,
      nights,
      billable_nights: targetNights,
      pending_room_nights: pendingNights,
      early_checkout: targetNights < nights,
      nightly_rate: stay.nightly_rate,
      adults: stay.adults,
      children: stay.children,
      guest: {
        name: stay.guest_name,
        phone: stay.guest_phone,
        email: stay.guest_email,
        address: stay.guest_address,
        city: stay.guest_city,
        state: stay.guest_state,
        country: stay.guest_country,
        gstin: stay.guest_gstin,
        company: stay.guest_company
      }
    },
    property: {
      name: stay.property_name,
      address: stay.property_address,
      city: stay.property_city,
      state: stay.property_state,
      gstin: stay.property_gstin,
      phone: stay.property_phone,
      email: stay.property_email,
      website_name: stay.property_website_name || null,
      website_url: stay.property_website_url || null,
      currency_symbol: stay.currency_symbol || '₹',
      logo_url: stay.logo_url,
      upi_id: stay.upi_id,
      phone_country_code: stay.phone_country_code,
      without_gst_billing_enabled: withoutGstEnabled
    },
    folio: {
      id: stay.folio_id,
      folio_number: stay.folio_number,
      status: stay.folio_status,
      invoice_id: stay.invoice_id
    },
    entries,
    payments,
    refunds,
    billing_mode: billingMode,
    without_gst_enabled: withoutGstEnabled,
    without_gst_applied: existingWithoutGst || withoutGst,
    including_gst_applied: existingIncludingGst || includingGst,
    tax_breakdown: withoutGst ? [] : taxBreakdown(entries),
    restaurant: {
      posted_to_room: postedRestaurant.map(o => ({
        ...o,
        included_in_bill: true,
        items: itemsByOrder.get(o.order_number) || []
      })),
      paid_separately: separateRestaurant.map(o => ({ ...o, included_in_bill: false, informational_only: true })),
      posted_total: round2(postedRestaurant.reduce((s, o) => s + Number(o.folio_charge || 0), 0)),
      separate_total: round2(separateRestaurant.reduce((s, o) => s + Number(o.total_amount || 0), 0))
    },
    totals: {
      room_charges: round2(entries.filter(e => e.department === 'room_rent').reduce((s, e) => s + Number(e.total_amount || 0), 0)),
      room_charges_net: round2(roomEntries.reduce((s, e) => s + Number(e.quantity) * Number(e.unit_price), 0)),
      room_tax: round2(roomEntries.reduce((s, e) => s + Number(e.tax_amount || 0), 0)),
      restaurant_charges: round2(restaurantEntries.reduce((s, e) => s + Number(e.total_amount || 0), 0)),
      restaurant_charges_net: round2(restaurantEntries.reduce((s, e) => s + Number(e.quantity) * Number(e.unit_price), 0)),
      restaurant_tax: round2(restaurantEntries.reduce((s, e) => s + Number(e.tax_amount || 0), 0)),
      local_tax: round2(localTaxEntries.reduce((s, e) => s + Number(e.total_amount || 0), 0)),
      local_tax_name: stay.local_tax_name || 'Local Tax',
      rounding_adjustment: round2(roundingEntries.reduce((s, e) => s + Number(e.total_amount || 0), 0)),
      other_charges: round2(settledOther.reduce((s, e) => s + Number(e.total_amount || 0), 0)),
      gross_charges: totals.gross,
      net_charges: totals.net,
      discount_total: saleDiscountTotal(entries),
      discounts_adjustments: totals.adjustments,
      total_tax: totals.tax,
      total_payments: paid,
      advance_payments: advancePaid,
      previous_payments: settlementPaid,
      total_refunds: refunded,
      balance_due: balance > 0 ? balance : 0,
      refund_due: balance < 0 ? Math.abs(balance) : 0,
      balance,
      rounding_preview: roundingPreview
    },
    tax_config: {
      room_tax_rate: Number(stay.default_room_tax_rate || 0),
      restaurant_tax_enabled: Number(stay.restaurant_tax_enabled) === 1,
      restaurant_tax_rate: Number(stay.default_restaurant_tax_rate || 0),
      local_tax_enabled: Number(stay.local_tax_enabled) === 1,
      local_tax_name: stay.local_tax_name || 'Local Tax',
      local_tax_amount: Number(stay.local_tax_amount || 0),
      local_tax_max_guests: Number(stay.local_tax_max_guests || 0),
      local_tax_calculation_type: stay.local_tax_calculation_type || 'per_person_per_night',
      local_tax_rounding_mode: localTaxRoundingMode,
      rounding_enabled: roundingEnabled
    },
    existing_invoice: existingInvoice || null,
    confirmed_snapshot: confirmedSnapshot || null,
    bill_confirmed: Boolean(confirmedSnapshot),
    checkout_date: dateOnly(options.checkout_date) || null,
    billable_nights: targetNights
  };
}

// Printable form of a checkout bill taken from the live folio ledger. It is
// used when a completed checkout does not have its locked GST invoice yet, so
// the guest always receives the full amount actually payable instead of the
// reservation's advance estimate.
function checkoutBillPayload(preview) {
  const totals = preview.totals || {};
  const stay = preview.stay || {};
  const guest = stay.guest || {};
  const withoutGst = preview.billing_mode === 'without_gst';
  const includingGst = preview.billing_mode === 'including_gst';
  const tax = withoutGst ? 0 : round2(totals.total_tax);
  const cgst = round2(tax / 2);
  const sgst = round2(tax - cgst);
  const localTax = round2(totals.local_tax);
  const previewEntries = preview.entries || [];
  const items = previewEntries.filter(entry => !isSaleDiscountEntry(entry) && !isGstAdjustmentEntry(entry)).map((entry, index) => ({
    id: entry.id || `checkout-line-${index + 1}`,
    date: entry.date || null,
    department: entry.department,
    description: entry.description,
    quantity: Number(entry.quantity) || 0,
    unit_price: Number(entry.unit_price) || 0,
    tax_rate: Number(entry.tax_rate) || 0,
    tax_amount: round2(entry.tax_amount),
    total_amount: round2(entry.total_amount),
    is_transferred: entry.is_transferred || 0
  }));

  return {
    invoice_number: (preview.folio && preview.folio.folio_number) || stay.stay_number || 'CHECKOUT',
    date: dateOnly(stay.actual_check_out_time) || dateOnly(stay.expected_check_out) || new Date().toISOString().slice(0, 10),
    document_label: withoutGst ? 'CHECKOUT BILL (WITHOUT GST)' : (includingGst ? 'CHECKOUT BILL (INCLUDING GST)' : 'CHECKOUT BILL'),
    is_tax_invoice: includingGst,
    billing_mode: preview.billing_mode || 'with_gst',
    disclaimer: withoutGst
      ? 'Without GST bill. No GST is charged on this bill.'
      : (includingGst
        ? 'Room rent is inclusive of GST. GST shown is included in the room rent and is not added on top of the bill.'
        : 'Complete bill for the stay. The GST tax invoice is issued by the hotel billing desk.'),
    property: preview.property || null,
    customer: {
      name: guest.name || 'Guest',
      company: guest.company || null,
      gstin: guest.gstin || null,
      phone: guest.phone || null,
      email: guest.email || null,
      address: guest.address || null,
      city: guest.city || null,
      state: guest.state || null
    },
    room_number: stay.room_number || null,
    stay_number: stay.stay_number || null,
    folio_number: preview.folio ? preview.folio.folio_number : null,
    booking_reference: stay.booking_reference || null,
    items,
    room_rent: netRoomRent(previewEntries),
    discount: saleDiscountTotal(previewEntries),
    subtotal: round2(totals.net_charges),
    taxable_value: round2(Math.max(0, Number(totals.net_charges) - localTax)),
    cgst,
    sgst,
    total_tax: tax,
    grand_total: round2(totals.gross_charges),
    paid_amount: round2(totals.total_payments),
    balance_due: round2(totals.balance_due),
    refund_due: round2(totals.refund_due),
    tax_breakdown: withoutGst ? [] : (preview.tax_breakdown || []),
    currency_symbol: (preview.property && preview.property.currency_symbol) || '₹'
  };
}

async function confirmCheckoutPreview(conn, { propertyId, stayId, preview, userId, notes = null }) {
  const totalTax = preview.totals.total_tax;
  const id = uuidv4();
  const snapshot = await conn.get(
    "SELECT id FROM checkout_snapshots WHERE stay_id = ? AND status = 'confirmed'",
    [stayId]
  );
  if (snapshot) {
    await conn.run("UPDATE checkout_snapshots SET status = 'cancelled' WHERE id = ?", [snapshot.id]);
  }
  await conn.run(
    `INSERT INTO checkout_snapshots
     (id, property_id, stay_id, folio_id, snapshot_json, total_charges, total_tax,
      total_payments, balance, refund_due, status, confirmed_by, confirmed_at, notes)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'confirmed', ?, CURRENT_TIMESTAMP, ?)`,
    [
      id, propertyId, stayId, preview.folio.id, JSON.stringify(preview),
      preview.totals.gross_charges, totalTax, preview.totals.total_payments,
      preview.totals.balance, preview.totals.refund_due, userId, notes
    ]
  );
  return conn.get('SELECT * FROM checkout_snapshots WHERE id = ?', [id]);
}

async function restaurantOrderDetails(conn, folioId) {
  // Each order is printed with its food items and the stay / advance-booking
  // reference it belongs to, so the paper bill can be traced back in the app.
  const rows = await conn.all(
    `SELECT ro.id, ro.order_number, ro.total_amount, ro.settled_at,
            st.stay_number, res.booking_reference, rm.room_number,
            oi.item_name, oi.quantity, oi.unit_price, oi.total_amount AS line_total
     FROM folio_entries fe
     JOIN restaurant_orders ro ON fe.reference_id = ro.id
     LEFT JOIN stays st ON ro.stay_id = st.id
     LEFT JOIN reservations res ON st.reservation_id = res.id
     LEFT JOIN rooms rm ON ro.room_id = rm.id
     LEFT JOIN order_items oi ON oi.order_id = ro.id
     WHERE fe.folio_id = ? AND fe.reference_type = 'restaurant_order'
     ORDER BY ro.settled_at ASC, oi.created_at ASC`,
    [folioId]
  ).catch(() => []);
  const byOrder = new Map();
  for (const row of rows) {
    if (!byOrder.has(row.id)) {
      byOrder.set(row.id, {
        order_number: row.order_number,
        total_amount: row.total_amount,
        settled_at: row.settled_at,
        stay_number: row.stay_number,
        booking_reference: row.booking_reference,
        room_number: row.room_number,
        items: []
      });
    }
    if (row.item_name) {
      byOrder.get(row.id).items.push({
        item_name: row.item_name,
        quantity: row.quantity,
        unit_price: row.unit_price,
        total_amount: row.line_total
      });
    }
  }
  return [...byOrder.values()];
}

// A restaurant order is billed once, as its food items. Printing the order-level
// ledger row next to the itemised order block made the same money appear twice
// on the guest bill.
async function displayInvoiceItems(conn, entries) {
  const withoutGst = hasWithoutGstAdjustment(entries);
  const includingGst = !withoutGst && hasIncludingGstAdjustment(entries);
  const result = [];
  for (const entry of entries) {
    // Discounts print once in the bill summary, not as an item line.
    if (isSaleDiscountEntry(entry)) continue;
    // GST adjustment settlement rows are not sale lines.
    if (isGstAdjustmentEntry(entry)) continue;
    if (entry.reference_type === 'restaurant_order' && entry.reference_id) {
      const items = await conn.all(
        `SELECT item_name, quantity, unit_price, total_amount
         FROM order_items WHERE order_id = ? ORDER BY created_at ASC`,
        [entry.reference_id]
      ).catch(() => []);
      if (items.length) {
        for (const item of items) {
          const quantity = Number(item.quantity) || 1;
          const unitPrice = Number(item.unit_price) || 0;
          result.push({
            ...entry,
            description: item.item_name,
            quantity,
            unit_price: unitPrice,
            tax_rate: 0,
            tax_amount: 0,
            total_amount: item.total_amount !== undefined && item.total_amount !== null
              ? Number(item.total_amount)
              : round2(quantity * unitPrice)
          });
        }
        continue;
      }
    }
    result.push(entry);
  }
  if (withoutGst) {
    return result.map(item => ({
      ...item,
      tax_rate: 0,
      tax_amount: 0,
      total_amount: round2(Number(item.quantity || 0) * Number(item.unit_price || 0))
    }));
  }
  if (includingGst) {
    return result.map(item => inclusiveRoomEntry(item));
  }
  return result;
}

async function getInvoiceResponse(conn, invoiceId) {
  const invoice = await conn.get('SELECT * FROM invoices WHERE id = ?', [invoiceId]);
  if (!invoice) return null;
  const amendments = await conn.all(
    `SELECT id, amendment_number, previous_gstin, new_gstin, reason, created_by, created_at
     FROM invoice_amendments WHERE invoice_id = ? ORDER BY created_at ASC, rowid ASC`,
    [invoice.id]
  ).catch(() => []);
  const latestAmendment = amendments.length ? amendments[amendments.length - 1] : null;
  const entries = await conn.all(
    'SELECT * FROM folio_entries WHERE folio_id = ? ORDER BY date ASC, created_at ASC',
    [invoice.folio_id]
  );
  const context = await conn.get(
    `SELECT f.folio_number, g.first_name, g.last_name, g.gstin AS guest_gstin,
            g.company_name, g.phone AS guest_phone, g.address AS guest_address,
            g.city AS guest_city, g.state AS guest_state, s.stay_number, r.room_number,
            p.name AS property_name, p.address AS property_address, p.city AS property_city,
            p.state AS property_state, p.gstin AS property_gstin, p.phone AS property_phone,
            p.email AS property_email, p.website_name AS property_website_name,
            p.website_url AS property_website_url, p.currency_symbol, p.logo_url,
            p.bank_name, p.bank_account_number, p.bank_ifsc, p.upi_id
     FROM folios f
     LEFT JOIN stays s ON f.stay_id = s.id
     LEFT JOIN rooms r ON s.room_id = r.id
     LEFT JOIN guests g ON s.primary_guest_id = g.id
     JOIN properties p ON f.property_id = p.id
     WHERE f.id = ?`,
    [invoice.folio_id]
  );
  // Advance deposits already received for this folio. The checkout bill prints
  // them so the advance is deducted without a manual entry.
  let advancePaid = 0;
  try {
    const advanceRow = await conn.get(
      `SELECT COALESCE(SUM(amount), 0) AS total FROM payments
       WHERE folio_id = ? AND payment_type = 'advance_deposit'
         AND COALESCE(status, 'posted') = 'posted'`,
      [invoice.folio_id]
    );
    advancePaid = round2(advanceRow ? advanceRow.total : 0);
  } catch (err) {
    advancePaid = 0;
  }

  const hasSnapshot = Boolean(invoice.customer_gstin || invoice.customer_name || invoice.billing_address || invoice.billing_city || invoice.billing_state);
  const fallbackGuestName = context ? (`${context.first_name || ''} ${context.last_name || ''}`.trim() || context.company_name || 'Guest') : 'Guest';
  const customer = hasSnapshot ? {
    name: invoice.customer_name || fallbackGuestName,
    company: invoice.customer_company || null,
    gstin: invoice.customer_gstin || null,
    phone: invoice.billing_phone || (context ? context.guest_phone : null),
    email: invoice.billing_email || null,
    address: invoice.billing_address || null,
    city: invoice.billing_city || null,
    state: invoice.billing_state || null
  } : {
    name: context ? (`${context.first_name || ''} ${context.last_name || ''}`.trim() || context.company_name || 'Guest') : 'Guest',
    company: context ? context.company_name : null,
    gstin: context ? context.guest_gstin : null,
    phone: context ? context.guest_phone : null,
    address: context ? context.guest_address : null,
    city: context ? context.guest_city : null,
    state: context ? context.guest_state : null
  };
  let effectiveWithoutGst = invoice.billing_mode === 'without_gst';
  let effectiveIncludingGst = String(invoice.billing_mode || '').toLowerCase() === 'including_gst';
  if (!effectiveWithoutGst) {
    try {
      if (hasWithoutGstAdjustment(entries)) effectiveWithoutGst = true;
      else if (hasIncludingGstAdjustment(entries)) effectiveIncludingGst = true;
    } catch (err) { /* keep the stored invoice mode */ }
  }
  const effectiveMode = effectiveWithoutGst ? 'without_gst' : (effectiveIncludingGst ? 'including_gst' : 'with_gst');
  return {
    ...invoice,
    amendment_number: latestAmendment ? latestAmendment.amendment_number : null,
    invoice_amendments: amendments,
    original_invoice_number: invoice.invoice_number,
    room_rent: netRoomRent(entries),
    discount: saleDiscountTotal(entries),
    room_number: context ? context.room_number : null,
    date: invoice.invoice_date,
    document_type: invoice.document_type || 'tax_invoice',
    billing_mode: effectiveMode,
    document_label: effectiveWithoutGst
      ? 'CHECKOUT BILL (WITHOUT GST)'
      : (effectiveIncludingGst ? 'TAX INVOICE (INCLUDING GST)' : undefined),
    disclaimer: effectiveIncludingGst ? 'Room rent is inclusive of GST. GST shown is included in the room rent and is not added on top of the bill.' : undefined,
    is_tax_invoice: !effectiveWithoutGst,
    property: context ? {
      name: context.property_name,
      address: context.property_address,
      city: context.property_city,
      state: context.property_state,
      gstin: context.property_gstin,
      phone: context.property_phone,
      email: context.property_email,
      website_name: context.property_website_name || null,
      website_url: context.property_website_url || null,
      currency_symbol: context.currency_symbol,
      logo_url: context.logo_url,
      bank_name: context.bank_name,
      bank_account_number: context.bank_account_number,
      bank_ifsc: context.bank_ifsc,
      upi_id: context.upi_id
    } : null,
    customer,
    folio_number: context ? context.folio_number : null,
    stay_number: context ? context.stay_number : null,
    restaurant_orders: await restaurantOrderDetails(conn, invoice.folio_id),
    items: await displayInvoiceItems(conn, entries),
    taxable_value: round2((invoice.tax_breakdown ? JSON.parse(invoice.tax_breakdown) : []).reduce((sum, row) => sum + Number(row.taxable_value || 0), 0)),
    cgst: invoice.cgst_amount,
    sgst: invoice.sgst_amount,
    total_tax: invoice.total_tax,
    grand_total: invoice.grand_total,
    paid_amount: invoice.paid_amount,
    advance_paid: advancePaid,
    balance_due: invoice.balance_due,
    tax_breakdown: invoice.tax_breakdown ? JSON.parse(invoice.tax_breakdown) : []
  };
}

async function createFolioInvoice(conn, {
  propertyId,
  folioId,
  userId,
  snapshotId = null,
  allowDuplicate = false
}) {
  const existing = await conn.get(
    `SELECT * FROM invoices
     WHERE folio_id = ? AND invoice_type = 'tax_invoice' AND status != 'cancelled'
     ORDER BY created_at DESC LIMIT 1`,
    [folioId]
  );
  if (existing && existing.is_locked && !allowDuplicate) {
    return { invoice: await getInvoiceResponse(conn, existing.id), duplicate: true };
  }

  const folio = await conn.get('SELECT * FROM folios WHERE id = ?', [folioId]);
  if (!folio) throw new Error('Folio not found');

  const entries = await conn.all(
    'SELECT * FROM folio_entries WHERE folio_id = ? ORDER BY date ASC, created_at ASC',
    [folioId]
  );
  if (!entries.length) throw new Error('Cannot invoice an empty folio');
  const withoutGst = hasWithoutGstAdjustment(entries);
  const includingGst = !withoutGst && hasIncludingGstAdjustment(entries);
  const billingMode = withoutGst ? 'without_gst' : (includingGst ? 'including_gst' : 'with_gst');

  const paymentRows = await conn.all(
    `SELECT id, amount, payment_type, payment_method FROM payments
     WHERE folio_id = ? AND COALESCE(status, 'posted') = 'posted'`,
    [folioId]
  );
  const refundRows = await conn.all(
    'SELECT id, amount FROM payment_refunds WHERE folio_id = ?',
    [folioId]
  ).catch(() => []);
  const payments = { total: paymentRows.reduce((sum, row) => sum + Number(row.amount || 0), 0) };
  const refunds = { total: refundRows.reduce((sum, row) => sum + Number(row.amount || 0), 0) };

  const stay = await conn.get(
    `SELECT s.primary_guest_id, g.first_name, g.last_name, g.gstin AS guest_gstin,
            g.company_name, g.phone AS guest_phone, g.address AS guest_address,
            g.city AS guest_city, g.state AS guest_state, r.room_number, p.state AS property_state,
            p.gstin AS property_gstin, p.name AS property_name, p.address AS property_address,
            p.city AS property_city, p.phone AS property_phone, p.email AS property_email,
            p.website_name AS property_website_name, p.website_url AS property_website_url,
            p.currency_symbol, p.logo_url, p.invoice_prefix,
            p.bank_name, p.bank_account_number, p.bank_ifsc, p.upi_id
     FROM folios f
     LEFT JOIN stays s ON f.stay_id = s.id
     LEFT JOIN rooms r ON s.room_id = r.id
     LEFT JOIN guests g ON s.primary_guest_id = g.id
     JOIN properties p ON f.property_id = p.id
     WHERE f.id = ?`,
    [folioId]
  );

  let subtotal = 0;
  let taxableValue = 0;
  let totalTax = 0;
  let transferSettled = 0;
  const isTransfer = (entry) => String(entry.department || '').toLowerCase() === 'transfer' || entry.reference_type === 'folio_transfer' || entry.reference_type === 'folio_transfer_reversal';
  for (const entry of entries) {
    const lineTotal = Number(entry.quantity) * Number(entry.unit_price);
    if (isTransfer(entry)) {
      // A transferred-out balance settles the source invoice without reducing
      // its original value. A transferred-in balance is receivable on the
      // destination invoice and is not a taxable sale.
      if (lineTotal < 0) transferSettled = round2(transferSettled + Math.abs(lineTotal));
      else subtotal += lineTotal;
      continue;
    }
    subtotal += lineTotal;
    if (Number(entry.tax_rate) > 0 || isSaleDiscountEntry(entry)) taxableValue += lineTotal;
    totalTax += Number(entry.tax_amount || 0);
  }
  subtotal = round2(subtotal);
  taxableValue = round2(taxableValue);
  totalTax = round2(totalTax);
  const grandTotal = round2(subtotal + totalTax);
  if (withoutGst) totalTax = 0;
  const cgst = round2(totalTax / 2);
  const sgst = round2(totalTax - cgst);
  const paidAmount = round2(Number(payments.total) - Number(refunds.total) + transferSettled);
  const balanceDue = round2(grandTotal - paidAmount);
  const advanceRow = await conn.get(
    `SELECT COALESCE(SUM(amount), 0) AS total FROM payments
     WHERE folio_id = ? AND payment_type = 'advance_deposit'
       AND COALESCE(status, 'posted') = 'posted'`,
    [folioId]
  ).catch(() => ({ total: 0 }));
  const advancePaid = round2(advanceRow ? advanceRow.total : 0);

  const invId = uuidv4();
  const invNo = await nextDocumentNumber(conn, propertyId, 'tax_invoice');
  const invDate = new Date().toISOString().slice(0, 10);
  const breakdown = withoutGst ? [] : taxBreakdown(entries);
  const folioGroup = (!stay || !stay.first_name) && folio.group_reservation_id
    ? await conn.get('SELECT * FROM group_reservations WHERE id = ?', [folio.group_reservation_id]).catch(() => null)
    : null;
  const snapName = stay
    ? (`${stay.first_name || ''} ${stay.last_name || ''}`.trim() || stay.company_name || 'Guest')
    : (folioGroup ? (folioGroup.billing_name || folioGroup.group_name || folioGroup.contact_name || 'Group') : 'Guest');
  const snapCompany = folioGroup && folioGroup.billing_name
    ? null
    : (stay ? (stay.company_name || null) : null);
  const snapGstin = folioGroup ? (folioGroup.billing_gstin || null) : (stay ? (stay.guest_gstin || null) : null);
  const snapAddress = folioGroup ? (folioGroup.billing_address || folioGroup.address || null) : (stay ? (stay.guest_address || null) : null);
  const snapCity = folioGroup ? (folioGroup.billing_city || folioGroup.city || null) : (stay ? (stay.guest_city || null) : null);
  const snapState = folioGroup ? (folioGroup.billing_state || folioGroup.state || null) : (stay ? (stay.guest_state || null) : null);
  const snapEmail = folioGroup ? (folioGroup.billing_email || folioGroup.contact_email || null) : null;
  const snapPhone = folioGroup ? (folioGroup.billing_phone || folioGroup.contact_phone || null) : (stay ? (stay.guest_phone || null) : null);
  const snapPos = folioGroup ? (folioGroup.billing_state || folioGroup.state || null) : (stay ? stay.property_state : null);

  await conn.run(
    `INSERT INTO invoices
     (id, invoice_number, property_id, folio_id, guest_id, invoice_date, subtotal,
      cgst_amount, sgst_amount, igst_amount, total_tax, grand_total, paid_amount,
      balance_due, invoice_type, status, document_type, place_of_supply,
      customer_name, customer_company, customer_gstin, billing_address, billing_city,
      billing_state, billing_email, billing_phone, tax_breakdown, billing_mode,
      snapshot_id, confirmed_by, confirmed_at, is_locked)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, 'tax_invoice', 'issued',
             'tax_invoice', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP, 1)`,
    [
      invId, invNo, propertyId, folioId, (stay && stay.primary_guest_id) || null, invDate,
      subtotal, cgst, sgst, totalTax, grandTotal, paidAmount, balanceDue,
      snapPos, snapName, snapCompany, snapGstin, snapAddress, snapCity, snapState,
      snapEmail, snapPhone, JSON.stringify(breakdown), billingMode, snapshotId, userId
    ]
  );

  await conn.run('UPDATE folios SET invoice_id = ? WHERE id = ?', [invId, folioId]);
  if (snapshotId) {
    await conn.run("UPDATE checkout_snapshots SET status = 'invoice_issued' WHERE id = ?", [snapshotId]);
  }

  const customerName = stay
    ? (`${stay.first_name || ''} ${stay.last_name || ''}`.trim() || stay.company_name || 'Guest')
    : 'Guest';

  const invoice = {
    id: invId,
    invoice_number: invNo,
    folio_id: folioId,
    room_number: stay ? stay.room_number : null,
    invoice_type: 'tax_invoice',
    status: 'issued',
    is_locked: 1,
    date: invDate,
    document_type: 'tax_invoice',
    billing_mode: billingMode,
    document_label: withoutGst
      ? 'CHECKOUT BILL (WITHOUT GST)'
      : (includingGst ? 'TAX INVOICE (INCLUDING GST)' : 'TAX INVOICE'),
    is_tax_invoice: !withoutGst,
    disclaimer: withoutGst
      ? 'Without GST bill. No GST is charged on this bill.'
      : (includingGst ? 'Room rent is inclusive of GST. GST shown is included in the room rent and is not added on top of the bill.' : undefined),
    property: stay ? {
      name: stay.property_name,
      address: stay.property_address,
      city: stay.property_city,
      state: stay.property_state,
      gstin: stay.property_gstin,
      phone: stay.property_phone,
      email: stay.property_email,
      website_name: stay.property_website_name || null,
      website_url: stay.property_website_url || null,
      currency_symbol: stay.currency_symbol,
      logo_url: stay.logo_url,
      bank_name: stay.bank_name,
      bank_account_number: stay.bank_account_number,
      bank_ifsc: stay.bank_ifsc,
      upi_id: stay.upi_id
    } : null,
    customer: {
      name: snapName || customerName,
      company: snapCompany,
      gstin: snapGstin,
      phone: snapPhone,
      email: snapEmail,
      address: snapAddress,
      city: snapCity,
      state: snapState
    },
    items: await displayInvoiceItems(conn, entries.filter(entry => !(isTransfer(entry) && Number(entry.total_amount) < 0))),
    restaurant_orders: await restaurantOrderDetails(conn, folioId),
    room_rent: netRoomRent(entries),
    discount: saleDiscountTotal(entries),
    subtotal,
    taxable_value: taxableValue,
    cgst,
    sgst,
    total_tax: totalTax,
    grand_total: grandTotal,
    paid_amount: paidAmount,
    transfer_settled: transferSettled,
    advance_paid: advancePaid,
    balance_due: balanceDue,
    tax_breakdown: breakdown
  };

  await insertDocument(conn, {
    propertyId,
    folioId,
    documentType: 'tax_invoice',
    documentNumber: invNo,
    payload: invoice,
    totalAmount: grandTotal,
    balanceAmount: balanceDue,
    issuedBy: userId
  });

  // Post the invoice to the ledger: guest receivable, department revenue and
  // output GST, with any advance already on this folio moved from the advance
  // liability to the receivable. If earlier pre-checkout bills already posted
  // part of this folio, only the difference is posted so revenue and GST never
  // double count.
  try {
    const generatedSource = await conn.get(
      `SELECT s.state_json FROM generated_bill_sources s
       JOIN generated_bills b ON b.id = s.bill_id
       WHERE s.folio_id = ? ORDER BY s.id DESC LIMIT 1`,
      [folioId]
    ).catch(() => null);
    const currentState = accounting.invoiceState(entries, paymentRows, refundRows);
    if (generatedSource && generatedSource.state_json) {
      let previousState = null;
      try { previousState = JSON.parse(generatedSource.state_json); } catch (err) { previousState = null; }
      if (previousState) {
        await accounting.postGuestInvoiceDelta(conn, {
          propertyId,
          invoice: { id: invId, invoice_number: invNo, invoice_date: invDate },
          userId,
          previousState,
          currentState
        });
      } else {
        const advancePaid = await conn.get(
          `SELECT COALESCE(SUM(amount), 0) AS total FROM payments
           WHERE folio_id = ? AND payment_type = 'advance_deposit'
             AND COALESCE(status, 'posted') = 'posted'`,
          [folioId]
        );
        await accounting.postGuestInvoice(conn, {
          propertyId,
          invoice: { id: invId, invoice_number: invNo, invoice_date: invDate, grand_total: grandTotal, cgst, sgst, igst: 0, total_tax: totalTax },
          entries,
          userId,
          appliedAdvance: Number(advancePaid.total) || 0
        });
      }
    } else {
      const advancePaid = await conn.get(
        `SELECT COALESCE(SUM(amount), 0) AS total FROM payments
         WHERE folio_id = ? AND payment_type = 'advance_deposit'
           AND COALESCE(status, 'posted') = 'posted'`,
        [folioId]
      );
      await accounting.postGuestInvoice(conn, {
        propertyId,
        invoice: { id: invId, invoice_number: invNo, invoice_date: invDate, grand_total: grandTotal, cgst, sgst, igst: 0, total_tax: totalTax },
        entries,
        userId,
        appliedAdvance: Number(advancePaid.total) || 0
      });
    }
  } catch (err) {
    console.warn(`Accounting: invoice ${invNo} was saved but not posted: ${err.message}`);
  }

  return { invoice, duplicate: false };
}

// Posts the room-rent nights that the night audit has not reached yet, so a
// checkout bill and its tax invoice carry every night of the stay. When the
// guest leaves early the surplus nights are reversed instead of posted.
// Must run inside db.transaction().
async function postStayRoomNights(conn, { stay, userId = null, checkoutDate = null }) {
  const stayRow = await conn.get(
    `SELECT s.*, rt.tax_rate AS room_tax_rate
     FROM stays s
     JOIN rooms r ON s.room_id = r.id
     JOIN room_types rt ON r.room_type_id = rt.id
     WHERE s.id = ?`,
    [stay.id]
  );
  if (!stayRow) return { posted: 0, reversed: 0, nights: 0 };
  // Hourly and same-day stays are charged once with their own tariff (at
  // check-in, or by an extension). The night audit never projects nights.
  if ((stayRow.booking_type || 'overnight') !== 'overnight') {
    return { posted: 0, reversed: 0, nights: 1, nonOvernight: true };
  }

  const folioId = stay.folio_id || (await conn.get(
    'SELECT id FROM folios WHERE stay_id = ? ORDER BY created_at DESC LIMIT 1',
    [stayRow.id]
  ))?.id;
  if (!folioId) return { posted: 0, reversed: 0, nights: 0 };

  const entries = await conn.all(
    'SELECT * FROM folio_entries WHERE folio_id = ? ORDER BY date ASC, created_at ASC',
    [folioId]
  );
  const targetNights = billableNights(stayRow, checkoutDate);
  const checkInDate = dateOnly(stayRow.check_in_time);
  if (!checkInDate) return { posted: 0, reversed: 0, nights: targetNights };

  const { rate, taxRate, postedNights } = roomRentRates(entries, stayRow);
  const nightTax = round2(rate * (taxRate / 100));
  let posted = 0;

  for (let index = postedNights; index < targetNights; index += 1) {
    const night = addDays(checkInDate, index);
    const key = `night-audit:${stayRow.id}:${night}`;
    const existing = await conn.get(
      'SELECT id FROM folio_entries WHERE folio_id = ? AND idempotency_key = ?',
      [folioId, key]
    );
    if (existing) continue;
    await conn.run(
      `INSERT INTO folio_entries
       (id, folio_id, date, department, description, quantity, unit_price, tax_rate, tax_amount,
        total_amount, created_by, idempotency_key)
       VALUES (?, ?, ?, 'room_rent', ?, 1, ?, ?, ?, ?, ?, ?)`,
      [
        uuidv4(), folioId, night, `Room rent - Night ${index + 1}`, rate, taxRate,
        nightTax, round2(rate + nightTax), userId, key
      ]
    );
    posted += 1;
  }

  let reversed = 0;
  if (postedNights > targetNights) {
    const excess = postedNights - targetNights;
    const credit = round2((rate + nightTax) * excess);
    const key = `early-checkout-adjust:${stayRow.id}:${targetNights}`;
    const existing = await conn.get(
      'SELECT id FROM folio_entries WHERE folio_id = ? AND idempotency_key = ?',
      [folioId, key]
    );
    if (!existing && credit > 0.004) {
      await conn.run(
        `INSERT INTO folio_entries
         (id, folio_id, date, department, description, quantity, unit_price, tax_rate, tax_amount,
          total_amount, created_by, idempotency_key)
         VALUES (?, ?, date('now'), 'room_rent', ?, 1, ?, ?, ?, ?, ?, ?)`,
        [
          uuidv4(), folioId,
          `Early check-out adjustment - ${excess} night(s) not stayed`,
          -round2(rate * excess), taxRate, -round2(nightTax * excess), -credit, userId, key
        ]
      );
      reversed = excess;
    }
  }

  if (posted > 0 || reversed > 0) await recalcFolio(conn, folioId);
  return { posted, reversed, nights: targetNights, folioId };
}

// Moves one room's share of a booking advance onto that room's folio.
// A multi-room booking keeps ONE advance payment, but each room bill must show
// its own equal share. The advance rows are split: the money on the booking
// stays the same, and each room folio gets a payment row for its share.
// sourceFolioId limits the split to the advance still held on the master folio.
async function allocateAdvanceToFolio(conn, {
  propertyId,
  folioId,
  reservationId = null,
  groupId = null,
  sourceFolioId = null,
  amount,
  roomNumber = null,
  userId = null,
  notes = null
}) {
  const target = round2(amount);
  if (!folioId || !(target > 0)) return 0;

  const ownerColumn = reservationId ? 'reservation_id' : 'group_id';
  const ownerId = reservationId || groupId;
  if (!ownerId) return 0;

  const rows = await conn.all(
    `SELECT * FROM payments
     WHERE property_id = ? AND ${ownerColumn} = ? AND payment_type = 'advance_deposit'
       AND COALESCE(status, 'posted') = 'posted' AND amount > 0
       AND (${sourceFolioId ? 'folio_id IS NULL OR folio_id = ?' : 'folio_id IS NULL'})
     ORDER BY created_at ASC, receipt_number ASC`,
    sourceFolioId ? [propertyId, ownerId, sourceFolioId] : [propertyId, ownerId]
  );

  let remaining = target;
  for (const row of rows) {
    if (remaining <= 0.004) break;
    const rowAmount = round2(Number(row.amount) || 0);
    if (rowAmount <= 0.004) continue;
    const part = round2(Math.min(rowAmount, remaining));
    const rest = round2(rowAmount - part);
    if (rest > 0.004) {
      await conn.run('UPDATE payments SET amount = ? WHERE id = ?', [rest, row.id]);
    } else {
      // Preserve the original advance row and its receipt for audit. The
      // allocated child row carries the payment on the room folio, so the
      // original row is excluded from folio totals by its status.
      await conn.run("UPDATE payments SET status = 'allocated', notes = COALESCE(notes, '') || ? WHERE id = ?", [
        ` | Allocated to room folio${roomNumber ? ` ${roomNumber}` : ''}`.slice(0, 200), row.id
      ]);
    }

    const roomTag = String(roomNumber || '').replace(/[^A-Za-z0-9]/g, '');
    let receipt = `${row.receipt_number}${roomTag ? `-R${roomTag}` : '-R'}`;
    if (await conn.get('SELECT id FROM payments WHERE receipt_number = ?', [receipt])) {
      receipt = `${receipt}-${uuidv4().slice(0, 4)}`;
    }

    await conn.run(
      `INSERT INTO payments
       (id, receipt_number, property_id, folio_id, reservation_id, group_id, amount,
        payment_method, payment_type, cashier_id, notes, status)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'advance_deposit', ?, ?, 'posted')`,
      [
        uuidv4(), receipt, propertyId, folioId, reservationId, groupId, part,
        row.payment_method, userId,
        notes || `Advance share for Room ${roomNumber || ''}`.trim()
      ]
    );
    remaining = round2(remaining - part);
  }

  await recalcFolio(conn, folioId);
  return round2(target - remaining);
}

module.exports = {
  round2,
  recalcFolio,
  allocateAdvanceToFolio,
  billableNights,
  postStayRoomNights,
  findDuplicatePayment,
  recordPayment,
  taxBreakdown,
  requestedBillingMode,
  hasWithoutGstAdjustment,
  hasIncludingGstAdjustment,
  isWithoutGstEntry,
  isIncludingGstEntry,
  isGstAdjustmentEntry,
  entriesForBillingMode,
  includedTaxOn,
  applyWithoutGstAdjustment,
  applyIncludingGstAdjustment,
  buildCheckoutPreview,
  checkoutBillPayload,
  confirmCheckoutPreview,
  createFolioInvoice,
  getInvoiceResponse
};
