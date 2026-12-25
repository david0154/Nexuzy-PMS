// Generate Bill without checkout.
//
// A bill is an immutable snapshot of the charges and payments known at this
// moment. It never changes stay status, room occupancy, allocations, folio
// status or actual checkout time. The same folio can be billed again after
// more charges are posted; the new bill gets a new number and only the
// financial difference is posted to accounting.

const crypto = require('crypto');
const { v4: uuidv4 } = require('uuid');
const { round2, buildCheckoutPreview } = require('./billing');
const { nextDocumentNumber } = require('./documents');
const accounting = require('./accounting');

const REVENUE_FALLBACK = 'other';

function dateOnly(value) {
  const text = String(value || '').slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(text) ? text : null;
}

function nightsBetween(from, to) {
  const start = Date.parse(`${dateOnly(from)}T00:00:00Z`);
  const end = Date.parse(`${dateOnly(to)}T00:00:00Z`);
  if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) return 1;
  return Math.round((end - start) / 86400000);
}

function safeJson(value, fallback) {
  if (!value) return fallback;
  if (typeof value === 'object') return value;
  try { return JSON.parse(value) || fallback; } catch (err) { return fallback; }
}

function emptyState() {
  return { grand_total: 0, total_tax: 0, department_bases: {}, advance_applied: 0 };
}

function stateOf(entries, payments = [], refunds = []) {
  const departmentBases = {};
  let grand = 0;
  let tax = 0;
  for (const entry of entries || []) {
    const qty = Number(entry.quantity) || 0;
    const unit = Number(entry.unit_price) || 0;
    const base = round2(qty * unit);
    const dept = String(entry.department || 'other');
    if (dept !== 'tax') departmentBases[dept] = round2((departmentBases[dept] || 0) + base);
    const total = entry.total_amount !== undefined ? Number(entry.total_amount) || 0 : base + (Number(entry.tax_amount) || 0);
    grand = round2(grand + total);
    tax = round2(tax + (Number(entry.tax_amount) || 0));
  }
  const advancePaid = round2((payments || [])
    .filter(p => String(p.payment_type || '') === 'advance_deposit')
    .reduce((sum, p) => sum + Number(p.amount || 0), 0));
  return {
    grand_total: grand,
    total_tax: tax,
    department_bases: departmentBases,
    advance_applied: round2(Math.min(advancePaid, Math.max(grand, 0)))
  };
}

function totalize(entries, payments = [], refunds = [], options = {}) {
  let subtotal = 0;
  let taxableValue = 0;
  let totalTax = 0;
  let grandTotal = 0;
  let roomRent = 0;
  let discount = 0;
  for (const entry of entries || []) {
    const qty = Number(entry.quantity) || 0;
    const unit = Number(entry.unit_price) || 0;
    const base = qty * unit;
    const entryTax = Number(entry.tax_amount) || 0;
    const total = entry.total_amount !== undefined ? Number(entry.total_amount) || 0 : base + entryTax;
    subtotal += base;
    totalTax += entryTax;
    grandTotal += total;
    if (Number(entry.tax_rate) > 0 || (entry.department === 'discount' && !Number(entry.is_transferred))) {
      taxableValue += base;
    }
    if (entry.department === 'room_rent') roomRent += base;
    if (entry.department === 'discount' && !Number(entry.is_transferred)) discount += Math.abs(total);
  }
  subtotal = round2(subtotal);
  taxableValue = round2(taxableValue);
  totalTax = round2(totalTax);
  grandTotal = round2(grandTotal);
  roomRent = round2(roomRent);
  discount = round2(discount);
  const paidAmount = round2(
    (payments || []).reduce((sum, p) => sum + Number(p.amount || 0), 0) -
    (refunds || []).reduce((sum, r) => sum + Number(r.amount || 0), 0)
  );
  const advancePaid = round2((payments || [])
    .filter(p => String(p.payment_type || '') === 'advance_deposit')
    .reduce((sum, p) => sum + Number(p.amount || 0), 0));
  const balance = round2(grandTotal - paidAmount);
  return {
    subtotal,
    taxable_value: taxableValue,
    total_tax: totalTax,
    cgst: round2(totalTax / 2),
    sgst: round2(totalTax - round2(totalTax / 2)),
    grand_total: grandTotal,
    room_rent: roomRent,
    discount,
    paid_amount: paidAmount,
    advance_paid: advancePaid,
    balance: options.balance !== undefined ? round2(options.balance) : balance,
    balance_due: Math.max(0, balance),
    refund_due: Math.max(0, -balance)
  };
}

function taxBreakdown(entries) {
  const map = new Map();
  for (const entry of entries || []) {
    const rate = Number(entry.tax_rate || 0);
    const row = map.get(rate) || { tax_rate: rate, taxable_value: 0, tax_amount: 0 };
    row.taxable_value = round2(row.taxable_value + (Number(entry.quantity) || 0) * (Number(entry.unit_price) || 0));
    row.tax_amount = round2(row.tax_amount + (Number(entry.tax_amount) || 0));
    map.set(rate, row);
  }
  return [...map.values()]
    .map(row => ({ ...row, cgst: round2(row.tax_amount / 2), sgst: round2(row.tax_amount - round2(row.tax_amount / 2)) }))
    .sort((a, b) => a.tax_rate - b.tax_rate);
}

