// Optional guest GSTIN and billing details (v1.3.9).
const { v4: uuidv4 } = require('uuid');
const db = require('../config/database');

const GSTIN_PATTERN = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/;
const GSTIN_CHARS = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ';
const VALID_STATE_CODES = new Set(['01','02','03','04','05','06','07','08','09','10','11','12','13','14','15','16','17','18','19','20','21','22','23','24','25','26','27','28','29','30','31','32','33','34','35','36','37','38','97','99']);

function httpError(message, statusCode = 400) {
  const err = new Error(message);
  err.statusCode = statusCode;
  return err;
}
function cleanText(value, max = 200) {
  if (value === undefined || value === null) return null;
  const text = String(value).trim();
  return text ? text.slice(0, max) : null;
}
function normalizeGstin(raw) {
  return raw === undefined || raw === null ? '' : String(raw).trim().toUpperCase().replace(/[\s\-./]/g, '');
}
function expectedGstinCheckDigit(prefix14) {
  let sum = 0;
  for (let i = 0; i < 14; i += 1) {
    const value = GSTIN_CHARS.indexOf(prefix14[i]);
    if (value < 0) return null;
    const factor = i % 2 === 0 ? 1 : 2;
    const product = value * factor;
    sum += Math.floor(product / 36) + (product % 36);
  }
  const remainder = sum % 36;
  const expected = remainder === 0 ? 0 : 36 - remainder;
  return GSTIN_CHARS[expected];
}
function gstinChecksumValid(gstin) {
  const text = normalizeGstin(gstin);
  if (text.length !== 15) return false;
  const expected = expectedGstinCheckDigit(text.slice(0, 14));
  return expected !== null && expected === text[14];
}
function validateGstin(raw, { allowEmpty = true } = {}) {
  // Copy/paste from GST certificates often contains spaces or hyphens. Remove
  // them before checking the 15-character format and check digit.
  const text = normalizeGstin(raw);
  const fail = error => ({ valid: false, gstin: text, error, format_validated: false, verified: false });
  if (!text) return allowEmpty
    ? { valid: true, gstin: null, error: null, state_code: null, format_validated: false, verified: false }
    : fail('Guest GSTIN is required.');
  if (text.length !== 15) return fail('GSTIN must be 15 characters long, e.g. 27AAPFU0939F1ZV.');
  if (!GSTIN_PATTERN.test(text)) return fail('GSTIN format is not valid. Use 2 state digits, PAN, entity code, Z and check digit.');
  const stateCode = text.slice(0, 2);
  if (!VALID_STATE_CODES.has(stateCode)) return fail(`GSTIN state code ${stateCode} is not a valid Indian state code.`);
  if (!gstinChecksumValid(text)) {
    const expected = expectedGstinCheckDigit(text.slice(0, 14));
    return fail(`GSTIN check digit is not valid.${expected ? ` The last character should be ${expected}.` : ''} Check the number for typing mistakes.`);
  }
  return { valid: true, gstin: text, error: null, state_code: stateCode, format_validated: true, verified: false,
    note: 'Format and checksum validated only. GST registration status is not verified.' };
}
function pickKeys(body = {}) {
  const map = {
    gstin: ['gstin', 'guest_gstin', 'billing_gstin', 'customer_gstin'],
    billing_name: ['billing_name', 'billingName', 'customer_name'],
    billing_address: ['billing_address', 'billingAddress', 'customer_address'],
    billing_city: ['billing_city', 'billingCity'],
    billing_state: ['billing_state', 'billingState'],
    billing_email: ['billing_email', 'billingEmail'],
    billing_phone: ['billing_phone', 'billingPhone'],
    place_of_supply: ['place_of_supply', 'placeOfSupply'],
    reason: ['reason', 'change_reason']
  };
  const out = {};
  for (const [key, aliases] of Object.entries(map)) {
    for (const alias of aliases) {
      if (body[alias] !== undefined) { out[key] = body[alias]; break; }
    }
  }
  return out;
}
function normalizeBillingInput(body = {}, { ignoreBlank = false } = {}) {
  const picked = pickKeys(body);
  const out = {};
  const has = key => Object.prototype.hasOwnProperty.call(picked, key);
  if (has('gstin')) {
    const blank = picked.gstin === undefined || picked.gstin === null || String(picked.gstin).trim() === '';
    if (!(blank && ignoreBlank)) {
      const check = validateGstin(picked.gstin, { allowEmpty: true });
      if (!check.valid) throw httpError(check.error, 400);
      out.gstin = check.gstin;
    }
  }
  const textKeys = [['billing_name', 120], ['billing_address', 300], ['billing_city', 100], ['billing_state', 100], ['billing_email', 160], ['billing_phone', 30], ['place_of_supply', 120]];
  for (const [key, max] of textKeys) {
    if (!has(key)) continue;
    const value = cleanText(picked[key], max);
    if (value === null && ignoreBlank) continue;
    out[key] = value;
  }
  if (has('reason')) out.reason = cleanText(picked.reason, 300);
  if (out.billing_email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(out.billing_email)) throw httpError('Billing email is not valid.', 400);
  return out;
}
function hasAnyBillingValue(body = {}) {
  const picked = pickKeys(body);
  return Object.keys(picked).some(key => key !== 'reason' && picked[key] !== undefined && picked[key] !== null && String(picked[key]).trim() !== '');
}

