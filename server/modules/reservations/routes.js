const express = require('express');
const router = express.Router();
const { v4: uuidv4 } = require('uuid');
const db = require('../../config/database');
const { authenticateToken, requireRoles } = require('../../middleware/auth');
const { logAudit } = require('../../middleware/audit');
const {
  nextDocumentNumber,
  insertDocument,
  getBookingContext,
  buildBookingDocumentPayload
} = require('../../services/documents');
const { recordPayment, round2, buildCheckoutPreview, getInvoiceResponse, checkoutBillPayload } = require('../../services/billing');
const notifications = require('../../services/notifications');
const bookingMail = require('../../services/booking-mail');
const websiteSync = require('../../services/website-sync');
const { sendDocumentEmail } = require('../../services/mailer');
const { sendInvoicePdf, generateInvoicePdf, resolveLogoPath } = require('../../services/pdf');
const { normalizePhone, whatsappUrl, formatMoney } = require('../../services/whatsapp');
const { assignReservationRoom, closeActiveAllocation, insertAllocation } = require('../../services/allocation');
const { estimateLocalTax } = require('../../services/tax');
const pricing = require('../../services/pricing');
const bookingTypes = require('../../services/booking-types');
const demandPricing = require('../../services/demand-pricing');
const loyalty = require('../../services/loyalty');
const gstin = require('../../services/gstin');
const {
  BOOKING_SOURCES,
  LABELS,
  OtaValidationError,
  normalizeBookingSource,
  isOtaSource,
  buildOtaFields,
  computeOtaFinancials,
  deriveCollectionStatus,
  findDuplicateReference,
  recalculateActualSettlement,
  decorateOta
} = require('../../services/ota');

const BOOKING_ROLES = ['admin', 'general_manager', 'front_desk', 'cashier'];

// Telling the hotel's website about a status change needs the internet. The
// front desk must not wait for it, so the push goes to the background job
// queue, which retries on its own when the website is slow or offline.
function queueWebsitePush(propertyId, reservation, type, reason = null, assignedRoom = null, extra = {}) {
  const pushNow = () => {
    websiteSync.pushBookingStatus(propertyId, reservation, type, reason, assignedRoom, extra)
      .catch(err => console.warn(`Website status push failed: ${err.message}`));
  };
  try {
    const jobs = require('../../services/jobs');
    if (jobs.types().includes('website.push_booking_status')) {
      jobs.enqueue('website.push_booking_status', {
        property_id: propertyId,
        reservation,
        type,
        reason,
        assigned_room: assignedRoom,
        extra
      }, { propertyId }).catch(err => {
        console.warn(`Website push could not be queued: ${err.message}`);
        pushNow();
      });
      return;
    }
  } catch (err) {
    // A queue problem falls back to a direct push.
  }
  pushNow();
}

// Refund details sent to the hotel website so the guest's booking page shows
// the cancellation and refund recorded in Nexuzy PMS (not just "cancelled").
async function websiteRefundExtra(reservation, refund, reason) {
  const amount = round2(refund && refund.amount);
  const refunded = await db.get(
    'SELECT COALESCE(SUM(amount), 0) AS total FROM payment_refunds WHERE reservation_id = ?',
    [reservation.id]
  );
  return {
    refund_amount: amount,
    refund_method: (refund && (refund.method || refund.refund_method)) || 'cash',
    refund_reference: (refund && (refund.receipt_number || refund.id)) || null,
    refund_reason: reason || (refund && refund.reason) || null,
    refund_status: 'processed',
    refunded_amount: round2(refunded ? refunded.total : amount),
    paid_amount: Number(reservation.deposit_paid) || 0,
    total_amount: Number(reservation.total_amount) || 0
  };
}

function escapeHtml(value) {
  return String(value === null || value === undefined ? '' : value).replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]));
}

function bookingEmailHtml({ property = {}, guest = {}, booking = {}, price = {}, title, documentNumber }) {
  const logoPath = resolveLogoPath(property.logo_url);
  const logo = logoPath ? `<img src="cid:property-logo" alt="${escapeHtml(property.name || 'Property')} logo" style="display:block;max-width:150px;max-height:64px;margin:0 auto 18px">` : '';
  const currency = escapeHtml(price.currency_symbol || '₹');
  const cell = (label, value) => `<tr><td style="padding:10px 12px;color:#64748b;border-bottom:1px solid #e2e8f0">${label}</td><td style="padding:10px 12px;text-align:right;color:#0f172a;font-weight:600;border-bottom:1px solid #e2e8f0">${value}</td></tr>`;
  return `<!doctype html><html><body style="margin:0;background:#f1f5f9;font-family:Arial,Helvetica,sans-serif;color:#0f172a"><table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="padding:28px 12px"><tr><td align="center"><table role="presentation" width="600" cellspacing="0" cellpadding="0" style="max-width:600px;width:100%;background:#fff;border-radius:12px;overflow:hidden"><tr><td style="background:#12304a;padding:26px 32px;text-align:center">${logo}<div style="font-size:22px;font-weight:bold;color:#fff">${escapeHtml(property.name || 'Nexuzy PMS')}</div><div style="color:#dbeafe;font-size:13px;margin-top:8px">${escapeHtml(title || 'Booking document')}</div></td></tr><tr><td style="padding:28px 32px"><p style="font-size:16px">Dear ${escapeHtml(guest.name || 'Guest')},</p><p style="line-height:1.6;color:#475569">Your booking document is attached. Please keep it for your records.</p><table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="border:1px solid #e2e8f0;border-radius:8px;font-size:14px">${cell('Booking reference', escapeHtml(booking.reference || '—'))}${cell('Document number', escapeHtml(documentNumber || '—'))}${cell('Total amount', `${currency}${escapeHtml(Number(price.total_amount || 0).toFixed(2))}`)}${cell('Advance received', `${currency}${escapeHtml(Number(price.advance_received || 0).toFixed(2))}`)}${cell('Balance due', `${currency}${escapeHtml(Number(price.balance_due || 0).toFixed(2))}`)}</table><p style="font-size:13px;color:#64748b;line-height:1.6;margin-top:22px">${escapeHtml(property.phone || '')}${property.email ? ` · ${escapeHtml(property.email)}` : ''}</p></td></tr><tr><td style="padding:14px 32px;background:#f8fafc;color:#94a3b8;font-size:11px;text-align:center">Generated by Nexuzy PMS</td></tr></table></td></tr></table></body></html>`;
}
const APPROVER_ROLES = ['admin', 'general_manager'];

function idempotencyKey(req, body = {}) {
  return req.headers['idempotency-key'] || body.idempotency_key || null;
}

function nightsBetween(checkIn, checkOut) {
  const nights = Math.round((new Date(checkOut) - new Date(checkIn)) / 86400000);
  return Number.isFinite(nights) ? nights : 0;
}

async function roomConflict(conn, roomId, checkIn, checkOut, excludeReservationId = null) {
  const room = await conn.get('SELECT * FROM rooms WHERE id = ?', [roomId]);
  if (!room) return 'Selected room does not exist';
  if (['out_of_order', 'out_of_service', 'blocked'].includes(room.operational_status)) {
    return `Room ${room.room_number} is ${room.operational_status.replace(/_/g, ' ')} and cannot be sold`;
  }
  const start = bookingTypes.toSqlTimestamp(checkIn);
  const end = bookingTypes.toSqlTimestamp(checkOut);
  if (!start || !end || end <= start) return 'Valid booking start and end are required';

  // Timestamp overlap: existing_start < requested_end AND existing_end > requested_start.
  // Bookings without timestamps keep the overnight date boundaries.
  const stay = await conn.get(
    `SELECT room_number FROM rooms WHERE id = ? AND EXISTS (
       SELECT 1 FROM stays s
       WHERE s.room_id = rooms.id AND s.status = 'occupied'
         AND s.check_in_time < ? AND COALESCE(s.expected_check_out_at, s.expected_check_out || ' 00:00:00') > ?
     )`,
    [roomId, end, start]
  );
  if (stay) return `Double booking prevented: Room ${room.room_number} is already occupied for selected dates.`;

  const reservation = await conn.get(
    `SELECT r.room_number FROM rooms r
     WHERE r.id = ? AND EXISTS (
       SELECT 1 FROM reservations res
       WHERE res.assigned_room_id = r.id
         AND NOT EXISTS (SELECT 1 FROM room_allocations ra WHERE ra.reservation_id = res.id AND ra.allocation_status IN ('assigned', 'checked_in'))
         AND res.status IN ('confirmed','awaiting_advance','tentative','partially_paid','fully_prepaid','checked_in')
         AND (? IS NULL OR res.id != ?)
         AND ${bookingTypes.startExpr('res')} < ? AND ${bookingTypes.endExpr('res')} > ?
     )`,
    [roomId, excludeReservationId, excludeReservationId, end, start]
  );
  const allocation = await conn.get(
    `SELECT r.room_number FROM rooms r
     WHERE r.id = ? AND EXISTS (
       SELECT 1 FROM room_allocations ra JOIN reservations res ON res.id = ra.reservation_id
       WHERE ra.room_id = r.id AND ra.allocation_status IN ('assigned', 'checked_in')
         AND res.status IN ('confirmed','awaiting_advance','tentative','partially_paid','fully_prepaid','checked_in')
         AND (? IS NULL OR res.id != ?)
         AND ${bookingTypes.startExpr('res')} < ? AND ${bookingTypes.endExpr('res')} > ?
     )`,
    [roomId, excludeReservationId, excludeReservationId, end, start]
  );
  if (reservation || allocation) return `Double booking prevented: Room ${(reservation || allocation).room_number} is already reserved for selected dates.`;

  const group = await conn.get(
    `SELECT r.room_number FROM rooms r
     WHERE r.id = ? AND EXISTS (
       SELECT 1 FROM group_room_reservations gr
       WHERE gr.assigned_room_id = r.id
         AND gr.status IN ('reserved','checked_in')
         AND ${bookingTypes.groupStartExpr('gr')} < ? AND ${bookingTypes.groupEndExpr('gr')} > ?
     )`,
    [roomId, end, start]
  );
  if (group) return `Double booking prevented: Room ${group.room_number} is held by a group reservation for selected dates.`;
  return null;
}

async function priceStay(conn, roomTypeId, ratePerNight, checkIn, checkOut) {
  const roomType = await conn.get('SELECT * FROM room_types WHERE id = ?', [roomTypeId]);
  if (!roomType) throw new Error('Room type not found');
  const nights = Math.max(1, nightsBetween(checkIn, checkOut));
  const roomTotal = round2(Number(ratePerNight) * nights);
  const tax = round2(roomTotal * (Number(roomType.tax_rate || 0) / 100));
  return { roomType, nights, roomTotal, tax, total: round2(roomTotal + tax) };
}

async function issueBookingDocument(conn, { reservation, documentType, userId, propertyId }) {
  if (documentType === 'booking_confirmation' &&
      !['confirmed', 'checked_in', 'checked_out'].includes(reservation.status)) {
    throw new Error('Booking confirmation cannot be issued until the booking is confirmed.');
  }
  const payload = await buildBookingDocumentPayload(conn, reservation.id, documentType);
  const number = await nextDocumentNumber(conn, propertyId, documentType);
  let version = 1;
  if (documentType === 'booking_confirmation') {
    const previous = await conn.get(
      `SELECT COUNT(*) AS count FROM booking_documents
       WHERE reservation_id = ? AND document_type = 'booking_confirmation'`,
      [reservation.id]
    );
    version = Number(previous.count) + 1;
    await conn.run(
      `UPDATE booking_documents SET status = 'superseded'
       WHERE reservation_id = ? AND document_type = 'booking_confirmation' AND status = 'issued'`,
      [reservation.id]
    );
  }
  const id = await insertDocument(conn, {
    propertyId,
    reservationId: reservation.id,
    documentType,
    documentNumber: number,
    version,
    payload,
    totalAmount: payload.price_summary.total_amount,
    balanceAmount: payload.price_summary.balance_due,
    issuedBy: userId
  });
  return conn.get('SELECT * FROM booking_documents WHERE id = ?', [id]);
}