function mapItems(entries) {
  return (entries || []).map(entry => {
    const dept = String(entry.department || 'other');
    const restaurant = ['restaurant', 'room_service', 'bar'].includes(dept);
    return {
      id: entry.id || null,
      date: entry.date || null,
      department: dept,
      description: entry.description || 'Charge',
      hsn_sac: entry.hsn_sac || (restaurant ? '996331' : '996311'),
      quantity: Number(entry.quantity) || 1,
      unit_price: round2(entry.unit_price),
      tax_rate: Number(entry.tax_rate) || 0,
      tax_amount: round2(entry.tax_amount),
      total_amount: round2(entry.total_amount !== undefined ? entry.total_amount : (Number(entry.quantity) || 0) * (Number(entry.unit_price) || 0) + (Number(entry.tax_amount) || 0)),
      is_transferred: entry.is_transferred || 0
    };
  });
}

function cleanPayments(rows) {
  return (rows || []).map(row => ({
    id: row.id,
    receipt_number: row.receipt_number,
    payment_method: row.payment_method || 'cash',
    payment_type: row.payment_type || 'settlement',
    amount: round2(row.amount),
    created_at: row.created_at || null,
    transaction_ref: row.transaction_ref || null,
    notes: row.notes || null
  }));
}

function cleanRefunds(rows) {
  return (rows || []).map(row => ({
    id: row.id,
    receipt_number: row.receipt_number,
    amount: round2(row.amount),
    refund_method: row.refund_method || 'cash',
    reason: row.reason || '',
    created_at: row.created_at || null
  }));
}

function mergeById(list, extra) {
  const seen = new Set(list.map(row => row.id).filter(Boolean));
  for (const row of extra || []) {
    if (row.id && seen.has(row.id)) continue;
    if (row.id) seen.add(row.id);
    list.push(row);
  }
  return list;
}

function propertySummary(property) {
  if (!property) return null;
  return {
    id: property.id,
    name: property.name || 'Hotel',
    address: property.address || null,
    city: property.city || null,
    state: property.state || null,
    gstin: property.gstin || null,
    phone: property.phone || null,
    email: property.email || null,
    website_name: property.website_name || null,
    website_url: property.website_url || null,
    currency_symbol: property.currency_symbol || '₹',
    logo_url: property.logo_url || null,
    bank_name: property.bank_name || null,
    bank_account_number: property.bank_account_number || null,
    bank_ifsc: property.bank_ifsc || null,
    upi_id: property.upi_id || null,
    bill_note: property.bill_note || null,
    invoice_terms: property.invoice_terms || null
  };
}

async function loadProperty(conn, propertyId) {
  return conn.get('SELECT * FROM properties WHERE id = ?', [propertyId]);
}

async function stayContext(conn, stayId, propertyId, options = {}) {
  const meta = await conn.get(
    `SELECT s.id, s.status, s.reservation_id, s.group_room_reservation_id,
            gr.group_id, res.booking_reference,
            g.first_name || ' ' || COALESCE(g.last_name, '') AS guest_name,
            g.phone AS guest_phone, g.email AS guest_email, g.gstin AS guest_gstin,
            g.company_name AS guest_company, g.address AS guest_address,
            g.city AS guest_city, g.state AS guest_state
     FROM stays s
     LEFT JOIN group_room_reservations gr ON gr.id = s.group_room_reservation_id
     LEFT JOIN reservations res ON res.id = s.reservation_id
     LEFT JOIN guests g ON g.id = s.primary_guest_id
     WHERE s.id = ? AND s.property_id = ?`,
    [stayId, propertyId]
  );
  if (!meta) return null;
  if (!options.allowClosed && meta.status === 'checked_out') {
    throw Object.assign(new Error('This booking is already checked out. Use the normal checkout invoice.'), { statusCode: 409 });
  }
  const preview = await buildCheckoutPreview(conn, stayId, propertyId);
  if (!preview) return null;
  const entries = (preview.entries || []).map(entry => ({ ...entry }));
  const payments = cleanPayments(preview.payments || []);
  const refunds = cleanRefunds(preview.refunds || []);
  const property = await loadProperty(conn, propertyId);
  const customer = {
    name: meta.guest_name || preview.stay.guest.name || 'Guest',
    company: meta.guest_company || preview.stay.guest.company || null,
    gstin: meta.guest_gstin || preview.stay.guest.gstin || null,
    phone: meta.guest_phone || preview.stay.guest.phone || null,
    email: meta.guest_email || preview.stay.guest.email || null,
    address: meta.guest_address || preview.stay.guest.address || null,
    city: meta.guest_city || preview.stay.guest.city || null,
    state: meta.guest_state || preview.stay.guest.state || null
  };
  return {
    scope_type: 'stay',
    scope_id: stayId,
    stay_id: stayId,
    reservation_id: meta.reservation_id || null,
    group_id: meta.group_id || null,
    primary_folio_id: preview.folio.id,
    folio_number: preview.folio.folio_number || null,
    stay_number: preview.stay.stay_number || null,
    booking_reference: meta.booking_reference || preview.stay.booking_reference || null,
    room_number: preview.stay.room_number || null,
    room_category: preview.stay.room_type_name || null,
    check_in_date: dateOnly(preview.stay.check_in_time),
    check_out_date: dateOnly(preview.stay.expected_check_out),
    stay_dates: `${dateOnly(preview.stay.check_in_time) || ''} to ${dateOnly(preview.stay.expected_check_out) || ''}`,
    document_label: 'GUEST BILL / TAX INVOICE',
    disclaimer: 'Generated before checkout. The stay and room remain active until the front desk checks the guest out.',
    is_tax_invoice: true,
    invoice_kind: 'tax_invoice',
    property: propertySummary(property),
    customer,
    entries,
    payments,
    refunds,
    sources: [{
      folio_id: preview.folio.id,
      stay_id: stayId,
      state: stateOf(preview.entries || [], preview.payments || [], preview.refunds || [])
    }],
    meta: {
      guest_count: `${Math.max(0, Number(preview.stay.adults || 0) + Number(preview.stay.children || 0))} guest(s)`,
      place_of_supply: property ? property.state : null
    }
  };
}