async function latestInvoiceForFolio(conn, propertyId, folioId) {
  if (!folioId) return null;
  return conn.get(`SELECT * FROM invoices WHERE folio_id = ? AND property_id = ? AND status != 'cancelled' ORDER BY created_at DESC, rowid DESC LIMIT 1`, [folioId, propertyId]).catch(() => null);
}
function guestBilling(g) {
  if (!g) return null;
  const name = `${g.first_name || ''} ${g.last_name || ''}`.trim();
  return { first_name: g.first_name, last_name: g.last_name, company_name: g.company_name, gstin: g.gstin, address: g.address, city: g.city, state: g.state, email: g.email, phone: g.phone, display_name: name || g.company_name || 'Guest' };
}
async function resolveTarget(conn, scope, id, propertyId) {
  if (scope === 'folio') {
    const folio = await conn.get(`SELECT f.*, s.primary_guest_id, s.reservation_id, s.id AS stay_id, s.stay_number, s.group_room_reservation_id, gr.group_id AS room_group_id, g.first_name, g.last_name, g.company_name, g.gstin, g.address, g.city, g.state, g.email, g.phone FROM folios f LEFT JOIN stays s ON s.id = f.stay_id LEFT JOIN group_room_reservations gr ON gr.id = s.group_room_reservation_id LEFT JOIN guests g ON g.id = s.primary_guest_id WHERE f.id = ? AND f.property_id = ?`, [id, propertyId]);
    if (!folio) throw httpError('Folio not found for this property.', 404);
    const groupId = folio.group_reservation_id || folio.room_group_id || null;
    return { scope: 'folio', propertyId, folioId: folio.id, folio, stayId: folio.stay_id || null, reservationId: folio.reservation_id || null, guestId: folio.primary_guest_id || null, groupId, groupRoomReservationId: folio.group_room_reservation_id || null, storage: folio.primary_guest_id ? 'guest' : (groupId ? 'group' : 'none'), invoice: await latestInvoiceForFolio(conn, propertyId, folio.id), guest: guestBilling(folio.primary_guest_id ? folio : null) };
  }
  if (scope === 'reservation') {
    const reservation = await conn.get(`SELECT r.*, g.first_name, g.last_name, g.company_name, g.gstin, g.address, g.city, g.state, g.email, g.phone FROM reservations r LEFT JOIN guests g ON g.id = r.guest_id WHERE r.id = ? AND r.property_id = ?`, [id, propertyId]);
    if (!reservation) throw httpError('Reservation not found for this property.', 404);
    const stay = await conn.get(`SELECT s.id AS stay_id, s.stay_number, s.group_room_reservation_id, f.id AS folio_id, gr.group_id AS room_group_id FROM stays s LEFT JOIN folios f ON f.stay_id = s.id LEFT JOIN group_room_reservations gr ON gr.id = s.group_room_reservation_id WHERE s.reservation_id = ? AND s.property_id = ? ORDER BY s.check_in_time DESC, s.rowid DESC LIMIT 1`, [id, propertyId]).catch(() => null);
    const invoice = stay && stay.folio_id ? await latestInvoiceForFolio(conn, propertyId, stay.folio_id) : null;
    return { scope: 'reservation', propertyId, reservation, folioId: stay ? stay.folio_id : null, stayId: stay ? stay.stay_id : null, reservationId: reservation.id, guestId: reservation.guest_id || null, groupId: reservation.group_id || (stay && stay.room_group_id) || null, groupRoomReservationId: stay ? stay.group_room_reservation_id : null, storage: reservation.guest_id ? 'guest' : 'none', invoice, guest: guestBilling(reservation.guest_id ? reservation : null) };
  }
  if (scope === 'group') {
    const group = await conn.get('SELECT * FROM group_reservations WHERE id = ? AND property_id = ?', [id, propertyId]);
    if (!group) throw httpError('Group booking not found for this property.', 404);
    return { scope: 'group', propertyId, group, folioId: group.master_folio_id || null, groupId: group.id, stayId: null, reservationId: null, guestId: null, groupRoomReservationId: null, storage: 'group', invoice: group.master_folio_id ? await latestInvoiceForFolio(conn, propertyId, group.master_folio_id) : null, guest: null };
  }
  throw httpError('Unknown billing scope.', 400);
}
async function resolveGroupRoomTarget(conn, groupId, roomReservationId, propertyId) {
  const room = await conn.get(`SELECT gr.*, g.id AS group_id, s.id AS stay_id, s.primary_guest_id, f.id AS folio_id, gt.first_name, gt.last_name, gt.company_name, gt.gstin, gt.address, gt.city, gt.state, gt.email, gt.phone FROM group_room_reservations gr JOIN group_reservations g ON g.id = gr.group_id LEFT JOIN stays s ON s.id = gr.stay_id LEFT JOIN folios f ON f.stay_id = s.id LEFT JOIN guests gt ON gt.id = COALESCE(s.primary_guest_id, gr.guest_id) WHERE gr.id = ? AND g.id = ? AND g.property_id = ?`, [roomReservationId, groupId, propertyId]).catch(() => null);
  if (!room) throw httpError('Group room not found for this property.', 404);
  return { scope: 'group_room', propertyId, groupId: room.group_id, folioId: room.folio_id || null, stayId: room.stay_id || null, reservationId: null, guestId: room.primary_guest_id || room.guest_id || null, groupRoomReservationId: room.id, storage: (room.primary_guest_id || room.guest_id) ? 'guest' : 'none', invoice: room.folio_id ? await latestInvoiceForFolio(conn, propertyId, room.folio_id) : null, guest: guestBilling(room.first_name ? room : null) };
}
function billingFromInvoice(target) {
  const inv = target && target.invoice;
  if (inv && (inv.customer_gstin || inv.customer_name || inv.billing_address || inv.billing_city || inv.billing_state)) {
    return { gstin: inv.customer_gstin || null, billing_name: inv.customer_name || null, billing_address: inv.billing_address || null, billing_city: inv.billing_city || null, billing_state: inv.billing_state || null, billing_email: inv.billing_email || null, billing_phone: inv.billing_phone || null, place_of_supply: inv.place_of_supply || null, source: 'invoice' };
  }
  if (target && target.storage === 'group' && target.group) {
    const g = target.group;
    return { gstin: g.billing_gstin || null, billing_name: g.billing_name || g.group_name || null, billing_address: g.billing_address || g.address || null, billing_city: g.billing_city || g.city || null, billing_state: g.billing_state || g.state || null, billing_email: g.billing_email || g.contact_email || null, billing_phone: g.billing_phone || g.contact_phone || null, place_of_supply: g.billing_state || g.state || null, source: 'group' };
  }
  const guest = (target && target.guest) || {};
  const name = `${guest.first_name || ''} ${guest.last_name || ''}`.trim();
  return { gstin: guest.gstin || null, billing_name: guest.company_name || name || null, billing_address: guest.address || null, billing_city: guest.city || null, billing_state: guest.state || null, billing_email: guest.email || null, billing_phone: guest.phone || null, place_of_supply: guest.state || null, source: 'guest' };
}
async function resolveAnyTarget(conn, { scope, id, propertyId, groupId = null }) {
  if (scope === 'group_room') return resolveGroupRoomTarget(conn, groupId, id, propertyId);
  return resolveTarget(conn, scope, id, propertyId);
}
async function getBilling(connection, { scope, id, propertyId, groupId = null }) {
  const conn = connection || db;
  const target = await resolveAnyTarget(conn, { scope, id, propertyId, groupId });
  const billing = billingFromInvoice(target);
  const invoice = target.invoice || null;
  let amendments = [];
  if (invoice) amendments = await conn.all(`SELECT id, amendment_number, previous_gstin, new_gstin, reason, created_by, created_at FROM invoice_amendments WHERE invoice_id = ? ORDER BY created_at ASC, rowid ASC`, [invoice.id]).catch(() => []);
  const latest = amendments.length ? amendments[amendments.length - 1] : null;
  return {
    scope, id, billing,
    gstin_validation: { format_validated_only: true, registration_verified: false, note: 'GSTIN is format and checksum validated only. GST registration status is not verified.' },
    invoice: invoice ? { id: invoice.id, invoice_number: invoice.invoice_number, invoice_date: invoice.invoice_date, grand_total: invoice.grand_total, paid_amount: invoice.paid_amount, balance_due: invoice.balance_due, status: invoice.status, amendment_number: latest ? latest.amendment_number : null, amendment_count: amendments.length, amendments, reprint_url: target.folioId ? `/api/v1/folios/${target.folioId}/invoice/pdf` : null } : null,
    target: { folio_id: target.folioId || null, stay_id: target.stayId || null, reservation_id: target.reservationId || null, group_id: target.groupId || null, group_room_reservation_id: target.groupRoomReservationId || null, guest_id: target.guestId || null }
  };
}