async function refundReservation(conn, { reservation, amount, method, reason, userId, propertyId, transactionRef = null }) {
  const refundAmount = round2(amount);
  if (!(refundAmount > 0)) throw new Error('Valid refund amount required');
  if (!reason) throw new Error('Refund reason is required');

  const ctx = await getBookingContext(conn, reservation.id);
  if (refundAmount > ctx.totals.net_advance + 0.004) {
    throw new Error(`Refund exceeds the net advance received (${ctx.totals.net_advance})`);
  }

  const refundNo = await nextDocumentNumber(conn, propertyId, 'credit_note');
  const refundId = uuidv4();
  await conn.run(
    `INSERT INTO payment_refunds
     (id, receipt_number, property_id, reservation_id, folio_id, amount, refund_method,
      reason, transaction_ref, approved_by, created_by)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      refundId, refundNo, propertyId, reservation.id, reservation.folio_id || null,
      refundAmount, method || 'cash', reason, transactionRef, userId, userId
    ]
  );

  await insertDocument(conn, {
    propertyId,
    reservationId: reservation.id,
    documentType: 'credit_note',
    documentNumber: refundNo,
    payload: {
      document_label: 'CREDIT NOTE / REFUND VOUCHER',
      is_tax_invoice: false,
      disclaimer: 'This records an authorised refund against a booking advance. It is not a tax invoice.',
      booking_reference: reservation.booking_reference,
      amount: refundAmount,
      method: method || 'cash',
      reason,
      issued_at: new Date().toISOString()
    },
    totalAmount: refundAmount,
    issuedBy: userId
  });

  const refunded = await conn.get(
    'SELECT COALESCE(SUM(amount), 0) AS total FROM payment_refunds WHERE reservation_id = ?',
    [reservation.id]
  );
  const advances = await conn.get(
    `SELECT COALESCE(SUM(amount), 0) AS total FROM payments
     WHERE reservation_id = ? AND payment_type = 'advance_deposit'
       AND COALESCE(status, 'posted') = 'posted'`,
    [reservation.id]
  );
  const net = round2(Number(advances.total) - Number(refunded.total));
  const total = Number(reservation.total_amount) || 0;
  const paymentStatus = net <= 0
    ? 'refunded'
    : (total > 0 && net >= total - 0.004 ? 'fully_prepaid' : 'partially_paid');
  await conn.run(
    `UPDATE reservations
     SET refunded_amount = ?, payment_status = ?, updated_at = CURRENT_TIMESTAMP
     WHERE id = ?`,
    [round2(refunded.total), paymentStatus, reservation.id]
  );

  return {
    id: refundId,
    receipt_number: refundNo,
    amount: refundAmount,
    method: method || 'cash',
    reason,
    transaction_ref: transactionRef,
    status: 'processed'
  };
}

function shiftDate(date, days) {
  const base = new Date(`${String(date).slice(0, 10)}T00:00:00Z`);
  base.setUTCDate(base.getUTCDate() + Number(days || 0));
  return base.toISOString().slice(0, 10);
}

// Printable booking bill: the reserved stay plus every advance received.
// It is deliberately not a tax invoice; the GST invoice is issued at checkout.
function bookingBillDate(value) {
  const raw = String(value || '').slice(0, 10);
  const match = raw.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  return match ? `${match[3]}/${match[2]}/${match[1]}` : raw;
}

function buildBookingBillInvoice(ctx) {
  const r = ctx.reservation;
  const roomCount = Math.max(1, Number(r.room_count) || 1);
  const nights = Math.max(1, Number(ctx.nights) || 1);
  let snapshot = {};
  try { snapshot = JSON.parse(r.tax_snapshot || '{}') || {}; } catch (err) { snapshot = {}; }
  // A website booking stores the exact room rent (with any website date price
  // adjustment). Use it when present so the bill matches the website. Older
  // bookings fall back to the saved nightly rate.
  const snapshotRoomTotal = snapshot.room_total !== undefined && snapshot.room_total !== null
    ? round2(Number(snapshot.room_total) || 0) : 0;
  // rate_per_night is the rate for ONE room. A 2-room booking for one night
  // costs 2 x rate, so the room total must multiply by the room count.
  const roomTotal = snapshotRoomTotal > 0
    ? snapshotRoomTotal
    : round2(Number(r.rate_per_night) * nights * roomCount);
  const taxRate = Number(r.room_tax_rate || 0);
  const hasDiscountSnapshot = snapshot.loyalty_discount !== undefined || snapshot.discount !== undefined
    || snapshot.promotion_discount !== undefined || snapshot.gst_amount !== undefined
    || snapshot.tax_total !== undefined || snapshotRoomTotal > 0;
  const loyaltyInfo = (snapshot.loyalty && typeof snapshot.loyalty === 'object') ? snapshot.loyalty : {};
  let loyaltyDiscount = 0;
  let otherDiscount = 0;
  let additionalCharges = 0;
  let taxableRoom = roomTotal;
  let tax = round2(roomTotal * (taxRate / 100));
  if (hasDiscountSnapshot) {
    // Newer bookings store the full breakdown. The loyalty discount reduces
    // room rent only; GST is charged on the discounted room rent.
    loyaltyDiscount = Math.min(roomTotal, Math.max(0, round2(Number(snapshot.loyalty_discount || loyaltyInfo.discount_amount || 0))));
    const totalDiscount = Math.max(0, round2(Number(snapshot.discount || 0)));
    otherDiscount = Math.min(Math.max(0, roomTotal - loyaltyDiscount), Math.max(0, round2(totalDiscount - loyaltyDiscount)));
    additionalCharges = Math.max(0, round2(Number(snapshot.additional_charges || 0)));
    taxableRoom = round2(Math.max(0, roomTotal - loyaltyDiscount - otherDiscount));
    tax = snapshot.gst_amount !== undefined
      ? Math.max(0, round2(Number(snapshot.gst_amount) || 0))
      : (snapshot.tax_total !== undefined
        ? Math.max(0, round2(Number(snapshot.tax_total) || 0))
        : round2(taxableRoom * (taxRate / 100)));
  } else {
    // Older bookings did not store the breakdown: keep their saved total exact.
    const adjustments = round2(Number(ctx.totals.total_amount) - roomTotal - tax);
    if (adjustments < 0) otherDiscount = Math.min(roomTotal, Math.abs(adjustments));
    else additionalCharges = adjustments;
    taxableRoom = round2(Math.max(0, roomTotal - otherDiscount));
  }
  const stayDates = `${bookingBillDate(r.check_in_date)} to ${bookingBillDate(r.check_out_date)}`;

  // One line per booked room, so a 2- or 3-room booking shows every room and
  // its own charge instead of only the first room. The room total and the tax
  // are split evenly, which keeps the bill total exactly the same.
  const rooms = Array.isArray(ctx.reservation.room_details) ? ctx.reservation.room_details : [];
  let items;
  if (roomCount > 1) {
    // A multi-room booking bills every room, even before the desk assigns them.
    // Assigned rooms print their number and AC type; the rest print their slot.
    const showRoomNumber = Number(r.advance_bill_show_room === 0) ? false : true;
    const lines = rooms.length && showRoomNumber
      ? rooms.map(room => ({ label: `Room ${room.room_number} (${room.ac_label})` }))
      : Array.from({ length: roomCount }, (_, index) => ({ label: `Room ${index + 1} of ${roomCount}` }));
    const perLineTax = round2(tax / lines.length);
    items = lines.map((line, index) => {
      // The last room takes the rounding remainder, so the tax lines add up to
      // the GST printed in the summary.
      const lineTax = index === lines.length - 1
        ? round2(tax - perLineTax * (lines.length - 1))
        : perLineTax;
      const lineSubtotal = round2(roomTotal / lines.length);
      return {
        description: `${r.room_type_name} · ${line.label} — ${nights} night(s), ${stayDates}`,
        hsn_sac: r.hsn_sac || '996311',
        quantity: nights,
        unit_price: round2(lineSubtotal / nights),
        tax_rate: taxRate,
        tax_amount: lineTax,
        total_amount: round2(lineSubtotal + lineTax)
      };
    });
  } else {
    const acLabel = ctx.reservation.ac_label ? ` (${ctx.reservation.ac_label})` : '';
    items = [{
      description: `${r.room_type_name}${acLabel} stay: ${nights} night(s), ${stayDates}`,
      hsn_sac: r.hsn_sac || '996311',
      quantity: nights,
      unit_price: round2(roomTotal / nights),
      tax_rate: taxRate,
      tax_amount: tax,
      total_amount: round2(roomTotal + tax)
    }];
  }

  const tierName = loyaltyInfo.loyalty_tier || null;
  // Discounts are not item lines. The bill prints one Discount summary line
  // after Room Rent and before tax, using loyalty_discount + other_discount.
  if (additionalCharges > 0.004) {
    items.push({
      description: 'Additional charges',
      hsn_sac: '',
      quantity: 1,
      unit_price: additionalCharges,
      tax_rate: 0,
      tax_amount: 0,
      total_amount: additionalCharges
    });
  }

  return {
    // The owner's custom invoice reference (prefix-date-sequence) is the number
    // printed on the bill. The booking reference keeps its own meta row.
    invoice_number: r.bill_number || r.booking_reference,
    booking_reference: r.booking_reference,
    date: new Date().toISOString().slice(0, 10),
    document_label: 'BOOKING BILL / ADVANCE INVOICE',
    is_tax_invoice: false,
    disclaimer: 'Booking bill showing the reserved stay and advances received. The GST tax invoice is issued at checkout.',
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
      logo_url: r.logo_url,
      bank_name: r.bank_name,
      bank_account_number: r.bank_account_number,
      bank_ifsc: r.bank_ifsc,
      upi_id: r.upi_id
    },
    customer: {
      name: r.guest_name,
      company: r.guest_company,
      gstin: r.guest_gstin,
      phone: r.guest_phone,
      address: r.guest_address || null,
      city: r.guest_city || null,
      state: r.guest_state || null
    },
    // The hotel can hide the room number on a booking advance bill. The
    // checkout tax invoice always prints it.
    room_number: Number(r.advance_bill_show_room === 0) ? null : (r.room_numbers || r.room_number),
    room_category: [r.room_type_name, ctx.reservation.ac_label].filter(Boolean).join(' · '),
    guest_count: `${Math.max(1, Number(r.adult_count) || 1)} adult(s)` + (Number(r.child_count) > 0 ? `, ${Number(r.child_count)} child(ren)` : '') + (roomCount > 1 ? ` · ${roomCount} room(s)` : ''),
    payment_method: ctx.payments.length ? ctx.payments[0].payment_method : null,
    items,
    room_rent: roomTotal,
    loyalty_discount: loyaltyDiscount,
    loyalty_tier: tierName,
    other_discount: otherDiscount,
    additional_charges: additionalCharges,
    subtotal: taxableRoom,
    taxable_value: taxableRoom,
    total_tax: tax,
    cgst: round2(tax / 2),
    sgst: round2(tax - round2(tax / 2)),
    grand_total: round2(taxableRoom + tax + additionalCharges),
    paid_amount: ctx.totals.net_advance,
    balance_due: round2(round2(taxableRoom + tax + additionalCharges) - ctx.totals.net_advance),
    currency_symbol: r.currency_symbol || '₹'
  };
}

// A booking bill gets one custom number from the property's invoice series the
// first time it is printed, and keeps that number on every later print.
async function ensureBookingBillNumber(reservation) {
  if (!reservation) return null;
  if (reservation.bill_number) return reservation.bill_number;
  return db.transaction(async (conn) => {
    const current = await conn.get('SELECT bill_number FROM reservations WHERE id = ?', [reservation.id]);
    if (current && current.bill_number) return current.bill_number;
    const number = await nextDocumentNumber(conn, reservation.property_id, 'booking_bill');
    await conn.run('UPDATE reservations SET bill_number = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?', [number, reservation.id]);
    return number;
  });
}

// The reservation tab prints the document that matches the booking's life
// stage: an advance booking bill before arrival and while the guest is in
// house, and the complete checkout bill/tax invoice once the stay is checked
// out. It never keeps printing the advance bill after the guest has left.
async function resolveReservationBill(conn, reservationId, propertyId) {
  const stay = await conn.get(
    `SELECT s.id, s.status, s.check_in_time, s.expected_check_out,
            f.id AS folio_id, f.folio_number, f.status AS folio_status
     FROM stays s
     LEFT JOIN folios f ON f.stay_id = s.id
     WHERE s.reservation_id = ? AND s.property_id = ?
     ORDER BY s.check_in_time DESC LIMIT 1`,
    [reservationId, propertyId]
  );

  if (stay && (stay.status === 'checked_out' || stay.folio_status === 'closed')) {
    const invoice = stay.folio_id ? await conn.get(
      `SELECT id FROM invoices
       WHERE folio_id = ? AND invoice_type = 'tax_invoice' AND status != 'cancelled'
       ORDER BY created_at DESC LIMIT 1`,
      [stay.folio_id]
    ) : null;
    if (invoice) {
      const payload = await getInvoiceResponse(conn, invoice.id);
      if (payload) return { kind: 'final_invoice', invoice: payload, stay };
    }
    if (stay.folio_id) {
      const preview = await buildCheckoutPreview(conn, stay.id, propertyId);
      if (preview) {
        return { kind: 'checkout_bill', invoice: checkoutBillPayload(preview), preview, stay };
      }
    }
  }

  const ctx = await getBookingContext(conn, reservationId);
  if (!ctx) return null;
  ctx.reservation.bill_number = await ensureBookingBillNumber(ctx.reservation).catch(() => null);
  return { kind: 'booking_bill', invoice: buildBookingBillInvoice(ctx), ctx, stay };
}

// ---------------------------------------------------------------
// Guests
// ---------------------------------------------------------------
router.get('/guests', authenticateToken, requireRoles(...BOOKING_ROLES), async (req, res) => {
  try {
    const { search } = req.query;
    // Every guest query is limited to the logged-in property.
    const params = [req.user.property_id];
    let query = 'SELECT * FROM guests WHERE property_id = ?';
    const term = String(search || '').trim();
    if (term) {
      const like = `%${term}%`;
      const phoneDigits = loyalty.normalizePhone(term, req.user.phone_country_code || '91');
      query += ' AND (first_name LIKE ? OR last_name LIKE ? OR phone LIKE ? OR email LIKE ? OR (phone != "" AND phone LIKE ?))';
      params.push(like, like, like, like, `%${phoneDigits.slice(-10)}%`);
    }
    query += ' ORDER BY created_at DESC LIMIT 50';
    const guests = await db.all(query, params);
    res.json({ success: true, guests });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// POST /guests/resolve — match a name, mobile and email against this property's
// guest profiles. Never auto-links a shared phone/email under a different name.
router.post('/guests/resolve', authenticateToken, requireRoles(...BOOKING_ROLES), async (req, res) => {
  try {
    const body = req.body || {};
    const result = await loyalty.searchGuestIdentity(req.user.property_id, {
      name: body.name || `${body.first_name || ''} ${body.last_name || ''}`,
      phone: body.phone || body.mobile,
      email: body.email
    });
    res.json({ success: true, ...result });
  } catch (err) {
    res.status(400).json({ success: false, error: err.message });
  }
});

// GET /guests/:id/loyalty — repeat guest profile and previous stays.
router.get('/guests/:id/loyalty', authenticateToken, requireRoles(...BOOKING_ROLES), async (req, res) => {
  try {
    const profile = await loyalty.getGuestLoyaltyProfile(req.user.property_id, req.params.id);
    if (!profile) return res.status(404).json({ success: false, error: 'Guest not found for this hotel' });
    res.json({ success: true, profile });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// POST /quote — server-side rate preview. Uses rate rules and the hotel's
// demand-pricing policy so reservation and walk-in forms show the real selling
// rate before the booking is saved.
router.post('/quote', authenticateToken, requireRoles(...BOOKING_ROLES), async (req, res) => {
  try {
    const body = req.body || {};
    const roomType = await db.get('SELECT * FROM room_types WHERE id = ? AND property_id = ?', [body.room_type_id, req.user.property_id]);
    if (!roomType) return res.status(404).json({ success: false, error: 'Room type not found' });
    const property = await db.get('SELECT * FROM properties WHERE id = ?', [req.user.property_id]);
    const quoteType = bookingTypes.normalizeType(body.booking_type || body.bookingType, 'overnight');
    if (quoteType !== 'overnight') {
      const roomsN = Math.max(1, Math.min(50, Number(body.rooms || body.room_count) || 1));
      const normalized = bookingTypes.normalizeNonOvernightRequest(property, roomType, body);
      const charge = normalized.charge;
      return res.json({
        success: true,
        quote: {
          booking_type: quoteType,
          check_in_at: normalized.start_at,
          check_out_at: normalized.end_at,
          hourly_hours: normalized.hours,
          rate_per_night: charge.room_amount,
          average_nightly_rate: charge.room_amount,
          final_nightly_rate: charge.room_amount,
          base_nightly_rate: charge.room_amount,
          pre_demand_rate: charge.room_amount,
          demand_level: 'none',
          demand_adjustment: 0,
          occupancy_percent: 0,
          nightly_rates: [{ date: normalized.check_in_date, rate: charge.room_amount }],
          dates: [normalized.check_in_date],
          ac_type: pricing.normalizeAcType(body.ac_preference || body.ac_type) || 'any',
          room_total: round2(charge.room_amount * roomsN),
          extra_amount: charge.extra_amount || 0,
          gst_rate: charge.tax_rate,
          gst_amount: round2(charge.gst_amount * roomsN),
          total: round2(charge.total * roomsN),
          stop_sell: false,
          stop_sell_dates: []
        }
      });
    }
    const checkIn = pricing.dateOnly(body.check_in_date || body.check_in);
    const checkOut = pricing.dateOnly(body.check_out_date || body.check_out);
    if (!pricing.validDate(checkIn) || !pricing.validDate(checkOut) || pricing.nightsBetween(checkIn, checkOut) <= 0) {
      return res.status(400).json({ success: false, error: 'Valid check-in and check-out dates are required' });
    }
    const requestedAc = pricing.normalizeAcType(body.ac_preference || body.ac_type);
    const effectiveAc = pricing.resolveAcType(roomType, requestedAc, property && property.default_ac_preference);
    const rooms = Math.max(1, Math.min(50, Number(body.rooms || body.room_count) || 1));
    const adults = Math.max(1, Number(body.adults || body.adult_count) || 1);
    const children = Math.max(0, Number(body.children || body.child_count) || 0);
    const rateRules = await pricing.loadRateRules(db, req.user.property_id, roomType.id);
    const demand = await demandPricing.quoteContext(req.user.property_id, roomType, effectiveAc, checkIn, checkOut);
    const quote = pricing.quote(roomType, { acType: effectiveAc, checkIn, checkOut, rooms, adults, children, rules: rateRules, demand });
    res.json({
      success: true,
      quote: {
        rate_per_night: quote.rate_per_night,
        average_nightly_rate: quote.average_nightly_rate,
        final_nightly_rate: quote.final_nightly_rate,
        base_nightly_rate: quote.base_nightly_rate,
        pre_demand_rate: quote.pre_demand_rate,
        demand_level: quote.demand_level,
        demand_adjustment: quote.demand_adjustment,
        occupancy_percent: quote.occupancy_percent,
        nightly_rates: quote.nightly_rates,
        dates: quote.dates,
        ac_type: quote.ac_type,
        room_total: quote.room_total,
        gst_rate: quote.gst_rate,
        total: quote.total,
        stop_sell: quote.stop_sell,
        stop_sell_dates: quote.stop_sell_dates
      }
    });
  } catch (err) {
    res.status(400).json({ success: false, error: err.message });
  }
});

// POST /loyalty/quote — server-side price preview with loyalty discount.
router.post('/loyalty/quote', authenticateToken, requireRoles(...BOOKING_ROLES), async (req, res) => {
  try {
    const body = req.body || {};
    const roomType = await db.get('SELECT * FROM room_types WHERE id = ? AND property_id = ?', [body.room_type_id, req.user.property_id]);
    if (!roomType) return res.status(404).json({ success: false, error: 'Room type not found' });
    const property = await db.get('SELECT * FROM properties WHERE id = ?', [req.user.property_id]);
    const quoteType = bookingTypes.normalizeType(body.booking_type || body.bookingType, 'overnight');
    if (quoteType !== 'overnight') {
      const roomsN = Math.max(1, Math.min(50, Number(body.rooms || body.room_count) || 1));
      const normalized = bookingTypes.normalizeNonOvernightRequest(property, roomType, body);
      const charge = normalized.charge;
      return res.json({
        success: true,
        quote: {
          booking_type: quoteType,
          check_in_at: normalized.start_at,
          check_out_at: normalized.end_at,
          hourly_hours: normalized.hours,
          rate_per_night: charge.room_amount,
          average_nightly_rate: charge.room_amount,
          final_nightly_rate: charge.room_amount,
          base_nightly_rate: charge.room_amount,
          pre_demand_rate: charge.room_amount,
          demand_level: 'none',
          demand_adjustment: 0,
          occupancy_percent: 0,
          nightly_rates: [{ date: normalized.check_in_date, rate: charge.room_amount }],
          dates: [normalized.check_in_date],
          ac_type: pricing.normalizeAcType(body.ac_preference || body.ac_type) || 'any',
          room_total: round2(charge.room_amount * roomsN),
          extra_amount: charge.extra_amount || 0,
          gst_rate: charge.tax_rate,
          gst_amount: round2(charge.gst_amount * roomsN),
          total: round2(charge.total * roomsN),
          stop_sell: false,
          stop_sell_dates: []
        }
      });
    }
    const checkIn = pricing.dateOnly(body.check_in_date || body.check_in);
    const checkOut = pricing.dateOnly(body.check_out_date || body.check_out);
    if (!pricing.validDate(checkIn) || !pricing.validDate(checkOut) || pricing.nightsBetween(checkIn, checkOut) <= 0) {
      return res.status(400).json({ success: false, error: 'Valid check-in and check-out dates are required' });
    }
    const requestedAc = pricing.normalizeAcType(body.ac_preference || body.ac_type);
    if (pricing.requiresAcChoice(roomType) && !requestedAc) {
      return res.status(400).json({ success: false, error: 'Choose AC or Non-AC for this room category.' });
    }
    const effectiveAc = pricing.resolveAcType(roomType, requestedAc, property && property.default_ac_preference);
    const rooms = Math.max(1, Math.min(50, Number(body.rooms || body.room_count) || 1));
    const nights = Math.max(1, pricing.nightsBetween(checkIn, checkOut));
    const adults = Math.max(1, Number(body.adults || body.adult_count) || 1);
    const children = Math.max(0, Number(body.children || body.child_count) || 0);
    const rateRules = await pricing.loadRateRules(db, req.user.property_id, roomType.id);
    const demand = await demandPricing.quoteContext(req.user.property_id, roomType, effectiveAc, checkIn, checkOut);
    const quote = pricing.quote(roomType, { acType: effectiveAc, checkIn, checkOut, rooms, adults, children, rules: rateRules, demand });
    const guestId = body.guest_id;
    let profile = null;
    if (guestId) {
      profile = await loyalty.getGuestLoyaltyProfile(req.user.property_id, guestId);
      if (!profile) return res.status(404).json({ success: false, error: 'Guest not found for this hotel' });
    }
    const settings = await loyalty.getSettings(req.user.property_id);
    const channel = body.channel || body.booking_source || 'direct';
    let loyaltyResult = { eligible: false, reason: profile ? 'loyalty_off' : 'guest_not_found', discount_amount: 0, loyalty_tier: null };
    if (profile && body.apply_loyalty !== false && settings.enabled) {
      loyaltyResult = loyalty.calculateDiscount(profile, settings, {
        roomTotal: quote.room_total, nights, rooms, roomTypeId: roomType.id, channel, checkIn
      });
    }
    let loyaltyAmount = loyaltyResult.discount_amount || 0;
    let overrideUsed = false;
    if (profile && body.loyalty_override_percent !== undefined && body.loyalty_override_percent !== null && body.loyalty_override_percent !== '') {
      if (!settings.allow_manual_override || !['admin', 'general_manager'].includes(req.user.role)) {
        return res.status(403).json({ success: false, error: 'Manual loyalty discount override is not allowed for this user.' });
      }
      const percent = Number(body.loyalty_override_percent);
      if (!Number.isFinite(percent) || percent < 0 || percent > 100) {
        return res.status(400).json({ success: false, error: 'Override discount percent must be between 0 and 100.' });
      }
      const override = loyalty.combineDiscounts({
        roomTotal: quote.room_total, nights, rooms, loyaltyAmount: quote.room_total * (percent / 100), otherAmount: 0, settings
      });
      loyaltyAmount = override.loyalty_discount;
      loyaltyResult = { ...loyaltyResult, eligible: loyaltyAmount > 0, discount_amount: loyaltyAmount, applied_percent: percent, reason: 'manual_override', loyalty_tier: loyaltyResult.loyalty_tier || 'Manual override' };
      overrideUsed = true;
    }
    const taxableRoom = pricing.round2(Math.max(0, quote.room_total - loyaltyAmount));
    const gst = pricing.round2(taxableRoom * (quote.gst_rate / 100));
    const breakdown = {
      guest_id: guestId || null, room_type_id: roomType.id, channel, check_in: checkIn, check_out: checkOut,
      nights, rooms, base_room_rate: quote.base_nightly_rate, base_room_amount: quote.room_total,
      seasonal_adjustment: 0, demand_adjustment: pricing.round2(quote.demand_adjustment * nights * rooms),
      extra_guest_charges: quote.extra_adult_total, loyalty: { ...loyaltyResult, override: overrideUsed },
      loyalty_discount: loyaltyAmount,
      final_room_amount: taxableRoom,
      taxable_amount: pricing.round2(taxableRoom + quote.extra_adult_total),
      gst,
      total: pricing.round2(taxableRoom + quote.extra_adult_total + gst),
      quote
    };
    await loyalty.recordQuote(req.user.property_id, breakdown, req.user.id);
    res.json({ success: true, breakdown, profile: profile ? {
      status: profile.status, completed_stays: profile.completed_stays, completed_nights: profile.completed_nights,
      last_checkout: profile.last_checkout, previous_room_category: profile.previous_room_category,
      previous_booking_channel: profile.previous_booking_channel, lifetime_revenue: profile.lifetime_revenue,
      loyalty_tier: profile.loyalty_tier, history: profile.history
    } : null });
  } catch (err) {
    res.status(400).json({ success: false, error: err.message });
  }
});

router.post('/guests', authenticateToken, requireRoles(...BOOKING_ROLES), async (req, res) => {
  try {
    const { first_name, last_name, phone, email, id_type, id_number, address, city, state, company_name, gstin } = req.body;
    if (!first_name || !phone) {
      return res.status(400).json({ success: false, error: 'First name and phone are required' });
    }
    const id = uuidv4();
    await db.run(
      `INSERT INTO guests (id, property_id, first_name, last_name, phone, email, id_type, id_number, address, city, state, company_name, gstin)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [id, req.user.property_id, first_name, last_name, phone, email, id_type, id_number, address, city, state, company_name, gstin]
    );
    const guest = await db.get('SELECT * FROM guests WHERE id = ?', [id]);
    res.json({ success: true, guest });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// ---------------------------------------------------------------
// Reservations list / detail
// ---------------------------------------------------------------
// Adds the Without GST 20-minute retention deadline to checked-out bookings so
// the Reservations screen can show that the record is still retained and when
// it will be auto-deleted. Cleanup itself remains authoritative.
async function decorateWithoutGstRetention(propertyId, reservations) {
  if (!reservations.length) return reservations;
  const property = await db.get(
    'SELECT without_gst_auto_delete_enabled FROM properties WHERE id = ?',
    [propertyId]
  ).catch(() => null);
  if (!property || Number(property.without_gst_auto_delete_enabled || 0) !== 1) return reservations;
  let cleanupSvc;
  try { cleanupSvc = require('../../services/without-gst-cleanup'); } catch (err) { return reservations; }
  for (const reservation of reservations) {
    if (reservation.stay_status !== 'checked_out') continue;
    const stay = await db.get(
      `SELECT * FROM stays WHERE reservation_id = ? AND property_id = ?
       ORDER BY check_in_time DESC LIMIT 1`,
      [reservation.id, propertyId]
    ).catch(() => null);
    if (!stay || stay.status !== 'checked_out') continue;
    if (!(await cleanupSvc.isStayWithoutGst(db, stay.id).catch(() => false))) continue;
    const outMs = cleanupSvc.parseDbTime(stay.actual_check_out_time);
    if (outMs === null) continue;
    reservation.without_gst_auto_delete = true;
    reservation.auto_delete_at = new Date(outMs + cleanupSvc.RETENTION_MS).toISOString();
  }
  return reservations;
}

router.get('/', authenticateToken, requireRoles(...BOOKING_ROLES), async (req, res) => {
  try {
    const {
      status, payment_status, from, to, search, booking_source, ota_reference,
      settlement_status, guest_name, booking_date_from, booking_date_to, ota_only,
      ota_payment_status
    } = req.query;
    const where = ['res.property_id = ?'];
    const params = [req.user.property_id];
    if (status) { where.push('res.status = ?'); params.push(status); }
    if (payment_status) { where.push('res.payment_status = ?'); params.push(payment_status); }
    if (from) { where.push('date(res.check_in_date) >= date(?)'); params.push(from); }
    if (to) { where.push('date(res.check_in_date) <= date(?)'); params.push(to); }
    if (booking_source) {
      where.push('res.booking_source = ?');
      params.push(normalizeBookingSource(booking_source));
    }
    if (ota_reference) {
      where.push('lower(trim(res.ota_reference)) = lower(?)');
      params.push(String(ota_reference).trim());
    }
    if (settlement_status) { where.push('res.settlement_status = ?'); params.push(settlement_status); }
    if (ota_payment_status) { where.push('res.ota_payment_status = ?'); params.push(ota_payment_status); }
    if (ota_only === '1' || ota_only === 'true') {
      where.push("res.booking_source NOT IN ('direct', 'otc', 'website')");
    }
    if (booking_date_from) { where.push('date(COALESCE(res.ota_booking_date, res.created_at)) >= date(?)'); params.push(booking_date_from); }
    if (booking_date_to) { where.push('date(COALESCE(res.ota_booking_date, res.created_at)) <= date(?)'); params.push(booking_date_to); }
    if (guest_name) {
      where.push("(g.first_name LIKE ? OR g.last_name LIKE ? OR (g.first_name || ' ' || COALESCE(g.last_name,'')) LIKE ?)");
      const s = `%${guest_name}%`;
      params.push(s, s, s);
    }
    if (search) {
      where.push("(res.booking_reference LIKE ? OR res.ota_reference LIKE ? OR res.website_reference LIKE ? OR res.website_booking_id LIKE ? OR g.first_name LIKE ? OR g.last_name LIKE ? OR g.phone LIKE ?)");
      const s = `%${search}%`;
      params.push(s, s, s, s, s, s, s);
    }

    const reservations = await db.all(
      `SELECT res.*,
              g.first_name || ' ' || COALESCE(g.last_name, '') as guest_name,
              g.phone as guest_phone, g.email as guest_email,
              rt.name as room_type_name,
              r.room_number,
              (SELECT wi.integration_name FROM website_integration wi
                WHERE wi.property_id = res.property_id LIMIT 1) as website_integration_name,
              (SELECT GROUP_CONCAT(rm.room_number, ', ') FROM (
                 SELECT rm2.room_number FROM room_allocations ra2
                 JOIN rooms rm2 ON rm2.id = ra2.room_id
                 WHERE ra2.reservation_id = res.id
                   AND ra2.allocation_status IN ('assigned', 'checked_in')
                 ORDER BY rm2.room_number COLLATE NOCASE
               ) rm) as room_numbers,
              (SELECT COUNT(*) FROM booking_documents bd WHERE bd.reservation_id = res.id) as document_count,
              (SELECT s3.status FROM stays s3 WHERE s3.reservation_id = res.id
                ORDER BY s3.check_in_time DESC LIMIT 1) as stay_status,
              (SELECT i.invoice_number FROM stays s2
                JOIN folios f2 ON f2.stay_id = s2.id
                JOIN invoices i ON i.folio_id = f2.id
                WHERE s2.reservation_id = res.id AND i.invoice_type = 'tax_invoice'
                  AND i.status != 'cancelled'
                ORDER BY i.created_at DESC LIMIT 1) as final_invoice_number,
              (SELECT i2.paid_amount FROM stays s4
                JOIN folios f4 ON f4.stay_id = s4.id
                JOIN invoices i2 ON i2.folio_id = f4.id
                WHERE s4.reservation_id = res.id AND i2.invoice_type = 'tax_invoice'
                  AND i2.status != 'cancelled'
                ORDER BY i2.created_at DESC LIMIT 1) as final_invoice_paid,
              (SELECT i3.balance_due FROM stays s5
                JOIN folios f5 ON f5.stay_id = s5.id
                JOIN invoices i3 ON i3.folio_id = f5.id
                WHERE s5.reservation_id = res.id AND i3.invoice_type = 'tax_invoice'
                  AND i3.status != 'cancelled'
                ORDER BY i3.created_at DESC LIMIT 1) as final_invoice_balance
       FROM reservations res
       JOIN guests g ON res.guest_id = g.id
       JOIN room_types rt ON res.room_type_id = rt.id
       LEFT JOIN rooms r ON res.assigned_room_id = r.id
       WHERE ${where.join(' AND ')}
       ORDER BY res.check_in_date DESC, res.created_at DESC`,
      params
    );
    const decorated = reservations.map(decorateOta);
    await decorateWithoutGstRetention(req.user.property_id, decorated);
    res.json({
      success: true,
      reservations: decorated,
      booking_sources: BOOKING_SOURCES
    });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// ---------------------------------------------------------------
// OTA booking management
// ---------------------------------------------------------------
// Declared before /:id so the literal paths are not captured as reservation ids.
router.get('/ota/meta', authenticateToken, requireRoles(...BOOKING_ROLES), async (req, res) => {
  res.json({
    success: true,
    booking_sources: BOOKING_SOURCES,
    labels: LABELS
  });
});

router.get('/ota/summary', authenticateToken, requireRoles(...BOOKING_ROLES), async (req, res) => {
  try {
    const { from, to } = req.query;
    const where = ["res.property_id = ?", "res.booking_source NOT IN ('direct', 'otc', 'website')"];
    const params = [req.user.property_id];
    if (from) { where.push('date(res.check_in_date) >= date(?)'); params.push(from); }
    if (to) { where.push('date(res.check_in_date) <= date(?)'); params.push(to); }

    const rows = await db.all(
      `SELECT res.booking_source,
              COUNT(*) AS bookings,
              COALESCE(SUM(res.total_amount), 0) AS gross_booking_value,
              COALESCE(SUM(res.ota_paid_amount), 0) AS ota_collected,
              COALESCE(SUM(res.hotel_received_amount), 0) AS hotel_collected,
              COALESCE(SUM(res.ota_commission_amount), 0) AS commission,
              COALESCE(SUM(res.expected_settlement), 0) AS expected_settlement,
              COALESCE(SUM(res.actual_settlement), 0) AS actual_settlement,
              SUM(CASE WHEN res.status = 'cancelled' THEN 1 ELSE 0 END) AS cancelled,
              SUM(CASE WHEN res.ota_payment_status = 'pay_at_hotel' THEN 1 ELSE 0 END) AS pay_at_hotel,
              SUM(CASE WHEN res.ota_payment_status = 'paid_to_ota' THEN 1 ELSE 0 END) AS prepaid
       FROM reservations res
       WHERE ${where.join(' AND ')}
       GROUP BY res.booking_source`,
      params
    );
    const sources = rows.map(row => ({
      ...row,
      booking_source_label: LABELS.booking_source[row.booking_source] || row.booking_source,
      outstanding_settlement: round2(Number(row.expected_settlement) - Number(row.actual_settlement))
    }));
    const totals = sources.reduce((acc, row) => {
      acc.bookings += Number(row.bookings) || 0;
      acc.gross_booking_value = round2(acc.gross_booking_value + Number(row.gross_booking_value));
      acc.ota_collected = round2(acc.ota_collected + Number(row.ota_collected));
      acc.hotel_collected = round2(acc.hotel_collected + Number(row.hotel_collected));
      acc.commission = round2(acc.commission + Number(row.commission));
      acc.expected_settlement = round2(acc.expected_settlement + Number(row.expected_settlement));
      acc.actual_settlement = round2(acc.actual_settlement + Number(row.actual_settlement));
      acc.outstanding_settlement = round2(acc.outstanding_settlement + Number(row.outstanding_settlement));
      acc.cancelled += Number(row.cancelled) || 0;
      acc.pay_at_hotel += Number(row.pay_at_hotel) || 0;
      acc.prepaid += Number(row.prepaid) || 0;
      return acc;
    }, {
      bookings: 0, gross_booking_value: 0, ota_collected: 0, hotel_collected: 0,
      commission: 0, expected_settlement: 0, actual_settlement: 0,
      outstanding_settlement: 0, cancelled: 0, pay_at_hotel: 0, prepaid: 0
    });
    res.json({ success: true, sources, totals, from: from || null, to: to || null });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

router.post('/:id/ota-settlements', authenticateToken, requireRoles(...BOOKING_ROLES), async (req, res) => {
  try {
    const reservation = await db.get(
      'SELECT * FROM reservations WHERE id = ? AND property_id = ?',
      [req.params.id, req.user.property_id]
    );
    if (!reservation) return res.status(404).json({ success: false, error: 'Reservation not found' });
    if (!isOtaSource(reservation.booking_source)) {
      return res.status(400).json({ success: false, error: 'Settlements can only be recorded against an OTA booking' });
    }
    if (reservation.status === 'cancelled') {
      return res.status(400).json({ success: false, error: 'A cancelled booking cannot receive a new settlement' });
    }
    const amount = round2(req.body.amount);
    if (!(amount > 0)) return res.status(400).json({ success: false, error: 'Settlement amount must be greater than zero' });
    const settlementDate = req.body.settlement_date || new Date().toISOString().slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(settlementDate))) {
      return res.status(400).json({ success: false, error: 'Settlement date must be a valid date' });
    }
    const id = uuidv4();
    const result = await db.transaction(async (conn) => {
      // The settlement ledger never touches the guest payments ledger, so an
      // OTA remittance can never look like cash received at the front desk.
      await conn.run(
        `INSERT INTO ota_settlements
         (id, property_id, reservation_id, amount, settlement_date, reference, notes, created_by)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          id, req.user.property_id, reservation.id, amount, settlementDate,
          req.body.reference || null, req.body.notes || null, req.user.id
        ]
      );
      const updated = await recalculateActualSettlement(conn, reservation.id);
      return updated;
    });
    await logAudit({
      propertyId: req.user.property_id,
      userId: req.user.id,
      action: 'RECORD_OTA_SETTLEMENT',
      entityType: 'reservation',
      entityId: reservation.id,
      details: { amount, settlement_date: settlementDate, reference: req.body.reference || null },
      req
    });
    res.json({ success: true, message: 'OTA settlement recorded', settlement_id: id, ...result });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

router.get('/:id', authenticateToken, requireRoles(...BOOKING_ROLES), async (req, res) => {
  try {
    const ctx = await getBookingContext(db, req.params.id);
    if (!ctx) return res.status(404).json({ success: false, error: 'Reservation not found' });

    const otaSettlements = await db.all(
      'SELECT * FROM ota_settlements WHERE reservation_id = ? ORDER BY settlement_date ASC, created_at ASC',
      [req.params.id]
    ).catch(() => []);

    const documents = await db.all(
      `SELECT id, document_type, document_number, version, status, delivery_status,
              delivery_note, total_amount, balance_amount, issued_by, sent_at, created_at
       FROM booking_documents WHERE reservation_id = ? ORDER BY created_at DESC`,
      [req.params.id]
    );
    // Once the stay is invoiced, the invoice is the settlement truth: the folio
    // payment is not an advance, so booking totals alone must not be displayed
    // as an outstanding balance in the management panel.
    const finalInvoice = await db.get(
      `SELECT i.invoice_number, i.invoice_date, i.grand_total, i.paid_amount, i.balance_due
       FROM stays s
       JOIN folios f ON f.stay_id = s.id
       JOIN invoices i ON i.folio_id = f.id
       WHERE s.reservation_id = ? AND i.invoice_type = 'tax_invoice' AND i.status != 'cancelled'
       ORDER BY i.created_at DESC LIMIT 1`,
      [req.params.id]
    ).catch(() => null);
    const websiteRow = await db.get(
      'SELECT integration_name FROM website_integration WHERE property_id = ? LIMIT 1',
      [req.user.property_id]
    ).catch(() => null);
    const history = await db.all(
      `SELECT id, action, details, user_id, created_at FROM audit_logs
       WHERE entity_type = 'reservation' AND entity_id = ?
       ORDER BY created_at DESC LIMIT 50`,
      [req.params.id]
    );
    const decoratedReservation = decorateOta(ctx.reservation);
    await decorateWithoutGstRetention(req.user.property_id, [decoratedReservation]);
    res.json({
      success: true,
      reservation: { ...decoratedReservation, website_integration_name: websiteRow ? websiteRow.integration_name : null },
      ota_settlements: otaSettlements,
      payments: ctx.payments,
      refunds: ctx.refunds,
      documents,
      history,
      final_invoice: finalInvoice || null,
      totals: ctx.totals,
      nights: ctx.nights
    });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// ---------------------------------------------------------------
// Create reservation (double-booking protected transaction)
// ---------------------------------------------------------------
router.post('/', authenticateToken, requireRoles(...BOOKING_ROLES), async (req, res) => {
  try {
    const {
      guest_id, guest_data,
      check_in_date, check_out_date,
      room_type_id, assigned_room_id,
      adult_count, child_count,
      rate_per_night, deposit_amount, deposit_method,
      booking_source, special_requests,
      rate_plan, idempotency_key: bodyIdempotency,
      room_count, additional_charges, discount, internal_notes,
      bed_preference, ac_preference, floor_preference, accessibility_required,
      smoking_preference, amenities_preference, preference_notes,
      assignment_mode, auto_assign,
      apply_loyalty, loyalty_override_percent, loyalty_override_reason
    } = req.body;

    let requestedBookingType;
    try {
      requestedBookingType = bookingTypes.normalizeType(req.body.booking_type || req.body.bookingType, 'overnight');
    } catch (typeErr) {
      return res.status(400).json({ success: false, error: typeErr.message });
    }
    if (!room_type_id) {
      return res.status(400).json({ success: false, error: 'Room type is required' });
    }
    if (requestedBookingType === 'overnight') {
      if (!check_in_date || !check_out_date) {
        return res.status(400).json({ success: false, error: 'Check-in, check-out dates and room type are required' });
      }
      if (nightsBetween(check_in_date, check_out_date) <= 0) {
        return res.status(400).json({ success: false, error: 'Check-out date must be after check-in date' });
      }
    } else if (!check_in_date && !req.body.check_in_at) {
      return res.status(400).json({ success: false, error: 'Check-in date and time are required for this booking type' });
    }

    const property = await db.get('SELECT * FROM properties WHERE id = ?', [req.user.property_id]);
    const roomTypeRow = await db.get('SELECT * FROM room_types WHERE id = ? AND property_id = ?', [room_type_id, req.user.property_id]);
    if (!roomTypeRow) return res.status(404).json({ success: false, error: 'Room type not found' });
    if (requestedBookingType !== 'overnight' && !bookingTypes.isFeatureEnabled(property, requestedBookingType)) {
      return res.status(403).json({ success: false, error: bookingTypes.assertEnabled(property, requestedBookingType).message });
    }

    const requestedAc = pricing.normalizeAcType(ac_preference);
    if (pricing.requiresAcChoice(roomTypeRow) && !requestedAc) {
      return res.status(400).json({
        success: false,
        error: 'Choose AC or Non-AC for this category. The two have different rates.'
      });
    }
    const effectiveAc = pricing.resolveAcType(roomTypeRow, requestedAc, property && property.default_ac_preference);
    let nonOvernight = null;
    if (requestedBookingType !== 'overnight') {
      try {
        nonOvernight = bookingTypes.normalizeNonOvernightRequest(property, roomTypeRow, req.body);
        // A rate typed by staff is kept. An auto rate from the form keeps the
        // server tariff.
        if (req.body.rate_is_auto !== true) {
          const manualRate = req.body.rate_per_night !== undefined ? req.body.rate_per_night : req.body.manual_rate;
          nonOvernight = bookingTypes.applyManualRoomRate(property, roomTypeRow, nonOvernight, manualRate);
        }
      } catch (typeErr) {
        return res.status(typeErr.statusCode || 400).json({ success: false, error: typeErr.message });
      }
    }
    const effCheckIn = nonOvernight ? nonOvernight.check_in_date : check_in_date;
    const effCheckOut = nonOvernight ? nonOvernight.check_out_date : check_out_date;
    let serverQuote;
    let rate;
    let stayPricing;
    if (nonOvernight) {
      // Hourly and same-day tariffs are computed on the server; a browser
      // price is never trusted for these booking types.
      rate = nonOvernight.charge.room_amount;
      const typeTaxRate = Number(roomTypeRow.tax_rate || 0);
      stayPricing = {
        roomType: roomTypeRow,
        nights: 1,
        roomTotal: rate,
        tax: round2(rate * typeTaxRate / 100),
        total: nonOvernight.charge.total
      };
      serverQuote = {
        rate_per_night: rate,
        base_nightly_rate: rate,
        nightly_rates: [{ date: effCheckIn, rate }],
        demand_adjustment: 0,
        stop_sell: false,
        stop_sell_dates: []
      };
    } else {
      const rateRules = await pricing.loadRateRules(db, req.user.property_id, roomTypeRow.id);
      // Demand pricing is off unless the hotel turned it on. When it is on, the
      // adjustment comes from stored inventory and bookings, never the browser.
      const demand = await demandPricing.quoteContext(
        req.user.property_id, roomTypeRow, effectiveAc, check_in_date, check_out_date
      );
      serverQuote = pricing.quote(roomTypeRow, {
        acType: effectiveAc,
        checkIn: check_in_date,
        checkOut: check_out_date,
        rooms: Math.max(1, Number(room_count || 1)),
        adults: Number(adult_count || 1),
        children: Number(child_count || 0),
        discount: 0,
        rules: rateRules,
        demand
      });
      if (serverQuote.stop_sell) {
        return res.status(409).json({
          success: false,
          error: `This room is closed for sale on ${serverQuote.stop_sell_dates.join(', ')}`
        });
      }
      // A rate typed by the front desk is kept, including when the category has
      // separate AC and Non-AC rates. An empty field uses the server quote, so a
      // booking never saves without a price.
      const clientRate = Number(rate_per_night);
      if (clientRate > 1000000) {
        return res.status(400).json({ success: false, error: 'Room rate must be 10,00,000 or less' });
      }
      // The form marks a rate filled by the server quote as automatic, so demand
      // pricing and rate rules apply. A rate typed by the desk is kept.
      const useAutoRate = req.body.rate_is_auto === true || !(clientRate > 0);
      rate = useAutoRate ? serverQuote.rate_per_night : clientRate;
      stayPricing = await priceStay(db, room_type_id, rate, check_in_date, check_out_date);
      if (!(Number(rate) > 0)) {
        return res.status(400).json({ success: false, error: 'A valid nightly rate is required' });
      }
    }

    const bookingNights = nonOvernight ? 1 : Math.max(1, nightsBetween(check_in_date, check_out_date));
    const roomCount = Math.max(1, Math.min(50, Math.floor(Number(room_count || 1)) || 1));
    const additionalCharges = Math.max(0, Number(additional_charges) || 0);
    const discountValue = Math.max(0, Number(discount) || 0);
    const roomTotal = round2(Number(rate) * bookingNights * roomCount);
    const gstBeforeDiscount = round2(roomTotal * (Number(stayPricing.roomType.tax_rate || 0) / 100));
    const grossBeforeAdjust = round2(roomTotal + gstBeforeDiscount + additionalCharges);
    if (discountValue > grossBeforeAdjust + 0.004) {
      return res.status(400).json({ success: false, error: 'Discount cannot be larger than the booking amount' });
    }

    // Guest ownership and repeat guest loyalty pricing. Browser totals are
    // ignored; the discount is calculated here from completed stay history.
    let loyaltyProfile = null;
    let loyaltySettings = null;
    let loyaltyResult = { eligible: false, discount_amount: 0, loyalty_tier: null, reason: 'no_guest' };
    let loyaltyAmount = 0;
    let overrideUsed = false;
    if (guest_id) {
      const ownedGuest = await db.get('SELECT id FROM guests WHERE id = ? AND property_id = ?', [guest_id, req.user.property_id]);
      if (!ownedGuest) return res.status(400).json({ success: false, error: 'Guest does not belong to this hotel' });
      loyaltyProfile = await loyalty.getGuestLoyaltyProfile(req.user.property_id, guest_id);
      loyaltySettings = loyaltyProfile ? loyaltyProfile.settings : await loyalty.getSettings(req.user.property_id);
      const channel = String(booking_source || 'direct').toLowerCase();
      if (apply_loyalty !== false && loyaltySettings.enabled && loyaltyProfile) {
        loyaltyResult = loyalty.calculateDiscount(loyaltyProfile, loyaltySettings, {
          roomTotal, nights: bookingNights, rooms: roomCount, roomTypeId: room_type_id, channel, checkIn: effCheckIn
        });
        loyaltyAmount = loyaltyResult.discount_amount || 0;
      }
      if (loyalty_override_percent !== undefined && loyalty_override_percent !== null && loyalty_override_percent !== '') {
        if (!loyaltySettings.allow_manual_override || !['admin', 'general_manager'].includes(req.user.role)) {
          return res.status(403).json({ success: false, error: 'Manual loyalty discount override is not allowed for this user.' });
        }
        const percent = Number(loyalty_override_percent);
        if (!Number.isFinite(percent) || percent < 0 || percent > 100) {
          return res.status(400).json({ success: false, error: 'Override discount percent must be between 0 and 100.' });
        }
        const override = loyalty.combineDiscounts({ roomTotal, nights: bookingNights, rooms: roomCount, loyaltyAmount: roomTotal * (percent / 100), otherAmount: 0, settings: loyaltySettings });
        loyaltyAmount = override.loyalty_discount;
        loyaltyResult = { ...loyaltyResult, eligible: loyaltyAmount > 0, discount_amount: loyaltyAmount, applied_percent: percent, reason: 'manual_override', loyalty_tier: loyaltyResult.loyalty_tier || 'Manual override' };
        overrideUsed = true;
      }
    }
    let combinedDiscount = { combined_discount: discountValue, loyalty_discount: 0, other_discount: discountValue, stacking: false, capped: false };
    if (loyaltySettings && loyaltySettings.enabled && loyaltyAmount > 0) {
      combinedDiscount = loyalty.combineDiscounts({
        roomTotal, nights: bookingNights, rooms: roomCount, loyaltyAmount, otherAmount: discountValue, settings: loyaltySettings
      });
    }
    const effectiveDiscount = combinedDiscount.combined_discount;
    const appliedLoyaltyDiscount = combinedDiscount.loyalty_discount || 0;
    const appliedPromotionDiscount = Math.max(0, round2(effectiveDiscount - appliedLoyaltyDiscount));
    // Authoritative booking total. The discount reduces room rent only, never
    // add-ons, and GST is charged on the discounted room rent.
    const taxableRoom = round2(Math.max(0, roomTotal - effectiveDiscount));
    const gstAmount = round2(taxableRoom * (Number(stayPricing.roomType.tax_rate || 0) / 100));
    const bookingTotal = round2(taxableRoom + gstAmount + additionalCharges);

    // OTA details are validated rather than dropped, so a malformed reference
    // or amount is reported back to the receptionist.
    let otaFields;
    try {
      otaFields = buildOtaFields({ ...req.body, booking_source });
    } catch (err) {
      return res.status(err.statusCode || 400).json({ success: false, error: err.message });
    }
    const otaFinancials = computeOtaFinancials(otaFields, bookingTotal, {
      actual_settlement: 0
    });

    const localTax = estimateLocalTax(property, {
      rooms: roomCount,
      guests: Number(adult_count || 1) + Number(child_count || 0),
      nights: bookingNights,
      nightlyRate: Number(rate_per_night)
    });
    const taxSnapshot = JSON.stringify({
      captured_at: new Date().toISOString(),
      nights: bookingNights,
      rooms: roomCount,
      booking_type: requestedBookingType,
      check_in_at: nonOvernight ? nonOvernight.start_at : null,
      check_out_at: nonOvernight ? nonOvernight.end_at : null,
      hourly_hours: nonOvernight ? nonOvernight.hours : null,
      ac_type: effectiveAc,
      ac_label: pricing.acLabel(effectiveAc),
      nightly_rates: serverQuote.nightly_rates,
      base_nightly_rate: serverQuote.base_nightly_rate,
      room_total: roomTotal,
      gst_amount: gstAmount,
      additional_charges: additionalCharges,
      discount: effectiveDiscount,
      promotion_discount: appliedPromotionDiscount,
      loyalty_discount: appliedLoyaltyDiscount,
      loyalty: {
        eligible: Boolean(loyaltyResult.eligible), loyalty_tier: loyaltyResult.loyalty_tier || null,
        discount_type: loyaltyResult.discount_type || 'percent', discount_value: loyaltyResult.discount_value || 0,
        discount_amount: appliedLoyaltyDiscount, override: overrideUsed, reason: loyaltyResult.reason || null,
        completed_stays: loyaltyProfile ? loyaltyProfile.completed_stays : 0,
        completed_nights: loyaltyProfile ? loyaltyProfile.completed_nights : 0
      },
      stacking: combinedDiscount.stacking,
      booking_total: bookingTotal,
      local_tax: {
        enabled: localTax.enabled,
        name: localTax.name || (property && property.local_tax_name) || 'Local Tax',
        estimated_amount: localTax.amount,
        calculation_type: property && property.local_tax_calculation_type,
        rounding_mode: property && property.local_tax_rounding_mode
      }
    });

    // A booking the guest already paid in full to the OTA is settled: the hotel
    // must never be asked to collect the same money again. Only "pay at hotel"
    // OTA bookings and direct bookings follow the property's advance policy.
    const otaPrepaid = isOtaSource(otaFields.booking_source) && otaFields.ota_payment_status === 'paid_to_ota';
    if (otaPrepaid && otaFields.ota_paid_amount <= 0) otaFields.ota_paid_amount = bookingTotal;
    const policyRequiresAdvance = Boolean(property && property.require_advance_for_confirmation) && !otaPrepaid;
    const advanceRequired = policyRequiresAdvance
      ? round2(bookingTotal * (Number(property.advance_percentage || 0) / 100))
      : 0;
    const deposit = round2(deposit_amount);
    const paymentStatus = otaPrepaid
      ? 'fully_prepaid'
      : (deposit <= 0 ? 'unpaid' : (deposit >= bookingTotal ? 'fully_prepaid' : 'partially_paid'));
    const status = policyRequiresAdvance && deposit + 0.004 < advanceRequired ? 'awaiting_advance' : 'confirmed';
    const dueDate = property && property.advance_due_days
      ? new Date(Date.now() + Number(property.advance_due_days) * 86400000).toISOString().slice(0, 10)
      : null;

    const result = await db.transaction(async (conn) => {
      let finalGuestId = guest_id;
      if (!finalGuestId && guest_data) {
        finalGuestId = uuidv4();
        const fullName = String(guest_data.full_name || '').trim();
        const first = String(guest_data.first_name || (fullName ? fullName.split(/\s+/)[0] : '')).trim();
        const last = String(guest_data.last_name || (fullName ? fullName.split(/\s+/).slice(1).join(' ') : '')).trim();
        if (!first) throw new Error('Guest full name is required');
        if (!String(guest_data.phone || '').trim()) throw new Error('Guest phone number is required');
        await conn.run(
          `INSERT INTO guests (id, property_id, first_name, last_name, phone, email, id_type, id_number,
                               address, city, state, country)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            finalGuestId, req.user.property_id, first, last || null,
            String(guest_data.phone).trim(),
            guest_data.email || null, guest_data.id_type || null,
            guest_data.id_number || null, guest_data.address || null,
            guest_data.city || null, guest_data.state || null,
            guest_data.country || 'India'
          ]
        );
      }
      if (!finalGuestId) throw new Error('Valid guest ID or guest details required');

      if (isOtaSource(otaFields.booking_source)) {
        const duplicate = await findDuplicateReference(conn, {
          propertyId: req.user.property_id,
          bookingSource: otaFields.booking_source,
          otaReference: otaFields.ota_reference,
          platformName: otaFields.ota_platform_name
        });
        if (duplicate) {
          const error = new Error(
            `OTA reference ${otaFields.ota_reference} is already registered for ${LABELS.booking_source[otaFields.booking_source]} (booking ${duplicate.booking_reference}).`
          );
          error.statusCode = 409;
          throw error;
        }
      }

      if (assigned_room_id) {
        // A room typed in by the front desk must still support the cooling
        // choice the booking is priced for.
        const chosenRoom = await conn.get(
          'SELECT id, room_number, ac_type, cooling_capability FROM rooms WHERE id = ? AND property_id = ?',
          [assigned_room_id, req.user.property_id]
        );
        if (!chosenRoom) throw new Error('Room not found for this property');
        const chosenCapability = pricing.roomCapability(chosenRoom);
        if (!pricing.capabilitySupports(chosenCapability, effectiveAc)) {
          const error = new Error(
            `Room ${chosenRoom.room_number} is ${pricing.capabilityLabel(chosenCapability)} and cannot be sold as ${pricing.acLabel(effectiveAc)}.`
          );
          error.statusCode = 409;
          throw error;
        }
        const conflict = await roomConflict(
          conn, assigned_room_id,
          nonOvernight ? nonOvernight.start_at : effCheckIn,
          nonOvernight ? nonOvernight.end_at : effCheckOut
        );
        if (conflict) throw new Error(conflict);
      }

      const resId = uuidv4();
      const bookingRef = `RES-${Date.now().toString().slice(-6)}`;

      // Column/value map keeps the insert in step with the migration list.
      const reservationRow = {
        id: resId,
        booking_reference: bookingRef,
        property_id: req.user.property_id,
        guest_id: finalGuestId,
        check_in_date: effCheckIn,
        check_out_date: effCheckOut,
        room_type_id,
        assigned_room_id: null,
        booking_type: requestedBookingType,
        check_in_at: nonOvernight ? nonOvernight.start_at : null,
        check_out_at: nonOvernight ? nonOvernight.end_at : null,
        hourly_hours: nonOvernight ? nonOvernight.hours : null,
        hourly_rate: nonOvernight && requestedBookingType === 'hourly' ? nonOvernight.hourly_rate : null,
        same_day_rate: nonOvernight && requestedBookingType === 'same_day' ? nonOvernight.same_day_rate : null,
        adult_count: adult_count || 1,
        child_count: child_count || 0,
        rate_per_night: Number(rate),
        deposit_required: advanceRequired,
        deposit_paid: 0,
        status,
        booking_source: otaFields.booking_source,
        special_requests: special_requests || null,
        confirmation_required: policyRequiresAdvance ? 1 : 0,
        total_amount: bookingTotal,
        advance_required: advanceRequired,
        advance_due_date: dueDate,
        payment_status: paymentStatus,
        rate_plan: rate_plan || 'standard',
        confirmed_at: status === 'confirmed' ? new Date().toISOString().replace('T', ' ').substring(0, 19) : null,
        confirmed_by: status === 'confirmed' ? req.user.id : null,
        updated_at: new Date().toISOString().replace('T', ' ').substring(0, 19),
        bed_preference: bed_preference || null,
        ac_preference: effectiveAc,
        floor_preference: floor_preference || null,
        accessibility_required: accessibility_required ? 1 : 0,
        smoking_preference: smoking_preference || 'any',
        amenities_preference: amenities_preference || null,
        preference_notes: preference_notes || null,
        assignment_mode: assignment_mode || (auto_assign ? 'auto' : 'manual'),
        room_count: roomCount,
        local_tax_estimate: localTax.amount || 0,
        tax_snapshot: taxSnapshot,
        internal_notes: otaFields.internal_notes,
        ota_platform_name: otaFields.ota_platform_name,
        ota_reference: otaFields.ota_reference,
        ota_booking_status: otaFields.ota_booking_status,
        ota_booking_date: otaFields.ota_booking_date,
        ota_payment_status: otaFields.ota_payment_status,
        ota_paid_amount: otaFields.ota_paid_amount,
        hotel_received_amount: otaFields.hotel_received_amount,
        ota_commission_type: otaFields.ota_commission_type,
        ota_commission_rate: otaFields.ota_commission_rate,
        ota_commission_amount: otaFinancials.ota_commission_amount,
        expected_settlement: otaFinancials.expected_settlement,
        actual_settlement: 0,
        settlement_status: 'not_settled',
        hotel_collection_status: otaFields.hotel_collection_status
          || deriveCollectionStatus(otaFields.hotel_received_amount, bookingTotal),
        ota_booking_notes: otaFields.ota_booking_notes,
        ota_payment_method: otaFields.ota_payment_method,
        ota_payment_reference: otaFields.ota_payment_reference,
        ota_payment_date: otaFields.ota_payment_date
      };
      const reservationColumns = Object.keys(reservationRow);
      await conn.run(
        `INSERT INTO reservations (${reservationColumns.join(', ')})
         VALUES (${reservationColumns.map(() => '?').join(', ')})`,
        Object.values(reservationRow).map(value => (value === undefined ? null : value))
      );

      // Room allocation goes through the shared allocation service so the
      // overlap, readiness and maintenance checks are identical everywhere.
      let assignment = null;
      let assignmentWarning = null;
      // A booking of two or more rooms always gets its rooms at booking time:
      // the desk must not remember a second step for the other rooms.
      const wantsAuto = String(assignment_mode || '').toLowerCase() === 'auto' || Boolean(auto_assign) ||
        roomCount > 1 ||
        Boolean(property && property.auto_assign_on_booking) || String(property && property.room_assignment_mode || '') === 'auto';
      if (assigned_room_id) {
        assignment = await assignReservationRoom(conn, {
          propertyId: req.user.property_id,
          reservationId: resId,
          roomId: assigned_room_id,
          userId: req.user.id,
          mode: wantsAuto ? 'auto' : 'manual',
          reason: 'Assigned while creating reservation',
          property,
          allowAcOverride: Boolean(req.body.ac_override) && APPROVER_ROLES.includes(req.user.role)
        });
        // A 2- or 3-room booking needs every room. The desk picks the first
        // one, and the allocation service fills the remaining rooms.
        if (roomCount > 1 && assignment && !assignment.requires_confirmation) {
          try {
            const rest = await assignReservationRoom(conn, {
              propertyId: req.user.property_id,
              reservationId: resId,
              roomId: null,
              userId: req.user.id,
              mode: 'auto',
              reason: 'Remaining rooms for a multi-room booking',
              property,
              allowAcOverride: Boolean(req.body.ac_override) && APPROVER_ROLES.includes(req.user.role)
            });
            const first = assignment.rooms || (assignment.room ? [assignment.room] : []);
            const extra = rest && (rest.rooms || (rest.room ? [rest.room] : [])) || [];
            assignment = { ...assignment, rooms: [...first, ...extra] };
          } catch (fillErr) {
            assignmentWarning = fillErr.message;
          }
        }
      } else if (wantsAuto) {
        try {
          assignment = await assignReservationRoom(conn, {
            propertyId: req.user.property_id,
            reservationId: resId,
            roomId: null,
            userId: req.user.id,
            mode: 'auto',
            reason: 'Automatic assignment at reservation creation',
            property,
            allowAcOverride: Boolean(req.body.ac_override) && APPROVER_ROLES.includes(req.user.role)
          });
        } catch (assignErr) {
          if (assignErr.statusCode === 409) assignmentWarning = assignErr.message;
          else throw assignErr;
        }
      }

      let receipt = null;
      if (deposit > 0) {
        const guestRow = await conn.get('SELECT * FROM guests WHERE id = ?', [finalGuestId]);
        const receiptResult = await recordPayment(conn, {
          propertyId: req.user.property_id,
          reservationId: resId,
          amount: deposit,
          paymentMethod: deposit_method || 'cash',
          paymentType: 'advance_deposit',
          cashierId: req.user.id,
          notes: 'Advance deposit at reservation creation',
          idempotencyKey: idempotencyKey(req, { idempotency_key: bodyIdempotency }),
          device: req.headers['user-agent'] || null,
          receiptType: 'advance_receipt',
          receiptPayload: {
            document_label: 'ADVANCE PAYMENT RECEIPT',
            is_tax_invoice: false,
            disclaimer: 'This document acknowledges money received. It is not a tax invoice.',
            booking_reference: bookingRef,
            guest_name: `${guestRow.first_name || ''} ${guestRow.last_name || ''}`.trim(),
            property_name: property ? property.name : 'Nexuzy PMS',
            amount: deposit,
            payment_method: deposit_method || 'cash',
            received_at: new Date().toISOString()
          }
        });
        receipt = receiptResult.payment;
      }

      const saved = await conn.get('SELECT * FROM reservations WHERE id = ?', [resId]);
      return { resId, bookingRef, reservation: saved, receipt, assignment, assignmentWarning };
    });

    // Save the pricing quote and loyalty audit trail for this booking.
    try {
      if (result.reservation.guest_id) {
        const quoteBreakdown = {
          guest_id: result.reservation.guest_id, room_type_id, channel: String(booking_source || 'direct').toLowerCase(),
          check_in: effCheckIn, check_out: effCheckOut, nights: bookingNights, rooms: roomCount,
          booking_type: requestedBookingType,
          base_room_amount: roomTotal, demand_adjustment: pricing.round2((serverQuote.demand_adjustment || 0) * bookingNights * roomCount),
          extra_guest_charges: serverQuote.extra_adult_total || 0, manual_discount: discountValue,
          loyalty: loyaltyResult, loyalty_discount: appliedLoyaltyDiscount,
          promotion_discount: appliedPromotionDiscount,
          final_room_amount: round2(roomTotal - effectiveDiscount),
          taxable_amount: round2(taxableRoom + (serverQuote.extra_adult_total || 0)),
          gst_amount: gstAmount, total_amount: bookingTotal, booking_id: result.resId
        };
        await loyalty.recordQuote(req.user.property_id, quoteBreakdown, req.user.id);
        await loyalty.recordAudit(req.user.property_id, {
          guest_id: result.reservation.guest_id, booking_id: result.resId, booking_channel: quoteBreakdown.channel,
          loyalty_tier: loyaltyResult.loyalty_tier || null,
          completed_stays_at_quote: loyaltyProfile ? loyaltyProfile.completed_stays : 0,
          completed_nights_at_quote: loyaltyProfile ? loyaltyProfile.completed_nights : 0,
          lifetime_revenue_at_quote: loyaltyProfile ? loyaltyProfile.lifetime_revenue : 0,
          base_room_amount: roomTotal, demand_adjustment: quoteBreakdown.demand_adjustment,
          extra_guest_charges: quoteBreakdown.extra_guest_charges,
          loyalty_discount: appliedLoyaltyDiscount, promotion_discount: discountValue,
          final_room_amount: quoteBreakdown.final_room_amount, taxable_amount: quoteBreakdown.taxable_amount,
          gst_amount: gstAmount, total_amount: bookingTotal,
          staff_id: req.user.id, override_reason: overrideUsed ? String(loyalty_override_reason || '').slice(0, 300) : null,
          breakdown: quoteBreakdown
        });
      }
    } catch (auditErr) {
      console.warn('Loyalty audit could not be saved:', auditErr.message);
    }

    // Every booking taken at the desk raises a staff alert, paid or unpaid.
    try {
      const guestRow = await db.get('SELECT first_name, last_name FROM guests WHERE id = ?', [result.reservation.guest_id]);
      const guestName = guestRow ? `${guestRow.first_name || ''} ${guestRow.last_name || ''}`.trim() : null;
      await notifications.bookingCreated(req.user.property_id, {
        ...result.reservation,
        guest_name: guestName,
        room_number: result.assignment ? result.assignment.room.room_number : null
      }, { source: 'front_desk', unpaid: result.reservation.payment_status === 'unpaid' });
    } catch (notifyErr) {
      // A failed alert must never fail the booking.
    }

    await logAudit({
      propertyId: req.user.property_id,
      userId: req.user.id,
      action: 'CREATE_RESERVATION',
      entityType: 'reservation',
      entityId: result.resId,
            details: {
        bookingRef: result.bookingRef,
        check_in_date,
        check_out_date,
        status: result.reservation.status,
        total_amount: result.reservation.total_amount,
        ac_type: effectiveAc,
        advance_required: result.reservation.advance_required,
        advance_received: deposit,
        booking_source: otaFields.booking_source,
        ota_reference: otaFields.ota_reference
      },
      req
    });

    res.json({
      success: true,
      message: result.reservation.status === 'awaiting_advance'
        ? 'Reservation saved and awaiting the required advance.'
        : 'Reservation created successfully',
      bookingReference: result.bookingRef,
      reservationId: result.resId,
      status: result.reservation.status,
      paymentStatus: result.reservation.payment_status,
      totalAmount: result.reservation.total_amount,
      ac_type: effectiveAc,
      ac_label: pricing.acLabel(effectiveAc),
      advanceRequired: result.reservation.advance_required,
      assignedRoom: result.assignment && (result.assignment.rooms || result.assignment.room) ? {
        id: (result.assignment.rooms ? result.assignment.rooms[0] : result.assignment.room).id,
        room_number: (result.assignment.rooms ? result.assignment.rooms[0] : result.assignment.room).room_number,
        auto: String(result.reservation.assignment_mode) === 'auto'
      } : null,
      // A multi-room booking is allocated as a set; every room is returned so
      // the desk sees all of them, not just the first.
      assignedRooms: result.assignment && (result.assignment.rooms || result.assignment.room)
        ? (result.assignment.rooms || [result.assignment.room]).map(room => ({
          id: room.id,
          room_number: room.room_number
        }))
        : [],
      assignmentWarning: result.assignmentWarning,
      receipt: result.receipt,
      bookingSource: otaFields.booking_source,
      bookingSourceLabel: LABELS.booking_source[otaFields.booking_source],
      otaReference: otaFields.ota_reference,
      localTax: { enabled: localTax.enabled, name: localTax.name, amount: localTax.amount },
      loyalty: {
        eligible: Boolean(loyaltyResult.eligible), loyalty_tier: loyaltyResult.loyalty_tier || null,
        discount_amount: appliedLoyaltyDiscount, discount_type: loyaltyResult.discount_type || 'percent',
        discount_value: loyaltyResult.discount_value || 0, reason: loyaltyResult.reason || null,
        override: overrideUsed
      },
      reservation: decorateOta(result.reservation)
    });
  } catch (err) {
    res.status(err.statusCode || 400).json({ success: false, error: err.message });
  }
});

// ---------------------------------------------------------------
// Edit reservation with price-difference confirmation
// ---------------------------------------------------------------
router.patch('/:id', authenticateToken, requireRoles(...BOOKING_ROLES), async (req, res) => {
  try {
    const reservation = await db.get('SELECT * FROM reservations WHERE id = ? AND property_id = ?', [req.params.id, req.user.property_id]);
    if (!reservation) return res.status(404).json({ success: false, error: 'Reservation not found' });
    const reservationIsNonOvernight = (reservation.booking_type || 'overnight') !== 'overnight';
    if (req.body.booking_type !== undefined) {
      let requestedType;
      try { requestedType = bookingTypes.normalizeType(req.body.booking_type, 'overnight'); } catch (typeErr) {
        return res.status(400).json({ success: false, error: typeErr.message });
      }
      if (requestedType !== 'overnight') {
        const typeProperty = await db.get('SELECT * FROM properties WHERE id = ?', [req.user.property_id]);
        if (!bookingTypes.isFeatureEnabled(typeProperty, requestedType)) {
          return res.status(403).json({ success: false, error: bookingTypes.assertEnabled(typeProperty, requestedType).message });
        }
      }
    }

    // Date, room, rate and guest name changes are a manager booking edit.
    // They work only when the hotel turns the edit option on in Settings.
    const coreEditKeys = ['check_in_date', 'check_out_date', 'room_type_id', 'assigned_room_id',
      'rate_per_night', 'ac_preference', 'guest_data', 'guest_name', 'guest_phone', 'guest_email'];
    const isCoreEdit = coreEditKeys.some(key => req.body[key] !== undefined);
    if (isCoreEdit && reservationIsNonOvernight) {
      return res.status(400).json({ success: false, error: 'Use the extension or room change workflow to edit an hourly or same-day booking.' });
    }
    if (isCoreEdit) {
      if (!APPROVER_ROLES.includes(req.user.role)) {
        return res.status(403).json({ success: false, error: 'Only Admin or General Manager can edit booking dates, room, rate or guest name.' });
      }
      const editProperty = await db.get('SELECT booking_edit_enabled FROM properties WHERE id = ?', [req.user.property_id]);
      if (!Number(editProperty && editProperty.booking_edit_enabled)) {
        return res.status(403).json({ success: false, error: 'Booking edit option is disabled in Settings.' });
      }
      if (req.body.guest_data && req.body.guest_data.first_name !== undefined && !String(req.body.guest_data.first_name || '').trim()) {
        return res.status(400).json({ success: false, error: 'Guest first name is required' });
      }
      if (req.body.guest_data && req.body.guest_data.phone !== undefined && !String(req.body.guest_data.phone || '').trim()) {
        return res.status(400).json({ success: false, error: 'Guest phone is required' });
      }
    }
    if (['checked_out', 'cancelled', 'no_show'].includes(reservation.status)) {
      return res.status(400).json({ success: false, error: `Cannot edit a booking in ${reservation.status} status` });
    }
    if (reservation.status === 'checked_in' &&
        (req.body.check_in_date || req.body.check_out_date || req.body.assigned_room_id)) {
      return res.status(400).json({
        success: false,
        error: 'Use the in-house room move or extension workflow for a checked-in stay'
      });
    }

    const checkIn = req.body.check_in_date || reservation.check_in_date;
    const checkOut = req.body.check_out_date || reservation.check_out_date;
    if (!reservationIsNonOvernight && nightsBetween(checkIn, checkOut) <= 0) {
      return res.status(400).json({ success: false, error: 'Check-out date must be after check-in date' });
    }
    const roomTypeId = req.body.room_type_id || reservation.room_type_id;
    const roomTypeRow = await db.get('SELECT * FROM room_types WHERE id = ? AND property_id = ?', [roomTypeId, req.user.property_id]);
    if (!roomTypeRow) return res.status(404).json({ success: false, error: 'Room type not found' });
    const requestedAc = req.body.ac_preference !== undefined
      ? pricing.normalizeAcType(req.body.ac_preference)
      : pricing.normalizeAcType(reservation.ac_preference);
    if (req.body.ac_preference !== undefined && String(req.body.ac_preference).toLowerCase() === 'any'
      && pricing.requiresAcChoice(roomTypeRow)) {
      return res.status(400).json({ success: false, error: 'Choose AC or Non-AC for this category. The two have different rates.' });
    }
    const property = await db.get('SELECT * FROM properties WHERE id = ?', [req.user.property_id]);
    const effectiveAc = pricing.resolveAcType(roomTypeRow, requestedAc, property && property.default_ac_preference);
    const rateRules = await pricing.loadRateRules(db, req.user.property_id, roomTypeRow.id);
    const demand = await demandPricing.quoteContext(
      req.user.property_id, roomTypeRow, effectiveAc, checkIn, checkOut
    );
    const serverQuote = pricing.quote(roomTypeRow, {
      acType: effectiveAc,
      checkIn,
      checkOut,
      rooms: Math.max(1, Number(req.body.room_count !== undefined ? req.body.room_count : reservation.room_count || 1)),
      adults: Number(req.body.adult_count !== undefined ? req.body.adult_count : reservation.adult_count || 1),
      children: Number(req.body.child_count !== undefined ? req.body.child_count : reservation.child_count || 0),
      rules: rateRules,
      demand
    });
    if (serverQuote.stop_sell) {
      return res.status(409).json({ success: false, error: `This room is closed for sale on ${serverQuote.stop_sell_dates.join(', ')}` });
    }
    const requestedRate = req.body.rate_per_night !== undefined ? Number(req.body.rate_per_night) : Number(reservation.rate_per_night);
    if (requestedRate > 1000000) {
      return res.status(400).json({ success: false, error: 'Room rate must be 10,00,000 or less' });
    }
    const rate = requestedRate > 0 ? requestedRate : serverQuote.rate_per_night;
    if (!(rate > 0)) return res.status(400).json({ success: false, error: 'A valid nightly rate is required' });
    const roomId = req.body.assigned_room_id !== undefined ? (req.body.assigned_room_id || null) : reservation.assigned_room_id;

    if (roomId) {
      const selectedRoom = await db.get('SELECT * FROM rooms WHERE id = ? AND property_id = ?', [roomId, req.user.property_id]);
      if (!selectedRoom) return res.status(404).json({ success: false, error: 'Room not found' });
      // A 'both' room accepts either cooling type; a fixed room does not.
      if (!pricing.capabilitySupports(pricing.roomCapability(selectedRoom), effectiveAc)
        && !(req.body.ac_override && APPROVER_ROLES.includes(req.user.role))) {
        return res.status(409).json({
          success: false,
          error: `Room ${selectedRoom.room_number} is ${pricing.capabilityLabel(pricing.roomCapability(selectedRoom))}, but this booking is priced for ${pricing.acLabel(effectiveAc)}.`
        });
      }
      const conflict = await roomConflict(db, roomId, checkIn, checkOut, reservation.id);
      if (conflict) return res.status(409).json({ success: false, error: conflict, conflict: true });
    }

    const stayPricing = await priceStay(db, roomTypeId, rate, checkIn, checkOut);
    // Multiple-room reservations keep their room count through a modification.
    const revisedRooms = req.body.room_count !== undefined
      ? Math.max(1, Math.min(50, Math.floor(Number(req.body.room_count)) || 1))
      : Math.max(1, Number(reservation.room_count || 1));
    const revisedNights = Math.max(1, nightsBetween(checkIn, checkOut));
    const revisedRoomTotal = round2(rate * revisedNights * revisedRooms);
    const revisedTotal = round2(revisedRoomTotal * (1 + Number(stayPricing.roomType.tax_rate || 0) / 100));
    const oldTotal = Number(reservation.total_amount) ||
      (Number(reservation.rate_per_night) * Math.max(1, nightsBetween(reservation.check_in_date, reservation.check_out_date)));
    const difference = round2(revisedTotal - oldTotal);
    const advance = Number(reservation.deposit_paid || 0);
    const revisedBalance = round2(revisedTotal - advance);

    if (Math.abs(difference) > 0.004 && !req.body.confirm_change) {
      return res.status(409).json({
        success: false,
        error: 'This change affects the booking total. Review and confirm the revised price.',
        requires_confirmation: true,
        change_summary: {
          old_total: round2(oldTotal),
          new_total: revisedTotal,
          difference,
          advance_received: advance,
          revised_balance: revisedBalance,
          currency_symbol: '₹'
        }
      });
    }

    // OTA modifications arrive from the platform; re-validate the reference and
    // recalculate commission and the expected settlement from the new total.
    let otaFields = null;
    let otaFinancials = null;
    const touchesOta = ['booking_source', 'ota_reference', 'ota_platform_name', 'ota_payment_status',
      'ota_paid_amount', 'hotel_received_amount', 'ota_commission_type', 'ota_commission_rate',
      'ota_commission_amount', 'hotel_collection_status', 'ota_booking_notes', 'ota_booking_date',
      'ota_booking_status', 'internal_notes', 'ota_payment_method', 'ota_payment_reference',
      'ota_payment_date'].some(key => req.body[key] !== undefined);
    if (touchesOta) {
      try {
        otaFields = buildOtaFields(req.body, reservation);
      } catch (err) {
        return res.status(err.statusCode || 400).json({ success: false, error: err.message });
      }
      if (isOtaSource(otaFields.booking_source)) {
        const duplicate = await findDuplicateReference(db, {
          propertyId: req.user.property_id,
          bookingSource: otaFields.booking_source,
          otaReference: otaFields.ota_reference,
          platformName: otaFields.ota_platform_name,
          excludeReservationId: reservation.id
        });
        if (duplicate) {
          return res.status(409).json({
            success: false,
            error: `OTA reference ${otaFields.ota_reference} is already registered for ${LABELS.booking_source[otaFields.booking_source]} (booking ${duplicate.booking_reference}).`
          });
        }
      }
      otaFinancials = computeOtaFinancials(otaFields, revisedTotal, reservation);
    }

    const result = await db.transaction(async (conn) => {
      const before = { ...reservation };
      await conn.run(
        `UPDATE reservations SET
           check_in_date = ?, check_out_date = ?, room_type_id = ?, assigned_room_id = ?,
           adult_count = ?, child_count = ?, rate_per_night = ?, rate_plan = ?,
           ac_preference = ?, special_requests = ?, total_amount = ?, advance_required = ?, room_count = ?,
           updated_at = CURRENT_TIMESTAMP, version = version + 1
         WHERE id = ?`,
        [
          checkIn, checkOut, roomTypeId, roomId,
          req.body.adult_count !== undefined ? Number(req.body.adult_count) : reservation.adult_count,
          req.body.child_count !== undefined ? Number(req.body.child_count) : reservation.child_count,
          rate, req.body.rate_plan || reservation.rate_plan || 'standard',
          effectiveAc,
          req.body.special_requests !== undefined ? req.body.special_requests : reservation.special_requests,
          revisedTotal,
          req.body.advance_required !== undefined ? round2(req.body.advance_required) : reservation.advance_required,
          revisedRooms,
          reservation.id
        ]
      );

      // Keep the room allocation history in step when the desk moves a booking
      // to a different room. Without this, the old room stayed marked as held.
      if (roomId !== (reservation.assigned_room_id || null)) {
        await closeActiveAllocation(conn, {
          propertyId: req.user.property_id,
          reservationId: reservation.id,
          userId: req.user.id,
          status: 'released',
          reason: 'Reassigned while editing the booking'
        });
        if (roomId) {
          await insertAllocation(conn, {
            propertyId: req.user.property_id,
            reservationId: reservation.id,
            roomId,
            guestId: reservation.guest_id,
            previousRoomId: reservation.assigned_room_id || null,
            status: 'assigned',
            userId: req.user.id,
            reason: 'Assigned while editing the booking'
          });
        }
      }

      const guestData = req.body.guest_data;
      if (guestData && reservation.guest_id) {
        const guestUpdates = [];
        const guestParams = [];
        const addGuestField = (column, value) => {
          guestUpdates.push(`${column} = ?`);
          guestParams.push(value);
        };
        if (guestData.first_name !== undefined) addGuestField('first_name', String(guestData.first_name || '').trim());
        if (guestData.last_name !== undefined) addGuestField('last_name', String(guestData.last_name || '').trim() || null);
        if (guestData.phone !== undefined) addGuestField('phone', String(guestData.phone || '').trim());
        if (guestData.email !== undefined) addGuestField('email', String(guestData.email || '').trim() || null);
        if (guestUpdates.length) {
          await conn.run(
            `UPDATE guests SET ${guestUpdates.join(', ')} WHERE id = ? AND property_id = ?`,
            [...guestParams, reservation.guest_id, req.user.property_id]
          );
        }
      }

      if (otaFields) {
        await conn.run(
          `UPDATE reservations SET
             booking_source = ?, ota_platform_name = ?, ota_reference = ?, ota_booking_status = ?,
             ota_booking_date = ?, ota_payment_status = ?, ota_paid_amount = ?,
             hotel_received_amount = ?, ota_commission_type = ?, ota_commission_rate = ?,
             ota_commission_amount = ?, expected_settlement = ?, settlement_status = ?,
             hotel_collection_status = ?, ota_booking_notes = ?, ota_payment_method = ?,
             ota_payment_reference = ?, ota_payment_date = ?, internal_notes = ?,
             ota_modified_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP
           WHERE id = ?`,
          [
            otaFields.booking_source, otaFields.ota_platform_name, otaFields.ota_reference,
            otaFields.ota_booking_status, otaFields.ota_booking_date, otaFields.ota_payment_status,
            otaFields.ota_paid_amount,
            otaFields.hotel_received_amount === undefined
              ? Number(reservation.hotel_received_amount || 0)
              : otaFields.hotel_received_amount,
            otaFields.ota_commission_type, otaFields.ota_commission_rate,
            otaFinancials.ota_commission_amount, otaFinancials.expected_settlement,
            otaFinancials.settlement_status, otaFields.hotel_collection_status,
            otaFields.ota_booking_notes, otaFields.ota_payment_method,
            otaFields.ota_payment_reference, otaFields.ota_payment_date,
            otaFields.internal_notes, reservation.id
          ]
        );
      }

      const updated = await conn.get('SELECT * FROM reservations WHERE id = ?', [reservation.id]);
      let confirmation = null;
      if (Math.abs(difference) > 0.004 && ['confirmed', 'partially_paid', 'fully_prepaid'].includes(updated.status)) {
        confirmation = await issueBookingDocument(conn, {
          reservation: updated,
          documentType: 'booking_confirmation',
          userId: req.user.id,
          propertyId: req.user.property_id
        });
      }
      return { updated, before, confirmation };
    });

    await logAudit({
      propertyId: req.user.property_id,
      userId: req.user.id,
      action: 'UPDATE_RESERVATION',
      entityType: 'reservation',
      entityId: reservation.id,
      beforeValue: {
        check_in_date: result.before.check_in_date,
        check_out_date: result.before.check_out_date,
        rate_per_night: result.before.rate_per_night,
        ac_preference: result.before.ac_preference,
        total_amount: result.before.total_amount,
        assigned_room_id: result.before.assigned_room_id
      },
      afterValue: {
        check_in_date: result.updated.check_in_date,
        check_out_date: result.updated.check_out_date,
        rate_per_night: result.updated.rate_per_night,
        ac_preference: result.updated.ac_preference,
        total_amount: result.updated.total_amount,
        assigned_room_id: result.updated.assigned_room_id
      },
      details: { difference, confirm_change: Boolean(req.body.confirm_change) },
      req
    });

    res.json({
      success: true,
      message: difference === 0 ? 'Reservation updated' : 'Reservation updated and revised confirmation issued',
      reservation: result.updated,
      price_difference: difference,
      confirmation_document: result.confirmation,
      
    });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// ---------------------------------------------------------------
// Confirmation conditions
// ---------------------------------------------------------------
router.post('/:id/confirm', authenticateToken, requireRoles(...BOOKING_ROLES), async (req, res) => {
  try {
    const reservation = await db.get('SELECT * FROM reservations WHERE id = ?', [req.params.id]);
    if (!reservation) return res.status(404).json({ success: false, error: 'Reservation not found' });
    if (reservation.status === 'cancelled') {
      return res.status(400).json({ success: false, error: 'Reinstate the booking before confirming it' });
    }
    if (reservation.status === 'confirmed' || reservation.status === 'checked_in') {
      return res.status(400).json({ success: false, error: 'Reservation is already confirmed' });
    }

    const shortfall = round2(Number(reservation.advance_required || 0) - Number(reservation.deposit_paid || 0));
    if (shortfall > 0.004 && !(req.body.override && APPROVER_ROLES.includes(req.user.role))) {
      return res.status(400).json({
        success: false,
        error: `Required advance shortfall of ₹${shortfall}. Record the advance or obtain authorised approval.`,
        advance_required: reservation.advance_required,
        advance_received: reservation.deposit_paid,
        shortfall
      });
    }

    const result = await db.transaction(async (conn) => {
      await conn.run(
        `UPDATE reservations
         SET status = 'confirmed', confirmed_at = CURRENT_TIMESTAMP, confirmed_by = ?,
             updated_at = CURRENT_TIMESTAMP, version = version + 1
         WHERE id = ?`,
        [req.user.id, reservation.id]
      );
      const updated = await conn.get('SELECT * FROM reservations WHERE id = ?', [reservation.id]);
      const confirmation = await issueBookingDocument(conn, {
        reservation: updated,
        documentType: 'booking_confirmation',
        userId: req.user.id,
        propertyId: req.user.property_id
      });
      return { updated, confirmation };
    });

    await logAudit({
      propertyId: req.user.property_id,
      userId: req.user.id,
      action: 'CONFIRM_RESERVATION',
      entityType: 'reservation',
      entityId: reservation.id,
      details: { override: Boolean(req.body.override), document: result.confirmation.document_number },
      req
    });

    // A confirmed booking with a guest email gets one confirmation mail. It is
    // queued, so a slow mail server never holds up the front desk.
    bookingMail.queueConfirmation(result.updated.id, {
      propertyId: req.user.property_id,
      reason: 'Booking confirmed at the front desk'
    }).catch(err => console.warn(`Confirmation mail could not be queued: ${err.message}`));

    // Tell the hotel's website that an online request has been approved, so the
    // guest's confirmation page and status never stay on "pending hotel".
    if (result.updated.booking_source === 'website') {
      queueWebsitePush(
        req.user.property_id,
        result.updated,
        'booking.confirmed',
        'Confirmed by the hotel',
        null,
        { advance_received: Number(result.updated.deposit_paid) || 0 }
      );
    }

    res.json({
      success: true,
      message: 'Reservation confirmed',
      reservation: result.updated,
      confirmation_document: result.confirmation
    });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// ---------------------------------------------------------------
// Advances, refunds and ledger
// ---------------------------------------------------------------
router.get('/:id/advances', authenticateToken, requireRoles(...BOOKING_ROLES), async (req, res) => {
  try {
    const ctx = await getBookingContext(db, req.params.id);
    if (!ctx) return res.status(404).json({ success: false, error: 'Reservation not found' });
    const receipts = await db.all(
      `SELECT id, document_type, document_number, total_amount, delivery_status, created_at
       FROM booking_documents
       WHERE reservation_id = ? AND document_type IN ('advance_receipt','payment_receipt','credit_note')
       ORDER BY created_at ASC`,
      [req.params.id]
    );
    res.json({
      success: true,
      advances: ctx.payments.filter(p => p.payment_type === 'advance_deposit'),
      refunds: ctx.refunds,
      receipts,
      totals: ctx.totals
    });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

router.post('/:id/advances', authenticateToken, requireRoles(...BOOKING_ROLES), async (req, res) => {
  try {
    const { amount, payment_method, transaction_ref, notes } = req.body;
    const reservation = await db.get('SELECT * FROM reservations WHERE id = ?', [req.params.id]);
    if (!reservation) return res.status(404).json({ success: false, error: 'Reservation not found' });
    if (['cancelled', 'checked_out', 'no_show'].includes(reservation.status)) {
      return res.status(400).json({ success: false, error: `Cannot accept an advance for a ${reservation.status} booking` });
    }
    const ctx = await getBookingContext(db, reservation.id);
    if (round2(amount) > ctx.totals.balance_due + 0.004 && !APPROVER_ROLES.includes(req.user.role)) {
      return res.status(400).json({
        success: false,
        error: `Advance exceeds the outstanding booking balance of ₹${ctx.totals.balance_due}`
      });
    }

    const result = await db.transaction(async (conn) => {
      const receipt = await recordPayment(conn, {
        propertyId: req.user.property_id,
        reservationId: reservation.id,
        amount: Number(amount),
        paymentMethod: payment_method,
        paymentType: 'advance_deposit',
        cashierId: req.user.id,
        transactionRef: transaction_ref || null,
        notes: notes || 'Booking advance',
        idempotencyKey: idempotencyKey(req, req.body),
        device: req.headers['user-agent'] || null,
        receiptType: 'advance_receipt',
        receiptPayload: {
          document_label: 'ADVANCE PAYMENT RECEIPT',
          is_tax_invoice: false,
          disclaimer: 'This document acknowledges money received. It is not a tax invoice.',
          booking_reference: reservation.booking_reference,
          guest_name: ctx.reservation.guest_name,
          guest_email: ctx.reservation.guest_email || null,
          property_name: ctx.reservation.property_name,
          amount: round2(amount),
          payment_method,
          transaction_ref: transaction_ref || null,
          received_at: new Date().toISOString()
        }
      });
      const updated = await conn.get('SELECT * FROM reservations WHERE id = ?', [reservation.id]);
      return { receipt, updated };
    });

    await logAudit({
      propertyId: req.user.property_id,
      userId: req.user.id,
      action: 'RECORD_BOOKING_ADVANCE',
      entityType: 'reservation',
      entityId: reservation.id,
      details: { amount: round2(amount), payment_method, duplicate: result.receipt.duplicate },
      req
    });

    // Recording the required advance can automatically confirm a website
    // reservation in recordPayment. In that case the normal confirm endpoint
    // is no longer called, so push the resulting paid amount to the website
    // here as part of the same user-visible action.
    // The advance that completes the required deposit confirms the booking in
    // the same step, so the guest gets the confirmation mail from here.
    if (result.updated.status === 'confirmed' && reservation.status !== 'confirmed') {
      bookingMail.queueConfirmation(result.updated.id, {
        propertyId: req.user.property_id,
        reason: 'Advance received and booking confirmed'
      }).catch(err => console.warn(`Confirmation mail could not be queued: ${err.message}`));
    }

    if (result.updated.booking_source === 'website' && result.updated.status === 'confirmed') {
      queueWebsitePush(
        req.user.property_id,
        result.updated,
        'booking.confirmed',
        'Confirmed after advance payment',
        null,
        {
          advance_received: Number(result.updated.deposit_paid) || 0,
          // Send the method explicitly: the website must show the real UPI /
          // card / bank advance, never a blanket "cash".
          advance_method: payment_method,
          advance_reference: transaction_ref || (result.receipt.payment && result.receipt.payment.receipt_number) || null
        }
      );
    }

    res.json({
      success: true,
      duplicate: result.receipt.duplicate,
      message: result.receipt.duplicate
        ? 'This payment was already recorded; the original receipt is unchanged.'
        : 'Advance recorded successfully',
      receipt: result.receipt.payment,
      reservation: result.updated,
      receipt_document: result.receipt.payment.receipt_document_id
        ? await db.get('SELECT id, document_number FROM booking_documents WHERE id = ?', [result.receipt.payment.receipt_document_id])
        : null
    });
  } catch (err) {
    res.status(400).json({ success: false, error: err.message });
  }
});

router.post('/:id/refunds', authenticateToken, requireRoles(...APPROVER_ROLES), async (req, res) => {
  try {
    const reservation = await db.get('SELECT * FROM reservations WHERE id = ?', [req.params.id]);
    if (!reservation) return res.status(404).json({ success: false, error: 'Reservation not found' });

    const refund = await db.transaction(async (conn) => {
      return refundReservation(conn, {
        reservation,
        amount: req.body.amount,
        method: req.body.refund_method || req.body.payment_method,
        reason: req.body.reason,
        transactionRef: req.body.transaction_ref,
        userId: req.user.id,
        propertyId: req.user.property_id
      });
    });

    await logAudit({
      propertyId: req.user.property_id,
      userId: req.user.id,
      action: 'REFUND_BOOKING_ADVANCE',
      entityType: 'reservation',
      entityId: reservation.id,
      details: refund,
      req
    });

    if (reservation.booking_source === 'website') {
      queueWebsitePush(
        req.user.property_id,
        reservation,
        'payment.refunded',
        req.body.reason || 'Refund recorded in Nexuzy PMS',
        null,
        await websiteRefundExtra(reservation, refund, req.body.reason)
      );
    }

    res.json({ success: true, message: 'Refund recorded', refund });
  } catch (err) {
    res.status(400).json({ success: false, error: err.message });
  }
});

// ---------------------------------------------------------------
// Cancel / reinstate
// ---------------------------------------------------------------
router.post('/:id/cancel', authenticateToken, requireRoles(...BOOKING_ROLES), async (req, res) => {
  try {
    const { reason, refund_amount } = req.body;
    if (!reason) return res.status(400).json({ success: false, error: 'Cancellation reason is required' });

    const reservation = await db.get('SELECT * FROM reservations WHERE id = ?', [req.params.id]);
    if (!reservation) return res.status(404).json({ success: false, error: 'Reservation not found' });
    if (reservation.status === 'cancelled') {
      return res.status(400).json({ success: false, error: 'Reservation is already cancelled' });
    }
    if (reservation.status === 'checked_in') {
      return res.status(400).json({ success: false, error: 'Check the guest out before cancelling the booking' });
    }
    if (refund_amount && !APPROVER_ROLES.includes(req.user.role)) {
      return res.status(403).json({ success: false, error: 'Only an administrator or general manager can refund an advance' });
    }

    const result = await db.transaction(async (conn) => {
      await conn.run(
        `UPDATE reservations
         SET status = 'cancelled', cancellation_reason = ?, cancelled_at = CURRENT_TIMESTAMP,
             cancelled_by = ?, updated_at = CURRENT_TIMESTAMP, version = version + 1
         WHERE id = ?`,
        [reason, req.user.id, reservation.id]
      );
      let refund = null;
      if (round2(refund_amount) > 0) {
        refund = await refundReservation(conn, {
          reservation,
          amount: Number(refund_amount),
          method: req.body.refund_method,
          reason,
          transactionRef: req.body.transaction_ref,
          userId: req.user.id,
          propertyId: req.user.property_id
        });
      }
      const updated = await conn.get('SELECT * FROM reservations WHERE id = ?', [reservation.id]);
      return { updated, refund };
    });

    await logAudit({
      propertyId: req.user.property_id,
      userId: req.user.id,
      action: 'CANCEL_RESERVATION',
      entityType: 'reservation',
      entityId: reservation.id,
      details: { reason, refund: result.refund, previous_status: reservation.status },
      req
    });

    if (result.updated.booking_source === 'website') {
      const refundExtra = result.refund
        ? await websiteRefundExtra(result.updated, result.refund, reason)
        : {};
      queueWebsitePush(
        req.user.property_id,
        result.updated,
        'booking.cancelled',
        reason || 'Cancelled by the hotel',
        null,
        refundExtra
      );
    }

    res.json({
      success: true,
      message: 'Reservation cancelled',
      reservation: result.updated,
      refund: result.refund
    });
  } catch (err) {
    res.status(400).json({ success: false, error: err.message });
  }
});

router.post('/:id/reinstate', authenticateToken, requireRoles(...BOOKING_ROLES), async (req, res) => {
  try {
    const reservation = await db.get('SELECT * FROM reservations WHERE id = ?', [req.params.id]);
    if (!reservation) return res.status(404).json({ success: false, error: 'Reservation not found' });
    if (!['cancelled', 'no_show'].includes(reservation.status)) {
      return res.status(400).json({ success: false, error: 'Only a cancelled or no-show booking can be reinstated' });
    }
    if (reservation.assigned_room_id) {
      const conflict = await roomConflict(
        db, reservation.assigned_room_id, reservation.check_in_date, reservation.check_out_date, reservation.id
      );
      if (conflict) return res.status(409).json({ success: false, error: conflict, conflict: true });
    }

    const advance = Number(reservation.deposit_paid || 0);
    const required = Number(reservation.advance_required || 0);
    const newStatus = required > 0 && advance + 0.004 < required ? 'awaiting_advance' : 'confirmed';

    await db.run(
      `UPDATE reservations
       SET status = ?, cancellation_reason = NULL, cancelled_at = NULL, cancelled_by = NULL,
           updated_at = CURRENT_TIMESTAMP, version = version + 1,
           confirmed_at = CASE WHEN ? = 'confirmed' THEN CURRENT_TIMESTAMP ELSE confirmed_at END,
           confirmed_by = CASE WHEN ? = 'confirmed' THEN ? ELSE confirmed_by END
       WHERE id = ?`,
      [newStatus, newStatus, newStatus, req.user.id, reservation.id]
    );

    await logAudit({
      propertyId: req.user.property_id,
      userId: req.user.id,
      action: 'REINSTATE_RESERVATION',
      entityType: 'reservation',
      entityId: reservation.id,
      details: { previous_status: reservation.status, new_status: newStatus },
      req
    });

    const updated = await db.get('SELECT * FROM reservations WHERE id = ?', [reservation.id]);
    res.json({ success: true, message: 'Reservation reinstated', reservation: updated });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// ---------------------------------------------------------------
// Booking documents (quotation / confirmation) and delivery
// ---------------------------------------------------------------
router.post('/:id/documents', authenticateToken, requireRoles(...BOOKING_ROLES), async (req, res) => {
  try {
    const type = req.body.document_type;
    if (!['booking_quotation', 'booking_confirmation', 'proforma'].includes(type)) {
      return res.status(400).json({ success: false, error: 'Unsupported document type' });
    }
    const reservation = await db.get('SELECT * FROM reservations WHERE id = ?', [req.params.id]);
    if (!reservation) return res.status(404).json({ success: false, error: 'Reservation not found' });

    const doc = await db.transaction(async (conn) => {
      return issueBookingDocument(conn, {
        reservation,
        documentType: type,
        userId: req.user.id,
        propertyId: req.user.property_id
      });
    });

    await logAudit({
      propertyId: req.user.property_id,
      userId: req.user.id,
      action: 'ISSUE_BOOKING_DOCUMENT',
      entityType: 'reservation',
      entityId: reservation.id,
      details: { document_type: type, document_number: doc.document_number, version: doc.version },
      req
    });

    res.json({ success: true, document: { ...doc, payload: JSON.parse(doc.payload || '{}') } });
  } catch (err) {
    res.status(400).json({ success: false, error: err.message });
  }
});

router.get('/:id/documents/:docId', authenticateToken, requireRoles(...BOOKING_ROLES), async (req, res) => {
  try {
    const doc = await db.get(
      'SELECT * FROM booking_documents WHERE id = ? AND reservation_id = ?',
      [req.params.docId, req.params.id]
    );
    if (!doc) return res.status(404).json({ success: false, error: 'Document not found' });
    res.json({ success: true, document: { ...doc, payload: JSON.parse(doc.payload || '{}') } });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

router.post('/:id/documents/:docId/send', authenticateToken, requireRoles(...BOOKING_ROLES), async (req, res) => {
  try {
    const doc = await db.get(
      'SELECT * FROM booking_documents WHERE id = ? AND reservation_id = ?',
      [req.params.docId, req.params.id]
    );
    if (!doc) return res.status(404).json({ success: false, error: 'Document not found' });
    if (doc.document_type === 'booking_confirmation') {
      const reservation = await db.get('SELECT status FROM reservations WHERE id = ?', [req.params.id]);
      if (!reservation || !['confirmed', 'checked_in', 'checked_out'].includes(reservation.status)) {
        return res.status(400).json({ success: false, error: 'Confirmation cannot be sent until the booking is confirmed.' });
      }
    }

    const payload = JSON.parse(doc.payload || '{}');
    // The email is resolved at send time from the current guest record. Older
    // advance receipts carried only the guest name, which made the screen say
    // "Guest email address is not available" even when the guest had an email.
    let to = String(
      req.body.email || (payload.guest && payload.guest.email) || payload.guest_email || ''
    ).trim();
    if (!to) {
      const guestRow = await db.get(
        `SELECT g.email FROM reservations res
           JOIN guests g ON g.id = res.guest_id
          WHERE res.id = ?`,
        [req.params.id]
      );
      to = guestRow && guestRow.email ? String(guestRow.email).trim() : '';
    }
    let delivery;
    try {
      const pdfPayload = doc.document_type === 'booking_confirmation'
        ? await buildBookingDocumentPayload(db, req.params.id, 'booking_confirmation')
        : payload;
      const bookingContext = await getBookingContext(db, req.params.id);
      const pdfInvoice = buildBookingBillInvoice(bookingContext);
      if (doc.document_type === 'advance_receipt' || doc.document_type === 'payment_receipt') {
        pdfInvoice.document_label = payload.document_label || 'ADVANCE PAYMENT RECEIPT';
        pdfInvoice.invoice_number = doc.document_number;
        pdfInvoice.date = payload.received_at || doc.created_at;
        pdfInvoice.customer = { name: payload.guest_name || bookingContext.reservation.guest_name, phone: bookingContext.reservation.guest_phone };
        pdfInvoice.grand_total = Number(payload.amount || doc.total_amount);
        pdfInvoice.paid_amount = Number(payload.amount || doc.total_amount);
        pdfInvoice.balance_due = bookingContext.totals.balance_due;
        pdfInvoice.payment_method = payload.payment_method || null;
        pdfInvoice.items = [{ description: `Advance received by ${payload.payment_method || 'payment'}${payload.transaction_ref ? ` (reference ${payload.transaction_ref})` : ''}`, quantity: 1, unit_price: Number(payload.amount || doc.total_amount), tax_rate: 0, tax_amount: 0, total_amount: Number(payload.amount || doc.total_amount) }];
        // A receipt prints only the amount received, not the stay breakdown.
        delete pdfInvoice.room_rent;
        delete pdfInvoice.loyalty_discount;
        delete pdfInvoice.loyalty_tier;
        delete pdfInvoice.other_discount;
        delete pdfInvoice.additional_charges;
      }
      const pdf = await generateInvoicePdf({ ...pdfInvoice, document_label: doc.document_type === 'booking_confirmation' ? 'BOOKING CONFIRMATION' : (payload.document_label || 'BOOKING DOCUMENT') });
      const emailProperty = pdfPayload.property || pdfInvoice.property;
      const emailHtml = bookingEmailHtml({
        property: emailProperty,
        guest: pdfPayload.guest || pdfInvoice.customer,
        booking: pdfPayload.booking || { reference: pdfInvoice.booking_reference },
        price: pdfPayload.price_summary || { total_amount: pdfInvoice.grand_total, advance_received: pdfInvoice.paid_amount, balance_due: pdfInvoice.balance_due },
        title: payload.document_label || 'Booking document',
        documentNumber: doc.document_number
      });
      delivery = await sendDocumentEmail({
        to,
        subject: `${payload.document_label || 'Booking document'} - ${payload.booking ? payload.booking.reference : pdfInvoice.booking_reference}`,
        text: `${payload.document_label || 'Booking document'}\nBooking reference: ${payload.booking ? payload.booking.reference : pdfInvoice.booking_reference}\nTotal: ${pdfInvoice.grand_total}\nAdvance received: ${pdfInvoice.paid_amount}\nBalance due: ${pdfInvoice.balance_due}`,
        html: emailHtml,
        attachments: [
          { filename: `${doc.document_number}.pdf`, content: pdf },
          ...(resolveLogoPath(emailProperty.logo_url)
            ? [{ filename: 'property-logo', path: resolveLogoPath(emailProperty.logo_url), cid: 'property-logo' }]
            : [])
        ]
      });
    } catch (mailErr) {
      delivery = { sent: false, reason: mailErr.message };
    }

    const note = delivery.sent ? 'Sent by email' : delivery.reason;
    await db.run(
      `UPDATE booking_documents
       SET delivery_status = ?, delivery_note = ?, sent_at = CASE WHEN ? = 1 THEN CURRENT_TIMESTAMP ELSE sent_at END
       WHERE id = ?`,
      [delivery.sent ? 'sent' : 'not_sent', note, delivery.sent ? 1 : 0, doc.id]
    );

    await logAudit({
      propertyId: req.user.property_id,
      userId: req.user.id,
      action: 'SEND_BOOKING_DOCUMENT',
      entityType: 'reservation',
      entityId: req.params.id,
      details: { document: doc.document_number, sent: delivery.sent, reason: delivery.reason || null },
      req
    });

    res.json({
      success: true,
      sent: delivery.sent,
      delivery_status: delivery.sent ? 'sent' : 'not_sent',
      message: delivery.sent ? 'Document sent successfully' : `Document not sent: ${delivery.reason}`
    });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// ---------------------------------------------------------------
// Printable booking bill + WhatsApp share
// ---------------------------------------------------------------
router.get('/:id/bill/pdf', authenticateToken, requireRoles(...BOOKING_ROLES), async (req, res) => {
  try {
    const bill = await resolveReservationBill(db, req.params.id, req.user.property_id);
    if (!bill) return res.status(404).json({ success: false, error: 'Reservation not found' });
    const filename = bill.kind === 'booking_bill'
      ? `booking-bill-${bill.ctx.reservation.booking_reference}.pdf`
      : `${bill.invoice.invoice_number}.pdf`;
    await sendInvoicePdf(res, bill.invoice, filename);
  } catch (err) {
    if (!res.headersSent) res.status(500).json({ success: false, error: err.message });
  }
});

router.get('/:id/whatsapp', authenticateToken, requireRoles(...BOOKING_ROLES), async (req, res) => {
  try {
    const ctx = await getBookingContext(db, req.params.id);
    if (!ctx) return res.status(404).json({ success: false, error: 'Reservation not found' });
    const r = ctx.reservation;
    const phone = normalizePhone(req.query.phone || r.guest_phone, r.phone_country_code || '91');
    if (!phone) {
      return res.status(400).json({
        success: false,
        error: 'A valid guest phone number with country code is required to send a WhatsApp bill.'
      });
    }

    const bill = await resolveReservationBill(db, req.params.id, req.user.property_id);
    const lines = [];
    if (bill && bill.kind !== 'booking_bill') {
      const inv = bill.invoice;
      lines.push(
        `*${r.property_name}*`,
        `${bill.kind === 'final_invoice' ? 'Tax Invoice' : 'Checkout Bill'} - ${inv.invoice_number}`,
        `Guest: ${r.guest_name}`,
        `Room: ${inv.room_number || r.room_number || r.room_type_name}`,
        `Check-in: ${r.check_in_date}`,
        `Check-out: ${r.check_out_date} (${ctx.nights} night(s))`,
        `Total payable: ${formatMoney(inv.grand_total)}`,
        `Amount paid: ${formatMoney(inv.paid_amount)}`,
        `Balance due: ${formatMoney(inv.balance_due)}`
      );
    } else {
      lines.push(
        `*${r.property_name}*`,
        `Booking Bill - ${r.booking_reference}`,
        `Guest: ${r.guest_name}`,
        `Check-in: ${r.check_in_date}`,
        `Check-out: ${r.check_out_date} (${ctx.nights} night(s))`,
        `Room: ${r.room_type_name}${r.room_number ? ` #${r.room_number}` : ''}`,
        `Booking total: ${formatMoney(ctx.totals.total_amount)}`,
        `Advance received: ${formatMoney(ctx.totals.net_advance)}`,
        `Balance due: ${formatMoney(ctx.totals.balance_due)}`
      );
    }
    if (r.upi_id) lines.push(`Pay by UPI: ${r.upi_id}`);
    if (r.property_phone) lines.push(`Hotel contact: ${r.property_phone}`);
    lines.push('', bill && bill.kind === 'booking_bill'
      ? 'Your PDF booking bill is attached. Please contact us for any clarification.'
      : 'Your PDF checkout bill is attached. Please contact us for any clarification.');

    const message = lines.join('\n');
    res.json({ success: true, phone, message, url: whatsappUrl(phone, message) });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// ---------------------------------------------------------------
// Extend a not-yet-arrived booking
// ---------------------------------------------------------------
router.post('/:id/extend', authenticateToken, requireRoles(...BOOKING_ROLES), async (req, res) => {
  try {
    const nights = Number(req.body.nights);
    if (!Number.isInteger(nights) || nights < 1 || nights > 365) {
      return res.status(400).json({ success: false, error: 'Extension must be a whole number of nights between 1 and 365' });
    }

    const reservation = await db.get('SELECT * FROM reservations WHERE id = ?', [req.params.id]);
    if (!reservation) return res.status(404).json({ success: false, error: 'Reservation not found' });
    if (['cancelled', 'checked_out', 'no_show'].includes(reservation.status)) {
      return res.status(400).json({ success: false, error: `Cannot extend a ${reservation.status.replace(/_/g, ' ')} booking` });
    }
    if (reservation.status === 'checked_in') {
      return res.status(400).json({ success: false, error: 'Use the in-house stay extension for a checked-in guest' });
    }

    const checkIn = reservation.check_in_date;
    const oldCheckOut = reservation.check_out_date;
    const newCheckOut = shiftDate(oldCheckOut, nights);
    const rate = Number(reservation.rate_per_night);
    const pricing = await priceStay(db, reservation.room_type_id, rate, checkIn, newCheckOut);

    if (reservation.assigned_room_id) {
      const conflict = await roomConflict(db, reservation.assigned_room_id, checkIn, newCheckOut, reservation.id);
      if (conflict) return res.status(409).json({ success: false, error: conflict, conflict: true });
    }

    const oldTotal = Number(reservation.total_amount) || 0;
    const difference = round2(pricing.total - oldTotal);
    const advanceRequired = Number(reservation.advance_required || 0) > 0
      ? round2(pricing.total * (Number(reservation.advance_required) / Math.max(1, oldTotal)))
      : 0;

    const result = await db.transaction(async (conn) => {
      await conn.run(
        `UPDATE reservations
         SET check_out_date = ?, total_amount = ?, advance_required = ?,
             updated_at = CURRENT_TIMESTAMP, version = version + 1
         WHERE id = ?`,
        [newCheckOut, pricing.total, advanceRequired, reservation.id]
      );
      const updated = await conn.get('SELECT * FROM reservations WHERE id = ?', [reservation.id]);
      let confirmation = null;
      if (['confirmed', 'partially_paid', 'fully_prepaid'].includes(updated.status)) {
        confirmation = await issueBookingDocument(conn, {
          reservation: updated,
          documentType: 'booking_confirmation',
          userId: req.user.id,
          propertyId: req.user.property_id
        });
      }
      return { updated, confirmation };
    });

    await logAudit({
      propertyId: req.user.property_id,
      userId: req.user.id,
      action: 'EXTEND_RESERVATION',
      entityType: 'reservation',
      entityId: reservation.id,
      beforeValue: { check_out_date: oldCheckOut, total_amount: oldTotal },
      afterValue: { check_out_date: newCheckOut, total_amount: pricing.total },
      details: { nights, difference, document: result.confirmation ? result.confirmation.document_number : null },
      req
    });

    res.json({
      success: true,
      message: `Booking extended by ${nights} night(s) to ${newCheckOut}`,
      reservation: result.updated,
      previous_check_out: oldCheckOut,
      new_check_out: newCheckOut,
      price_difference: difference,
      confirmation_document: result.confirmation,
      
    });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// ---------------------------------------------------------------
// Optional Guest GSTIN after checkout (reservation details)
// ---------------------------------------------------------------
router.get('/:id/billing', authenticateToken, requireRoles(...BOOKING_ROLES), async (req, res) => {
  try {
    const data = await gstin.getBilling(db, { scope: 'reservation', id: req.params.id, propertyId: req.user.property_id });
    res.json({ success: true, ...data });
  } catch (err) {
    res.status(err.statusCode || 500).json({ success: false, error: err.message });
  }
});

router.patch('/:id/billing', authenticateToken, requireRoles(...BOOKING_ROLES), async (req, res) => {
  try {
    const result = await db.transaction(async (conn) => gstin.updateBilling(conn, {
      scope: 'reservation', id: req.params.id, propertyId: req.user.property_id,
      input: req.body || {}, userId: req.user.id
    }));
    await logAudit({
      propertyId: req.user.property_id,
      userId: req.user.id,
      action: 'UPDATE_GUEST_GSTIN',
      entityType: 'reservation',
      entityId: req.params.id,
      details: {
        changed: result.changed,
        gstin: result.billing.billing.gstin,
        amendment: result.amendment ? result.amendment.amendment_number : null
      },
      req
    });
    res.json({
      success: true,
      changed: result.changed,
      message: result.amendment
        ? `GST information saved. Invoice amended vide ${result.amendment.amendment_number}; invoice number and amount are unchanged.`
        : 'GST information saved.',
      amendment: result.amendment || null,
      ...result.billing
    });
  } catch (err) {
    res.status(err.statusCode || 400).json({ success: false, error: err.message });
  }
});

module.exports = router;
// Exposed for the booking bill check script.
module.exports.buildBookingBillInvoice = buildBookingBillInvoice;