async function directFolioContext(conn, folioId, propertyId) {
  const folio = await conn.get('SELECT * FROM folios WHERE id = ? AND property_id = ?', [folioId, propertyId]);
  if (!folio) return null;
  if (folio.status === 'closed') {
    throw Object.assign(new Error('This folio is already closed. Use the final checkout invoice.'), { statusCode: 409 });
  }
  const entries = await conn.all('SELECT * FROM folio_entries WHERE folio_id = ? ORDER BY date ASC, created_at ASC', [folioId]);
  const payments = await conn.all(
    `SELECT p.*, u.full_name AS cashier_name FROM payments p
     LEFT JOIN users u ON u.id = p.cashier_id
     WHERE p.folio_id = ? AND COALESCE(p.status, 'posted') = 'posted'
     ORDER BY p.created_at ASC`,
    [folioId]
  );
  const refunds = await conn.all('SELECT * FROM payment_refunds WHERE folio_id = ? ORDER BY created_at ASC', [folioId]).catch(() => []);
  const property = await loadProperty(conn, propertyId);
  return {
    scope_type: 'folio',
    scope_id: folioId,
    stay_id: null,
    reservation_id: null,
    group_id: folio.group_reservation_id || null,
    primary_folio_id: folioId,
    folio_number: folio.folio_number,
    stay_number: null,
    booking_reference: null,
    room_number: null,
    room_category: 'Direct folio',
    check_in_date: null,
    check_out_date: null,
    stay_dates: null,
    document_label: 'GUEST BILL / TAX INVOICE',
    disclaimer: 'Generated before checkout. The folio remains open until the front desk checks the guest out.',
    is_tax_invoice: true,
    invoice_kind: 'tax_invoice',
    property: propertySummary(property),
    customer: { name: 'Guest', gstin: null, phone: null, address: null, city: null, state: null },
    entries: entries.map(entry => ({ ...entry })),
    payments: cleanPayments(payments),
    refunds: cleanRefunds(refunds),
    sources: [{ folio_id: folioId, stay_id: null, state: stateOf(entries, payments, refunds) }],
    meta: {}
  };
}