async function nextAmendmentNumber(conn, invoiceId, invoiceNumber) {
  const count = await conn.get('SELECT COUNT(*) AS n FROM invoice_amendments WHERE invoice_id = ?', [invoiceId]);
  const seq = Number(count && count.n ? count.n : 0) + 1;
  return `AMD-${invoiceNumber}-${String(seq).padStart(2, '0')}`;
}
async function updateBilling(conn, { scope, id, propertyId, groupId = null, input = {}, userId, reason = null }) {
  const target = await resolveAnyTarget(conn, { scope, id, propertyId, groupId });
  const fields = normalizeBillingInput(input, { ignoreBlank: false });
  const changeReason = cleanText(input.reason, 300) || cleanText(reason, 300) || null;
  const before = billingFromInvoice(target);
  const has = key => Object.prototype.hasOwnProperty.call(fields, key);
  const keys = ['gstin', 'billing_name', 'billing_address', 'billing_city', 'billing_state', 'billing_email', 'billing_phone', 'place_of_supply'];
  const merged = {};
  for (const key of keys) merged[key] = has(key) ? fields[key] : before[key];
  const changed = keys.some(key => (before[key] || null) !== (merged[key] || null));
  if (!changed && !Object.keys(fields).length) {
    return { changed: false, billing: await getBilling(conn, { scope, id, propertyId, groupId }) };
  }
  if (target.storage === 'guest' && target.guestId) {
    await conn.run(`UPDATE guests SET gstin = ?, company_name = ?, address = ?, city = ?, state = ?, email = COALESCE(?, email) WHERE id = ? AND property_id = ?`, [
      merged.gstin, has('billing_name') ? merged.billing_name : (target.guest ? target.guest.company_name : null), merged.billing_address, merged.billing_city, merged.billing_state, has('billing_email') ? merged.billing_email : null, target.guestId, propertyId
    ]);
  } else if (target.storage === 'group' && target.groupId) {
    await conn.run(`UPDATE group_reservations SET billing_gstin = ?, billing_name = ?, billing_address = ?, billing_city = ?, billing_state = ?, billing_email = ?, billing_phone = ? WHERE id = ? AND property_id = ?`, [
      merged.gstin, merged.billing_name, merged.billing_address, merged.billing_city, merged.billing_state, merged.billing_email, merged.billing_phone, target.groupId, propertyId
    ]);
  }
  let amendment = null;
  const invoice = target.invoice;
  if (invoice) {
    const guestName = target.guest ? target.guest.display_name : (target.group ? (target.group.group_name || target.group.contact_name || 'Group') : 'Guest');
    const oldName = invoice.customer_name || guestName;
    const newName = has('billing_name') && merged.billing_name ? merged.billing_name : oldName;
    const newCompany = has('billing_name') ? null : (invoice.customer_company || null);
    const newGstin = has('gstin') ? merged.gstin : (invoice.customer_gstin || null);
    const newAddress = has('billing_address') ? merged.billing_address : (invoice.billing_address || null);
    const newCity = has('billing_city') ? merged.billing_city : (invoice.billing_city || null);
    const newState = has('billing_state') ? merged.billing_state : (invoice.billing_state || null);
    const newEmail = has('billing_email') ? merged.billing_email : (invoice.billing_email || null);
    const newPhone = has('billing_phone') ? merged.billing_phone : (invoice.billing_phone || null);
    const newPos = has('place_of_supply') ? merged.place_of_supply : (invoice.place_of_supply || null);
    const snapshotChanged = (invoice.customer_gstin || null) !== (newGstin || null) || (invoice.customer_name || null) !== (newName || null) || (invoice.customer_company || null) !== (newCompany || null) || (invoice.billing_address || null) !== (newAddress || null) || (invoice.billing_city || null) !== (newCity || null) || (invoice.billing_state || null) !== (newState || null) || (invoice.billing_email || null) !== (newEmail || null) || (invoice.billing_phone || null) !== (newPhone || null) || (invoice.place_of_supply || null) !== (newPos || null);
    if (snapshotChanged) {
      const amendmentNumber = await nextAmendmentNumber(conn, invoice.id, invoice.invoice_number);
      await conn.run(`INSERT INTO invoice_amendments (id, property_id, invoice_id, amendment_number, previous_gstin, new_gstin, previous_billing_json, new_billing_json, reason, created_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, [
        uuidv4(), propertyId, invoice.id, amendmentNumber, invoice.customer_gstin || null, newGstin || null,
        JSON.stringify({ name: invoice.customer_name || null, gstin: invoice.customer_gstin || null }), JSON.stringify({ name: newName, gstin: newGstin, address: newAddress, city: newCity, state: newState }), changeReason, userId || null
      ]);
      await conn.run(`UPDATE invoices SET customer_name = ?, customer_company = ?, customer_gstin = ?, billing_address = ?, billing_city = ?, billing_state = ?, billing_email = ?, billing_phone = ?, place_of_supply = ? WHERE id = ? AND property_id = ?`, [
        newName, newCompany, newGstin, newAddress, newCity, newState, newEmail, newPhone, newPos, invoice.id, propertyId
      ]);
      amendment = { amendment_number: amendmentNumber, invoice_id: invoice.id, invoice_number: invoice.invoice_number };
    }
  }

  try {
    await conn.run(`INSERT INTO gstin_audit_log (id, property_id, reservation_id, folio_id, invoice_id, group_id, group_room_reservation_id, guest_id, previous_gstin, new_gstin, previous_billing_json, new_billing_json, changed_by, reason, amendment_ref) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, [
      uuidv4(), propertyId, target.reservationId || null, target.folioId || null, invoice ? invoice.id : null, target.groupId || null, target.groupRoomReservationId || null, target.guestId || null, before.gstin || null, merged.gstin || null, JSON.stringify(before), JSON.stringify(merged), userId || null, changeReason, amendment ? amendment.amendment_number : null
    ]);
  } catch (err) {
    if (!/no such table/i.test(err.message || '')) throw err;
  }
  return { changed: true, billing: await getBilling(conn, { scope, id, propertyId, groupId }), amendment };
}

// Optional billing at checkout: blank fields are ignored, malformed GSTIN is rejected.
async function applyCheckoutBilling(conn, { propertyId, folioId, input = {}, userId, reason = 'Checkout billing details' }) {
  if (!folioId || !hasAnyBillingValue(input)) return null;
  const fields = normalizeBillingInput(input, { ignoreBlank: true });
  if (!Object.keys(fields).length) return null;
  return updateBilling(conn, { scope: 'folio', id: folioId, propertyId, input: fields, userId, reason });
}

async function listAudit(connection, { propertyId, folioId = null, reservationId = null, invoiceId = null, groupId = null, limit = 100 }) {
  const conn = connection || db;
  const where = ['property_id = ?'];
  const params = [propertyId];
  if (folioId) { where.push('folio_id = ?'); params.push(folioId); }
  if (reservationId) { where.push('reservation_id = ?'); params.push(reservationId); }
  if (invoiceId) { where.push('invoice_id = ?'); params.push(invoiceId); }
  if (groupId) { where.push('group_id = ?'); params.push(groupId); }
  params.push(Math.min(500, Math.max(1, Number(limit) || 100)));
  return conn.all(`SELECT * FROM gstin_audit_log WHERE ${where.join(' AND ')} ORDER BY created_at DESC, rowid DESC LIMIT ?`, params).catch(() => []);
}

module.exports = {
  validateGstin, gstinChecksumValid, normalizeBillingInput, hasAnyBillingValue,
  getBilling, updateBilling, applyCheckoutBilling, resolveTarget, resolveGroupRoomTarget, listAudit
};