async function reservationContext(conn, reservationId, propertyId) {
  const reservation = await conn.get(
    `SELECT res.*, rt.name AS room_type_name, rt.tax_rate AS room_tax_rate,
            g.first_name || ' ' || COALESCE(g.last_name, '') AS guest_name,
            g.phone AS guest_phone, g.email AS guest_email, g.gstin AS guest_gstin,
            g.company_name AS guest_company, g.address AS guest_address,
            g.city AS guest_city, g.state AS guest_state
     FROM reservations res
     JOIN room_types rt ON rt.id = res.room_type_id
     JOIN guests g ON g.id = res.guest_id
     WHERE res.id = ? AND res.property_id = ?`,
    [reservationId, propertyId]
  );
  if (!reservation) return null;
  if (['cancelled', 'no_show', 'checked_out'].includes(reservation.status)) {
    throw Object.assign(new Error(`This booking is ${String(reservation.status).replace(/_/g, ' ')}. Generate a new bill only for an active booking.`), { statusCode: 409 });
  }
  const property = await loadProperty(conn, propertyId);
  const stays = await conn.all(
    `SELECT s.id, s.status, f.id AS folio_id
     FROM stays s JOIN folios f ON f.stay_id = s.id
     WHERE s.reservation_id = ? AND s.property_id = ? AND s.status != 'checked_out'
     ORDER BY s.check_in_time ASC`,
    [reservationId, propertyId]
  );
  const customer = {
    name: reservation.guest_name || 'Guest',
    company: reservation.guest_company || null,
    gstin: reservation.guest_gstin || null,
    phone: reservation.guest_phone || null,
    email: reservation.guest_email || null,
    address: reservation.guest_address || null,
    city: reservation.guest_city || null,
    state: reservation.guest_state || null
  };
  const booking = reservation.booking_reference;
  const reservationTypeLabel = reservation.booking_type === 'hourly'
    ? `Hourly Stay (${reservation.hours || reservation.hourly_hours || ''} hour(s))`
    : (reservation.booking_type === 'same_day' ? 'Same-Day Stay' : null);
  const stayDates = reservationTypeLabel
    ? `${dateOnly(reservation.check_in_date)} · ${reservationTypeLabel}`
    : `${dateOnly(reservation.check_in_date)} to ${dateOnly(reservation.check_out_date)}`;

  const staySnapshot = safeJson(reservation.tax_snapshot, {});
  const hasDiscountSplit = staySnapshot.loyalty_discount !== undefined || staySnapshot.promotion_discount !== undefined;
  const bookingDiscountRaw = hasDiscountSplit
    ? Number(staySnapshot.loyalty_discount || 0) + Number(staySnapshot.promotion_discount || 0)
    : Number(staySnapshot.discount || 0);
  const bookingDiscount = round2(Math.max(0, bookingDiscountRaw));

  if (!stays.length) {
    // A confirmed advance booking is not a stay yet. This is a pre-check-in
    // reservation bill, not a tax invoice, and it posts no accounting invoice.
    const nights = (reservation.booking_type && reservation.booking_type !== 'overnight') ? 1 : nightsBetween(reservation.check_in_date, reservation.check_out_date);
    const rate = round2(reservation.rate_per_night);
    const roomCount = Math.max(1, Number(reservation.room_count) || 1);
    const taxRate = Number(reservation.room_tax_rate || (property && property.default_room_tax_rate) || 0);
    const snapshot = staySnapshot;
    const roomTotal = round2(rate * nights * roomCount);
    const discount = round2(Math.min(bookingDiscount, roomTotal));
    // GST is charged on the discounted room rent, matching the booking total.
    const taxableRoom = round2(Math.max(0, roomTotal - discount));
    const totalTax = snapshot.gst_amount !== undefined
      ? Math.max(0, round2(Number(snapshot.gst_amount) || 0))
      : round2(taxableRoom * (taxRate / 100));
    const perRoomTax = round2(totalTax / roomCount);
    const entries = [];
    for (let index = 0; index < roomCount; index += 1) {
      const base = round2(rate * nights);
      const tax = index === roomCount - 1
        ? round2(totalTax - perRoomTax * (roomCount - 1))
        : perRoomTax;
      entries.push({
        id: `reservation-room-${reservation.id}-${index + 1}`,
        department: 'room_rent',
        description: `${reservation.room_type_name || 'Room'} · Room ${index + 1} of ${roomCount} — ${nights} night(s), ${stayDates}`,
        quantity: nights,
        unit_price: rate,
        tax_rate: taxRate,
        tax_amount: tax,
        total_amount: round2(base + tax)
      });
    }
    if (discount > 0.004) {
      entries.push({
        id: `reservation-discount-${reservation.id}`,
        department: 'discount',
        description: 'Discount',
        quantity: 1,
        unit_price: -discount,
        tax_rate: 0,
        tax_amount: 0,
        total_amount: -discount
      });
    }
    const extraCharges = Math.max(0, round2(Number(snapshot.additional_charges || 0)));
    if (extraCharges > 0.004) {
      entries.push({
        id: `reservation-extra-${reservation.id}`,
        department: 'other',
        description: 'Additional charges',
        quantity: 1,
        unit_price: extraCharges,
        tax_rate: 0,
        tax_amount: 0,
        total_amount: extraCharges
      });
    }
    const payments = cleanPayments(await conn.all(
      `SELECT p.*, u.full_name AS cashier_name FROM payments p
       LEFT JOIN users u ON u.id = p.cashier_id
       WHERE p.property_id = ? AND p.reservation_id = ? AND COALESCE(p.status, 'posted') = 'posted'
       ORDER BY p.created_at ASC`,
      [propertyId, reservationId]
    ));
    const refunds = cleanRefunds(await conn.all(
      'SELECT * FROM payment_refunds WHERE property_id = ? AND reservation_id = ? ORDER BY created_at ASC',
      [propertyId, reservationId]
    ).catch(() => []));
    return {
      scope_type: 'reservation',
      scope_id: reservationId,
      stay_id: null,
      reservation_id: reservationId,
      group_id: null,
      primary_folio_id: null,
      folio_number: null,
      stay_number: null,
      booking_reference: booking,
      room_number: reservation.assigned_room_id ? null : 'Unassigned',
      room_category: `${reservation.room_type_name || 'Room'} · ${roomCount} room(s)`,
      check_in_date: dateOnly(reservation.check_in_date),
      check_out_date: dateOnly(reservation.check_out_date),
      stay_dates: stayDates,
      document_label: 'RESERVATION BILL (PRE-CHECK-IN)',
      disclaimer: 'Pre-check-in reservation bill. This is not the final GST tax invoice; the tax invoice is generated after check-in.',
      is_tax_invoice: false,
      invoice_kind: 'proforma',
      property: propertySummary(property),
      customer,
      entries,
      payments,
      refunds,
      sources: [],
      meta: { guest_count: `${Math.max(1, Number(reservation.adult_count) || 1)} adult(s)${Number(reservation.child_count) ? `, ${Number(reservation.child_count)} child(ren)` : ''}` }
    };
  }

  // Combine every room folio of a single or multiple-room reservation.
  const entries = [];
  const payments = [];
  const refunds = [];
  const sources = [];
  const roomNumbers = [];
  for (const stay of stays) {
    const ctx = await stayContext(conn, stay.id, propertyId, { allowClosed: true });
    if (!ctx) continue;
    const roomLabel = ctx.room_number ? `Room ${ctx.room_number}: ` : '';
    for (const entry of ctx.entries) {
      entries.push({ ...entry, description: `${roomLabel}${entry.description || ''}` });
    }
    mergeById(payments, ctx.payments);
    mergeById(refunds, ctx.refunds);
    for (const source of ctx.sources) sources.push(source);
    if (ctx.room_number) roomNumbers.push(`#${ctx.room_number}`);
  }
  // Any advance still held at reservation level (not yet moved to a room folio).
  const extraPayments = await conn.all(
    `SELECT p.*, u.full_name AS cashier_name FROM payments p
     LEFT JOIN users u ON u.id = p.cashier_id
     WHERE p.property_id = ? AND p.reservation_id = ?
       AND (p.folio_id IS NULL OR p.folio_id = '')
       AND COALESCE(p.status, 'posted') = 'posted'
     ORDER BY p.created_at ASC`,
    [propertyId, reservationId]
  );
  mergeById(payments, cleanPayments(extraPayments));
  const extraRefunds = await conn.all(
    `SELECT * FROM payment_refunds
     WHERE property_id = ? AND reservation_id = ? AND (folio_id IS NULL OR folio_id = '')`,
    [propertyId, reservationId]
  ).catch(() => []);
  mergeById(refunds, cleanRefunds(extraRefunds));

  const roomCount = Math.max(1, Number(reservation.room_count) || 1);
  if (stays.length < roomCount) {
    const nights = (reservation.booking_type && reservation.booking_type !== 'overnight') ? 1 : nightsBetween(reservation.check_in_date, reservation.check_out_date);
    const rate = round2(reservation.rate_per_night);
    const taxRate = Number(reservation.room_tax_rate || (property && property.default_room_tax_rate) || 0);
    const roomTotal = round2(rate * nights * roomCount);
    const discount = round2(Math.min(bookingDiscount, roomTotal));
    const perRoomDiscount = round2(discount / roomCount);
    for (let index = stays.length; index < roomCount; index += 1) {
      const base = round2(rate * nights);
      const roomDiscount = index === roomCount - 1
        ? round2(discount - perRoomDiscount * (roomCount - 1))
        : perRoomDiscount;
      const discountedBase = round2(Math.max(0, base - roomDiscount));
      const nightly = round2(discountedBase / Math.max(1, nights));
      const tax = round2(discountedBase * (taxRate / 100));
      entries.push({
        id: `reservation-pending-room-${reservation.id}-${index + 1}`,
        department: 'room_rent',
        description: `${reservation.room_type_name || 'Room'} · Room ${index + 1} of ${roomCount} (not yet checked in) — ${nights} night(s), ${stayDates}`,
        quantity: nights,
        unit_price: nightly,
        tax_rate: taxRate,
        tax_amount: tax,
        total_amount: round2(discountedBase + tax)
      });
    }
  }

  return {
    scope_type: 'reservation',
    scope_id: reservationId,
    stay_id: stays[0].id,
    reservation_id: reservationId,
    group_id: null,
    primary_folio_id: sources[0] ? sources[0].folio_id : null,
    folio_number: null,
    stay_number: null,
    booking_reference: booking,
    room_number: roomNumbers.join(', ') || null,
    room_category: `${reservation.room_type_name || 'Room'} · ${roomCount} room(s)`,
    check_in_date: dateOnly(reservation.check_in_date),
    check_out_date: dateOnly(reservation.check_out_date),
    stay_dates: stayDates,
    document_label: 'GUEST BILL / TAX INVOICE',
    disclaimer: 'Generated before checkout. The stay and room remain active until the front desk checks the guest out.',
    is_tax_invoice: true,
    invoice_kind: 'tax_invoice',
    property: propertySummary(property),
    customer,
    entries,
    payments,
    refunds,
    sources,
    meta: {
      guest_count: `${Math.max(1, Number(reservation.adult_count) || 1)} adult(s)${Number(reservation.child_count) ? `, ${Number(reservation.child_count)} child(ren)` : ''}`
    }
  };
}

async function groupContext(conn, groupId, propertyId) {
  const group = await conn.get('SELECT * FROM group_reservations WHERE id = ? AND property_id = ?', [groupId, propertyId]);
  if (!group) return null;
  if (['cancelled', 'completed'].includes(group.status)) {
    throw Object.assign(new Error(`This group is ${group.status}. Generate a new bill only for an active group.`), { statusCode: 409 });
  }
  const property = await loadProperty(conn, propertyId);
  const rooms = await conn.all(
    `SELECT gr.*, rt.name AS room_type_name, rt.tax_rate AS room_tax_rate,
            r.room_number, f.id AS folio_id, s.status AS stay_status
     FROM group_room_reservations gr
     JOIN room_types rt ON rt.id = gr.room_type_id
     LEFT JOIN rooms r ON r.id = gr.assigned_room_id
     LEFT JOIN stays s ON s.id = gr.stay_id
     LEFT JOIN folios f ON f.stay_id = s.id
     WHERE gr.group_id = ? AND COALESCE(gr.status, 'reserved') != 'cancelled'
     ORDER BY r.room_number ASC, gr.planned_check_in ASC`,
    [groupId]
  );
  const entries = [];
  const payments = [];
  const refunds = [];
  const sources = [];
  const roomNumbers = [];
  let hasInHouse = false;
  const folioIds = [];

  for (const room of rooms) {
    if (room.room_number) roomNumbers.push(`#${room.room_number}`);
    if (room.stay_id && room.folio_id) {
      const ctx = await stayContext(conn, room.stay_id, propertyId, { allowClosed: true });
      if (ctx) {
        if (room.stay_status === 'occupied') hasInHouse = true;
        const roomLabel = room.room_number ? `Room ${room.room_number}: ` : '';
        for (const entry of ctx.entries) entries.push({ ...entry, description: `${roomLabel}${entry.description || ''}` });
        mergeById(payments, ctx.payments);
        mergeById(refunds, ctx.refunds);
        for (const source of ctx.sources) sources.push(source);
        folioIds.push(room.folio_id);
      }
    } else {
      const nights = nightsBetween(room.planned_check_in, room.planned_check_out);
      const rate = round2(room.nightly_rate);
      const taxRate = Number(room.room_tax_rate) || 0;
      const base = round2(rate * nights);
      const tax = round2(base * (taxRate / 100));
      entries.push({
        id: `group-room-${room.id}`,
        department: 'room_rent',
        description: `${room.room_type_name || 'Room'} · Room ${room.room_number || 'Unassigned'} — ${nights} night(s), ${dateOnly(room.planned_check_in)} to ${dateOnly(room.planned_check_out)}`,
        quantity: nights,
        unit_price: rate,
        tax_rate: taxRate,
        tax_amount: tax,
        total_amount: round2(base + tax)
      });
    }
  }

  // Master folio carries group-level charges and transfers from room folios.
  if (group.master_folio_id) {
    folioIds.push(group.master_folio_id);
    const masterEntries = await conn.all('SELECT * FROM folio_entries WHERE folio_id = ? ORDER BY date ASC, created_at ASC', [group.master_folio_id]);
    const masterPayments = await conn.all(
      `SELECT p.*, u.full_name AS cashier_name FROM payments p
       LEFT JOIN users u ON u.id = p.cashier_id
       WHERE p.folio_id = ? AND COALESCE(p.status, 'posted') = 'posted'
       ORDER BY p.created_at ASC`,
      [group.master_folio_id]
    );
    const masterRefunds = await conn.all('SELECT * FROM payment_refunds WHERE folio_id = ? ORDER BY created_at ASC', [group.master_folio_id]).catch(() => []);
    for (const entry of masterEntries) entries.push({ ...entry });
    mergeById(payments, cleanPayments(masterPayments));
    mergeById(refunds, cleanRefunds(masterRefunds));
    sources.push({
      folio_id: group.master_folio_id,
      stay_id: null,
      state: stateOf(masterEntries, masterPayments, masterRefunds)
    });
  }

  const groupPayments = await conn.all(
    `SELECT p.*, u.full_name AS cashier_name FROM payments p
     LEFT JOIN users u ON u.id = p.cashier_id
     WHERE p.property_id = ? AND p.group_id = ? AND COALESCE(p.status, 'posted') = 'posted'
     ORDER BY p.created_at ASC`,
    [propertyId, groupId]
  );
  mergeById(payments, cleanPayments(groupPayments));
  const placeholders = folioIds.length ? folioIds.map(() => '?').join(', ') : null;
  const groupRefunds = placeholders
    ? await conn.all(
      `SELECT * FROM payment_refunds WHERE property_id = ? AND (group_id = ? OR folio_id IN (${placeholders})) ORDER BY created_at ASC`,
      [propertyId, groupId, ...folioIds]
    ).catch(() => [])
    : await conn.all(
      'SELECT * FROM payment_refunds WHERE property_id = ? AND group_id = ? ORDER BY created_at ASC',
      [propertyId, groupId]
    ).catch(() => []);
  mergeById(refunds, cleanRefunds(groupRefunds));

  const isTax = hasInHouse || rooms.some(room => room.status === 'checked_out');
  return {
    scope_type: 'group',
    scope_id: groupId,
    stay_id: rooms.find(room => room.stay_id) ? rooms.find(room => room.stay_id).stay_id : null,
    reservation_id: null,
    group_id: groupId,
    primary_folio_id: group.master_folio_id || (sources[0] ? sources[0].folio_id : null),
    folio_number: null,
    stay_number: null,
    booking_reference: group.group_booking_number,
    room_number: roomNumbers.join(', ') || null,
    room_category: `${rooms.length} room(s) · ${group.group_name}`,
    check_in_date: dateOnly(group.planned_start_date),
    check_out_date: dateOnly(group.planned_end_date),
    stay_dates: `${dateOnly(group.planned_start_date)} to ${dateOnly(group.planned_end_date)}`,
    document_label: isTax ? 'GROUP GUEST BILL / TAX INVOICE' : 'GROUP RESERVATION BILL (PRE-CHECK-IN)',
    disclaimer: isTax
      ? 'Generated before group checkout. Every checked-in room and the group master folio remain active.'
      : 'Pre-check-in group bill. The final GST tax invoice is issued after group rooms are checked in.',
    is_tax_invoice: isTax,
    invoice_kind: isTax ? 'tax_invoice' : 'proforma',
    property: propertySummary(property),
    customer: {
      name: group.contact_name || group.group_name || 'Group',
      company: group.group_name || null,
      gstin: null,
      phone: group.contact_phone || null,
      email: group.contact_email || null,
      address: group.address || null,
      city: group.city || null,
      state: group.state || null
    },
    entries,
    payments,
    refunds,
    sources: isTax ? sources : [],
    meta: {
      room_category: `${rooms.length} room(s) · ${group.group_name}`,
      guest_count: `${Math.max(1, Number(group.adult_count) || rooms.length || 1)} adult(s)${Number(group.child_count) ? `, ${Number(group.child_count)} child(ren)` : ''} · ${rooms.length} room(s)`
    }
  };
}

function buildPayload(context, billNumber, billId, invoiceDate) {
  const totals = totalize(context.entries, context.payments, context.refunds);
  const paymentList = (context.payments || []).map(p => ({
    receipt_number: p.receipt_number,
    payment_method: p.payment_method,
    payment_type: p.payment_type,
    amount: p.amount,
    created_at: p.created_at,
    transaction_ref: p.transaction_ref,
    notes: p.notes
  }));
  return {
    id: billId,
    invoice_number: billNumber,
    bill_number: billNumber,
    invoice_date: invoiceDate,
    date: invoiceDate,
    scope_type: context.scope_type,
    scope_id: context.scope_id,
    stay_id: context.stay_id || null,
    reservation_id: context.reservation_id || null,
    group_id: context.group_id || null,
    primary_folio_id: context.primary_folio_id || null,
    folio_id: context.primary_folio_id || null,
    document_type: context.is_tax_invoice ? 'tax_invoice' : 'proforma',
    document_label: context.document_label,
    is_tax_invoice: Boolean(context.is_tax_invoice),
    is_locked: 1,
    status: 'issued',
    disclaimer: context.disclaimer,
    property: context.property,
    customer: context.customer,
    booking_reference: context.booking_reference || null,
    folio_number: context.folio_number || null,
    stay_number: context.stay_number || null,
    room_number: context.room_number || null,
    room_category: context.room_category || null,
    guest_count: context.meta ? context.meta.guest_count : null,
    check_in_date: context.check_in_date || null,
    check_out_date: context.check_out_date || null,
    stay_dates: context.stay_dates || null,
    place_of_supply: (context.meta && context.meta.place_of_supply) || (context.property && context.property.state) || null,
    items: mapItems(context.entries),
    payments: paymentList,
    refunds: context.refunds || [],
    tax_breakdown: taxBreakdown(context.entries),
    room_rent: totals.room_rent,
    discount: totals.discount,
    subtotal: totals.subtotal,
    taxable_value: totals.taxable_value,
    cgst: totals.cgst,
    sgst: totals.sgst,
    total_tax: totals.total_tax,
    grand_total: totals.grand_total,
    paid_amount: totals.paid_amount,
    advance_paid: totals.advance_paid,
    balance_due: totals.balance_due,
    refund_due: totals.refund_due
  };
}

function fingerprint(context) {
  const totals = totalize(context.entries, context.payments, context.refunds);
  const state = stateOf(context.entries, context.payments, context.refunds);
  const shape = {
    scope_type: context.scope_type,
    scope_id: context.scope_id,
    grand_total: totals.grand_total,
    total_tax: totals.total_tax,
    paid_amount: totals.paid_amount,
    advance_paid: totals.advance_paid,
    department_bases: state.department_bases,
    payments: (context.payments || []).map(p => [p.id || p.receipt_number, round2(p.amount)]).sort(),
    refunds: (context.refunds || []).map(r => [r.id || r.receipt_number, round2(r.amount)]).sort()
  };
  return crypto.createHash('sha256').update(JSON.stringify(shape)).digest('hex');
}

async function previousFolioState(conn, folioId, excludeBillId = null) {
  const generated = await conn.get(
    `SELECT s.state_json FROM generated_bill_sources s
     JOIN generated_bills b ON b.id = s.bill_id
     WHERE s.folio_id = ? ${excludeBillId ? 'AND s.bill_id != ?' : ''}
     ORDER BY s.id DESC LIMIT 1`,
    excludeBillId ? [folioId, excludeBillId] : [folioId]
  ).catch(() => null);
  if (generated && generated.state_json) {
    const state = safeJson(generated.state_json, null);
    if (state) return state;
  }
  const doc = await conn.get(
    `SELECT payload FROM booking_documents
     WHERE folio_id = ? AND document_type = 'tax_invoice'
     ORDER BY created_at DESC, rowid DESC LIMIT 1`,
    [folioId]
  ).catch(() => null);
  if (doc) {
    const payload = safeJson(doc.payload, {});
    return stateOf(payload.items || [], [], []);
  }
  return emptyState();
}

async function resolveContext(conn, scope, id, propertyId) {
  if (scope === 'stay') return stayContext(conn, id, propertyId);
  if (scope === 'folio') {
    const folio = await conn.get('SELECT * FROM folios WHERE id = ? AND property_id = ?', [id, propertyId]);
    if (!folio) return null;
    if (folio.status === 'closed') {
      throw Object.assign(new Error('This folio is already closed. Use the final checkout invoice.'), { statusCode: 409 });
    }
    if (folio.stay_id) {
      const ctx = await stayContext(conn, folio.stay_id, propertyId);
      if (ctx) { ctx.scope_type = 'folio'; ctx.scope_id = id; }
      return ctx;
    }
    if (folio.group_reservation_id || folio.folio_type === 'group_master') {
      const groupId = folio.group_reservation_id || (await conn.get('SELECT id FROM group_reservations WHERE master_folio_id = ? AND property_id = ?', [id, propertyId]))?.id;
      if (groupId) {
        const ctx = await groupContext(conn, groupId, propertyId);
        if (ctx) { ctx.scope_type = 'folio'; ctx.scope_id = id; }
        return ctx;
      }
    }
    return directFolioContext(conn, id, propertyId);
  }
  if (scope === 'reservation') return reservationContext(conn, id, propertyId);
  if (scope === 'group') return groupContext(conn, id, propertyId);
  throw Object.assign(new Error('Unknown bill scope'), { statusCode: 400 });
}

async function previewBill(conn, { scope, id, propertyId }) {
  const context = await resolveContext(conn, scope, id, propertyId);
  if (!context) return null;
  return buildPayload(context, 'PREVIEW', null, new Date().toISOString().slice(0, 10));
}

async function generateBill(conn, { scope, id, propertyId, userId }) {
  const context = await resolveContext(conn, scope, id, propertyId);
  if (!context) return null;
  const fp = fingerprint(context);
  const latest = await conn.get(
    `SELECT * FROM generated_bills
     WHERE property_id = ? AND scope_type = ? AND scope_id = ? AND status != 'cancelled'
     ORDER BY created_at DESC, rowid DESC LIMIT 1`,
    [propertyId, context.scope_type, context.scope_id]
  );
  if (latest && latest.fingerprint === fp) {
    return { bill: safeJson(latest.payload_json, {}), duplicate: true };
  }

  const billId = uuidv4();
  const invoiceDate = new Date().toISOString().slice(0, 10);
  const billNumber = await nextDocumentNumber(conn, propertyId, context.invoice_kind === 'tax_invoice' ? 'tax_invoice' : 'proforma');
  const payload = buildPayload(context, billNumber, billId, invoiceDate);
  const totals = totalize(context.entries, context.payments, context.refunds);
  const state = stateOf(context.entries, context.payments, context.refunds);

  await conn.run(
    `INSERT INTO generated_bills
     (id, bill_number, property_id, scope_type, scope_id, stay_id, reservation_id, group_id,
      primary_folio_id, invoice_kind, is_tax_invoice, status, guest_name, booking_reference,
      invoice_date, grand_total, paid_amount, advance_paid, balance_due, total_tax,
      fingerprint, cumulative_state_json, payload_json, created_by)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'issued', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      billId, billNumber, propertyId, context.scope_type, context.scope_id,
      context.stay_id || null, context.reservation_id || null, context.group_id || null,
      context.primary_folio_id || null, context.invoice_kind, context.is_tax_invoice ? 1 : 0,
      context.customer ? context.customer.name : null, context.booking_reference || null,
      invoiceDate, totals.grand_total, totals.paid_amount, totals.advance_paid,
      totals.balance_due, totals.total_tax, fp, JSON.stringify(state), JSON.stringify(payload), userId
    ]
  );

  // Save the cumulative state of every folio this bill covers. The same state
  // lets the final checkout invoice post only the remaining difference.
  for (const source of context.sources || []) {
    const sourceState = source.state || emptyState();
    await conn.run(
      `INSERT INTO generated_bill_sources (bill_id, property_id, folio_id, stay_id, state_json)
       VALUES (?, ?, ?, ?, ?)`,
      [billId, propertyId, source.folio_id || null, source.stay_id || null, JSON.stringify(sourceState)]
    );
  }

  // Post accounting only for tax invoices with real ledger sources. A
  // pre-check-in reservation/group bill is a proforma and posts no revenue.
  if (context.is_tax_invoice) {
    for (const source of context.sources || []) {
      if (!source.folio_id) continue;
      try {
        const previous = await previousFolioState(conn, source.folio_id, billId);
        await accounting.postGuestInvoiceDelta(conn, {
          propertyId,
          invoice: {
            id: `${billId}:${source.folio_id}`,
            invoice_number: billNumber,
            invoice_date: invoiceDate
          },
          userId,
          previousState: previous,
          currentState: source.state || emptyState()
        });
      } catch (err) {
        console.warn(`Accounting: bill ${billNumber} folio ${source.folio_id} was saved but not posted: ${err.message}`);
      }
    }
  }

  return { bill: payload, duplicate: false };
}

async function getGeneratedBill(conn, billId, propertyId) {
  const row = await conn.get('SELECT * FROM generated_bills WHERE id = ? AND property_id = ?', [billId, propertyId]);
  if (!row) return null;
  const payload = safeJson(row.payload_json, {});
  return { ...payload, id: row.id, invoice_number: row.bill_number, bill_number: row.bill_number, created_at: row.created_at, status: row.status };
}

async function listGeneratedBills(conn, { scope, id, propertyId, limit = 30 }) {
  const params = [propertyId];
  let where = 'property_id = ?';
  if (scope === 'stay') { where += ' AND (stay_id = ? OR (scope_type = ? AND scope_id = ?))'; params.push(id, 'stay', id); }
  else if (scope === 'reservation') { where += ' AND reservation_id = ?'; params.push(id); }
  else if (scope === 'group') { where += ' AND group_id = ?'; params.push(id); }
  else if (scope === 'folio') { where += ' AND (primary_folio_id = ? OR id IN (SELECT bill_id FROM generated_bill_sources WHERE folio_id = ?))'; params.push(id, id); }
  else { where += ' AND scope_type = ? AND scope_id = ?'; params.push(scope, id); }
  const rows = await conn.all(
    `SELECT id, bill_number, scope_type, scope_id, stay_id, reservation_id, group_id,
            primary_folio_id, invoice_kind, is_tax_invoice, status, guest_name,
            booking_reference, invoice_date, grand_total, paid_amount, balance_due,
            total_tax, created_at
     FROM generated_bills WHERE ${where}
     ORDER BY created_at DESC, rowid DESC LIMIT ?`,
    [...params, limit]
  );
  return rows.map(row => ({ ...row, invoice_number: row.bill_number, date: row.invoice_date }));
}

module.exports = {
  previewBill,
  generateBill,
  getGeneratedBill,
  listGeneratedBills,
  stateOf,
  totalize,
  invoiceState: accounting.invoiceState,
  previousFolioState
};
