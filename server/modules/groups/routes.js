const express = require('express');
const router = express.Router();
const { v4: uuidv4 } = require('uuid');
const db = require('../../config/database');
const { authenticateToken, requireRoles } = require('../../middleware/auth');
const { logAudit } = require('../../middleware/audit');
const {
  allocateAdvanceToFolio, recalcFolio, round2, buildCheckoutPreview,
  confirmCheckoutPreview, createFolioInvoice, postStayRoomNights, recordPayment
} = require('../../services/billing');
const { nextDocumentNumber, insertDocument } = require('../../services/documents');
const { findConflicts, releaseStayAllocation } = require('../../services/allocation');
const { sendInvoicePdf } = require('../../services/pdf');
const { normalizePhone, whatsappUrl, formatMoney } = require('../../services/whatsapp');
const pricing = require('../../services/pricing');
const demandPricing = require('../../services/demand-pricing');
const loyalty = require('../../services/loyalty');
const bookingTypes = require('../../services/booking-types');

// Payment methods a hotel can record for an advance. The same list as the
// reservation form, so a UPI or bank advance prints as UPI or bank transfer on
// the receipt instead of always printing "cash".
const ADVANCE_METHODS = ['cash', 'card', 'upi', 'bank_transfer', 'cheque', 'other'];
function cleanAdvanceMethod(value, fallback = 'cash') {
  const method = String(value || '').trim().toLowerCase();
  return ADVANCE_METHODS.includes(method) ? method : fallback;
}

// Group blocks are a front-office function. Kitchen, waiter, housekeeping,
// maintenance and store logins have no business reading or creating them.
const GROUP_ROLES = ['admin', 'general_manager', 'front_desk', 'cashier'];
// Group details and rooming-list edits are a manager action.
const GROUP_EDIT_ROLES = ['admin', 'general_manager'];

function isoDay(value) {
  return String(value || '').slice(0, 10);
}

function nightsBetween(from, to) {
  const start = Date.parse(`${isoDay(from)}T00:00:00Z`);
  const end = Date.parse(`${isoDay(to)}T00:00:00Z`);
  if (Number.isNaN(start) || Number.isNaN(end) || end <= start) return 0;
  return Math.round((end - start) / 86400000);
}

function billDate(value) {
  const match = isoDay(value).match(/^(\d{4})-(\d{2})-(\d{2})$/);
  return match ? `${match[3]}/${match[2]}/${match[1]}` : isoDay(value);
}

// The group advance bill carries a real document number from Settings, built
// from the same invoice prefix, date format and sequence as a reservation
// booking bill. The number is issued once per group and then reused, so a
// reprint or a WhatsApp share never takes a new number.
async function ensureGroupBillNumber(group, propertyId, userId) {
  const findIssued = `SELECT document_number FROM booking_documents
     WHERE group_id = ? AND document_type = 'group_bill' AND status = 'issued'
     ORDER BY created_at DESC, rowid DESC LIMIT 1`;
  const existing = await db.get(findIssued, [group.id]);
  if (existing && existing.document_number) return existing.document_number;

  try {
    return await db.transaction(async (conn) => {
      const again = await conn.get(findIssued, [group.id]);
      if (again && again.document_number) return again.document_number;
      const number = await nextDocumentNumber(conn, propertyId, 'booking_bill');
      await insertDocument(conn, {
        propertyId,
        groupId: group.id,
        folioId: group.master_folio_id || null,
        documentType: 'group_bill',
        documentNumber: number,
        issuedBy: userId || null
      });
      return number;
    });
  } catch (err) {
    // A number that could not be issued must never block the bill: fall back to
    // the group booking number the desk already has.
    const retry = await db.get(findIssued, [group.id]).catch(() => null);
    return retry && retry.document_number ? retry.document_number : null;
  }
}

// The group advance bill shows every room slot the group holds and the advance
// the hotel received. It is not a tax invoice: the GST invoice is issued at
// checkout. The desk prints or shares it right after the group is created.
async function buildGroupBill(conn, groupId, propertyId, userId) {
  const group = await conn.get(
    'SELECT * FROM group_reservations WHERE id = ? AND property_id = ?',
    [groupId, propertyId]
  );
  if (!group) return null;

  const property = await conn.get('SELECT * FROM properties WHERE id = ?', [propertyId]);
  const rooms = await conn.all(
    `SELECT gr.*, rt.name AS room_type_name, rt.tax_rate AS room_tax_rate, r.room_number
     FROM group_room_reservations gr
     JOIN room_types rt ON gr.room_type_id = rt.id
     LEFT JOIN rooms r ON gr.assigned_room_id = r.id
     WHERE gr.group_id = ? AND COALESCE(gr.status, 'reserved') != 'cancelled'
     ORDER BY r.room_number ASC, gr.planned_check_in ASC`,
    [groupId]
  );
  const payments = await conn.all(
    'SELECT * FROM payments WHERE group_id = ? ORDER BY rowid ASC',
    [groupId]
  );

  let subtotal = 0;
  let totalTax = 0;
  const roomNumbers = [];
  const items = rooms.map((room) => {
    const nights = Math.max(1, nightsBetween(room.planned_check_in, room.planned_check_out));
    const rate = round2(Number(room.nightly_rate) || 0);
    const base = round2(rate * nights);
    const taxRate = Number(room.room_tax_rate) || 0;
    const tax = round2(base * (taxRate / 100));
    subtotal = round2(subtotal + base);
    totalTax = round2(totalTax + tax);
    const showRoom = Number(property && property.group_advance_bill_show_room === 0) ? false : true;
    if (showRoom && room.room_number) roomNumbers.push(`#${room.room_number}`);
    const place = showRoom && room.room_number ? `Room ${room.room_number}` : 'Unassigned room';
    return {
      description: `${room.room_type_name || 'Room'} · ${place} (${pricing.acLabel(room.ac_type)}) — ${nights} night(s), ${billDate(room.planned_check_in)} to ${billDate(room.planned_check_out)}`,
      hsn_sac: '996311',
      quantity: nights,
      unit_price: rate,
      tax_rate: taxRate,
      tax_amount: tax,
      total_amount: round2(base + tax)
    };
  });

  const paidAmount = round2(payments.reduce((sum, row) => sum + (Number(row.amount) || 0), 0));
  const grandTotal = round2(subtotal + totalTax);
  const balanceDue = round2(grandTotal - paidAmount);
  const billNumber = await ensureGroupBillNumber(group, propertyId, userId);

  return {
    invoice_number: billNumber || group.group_booking_number,
    booking_reference: group.group_booking_number,
    date: new Date().toISOString().slice(0, 10),
    document_label: 'GROUP BOOKING BILL / ADVANCE INVOICE',
    is_tax_invoice: false,
    disclaimer: 'Group booking bill showing the rooms held and the advance received. The GST tax invoice is issued at checkout.',
    property: {
      id: property && property.id,
      name: (property && property.name) || 'Nexuzy PMS',
      address: property && property.address,
      city: property && property.city,
      state: property && property.state,
      gstin: property && property.gstin,
      phone: property && property.phone,
      email: property && property.email,
      logo_url: property && property.logo_url,
      bank_name: property && property.bank_name,
      bank_account_number: property && property.bank_account_number,
      bank_ifsc: property && property.bank_ifsc,
      upi_id: property && property.upi_id
    },
    customer: {
      name: group.contact_name || group.group_name,
      company: group.group_name,
      gstin: null,
      phone: group.contact_phone || '',
      address: group.address || null,
      city: group.city || null,
      state: group.state || null
    },
    room_number: roomNumbers.join(', '),
    room_category: `${rooms.length} room(s) · ${group.group_name}`,
    guest_count: `${Math.max(1, Number(group.adult_count) || rooms.length || 1)} adult(s)` + (Number(group.child_count) > 0 ? `, ${Number(group.child_count)} child(ren)` : '') + ` · ${rooms.length} room(s)`,
    payment_method: payments.length ? payments[0].payment_method : null,
    items,
    subtotal,
    taxable_value: subtotal,
    total_tax: totalTax,
    cgst: round2(totalTax / 2),
    sgst: round2(totalTax - round2(totalTax / 2)),
    grand_total: grandTotal,
    paid_amount: paidAmount,
    balance_due: balanceDue,
    currency_symbol: '₹',
    payments: payments.map((row) => ({
      receipt_number: row.receipt_number,
      payment_method: row.payment_method,
      amount: Number(row.amount) || 0
    }))
  };
}

// Helper to re-evaluate and update group master status
async function refreshGroupStatus(groupId, propertyId) {
  const rooms = await db.all('SELECT status FROM group_room_reservations WHERE group_id = ?', [groupId]);
  if (!rooms.length) return 'confirmed';

  const statuses = rooms.map(r => r.status);
  const total = statuses.length;
  const checkedInCount = statuses.filter(s => s === 'checked_in').length;
  const checkedOutCount = statuses.filter(s => s === 'checked_out').length;
  const cancelledCount = statuses.filter(s => s === 'cancelled' || s === 'no_show').length;

  let newStatus = 'confirmed';

  if (checkedInCount > 0 && (checkedInCount + checkedOutCount + cancelledCount < total)) {
    newStatus = 'partially_checked_in';
  } else if (checkedInCount > 0 && checkedOutCount > 0) {
    newStatus = 'partially_checked_out';
  } else if (checkedInCount + cancelledCount === total && checkedInCount > 0) {
    newStatus = 'fully_checked_in';
  } else if (checkedOutCount + cancelledCount === total && checkedOutCount > 0) {
    newStatus = 'completed';
  } else if (checkedOutCount > 0 && (checkedInCount > 0 || statuses.includes('reserved'))) {
    newStatus = 'partially_checked_out';
  } else if (cancelledCount === total) {
    newStatus = 'cancelled';
  }

  await db.run('UPDATE group_reservations SET status = ? WHERE id = ? AND property_id = ?', [newStatus, groupId, propertyId]);
  return newStatus;
}

// GET /api/v1/groups
router.get('/', authenticateToken, requireRoles(...GROUP_ROLES), async (req, res) => {
  try {
    const today = new Date().toISOString().slice(0, 10);
    const groups = await db.all(
      `SELECT g.*, 
              COUNT(gr.id) as room_count,
              SUM(CASE WHEN gr.status = 'checked_in' THEN 1 ELSE 0 END) as checked_in_count,
              SUM(CASE WHEN gr.status = 'checked_out' THEN 1 ELSE 0 END) as checked_out_count,
              SUM(CASE WHEN gr.status = 'reserved' THEN 1 ELSE 0 END) as reserved_count,
              SUM(CASE WHEN gr.status = 'reserved' AND date(gr.planned_check_in) = date(?) THEN 1 ELSE 0 END) as arriving_today_count,
              f.balance as master_folio_balance
       FROM group_reservations g
       LEFT JOIN group_room_reservations gr ON gr.group_id = g.id
       LEFT JOIN folios f ON f.id = g.master_folio_id
       WHERE g.property_id = ?
       GROUP BY g.id
       ORDER BY
         CASE WHEN g.status = 'cancelled' THEN 2 WHEN g.status = 'completed' THEN 1 ELSE 0 END,
         CASE WHEN (g.status NOT IN ('cancelled','completed')) AND (date(g.planned_start_date) = date(?) OR SUM(CASE WHEN gr.status = 'reserved' AND date(gr.planned_check_in) = date(?) THEN 1 ELSE 0 END) > 0) THEN 0 ELSE 1 END,
         date(g.planned_start_date) ASC`,
      [today, req.user.property_id, today, today]
    );
    res.json({ success: true, groups });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// GET /api/v1/groups/:id
router.get('/:id', authenticateToken, requireRoles(...GROUP_ROLES), async (req, res) => {
  try {
    const { id } = req.params;
    const group = await db.get(
      'SELECT * FROM group_reservations WHERE id = ? AND property_id = ?',
      [id, req.user.property_id]
    );
    if (!group) {
      return res.status(404).json({ success: false, error: 'Group reservation not found' });
    }

    const rooms = await db.all(
      `SELECT gr.*, 
              rt.name as room_type_name, rt.base_rate,
              r.room_number,
              s.id as stay_id, s.stay_number,
              f.id as folio_id, f.folio_number, f.total_charges, f.total_payments, f.balance
       FROM group_room_reservations gr
       JOIN room_types rt ON gr.room_type_id = rt.id
       LEFT JOIN rooms r ON gr.assigned_room_id = r.id
       LEFT JOIN stays s ON gr.stay_id = s.id
       LEFT JOIN folios f ON f.stay_id = s.id
       WHERE gr.group_id = ?
       ORDER BY r.room_number ASC, gr.planned_check_in ASC`,
      [id]
    );

    const masterFolio = group.master_folio_id
      ? await db.get('SELECT * FROM folios WHERE id = ? AND property_id = ?', [group.master_folio_id, req.user.property_id])
      : null;

    const folioScope = `SELECT f.id FROM folios f
      WHERE f.property_id = ? AND (
        f.id = ? OR f.group_reservation_id = ?
        OR f.stay_id IN (SELECT s.id FROM stays s JOIN group_room_reservations gr2 ON gr2.stay_id = s.id WHERE gr2.group_id = ?)
      )`;
    const scopeParams = [req.user.property_id, group.master_folio_id || '', id, id];
    const payments = await db.all(
      `SELECT p.*, u.full_name AS cashier_name FROM payments p
       LEFT JOIN users u ON p.cashier_id = u.id
       WHERE p.property_id = ? AND (p.group_id = ? OR p.folio_id IN (${folioScope}))
       ORDER BY p.created_at ASC`,
      [req.user.property_id, id, ...scopeParams]
    );
    const refunds = await db.all(
      `SELECT r.* FROM payment_refunds r
       WHERE r.property_id = ? AND (r.group_id = ? OR r.folio_id IN (${folioScope}))
       ORDER BY r.created_at ASC`,
      [req.user.property_id, id, ...scopeParams]
    ).catch(() => []);

    res.json({ success: true, group, rooms, masterFolio, payments, refunds });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// PATCH /api/v1/groups/:id — edit group details and reserved room slots.
// Only admin and general manager can edit an existing group booking.
router.patch('/:id', authenticateToken, requireRoles(...GROUP_EDIT_ROLES), async (req, res) => {
  try {
    const id = req.params.id;
    const body = req.body || {};
    const group = await db.get('SELECT * FROM group_reservations WHERE id = ? AND property_id = ?', [id, req.user.property_id]);
    if (!group) return res.status(404).json({ success: false, error: 'Group reservation not found' });
    if (group.status === 'cancelled') {
      return res.status(400).json({ success: false, error: 'A cancelled group booking cannot be edited' });
    }
    const editProperty = await db.get('SELECT booking_edit_enabled FROM properties WHERE id = ?', [req.user.property_id]);
    if (!Number(editProperty && editProperty.booking_edit_enabled)) {
      return res.status(400).json({ success: false, error: 'Booking edit option is disabled in Settings.' });
    }

    const source = body.booking_source !== undefined
      ? (String(body.booking_source || 'direct').trim() || 'direct')
      : (group.booking_source || 'direct');
    const requestedName = body.group_name !== undefined ? String(body.group_name || '').trim() : String(group.group_name || '');
    const namedContact = body.contact_name !== undefined ? String(body.contact_name || '').trim() : String(group.contact_name || '');
    if (source !== 'direct' && !requestedName && !namedContact) {
      return res.status(400).json({ success: false, error: 'Group or event name is required for this booking source' });
    }
    const startDate = body.planned_start_date || group.planned_start_date;
    const endDate = body.planned_end_date || group.planned_end_date;
    if (!startDate || !endDate || endDate <= startDate) {
      return res.status(400).json({ success: false, error: 'Planning end date must be after the start date' });
    }
    const groupLabel = requestedName || namedContact || group.group_name || `Direct group ${group.group_booking_number}`;
    const primaryContact = namedContact || groupLabel;
    const adults = body.adult_count !== undefined
      ? Math.max(1, Math.min(5000, Math.round(Number(body.adult_count) || 1)))
      : Number(group.adult_count) || 1;
    const children = body.child_count !== undefined
      ? Math.max(0, Math.min(5000, Math.round(Number(body.child_count) || 0)))
      : Number(group.child_count) || 0;

    await db.transaction(async (conn) => {
      await conn.run(
        `UPDATE group_reservations SET
           group_name = ?, contact_name = ?, contact_phone = ?, contact_email = ?,
           booking_source = ?, planned_start_date = ?, planned_end_date = ?,
           adult_count = ?, child_count = ?, address = ?, city = ?, state = ?, country = ?, notes = ?
         WHERE id = ? AND property_id = ?`,
        [
          groupLabel, primaryContact,
          body.contact_phone !== undefined ? String(body.contact_phone || '').trim() : (group.contact_phone || ''),
          body.contact_email !== undefined ? (String(body.contact_email || '').trim() || null) : (group.contact_email || null),
          source, startDate, endDate, adults, children,
          body.address !== undefined ? (String(body.address || '').trim() || null) : (group.address || null),
          body.city !== undefined ? (String(body.city || '').trim() || null) : (group.city || null),
          body.state !== undefined ? (String(body.state || '').trim() || null) : (group.state || null),
          body.country !== undefined ? (String(body.country || '').trim() || 'India') : (group.country || 'India'),
          body.notes !== undefined ? body.notes : group.notes,
          id, req.user.property_id
        ]
      );

      if (Array.isArray(body.rooms)) {
        for (const item of body.rooms) {
          if (!item) continue;
          if (!item.id) {
            // A new room slot added while editing the group. It is inserted
            // like a slot on group creation, so it shows in the group details.
            const roomTypeId = item.room_type_id;
            const slotType = await conn.get('SELECT * FROM room_types WHERE id = ? AND property_id = ?', [roomTypeId, req.user.property_id]);
            if (!slotType) throw new Error('A chosen room category does not belong to this hotel.');
            const options = pricing.categoryAcOptions(slotType);
            let acType = pricing.normalizeAcType(item.ac_type) || 'ac';
            if (options.length && !options.includes(acType)) acType = options[0];
            const checkInSlot = item.planned_check_in || startDate;
            const checkOutSlot = item.planned_check_out || endDate;
            if (!checkInSlot || !checkOutSlot || checkOutSlot <= checkInSlot) {
              throw new Error('Every room slot needs a valid check-in and check-out date.');
            }
            const assignedRoomId = item.assigned_room_id || null;
            if (assignedRoomId) {
              const room = await conn.get('SELECT * FROM rooms WHERE id = ? AND property_id = ?', [assignedRoomId, req.user.property_id]);
              if (!room) throw new Error('A chosen room does not belong to this hotel.');
              if (!pricing.capabilitySupports(pricing.roomCapability(room), acType)) {
                throw new Error(`Room ${room.room_number} is ${pricing.acLabel(room.ac_type)}, but this slot is priced for ${pricing.acLabel(acType)}.`);
              }
              const duplicate = await conn.get(
                `SELECT gr2.id, r.room_number FROM group_room_reservations gr2
                 LEFT JOIN rooms r ON r.id = gr2.assigned_room_id
                 WHERE gr2.group_id = ? AND gr2.assigned_room_id = ?
                   AND gr2.status IN ('reserved', 'checked_in') LIMIT 1`,
                [id, assignedRoomId]
              );
              if (duplicate) throw new Error(`Room ${duplicate.room_number || ''} is already used by another room in this group.`);
              const conflicts = await findConflicts(conn, {
                propertyId: req.user.property_id,
                roomId: assignedRoomId,
                checkIn: checkInSlot,
                checkOut: checkOutSlot
              });
              if (conflicts.length) {
                throw new Error(`Room ${room.room_number} is ${conflicts[0]} for these dates. Choose a free room.`);
              }
            }
            const newRate = item.nightly_rate !== undefined ? Number(item.nightly_rate) : Number(slotType.base_rate);
            if (!(newRate > 0)) throw new Error('Nightly rate must be greater than zero.');
            const slotGuestName = String(item.guest_name || '').trim();
            let slotGuestId = null;
            if (item.guest_id) {
              const owned = await conn.get('SELECT id FROM guests WHERE id = ? AND property_id = ?', [item.guest_id, req.user.property_id]);
              if (!owned) throw new Error('A room guest does not belong to this hotel.');
              slotGuestId = owned.id;
            } else if (slotGuestName || item.guest_phone || item.guest_email) {
              const identity = await loyalty.searchGuestIdentity(req.user.property_id, {
                name: slotGuestName, phone: item.guest_phone, email: item.guest_email
              }, conn);
              if (identity.auto_link) {
                slotGuestId = identity.candidates[0].guest_id;
              } else if (slotGuestName) {
                slotGuestId = uuidv4();
                const nameParts = slotGuestName.split(/\s+/);
                await conn.run(
                  `INSERT INTO guests (id, property_id, first_name, last_name, phone, email)
                   VALUES (?, ?, ?, ?, ?, ?)`,
                  [slotGuestId, req.user.property_id, nameParts[0] || 'Group', nameParts.slice(1).join(' ') || null,
                    String(item.guest_phone || (body.contact_phone !== undefined ? body.contact_phone : group.contact_phone) || 'Not provided').trim(),
                    String(item.guest_email || '').trim() || null]
                );
              }
            }
            const slotNights = Math.max(1, nightsBetween(checkInSlot, checkOutSlot));
            const slotBreakdown = {
              ac_type: acType, nights: slotNights,
              negotiated_rate: newRate, final_nightly_rate: newRate,
              final_room_amount: round2(newRate * slotNights), source: 'group_edit_add'
            };
            await conn.run(
              `INSERT INTO group_room_reservations
               (id, group_id, room_type_id, assigned_room_id, guest_id, guest_name, planned_check_in, planned_check_out, nightly_rate, ac_type, rate_breakdown, status, notes)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'reserved', ?)`,
              [
                uuidv4(), id, roomTypeId, assignedRoomId, slotGuestId,
                slotGuestName || primaryContact, checkInSlot, checkOutSlot, newRate, acType,
                JSON.stringify(slotBreakdown), item.notes || null
              ]
            );
            continue;
          }
          const gr = await conn.get('SELECT * FROM group_room_reservations WHERE id = ? AND group_id = ?', [item.id, id]);
          if (!gr) throw new Error('A room slot does not belong to this group.');
          if (['cancelled', 'checked_out'].includes(gr.status)) continue;

          if (gr.status === 'checked_in') {
            if (item.assigned_room_id && item.assigned_room_id !== gr.assigned_room_id) {
              throw new Error('Use room change to move a checked-in guest to another room.');
            }
            if (item.planned_check_in && item.planned_check_in !== gr.planned_check_in) {
              throw new Error('Use the stay edit or extend option to change dates for a checked-in guest.');
            }
            const newGuest = item.guest_name !== undefined ? (String(item.guest_name || '').trim() || gr.guest_name) : gr.guest_name;
            const newRate = item.nightly_rate !== undefined ? Number(item.nightly_rate) : Number(gr.nightly_rate);
            if (!(newRate > 0)) throw new Error('Nightly rate must be greater than zero.');
            await conn.run(
              'UPDATE group_room_reservations SET guest_name = ?, nightly_rate = ?, notes = ? WHERE id = ?',
              [newGuest, newRate, item.notes !== undefined ? item.notes : gr.notes, gr.id]
            );
            continue;
          }

          const roomTypeId = item.room_type_id || gr.room_type_id;
          const slotType = await conn.get('SELECT * FROM room_types WHERE id = ? AND property_id = ?', [roomTypeId, req.user.property_id]);
          if (!slotType) throw new Error('A chosen room category does not belong to this hotel.');
          const options = pricing.categoryAcOptions(slotType);
          let acType = pricing.normalizeAcType(item.ac_type !== undefined ? item.ac_type : gr.ac_type) || 'ac';
          if (options.length && !options.includes(acType)) acType = options[0];
          // Editing the group dates moves every reserved room slot to the new
          // dates too, so the rooms do not stay held on the wrong days.
          const groupDatesChanged = startDate !== group.planned_start_date || endDate !== group.planned_end_date;
          const checkInSlot = item.planned_check_in || (groupDatesChanged ? startDate : gr.planned_check_in);
          const checkOutSlot = item.planned_check_out || (groupDatesChanged ? endDate : gr.planned_check_out);
          if (!checkInSlot || !checkOutSlot || checkOutSlot <= checkInSlot) {
            throw new Error('Every room slot needs a valid check-in and check-out date.');
          }
          const assignedRoomId = item.assigned_room_id !== undefined ? (item.assigned_room_id || null) : gr.assigned_room_id;
          if (assignedRoomId) {
            const room = await conn.get('SELECT * FROM rooms WHERE id = ? AND property_id = ?', [assignedRoomId, req.user.property_id]);
            if (!room) throw new Error('A chosen room does not belong to this hotel.');
            if (!pricing.capabilitySupports(pricing.roomCapability(room), acType)) {
              throw new Error(`Room ${room.room_number} is ${pricing.acLabel(room.ac_type)}, but this slot is priced for ${pricing.acLabel(acType)}.`);
            }
            const duplicate = await conn.get(
              `SELECT gr2.id, r.room_number FROM group_room_reservations gr2
               LEFT JOIN rooms r ON r.id = gr2.assigned_room_id
               WHERE gr2.group_id = ? AND gr2.id != ? AND gr2.assigned_room_id = ?
                 AND gr2.status IN ('reserved', 'checked_in') LIMIT 1`,
              [id, gr.id, assignedRoomId]
            );
            if (duplicate) throw new Error(`Room ${duplicate.room_number || ''} is already used by another room in this group.`);
            const conflicts = await findConflicts(conn, {
              propertyId: req.user.property_id,
              roomId: assignedRoomId,
              checkIn: checkInSlot,
              checkOut: checkOutSlot,
              excludeGroupRoomId: gr.id
            });
            if (conflicts.length) {
              throw new Error(`Room ${room.room_number} is ${conflicts[0]} for these dates. Choose a free room.`);
            }
          }
          const newRate = item.nightly_rate !== undefined ? Number(item.nightly_rate) : Number(gr.nightly_rate);
          if (!(newRate > 0)) throw new Error('Nightly rate must be greater than zero.');
          const newGuest = item.guest_name !== undefined ? String(item.guest_name || '').trim() : (gr.guest_name || '');
          await conn.run(
            `UPDATE group_room_reservations SET
               room_type_id = ?, assigned_room_id = ?, guest_name = ?, planned_check_in = ?,
               planned_check_out = ?, nightly_rate = ?, ac_type = ?, notes = ?
             WHERE id = ?`,
            [roomTypeId, assignedRoomId, newGuest, checkInSlot, checkOutSlot, newRate, acType,
              item.notes !== undefined ? item.notes : gr.notes, gr.id]
          );
        }
        await conn.run('UPDATE group_reservations SET total_rooms = (SELECT COUNT(*) FROM group_room_reservations WHERE group_id = ? AND status != \'cancelled\') WHERE id = ?', [id, id]);
      }
    });

    // A newly added room changes the master status (for example a group with
    // one checked-in room and one new reserved room becomes partially checked in).
    await refreshGroupStatus(id, req.user.property_id);
    const updated = await db.get('SELECT * FROM group_reservations WHERE id = ? AND property_id = ?', [id, req.user.property_id]);
    await logAudit({
      propertyId: req.user.property_id,
      userId: req.user.id,
      action: 'UPDATE_GROUP_RESERVATION',
      entityType: 'group_reservation',
      entityId: id,
      details: {
        groupNo: group.group_booking_number,
        roomsUpdated: Array.isArray(body.rooms) ? body.rooms.filter(item => item && item.id).length : 0,
        roomsAdded: Array.isArray(body.rooms) ? body.rooms.filter(item => item && !item.id).length : 0
      },
      req
    });
    res.json({ success: true, message: 'Group booking updated', group: updated });
  } catch (err) {
    res.status(err.statusCode || 400).json({ success: false, error: err.message });
  }
});

// POST /api/v1/groups (Create Master Group + Room Slots)
router.post('/', authenticateToken, requireRoles(...GROUP_ROLES), async (req, res) => {
  try {
    const {
      group_name, contact_name, contact_phone, contact_email,
      booking_source, planned_start_date, planned_end_date,
      address, city, state, country, adult_count, child_count,
      rooms, deposit_amount, deposit_method, notes
    } = req.body;
    const groupAdults = Math.max(1, Math.min(5000, Math.round(Number(adult_count) || rooms && rooms.length || 1)));
    const groupChildren = Math.max(0, Math.min(5000, Math.round(Number(child_count) || 0)));

    const source = String(booking_source || 'direct').trim() || 'direct';
    let groupBookingType;
    try {
      groupBookingType = bookingTypes.normalizeType(req.body.booking_type || req.body.bookingType, 'overnight');
    } catch (typeErr) {
      return res.status(400).json({ success: false, error: typeErr.message });
    }
    const groupNo = `GRP-${Date.now().toString().slice(-6)}`;
    const requestedName = String(group_name || '').trim();
    const namedContact = String(contact_name || '').trim();

    // A direct group has no event or group name. The desk fills only the dates
    // and the rooms, and the bill prints a plain name. Corporate, wedding and
    // agent groups still need a name, because the name is the booking label.
    if (source !== 'direct' && !requestedName && !namedContact) {
      return res.status(400).json({ success: false, error: 'Group or event name is required for this booking source' });
    }
    if (!planned_start_date || !planned_end_date || !rooms || !rooms.length) {
      return res.status(400).json({ success: false, error: 'Dates and at least one room are required' });
    }

    // The organizer name, the phone and every guest name are optional. The desk
    // can create the block first and fill the rooming list when the names come.
    const groupLabel = requestedName || namedContact || `Direct group ${groupNo}`;
    const primaryContact = namedContact || groupLabel;
    const contactNumber = String(contact_phone || '').trim();
    const groupId = uuidv4();
    const masterFolioId = uuidv4();
    const masterFolioNo = `FOL-GRP-${Date.now().toString().slice(-4)}`;
    const deposit = Number(deposit_amount) || 0;
    const depositMethod = cleanAdvanceMethod(deposit_method, 'cash');

    // The group row must exist before the master folio is inserted, because the
    // folio carries group_reservation_id and SQLite enforces that foreign key.
    // Every write uses the transaction connection, so a failure writes nothing.
    await db.transaction(async (conn) => {
      // 1. Create the master group record first, without a folio link.
      await conn.run(
        `INSERT INTO group_reservations 
         (id, group_booking_number, property_id, group_name, contact_name, contact_phone, contact_email, booking_source, planned_start_date, planned_end_date, total_rooms, adult_count, child_count, status, notes, master_folio_id, deposit_amount, deposit_allocated, address, city, state, country)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'confirmed', ?, NULL, ?, 0, ?, ?, ?, ?)`,
        [
          groupId, groupNo, req.user.property_id, groupLabel, primaryContact, contactNumber,
          contact_email || null, source, planned_start_date, planned_end_date, rooms.length,
          groupAdults, groupChildren,
          notes || null, deposit,
          String(address || '').trim() || null,
          String(city || '').trim() || null,
          String(state || '').trim() || null,
          String(country || '').trim() || 'India'
        ]
      );

      // 2. Create the master folio and link it back to the group.
      await conn.run(
        `INSERT INTO folios (id, folio_number, property_id, group_reservation_id, folio_type, status, total_charges, total_payments, balance)
         VALUES (?, ?, ?, ?, 'group_master', 'open', 0, ?, ?)`,
        [masterFolioId, masterFolioNo, req.user.property_id, groupId, deposit, -deposit]
      );
      await conn.run('UPDATE group_reservations SET master_folio_id = ? WHERE id = ?', [masterFolioId, groupId]);

      // Record deposit payment if provided
      if (deposit > 0) {
        const payId = uuidv4();
        // Same receipt series as every other money entry, so a group advance
        // cannot repeat a receipt number that is already in use.
        const recNo = await nextDocumentNumber(conn, req.user.property_id, 'advance_receipt');
        await conn.run(
          `INSERT INTO payments (id, receipt_number, property_id, folio_id, group_id, amount, payment_method, payment_type, cashier_id, notes)
           VALUES (?, ?, ?, ?, ?, ?, ?, 'advance_deposit', ?, 'Group advance deposit')`,
          [payId, recNo, req.user.property_id, masterFolioId, groupId, deposit, depositMethod, req.user.id]
        );
      }

      // 3. Create individual Room Reservation records under the master.
      // Every chosen room is checked first: no duplicate slot and no room that
      // another stay, booking or group already holds for these dates.
      const property = await conn.get('SELECT * FROM properties WHERE id = ?', [req.user.property_id]);
      const usedRoomIds = new Set();
      for (const r of rooms) {
        const roomId = r.assigned_room_id || null;
        if (!roomId) continue;
        const room = await conn.get('SELECT * FROM rooms WHERE id = ? AND property_id = ?', [roomId, req.user.property_id]);
        if (!room) throw new Error('A chosen room does not belong to this hotel.');
        if (usedRoomIds.has(roomId)) {
          throw new Error(`Room ${room.room_number} is picked twice in this group. Choose a different room for one slot.`);
        }
        usedRoomIds.add(roomId);
        const slotType = await conn.get('SELECT * FROM room_types WHERE id = ? AND property_id = ?', [r.room_type_id, req.user.property_id]);
        if (slotType) {
          const wanted = pricing.resolveAcType(slotType, r.ac_type, property && property.default_ac_preference);
          // A 'both' room can serve either slot; a fixed room cannot.
          if (!pricing.capabilitySupports(pricing.roomCapability(room), wanted)) {
            throw new Error(`Room ${room.room_number} is ${pricing.acLabel(room.ac_type)}, but this slot is priced for ${pricing.acLabel(wanted)}.`);
          }
        }
        const roomCheckIn = r.planned_check_in || planned_start_date;
        const roomCheckOut = r.planned_check_out || planned_end_date;
        const conflicts = await findConflicts(conn, {
          propertyId: req.user.property_id,
          roomId,
          checkIn: roomCheckIn,
          checkOut: roomCheckOut
        });
        if (conflicts.length) {
          throw new Error(`Room ${room.room_number} is ${conflicts[0]} for these dates. Choose a free room.`);
        }
      }

      const groupSettings = await loyalty.getSettings(req.user.property_id, conn);
      for (const r of rooms) {
        const grId = uuidv4();
        const slotType = await conn.get('SELECT * FROM room_types WHERE id = ? AND property_id = ?', [r.room_type_id, req.user.property_id]);
        if (!slotType) throw new Error('A chosen room category does not belong to this hotel.');
        const slotAc = pricing.resolveAcType(slotType, r.ac_type, property && property.default_ac_preference);
        const slotBookingType = bookingTypes.normalizeType(r.booking_type || groupBookingType, 'overnight');
        let checkInSlot = r.planned_check_in || planned_start_date;
        let checkOutSlot = r.planned_check_out || planned_end_date;
        let slotNonOvernight = null;
        let slotHours = null;
        if (slotBookingType !== 'overnight') {
          if (!bookingTypes.isFeatureEnabled(property, slotBookingType)) {
            throw Object.assign(new Error(bookingTypes.assertEnabled(property, slotBookingType).message), { statusCode: 403 });
          }
          try {
            slotNonOvernight = bookingTypes.normalizeNonOvernightRequest(property, slotType, {
              ...r,
              booking_type: slotBookingType,
              check_in_at: r.check_in_at || undefined,
              check_in_date: r.check_in_date || r.planned_check_in || planned_start_date,
              check_in_time: r.check_in_time || undefined,
              check_out_time: r.check_out_time || undefined,
              hours: r.hourly_hours !== undefined ? r.hourly_hours : (r.hours !== undefined ? r.hours : undefined)
            });
          } catch (e) {
            throw Object.assign(new Error(e.message), { statusCode: e.statusCode || 400 });
          }
          const slotManualRate = r.rate_per_night !== undefined ? r.rate_per_night : r.nightly_rate;
          slotNonOvernight = bookingTypes.applyManualRoomRate(property, slotType, slotNonOvernight, slotManualRate);
          checkInSlot = slotNonOvernight.start_at;
          checkOutSlot = slotNonOvernight.end_at;
          slotHours = slotBookingType === 'hourly' ? slotNonOvernight.hours : null;
          if (r.assigned_room_id) {
            const slotConflicts = await findConflicts(conn, {
              propertyId: req.user.property_id, roomId: r.assigned_room_id,
              checkIn: checkInSlot, checkOut: checkOutSlot
            });
            if (slotConflicts.length) {
              throw Object.assign(new Error(`Room ${r.assigned_room_id} is ${slotConflicts[0]} for these times. Choose a free room.`), { statusCode: 409 });
            }
          }
        }
        const slotNights = slotBookingType !== 'overnight' ? 1 : Math.max(1, nightsBetween(checkInSlot, checkOutSlot));
        let slotQuote = {
          nightly_rates: [{ date: checkInSlot.slice(0, 10), rate: slotNonOvernight ? slotNonOvernight.charge.room_amount : 0 }],
          rate_per_night: slotNonOvernight ? slotNonOvernight.charge.room_amount : 0,
          demand_adjustment: 0
        };
        if (!slotNonOvernight) {
          const rateRules = await pricing.loadRateRules(conn, req.user.property_id, slotType.id);
          const slotDemand = await demandPricing.quoteContext(
            req.user.property_id, slotType, slotAc, checkInSlot, checkOutSlot, conn
          );
          slotQuote = pricing.quote(slotType, {
            acType: slotAc, checkIn: checkInSlot, checkOut: checkOutSlot, rooms: 1, adults: 1, rules: rateRules, demand: slotDemand
          });
        }

        // Each room slot has its own guest and its own loyalty result. The
        // group contact person's history is never used for every room.
        const slotGuestName = String(r.guest_name || '').trim();
        let slotGuestId = null;
        if (r.guest_id) {
          const owned = await conn.get('SELECT id FROM guests WHERE id = ? AND property_id = ?', [r.guest_id, req.user.property_id]);
          if (!owned) throw new Error('A room guest does not belong to this hotel.');
          slotGuestId = owned.id;
        } else if (slotGuestName || r.guest_phone || r.guest_email) {
          const identity = await loyalty.searchGuestIdentity(req.user.property_id, {
            name: slotGuestName, phone: r.guest_phone, email: r.guest_email
          }, conn);
          if (identity.auto_link) {
            slotGuestId = identity.candidates[0].guest_id;
          } else if (slotGuestName) {
            slotGuestId = uuidv4();
            const nameParts = slotGuestName.split(/\s+/);
            await conn.run(
              `INSERT INTO guests (id, property_id, first_name, last_name, phone, email)
               VALUES (?, ?, ?, ?, ?, ?)`,
              [slotGuestId, req.user.property_id, nameParts[0] || 'Group', nameParts.slice(1).join(' ') || null,
                String(r.guest_phone || contactNumber || 'Not provided').trim(), String(r.guest_email || '').trim() || null]
            );
          }
        }

        // A typed/negotiated slot rate is preserved and does not stack with a
        // loyalty discount. An empty rate gets the server quote and, when the
        // guest is a repeat guest and loyalty is on, the individual discount.
        // Hourly and same-day group slots use the server tariff and never
        // receive an overnight loyalty discount.
        const typedSlotRate = Number(r.nightly_rate);
        const negotiated = slotNonOvernight ? true : typedSlotRate > 0;
        let nightlyRate = slotNonOvernight ? slotNonOvernight.charge.room_amount : (negotiated ? typedSlotRate : slotQuote.rate_per_night);
        const baseAmount = round2(nightlyRate * slotNights);
        let loyaltyResult = { eligible: false, discount_amount: 0, loyalty_tier: null, reason: slotNonOvernight ? 'fixed_tariff' : (slotGuestId ? (negotiated ? 'negotiated_rate' : 'loyalty_off') : 'new_guest') };
        let loyaltyDiscount = 0;
        let slotProfile = null;
        if (slotGuestId && !slotNonOvernight) {
          slotProfile = await loyalty.getGuestLoyaltyProfile(req.user.property_id, slotGuestId, conn);
          if (!negotiated && groupSettings.enabled && slotProfile) {
            loyaltyResult = loyalty.calculateDiscount(slotProfile, groupSettings, {
              roomTotal: baseAmount, nights: slotNights, rooms: 1, roomTypeId: slotType.id, channel: 'group', checkIn: checkInSlot
            });
            const combined = loyalty.combineDiscounts({
              roomTotal: baseAmount, nights: slotNights, rooms: 1,
              loyaltyAmount: loyaltyResult.discount_amount || 0, otherAmount: 0, settings: groupSettings
            });
            loyaltyDiscount = combined.loyalty_discount;
            if (loyaltyDiscount > 0) {
              nightlyRate = round2(Math.max(0, baseAmount - loyaltyDiscount) / slotNights);
            }
          }
        }
        const slotBreakdown = {
          nightly_rates: slotQuote.nightly_rates, ac_type: slotAc, nights: slotNights,
          base_nightly_rate: slotQuote.rate_per_night, base_room_amount: baseAmount,
          negotiated_rate: negotiated ? typedSlotRate : null,
          final_nightly_rate: nightlyRate, final_room_amount: round2(nightlyRate * slotNights),
          loyalty: loyaltyResult, loyalty_discount: loyaltyDiscount,
          guest_status: slotProfile ? slotProfile.status : (slotGuestId ? 'NEW_GUEST' : null),
          loyalty_tier: loyaltyResult.loyalty_tier || null
        };
        await conn.run(
          `INSERT INTO group_room_reservations 
           (id, group_id, room_type_id, assigned_room_id, guest_id, guest_name, planned_check_in, planned_check_out, nightly_rate, ac_type, rate_breakdown, status, notes,
            booking_type, check_in_at, check_out_at, hourly_hours)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'reserved', ?, ?, ?, ?, ?)`,
          [
            grId, groupId, r.room_type_id, r.assigned_room_id || null, slotGuestId,
            slotGuestName || primaryContact, checkInSlot, checkOutSlot, nightlyRate, slotAc,
            JSON.stringify(slotBreakdown), r.notes || null,
            slotBookingType, slotNonOvernight ? checkInSlot : null, slotNonOvernight ? checkOutSlot : null, slotHours
          ]
        );
        if (slotGuestId) {
          try {
            await loyalty.recordQuote(req.user.property_id, {
              guest_id: slotGuestId, room_type_id: slotType.id, check_in: checkInSlot, check_out: checkOutSlot,
              nights: slotNights, rooms: 1, channel: 'group', base_room_amount: baseAmount,
              demand_adjustment: pricing.round2((slotQuote.demand_adjustment || 0) * slotNights),
              loyalty: loyaltyResult, loyalty_discount: loyaltyDiscount,
              final_room_amount: round2(nightlyRate * slotNights), total_amount: round2(nightlyRate * slotNights * (1 + Number(slotType.tax_rate || 0) / 100))
            }, req.user.id, conn);
            await loyalty.recordAudit(req.user.property_id, {
              guest_id: slotGuestId, booking_id: groupId, booking_channel: 'group',
              loyalty_tier: loyaltyResult.loyalty_tier || null,
              completed_stays_at_quote: slotProfile ? slotProfile.completed_stays : 0,
              completed_nights_at_quote: slotProfile ? slotProfile.completed_nights : 0,
              lifetime_revenue_at_quote: slotProfile ? slotProfile.lifetime_revenue : 0,
              base_room_amount: baseAmount, extra_guest_charges: 0, loyalty_discount: loyaltyDiscount,
              final_room_amount: round2(nightlyRate * slotNights),
              taxable_amount: round2(nightlyRate * slotNights),
              gst_amount: round2(nightlyRate * slotNights * (Number(slotType.tax_rate || 0) / 100)),
              staff_id: req.user.id, breakdown: slotBreakdown
            }, conn);
          } catch (auditErr) {
            console.warn('Group loyalty audit could not be saved:', auditErr.message);
          }
        }
      }
    });

    await logAudit({
      propertyId: req.user.property_id,
      userId: req.user.id,
      action: 'CREATE_GROUP_RESERVATION',
      entityType: 'group_reservation',
      entityId: groupId,
      details: { groupNo, group_name, roomCount: rooms.length },
      req
    });

    res.json({
      success: true,
      message: 'Group reservation created successfully',
      groupId,
      groupBookingNumber: groupNo
    });
  } catch (err) {
    const message = String(err.message || '');
    const conflict = /is picked twice|does not belong|for these dates|is occupied by|is reserved by|is held by/i.test(message);
    res.status(conflict ? 409 : 500).json({ success: false, error: message });
  }
});

// POST /api/v1/groups/:id/check-in-selected (Section 7.2 Staggered Check-In)
router.post('/:id/check-in-selected', authenticateToken, requireRoles(...GROUP_ROLES), async (req, res) => {
  try {
    const { id: groupId } = req.params;
    const { room_reservation_ids } = req.body; // Array of group_room_reservations IDs

    if (!room_reservation_ids || !Array.isArray(room_reservation_ids) || !room_reservation_ids.length) {
      return res.status(400).json({ success: false, error: 'Array of room_reservation_ids is required' });
    }

    const group = await db.get(
      'SELECT * FROM group_reservations WHERE id = ? AND property_id = ?',
      [groupId, req.user.property_id]
    );
    if (!group) return res.status(404).json({ success: false, error: 'Group reservation not found' });

    // The group advance is shared equally by every booked room. Each room bill
    // shows its own share as soon as that room checks in, even when the group
    // arrives one room at a time.
    const groupRooms = Math.max(1, Number(group.total_rooms) || 1);
    const depositTotal = round2(Number(group.deposit_amount) || 0);
    const depositShare = round2(depositTotal / groupRooms);
    let depositAllocated = round2(Number(group.deposit_allocated) || 0);

    const checkInTime = new Date().toISOString().replace('T', ' ').substring(0, 19);

    const checkedInRooms = await db.transaction(async () => {
      const results = [];

      for (const grId of room_reservation_ids) {
        const gr = await db.get(
          `SELECT gr.*, r.room_number, rt.tax_rate 
           FROM group_room_reservations gr
           JOIN room_types rt ON gr.room_type_id = rt.id
           LEFT JOIN rooms r ON gr.assigned_room_id = r.id
           WHERE gr.id = ? AND gr.group_id = ?`,
          [grId, groupId]
        );

        if (!gr) {
          throw new Error(`Group room record ${grId} not found`);
        }
        if (gr.status !== 'reserved') {
          throw new Error(`Room ${gr.room_number || gr.id} is already in status: ${gr.status}`);
        }
        if (!gr.assigned_room_id) {
          throw new Error(`Room not assigned for guest ${gr.guest_name}. Please assign a physical room before check-in.`);
        }

        // Verify room is available / not occupied
        const currentRoom = await db.get('SELECT * FROM rooms WHERE id = ?', [gr.assigned_room_id]);
        if (currentRoom.operational_status === 'occupied') {
          throw new Error(`Room ${currentRoom.room_number} is currently occupied.`);
        }
        if (currentRoom.operational_status === 'out_of_order') {
          throw new Error(`Room ${currentRoom.room_number} is Out of Order.`);
        }

        // Create or find guest
        let guestId = gr.guest_id;
        if (!guestId) {
          guestId = uuidv4();
          await db.run(
            `INSERT INTO guests (id, property_id, first_name, phone)
             VALUES (?, ?, ?, '0000000000')`,
            [guestId, req.user.property_id, gr.guest_name || 'Group Guest']
          );
        }

        // 1. Create Stay record
        const stayId = uuidv4();
        const stayNo = `STY-${Date.now().toString().slice(-6)}-${gr.room_number}`;
        await db.run(
          `INSERT INTO stays 
           (id, stay_number, property_id, group_room_reservation_id, room_id, primary_guest_id, check_in_time, expected_check_out, status, nightly_rate,
            booking_type, expected_check_out_at, hourly_hours, hourly_rate, same_day_rate)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'occupied', ?, ?, ?, ?, ?, ?)`,
          [stayId, stayNo, req.user.property_id, grId, gr.assigned_room_id, guestId,
            gr.booking_type === 'overnight' || !gr.booking_type ? checkInTime : (gr.check_in_at || checkInTime), gr.planned_check_out, gr.nightly_rate,
            gr.booking_type || 'overnight', gr.booking_type && gr.booking_type !== 'overnight' ? gr.check_out_at : null,
            gr.hourly_hours || null, gr.booking_type === 'hourly' ? gr.nightly_rate : null, gr.booking_type === 'same_day' ? gr.nightly_rate : null]
        );

        // 2. Create Stay Room Folio
        const folioId = uuidv4();
        const folioNo = `FOL-${gr.room_number}-${Date.now().toString().slice(-4)}`;
        const taxRate = gr.tax_rate || 12.0;
        const taxAmt = Math.round(gr.nightly_rate * (taxRate / 100));
        const totalNightCharge = gr.nightly_rate + taxAmt;
        const grAcLabel = String(gr.ac_type || 'ac').toLowerCase() === 'non_ac' ? 'Non-AC' : 'AC';

        await db.run(
          `INSERT INTO folios (id, folio_number, property_id, stay_id, folio_type, status, total_charges, total_payments, balance)
           VALUES (?, ?, ?, ?, 'room', 'open', ?, 0, ?)`,
          [folioId, folioNo, req.user.property_id, stayId, totalNightCharge, totalNightCharge]
        );

        // 3. Post first night room charge to stay folio
        await db.run(
          `INSERT INTO folio_entries (id, folio_id, date, department, description, quantity, unit_price, tax_rate, tax_amount, total_amount, created_by)
           VALUES (?, ?, date('now'), 'room_rent', ?, 1, ?, ?, ?, ?, ?)`,
          [uuidv4(), folioId,
            gr.booking_type === 'hourly' ? `Hourly Stay - ${Number(gr.hourly_hours) || 1} hour(s) (${grAcLabel})`
              : (gr.booking_type === 'same_day' ? `Same-Day Stay (${grAcLabel})` : `Night 1 Room Rent (${grAcLabel})`),
            gr.nightly_rate, taxRate, taxAmt, totalNightCharge, req.user.id]
        );

        // 3b. Move this room's equal share of the group advance onto its folio.
        if (depositTotal > 0 && group.master_folio_id) {
          const remainingDeposit = round2(depositTotal - depositAllocated);
          const take = round2(Math.min(depositShare, remainingDeposit));
          if (take > 0) {
            const moved = await allocateAdvanceToFolio(db, {
              propertyId: req.user.property_id,
              folioId,
              groupId,
              sourceFolioId: group.master_folio_id,
              amount: take,
              roomNumber: gr.room_number,
              userId: req.user.id,
              notes: `Share of group advance for Room ${gr.room_number}`
            });
            depositAllocated = round2(depositAllocated + moved);
            await db.run(
              'UPDATE group_reservations SET deposit_allocated = ? WHERE id = ?',
              [depositAllocated, groupId]
            );
            await recalcFolio(db, group.master_folio_id);
          }
        }

        // 4. Update group_room_reservation record
        await db.run(
          `UPDATE group_room_reservations 
           SET status = 'checked_in', actual_check_in = ?, stay_id = ?, guest_id = ?
           WHERE id = ?`,
          [checkInTime, stayId, guestId, grId]
        );

        // 5. Update room operational status to occupied
        await db.run(
          `UPDATE rooms SET operational_status = 'occupied' WHERE id = ?`,
          [gr.assigned_room_id]
        );

        results.push({
          group_room_id: grId,
          room_number: gr.room_number,
          guest_name: gr.guest_name,
          stay_number: stayNo,
          stay_id: stayId
        });
      }

      return results;
    });

    // Refresh master group status
    const newMasterStatus = await refreshGroupStatus(groupId, req.user.property_id);

    await logAudit({
      propertyId: req.user.property_id,
      userId: req.user.id,
      action: 'GROUP_STAGGERED_CHECK_IN',
      entityType: 'group_reservation',
      entityId: groupId,
      details: { checkedInRooms, newMasterStatus },
      req
    });

    res.json({
      success: true,
      message: `Successfully checked in ${checkedInRooms.length} room(s)`,
      checkedInRooms,
      groupStatus: newMasterStatus
    });
  } catch (err) {
    res.status(400).json({ success: false, error: err.message });
  }
});

// POST /api/v1/groups/:id/check-out-selected (Section 7.3 Staggered Check-Out)
router.post('/:id/check-out-selected', authenticateToken, requireRoles(...GROUP_ROLES), async (req, res) => {
  try {
    const { id: groupId } = req.params;
    const { room_reservation_ids, transfer_balance_to_master = false } = req.body;

    if (!room_reservation_ids || !Array.isArray(room_reservation_ids) || !room_reservation_ids.length) {
      return res.status(400).json({ success: false, error: 'Array of room_reservation_ids is required' });
    }

    const checkOutTime = new Date().toISOString().replace('T', ' ').substring(0, 19);

    const group = await db.get(
      'SELECT * FROM group_reservations WHERE id = ? AND property_id = ?',
      [groupId, req.user.property_id]
    );
    if (!group) return res.status(404).json({ success: false, error: 'Group reservation not found' });

    const checkedOutRooms = await db.transaction(async () => {
      const results = [];

      for (const grId of room_reservation_ids) {
        const gr = await db.get(
          `SELECT gr.*, r.room_number, s.id as stay_id, f.id as folio_id, f.balance
           FROM group_room_reservations gr
           JOIN rooms r ON gr.assigned_room_id = r.id
           JOIN stays s ON gr.stay_id = s.id
           LEFT JOIN folios f ON f.stay_id = s.id
           WHERE gr.id = ? AND gr.group_id = ?`,
          [grId, groupId]
        );

        if (!gr || gr.status !== 'checked_in') {
          throw new Error(`Room ${gr ? gr.room_number : grId} is not in checked-in status`);
        }

        // If folio has outstanding balance and user requested transfer to master folio:
        if (gr.balance > 0 && transfer_balance_to_master && group.master_folio_id) {
          // Transfer to master folio
          await db.run(
            `INSERT INTO folio_entries (id, folio_id, date, department, description, quantity, unit_price, tax_rate, tax_amount, total_amount, created_by)
             VALUES (?, ?, date('now'), 'other', ?, 1, ?, 0, 0, ?, ?)`,
            [uuidv4(), group.master_folio_id, `Transferred charges from Room ${gr.room_number}`, gr.balance, gr.balance, req.user.id]
          );

          // Credit room folio
          await db.run(
            `INSERT INTO folio_entries (id, folio_id, date, department, description, quantity, unit_price, tax_rate, tax_amount, total_amount, created_by, is_transferred, transferred_to_folio_id)
             VALUES (?, ?, date('now'), 'discount', ?, 1, ?, 0, 0, ?, ?, 1, ?)`,
            [uuidv4(), gr.folio_id, `Transferred to Group Master Folio`, -gr.balance, -gr.balance, req.user.id, group.master_folio_id]
          );

          // Update master folio balance
          await db.run(
            `UPDATE folios SET total_charges = total_charges + ?, balance = balance + ? WHERE id = ?`,
            [gr.balance, gr.balance, group.master_folio_id]
          );

          // Set room folio balance to 0 and settled
          await db.run(
            `UPDATE folios SET balance = 0, status = 'settled' WHERE id = ?`,
            [gr.folio_id]
          );
        } else if (gr.balance > 0 && !transfer_balance_to_master) {
          throw new Error(`Room ${gr.room_number} has an unpaid balance of ₹${gr.balance}. Settle payment or select 'Transfer to Master Folio'.`);
        }

        // 1. Update stay status
        await db.run(
          `UPDATE stays SET status = 'checked_out', actual_check_out_time = ? WHERE id = ?`,
          [checkOutTime, gr.stay_id]
        );

        // 2. Update group room status
        await db.run(
          `UPDATE group_room_reservations SET status = 'checked_out', actual_check_out = ? WHERE id = ?`,
          [checkOutTime, grId]
        );

        // 3. Release room to housekeeping (vacant dirty as per Core Principle 5.4)
        await db.run(
          `UPDATE rooms SET operational_status = 'available', housekeeping_status = 'dirty' WHERE id = ?`,
          [gr.assigned_room_id]
        );

        // 4. Automatically create housekeeping task (PRD Section 9)
        await db.run(
          `INSERT INTO housekeeping_tasks (id, property_id, room_id, task_type, status, priority, notes)
           VALUES (?, ?, ?, 'checkout_cleaning', 'dirty', 'high', ?)`,
          [uuidv4(), req.user.property_id, gr.assigned_room_id, `Automatic checkout cleaning for Room ${gr.room_number}`]
        );

        results.push({ room_number: gr.room_number, group_room_id: grId });
      }

      return results;
    });

    const newMasterStatus = await refreshGroupStatus(groupId, req.user.property_id);

    await logAudit({
      propertyId: req.user.property_id,
      userId: req.user.id,
      action: 'GROUP_STAGGERED_CHECK_OUT',
      entityType: 'group_reservation',
      entityId: groupId,
      details: { checkedOutRooms, newMasterStatus },
      req
    });

    res.json({
      success: true,
      message: `Successfully checked out ${checkedOutRooms.length} room(s). Housekeeping tasks generated.`,
      checkedOutRooms,
      groupStatus: newMasterStatus
    });
  } catch (err) {
    res.status(400).json({ success: false, error: err.message });
  }
});

// GET /api/v1/groups/:id/rooms/:roomReservationId/checkout-preview
// Full bill for one checked-in group room: room nights, advance share, food
// posted to the room, discount and the exact balance due at checkout.
router.get('/:id/rooms/:roomReservationId/checkout-preview', authenticateToken, requireRoles(...GROUP_ROLES), async (req, res) => {
  try {
    const group = await db.get(
      'SELECT * FROM group_reservations WHERE id = ? AND property_id = ?',
      [req.params.id, req.user.property_id]
    );
    if (!group) return res.status(404).json({ success: false, error: 'Group reservation not found' });
    const room = await db.get(
      `SELECT gr.*, rt.name AS room_type_name, r.room_number
       FROM group_room_reservations gr
       JOIN room_types rt ON gr.room_type_id = rt.id
       LEFT JOIN rooms r ON gr.assigned_room_id = r.id
       WHERE gr.id = ? AND gr.group_id = ?`,
      [req.params.roomReservationId, group.id]
    );
    if (!room) return res.status(404).json({ success: false, error: 'Group room not found' });
    if (!room.stay_id || room.status !== 'checked_in') {
      return res.status(400).json({ success: false, error: 'Only a checked-in group room can be billed for checkout' });
    }
    const preview = await buildCheckoutPreview(db, room.stay_id, req.user.property_id, {
      checkout_date: req.query.checkout_date || null
    });
    if (!preview) return res.status(404).json({ success: false, error: 'Stay not found for this room' });
    res.json({
      success: true,
      group: { id: group.id, group_name: group.group_name, group_booking_number: group.group_booking_number },
      group_room: { id: room.id, room_number: room.room_number, guest_name: room.guest_name, stay_id: room.stay_id },
      preview
    });
  } catch (err) {
    res.status(err.statusCode || 400).json({ success: false, error: err.message });
  }
});

// POST /api/v1/groups/:id/rooms/:roomReservationId/checkout
// Checks out one group room with its own bill: posts remaining nights, applies
// an optional discount, collects Cash / UPI / Card, or transfers the balance
// to the group master folio. Issues the room's final tax invoice.
router.post('/:id/rooms/:roomReservationId/checkout', authenticateToken, requireRoles(...GROUP_ROLES), async (req, res) => {
  try {
    const body = req.body || {};
    const method = cleanAdvanceMethod(body.payment_method, 'cash');
    const transferToMaster = Boolean(body.transfer_balance_to_master);
    const checkoutDate = body.checkout_date || null;
    const discountReason = String(body.discount_reason || '').trim().slice(0, 200);
    let discountPercent = Number(body.discount_percent) || 0;
    discountPercent = Math.max(0, Math.min(100, discountPercent));
    const discountInput = Math.max(0, Number(body.discount_amount) || 0);

    const result = await db.transaction(async (conn) => {
      const group = await conn.get('SELECT * FROM group_reservations WHERE id = ? AND property_id = ?', [req.params.id, req.user.property_id]);
      if (!group) throw Object.assign(new Error('Group reservation not found'), { statusCode: 404 });
      const room = await conn.get(
        `SELECT gr.*, r.room_number, r.room_type_id
         FROM group_room_reservations gr
         LEFT JOIN rooms r ON gr.assigned_room_id = r.id
         WHERE gr.id = ? AND gr.group_id = ?`,
        [req.params.roomReservationId, group.id]
      );
      if (!room) throw Object.assign(new Error('Group room not found'), { statusCode: 404 });
      if (room.status !== 'checked_in') {
        throw new Error(`Room ${room.room_number || ''} is not checked in`.trim());
      }
      const stay = await conn.get(
        `SELECT s.*, f.id AS folio_id FROM stays s
         LEFT JOIN folios f ON f.stay_id = s.id
         WHERE s.id = ? AND s.property_id = ?`,
        [room.stay_id, req.user.property_id]
      );
      if (!stay || !stay.folio_id) throw new Error('Active room folio not found for this group room');
      const folioId = stay.folio_id;

      await postStayRoomNights(conn, { stay, userId: req.user.id, checkoutDate });

      // Discount applies to room rent only. It is a negative folio entry, so
      // the final bill and tax invoice print it as a separate line.
      let discountAmount = 0;
      if (discountPercent > 0 || discountInput > 0) {
        const entries = await conn.all('SELECT * FROM folio_entries WHERE folio_id = ?', [folioId]);
        const roomNet = round2(entries
          .filter(e => e.department === 'room_rent')
          .reduce((sum, e) => sum + Number(e.quantity) * Number(e.unit_price), 0));
        const used = round2(entries
          .filter(e => e.department === 'discount' && e.reference_type === 'checkout_discount')
          .reduce((sum, e) => sum + Math.abs(Number(e.total_amount) || 0), 0));
        let wanted = discountInput > 0 ? discountInput : round2(roomNet * (discountPercent / 100));
        wanted = round2(Math.min(Math.max(0, wanted), Math.max(0, roomNet - used)));
        if (wanted > 0.004) {
          await conn.run(
            `INSERT INTO folio_entries
             (id, folio_id, date, department, description, quantity, unit_price, tax_rate, tax_amount,
              total_amount, reference_type, created_by)
             VALUES (?, ?, date('now'), 'discount', ?, 1, ?, 0, 0, ?, 'checkout_discount', ?)`,
            [uuidv4(), folioId, 'Discount', -wanted, -wanted, req.user.id]
          );
          discountAmount = wanted;
          await recalcFolio(conn, folioId);
        }
      }

      let preview = await buildCheckoutPreview(conn, stay.id, req.user.property_id, { checkout_date: checkoutDate });
      const balanceDue = round2(preview.totals.balance_due);
      const refundDue = round2(preview.totals.refund_due);
      let payment = null;
      let refund = null;
      let transferred = 0;

      if (refundDue > 0.004) {
        if (!['cash', 'upi', 'card', 'bank_transfer'].includes(method)) {
          throw new Error('Choose Cash, UPI, Card or Bank transfer for the refund');
        }
        const refundNo = await nextDocumentNumber(conn, req.user.property_id, 'credit_note');
        const refundId = uuidv4();
        await conn.run(
          `INSERT INTO payment_refunds
           (id, receipt_number, property_id, group_id, folio_id, amount, refund_method, reason,
            transaction_ref, approved_by, created_by)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            refundId, refundNo, req.user.property_id, group.id, folioId, refundDue, method,
            `Group room checkout refund${room.room_number ? ` Room ${room.room_number}` : ''}`,
            body.transaction_ref || null, req.user.id, req.user.id
          ]
        );
        await recalcFolio(conn, folioId);
        refund = { id: refundId, receipt_number: refundNo, amount: refundDue, refund_method: method };
        preview = await buildCheckoutPreview(conn, stay.id, req.user.property_id, { checkout_date: checkoutDate });
      } else if (balanceDue > 0.004) {
        if (transferToMaster && group.master_folio_id) {
          await conn.run(
            `INSERT INTO folio_entries
             (id, folio_id, date, department, description, quantity, unit_price, tax_rate, tax_amount, total_amount, created_by)
             VALUES (?, ?, date('now'), 'other', ?, 1, ?, 0, 0, ?, ?)`,
            [uuidv4(), group.master_folio_id, `Transferred charges from Room ${room.room_number || ''}`.trim(), balanceDue, balanceDue, req.user.id]
          );
          await conn.run(
            `INSERT INTO folio_entries
             (id, folio_id, date, department, description, quantity, unit_price, tax_rate, tax_amount, total_amount, created_by, is_transferred, transferred_to_folio_id)
             VALUES (?, ?, date('now'), 'discount', 'Transferred to Group Master Folio', 1, ?, 0, 0, ?, ?, 1, ?)`,
            [uuidv4(), folioId, -balanceDue, -balanceDue, req.user.id, group.master_folio_id]
          );
          await conn.run(
            'UPDATE folios SET total_charges = total_charges + ?, balance = balance + ? WHERE id = ?',
            [balanceDue, balanceDue, group.master_folio_id]
          );
          await recalcFolio(conn, folioId);
          await recalcFolio(conn, group.master_folio_id);
          transferred = balanceDue;
          preview = await buildCheckoutPreview(conn, stay.id, req.user.property_id, { checkout_date: checkoutDate });
        } else {
          if (!['cash', 'upi', 'card', 'bank_transfer'].includes(method)) {
            throw new Error('Choose Cash, UPI, Card or Bank transfer');
          }
          const receipt = await recordPayment(conn, {
            propertyId: req.user.property_id,
            folioId,
            groupId: group.id,
            amount: balanceDue,
            paymentMethod: method,
            paymentType: 'settlement',
            cashierId: req.user.id,
            transactionRef: body.transaction_ref || null,
            notes: `Group room checkout payment${room.room_number ? ` Room ${room.room_number}` : ''}`,
            receiptPayload: {
              document_label: 'GROUP ROOM CHECKOUT PAYMENT RECEIPT',
              is_tax_invoice: false,
              disclaimer: 'This document acknowledges money received. It is not a tax invoice.',
              room_number: room.room_number || null,
              guest_name: room.guest_name || null,
              amount: balanceDue,
              payment_method: method,
              transaction_ref: body.transaction_ref || null,
              received_at: new Date().toISOString()
            }
          });
          payment = receipt.payment;
          const shift = await conn.get(
            "SELECT id FROM cashier_shifts WHERE user_id = ? AND status = 'open' ORDER BY opening_time DESC LIMIT 1",
            [req.user.id]
          );
          if (shift) {
            let field = 'total_cash';
            if (method === 'card') field = 'total_card';
            else if (method === 'upi') field = 'total_upi';
            if (['total_cash', 'total_card', 'total_upi'].includes(field)) {
              await conn.run(`UPDATE cashier_shifts SET ${field} = ${field} + ? WHERE id = ?`, [balanceDue, shift.id]);
            }
          }
          preview = await buildCheckoutPreview(conn, stay.id, req.user.property_id, { checkout_date: checkoutDate });
        }
      }

      const snapshot = await confirmCheckoutPreview(conn, {
        propertyId: req.user.property_id,
        stayId: stay.id,
        preview,
        userId: req.user.id,
        notes: `Group room checkout${discountAmount > 0.004 ? ` with discount ₹${discountAmount}` : ''}`
      });
      let invoice = null;
      try {
        const invoiced = await createFolioInvoice(conn, {
          propertyId: req.user.property_id,
          folioId,
          userId: req.user.id,
          snapshotId: snapshot.id
        });
        invoice = invoiced.invoice || null;
      } catch (invoiceErr) {
        console.warn('Group room invoice could not be generated:', invoiceErr.message);
      }

      const checkOutTime = new Date().toISOString().replace('T', ' ').substring(0, 19);
      await conn.run(
        "UPDATE stays SET status = 'checked_out', actual_check_out_time = ?, checked_out_by = ? WHERE id = ?",
        [checkOutTime, req.user.id, stay.id]
      );
      await conn.run(
        "UPDATE folios SET status = 'closed', closed_at = CURRENT_TIMESTAMP, closed_by = ? WHERE id = ?",
        [req.user.id, folioId]
      );
      await conn.run(
        "UPDATE group_room_reservations SET status = 'checked_out', actual_check_out = ? WHERE id = ?",
        [checkOutTime, room.id]
      );
      await releaseStayAllocation(conn, {
        propertyId: req.user.property_id,
        stayId: stay.id,
        userId: req.user.id,
        reason: 'Group room checked out'
      });
      if (room.assigned_room_id) {
        await conn.run(
          "UPDATE rooms SET operational_status = 'available', housekeeping_status = 'dirty' WHERE id = ? AND property_id = ?",
          [room.assigned_room_id, req.user.property_id]
        );
        await conn.run(
          `INSERT INTO housekeeping_tasks (id, property_id, room_id, task_type, status, priority, notes)
           VALUES (?, ?, ?, 'checkout_cleaning', 'dirty', 'high', ?)`,
          [uuidv4(), req.user.property_id, room.assigned_room_id, `Group room checkout cleaning for Room ${room.room_number || ''}`]
        );
      }
      await conn.run(
        "UPDATE guest_sessions SET status = 'revoked', revoked_at = CURRENT_TIMESTAMP, revoked_by = ? WHERE stay_id = ?",
        [req.user.id, stay.id]
      );

      return { group, room, preview, payment, refund, invoice, discountAmount, transferred, balanceDue, refundDue };
    });

    const newMasterStatus = await refreshGroupStatus(req.params.id, req.user.property_id);
    await logAudit({
      propertyId: req.user.property_id,
      userId: req.user.id,
      action: 'GROUP_ROOM_CHECKOUT_BILL',
      entityType: 'group_room_reservation',
      entityId: req.params.roomReservationId,
      details: {
        group_id: req.params.id,
        room_number: result.room.room_number,
        discount: result.discountAmount,
        payment_method: method,
        collected: result.payment ? result.payment.amount : 0,
        transferred: result.transferred,
        refund: result.refund ? result.refund.amount : 0,
        invoice_number: result.invoice ? result.invoice.invoice_number : null,
        newMasterStatus
      },
      req
    });

    const pieces = [`Room ${result.room.room_number || ''} checked out`];
    if (result.discountAmount > 0.004) pieces.push(`discount ₹${result.discountAmount.toFixed(2)}`);
    if (result.payment) pieces.push(`collected ₹${Number(result.payment.amount).toFixed(2)} by ${method.toUpperCase()}`);
    if (result.transferred > 0.004) pieces.push(`₹${result.transferred.toFixed(2)} transferred to master folio`);
    if (result.refund) pieces.push(`refund ₹${Number(result.refund.amount).toFixed(2)}`);
    if (result.invoice) pieces.push(`invoice ${result.invoice.invoice_number}`);

    res.json({
      success: true,
      message: pieces.join(', ') + '. Housekeeping notified.',
      groupStatus: newMasterStatus,
      payment: result.payment || null,
      refund: result.refund || null,
      invoice: result.invoice || null,
      discount_amount: result.discountAmount,
      transferred: result.transferred
    });
  } catch (err) {
    res.status(err.statusCode || 400).json({ success: false, error: err.message });
  }
});

// POST /api/v1/groups/:id/rooms/:roomReservationId/cancel
router.post('/:id/rooms/:roomReservationId/cancel', authenticateToken, requireRoles(...GROUP_ROLES), async (req, res) => {
  try {
    const { id: groupId, roomReservationId } = req.params;
    const { reason } = req.body;

    const group = await db.get(
      'SELECT id FROM group_reservations WHERE id = ? AND property_id = ?',
      [groupId, req.user.property_id]
    );
    if (!group) return res.status(404).json({ success: false, error: 'Group reservation not found' });

    const gr = await db.get('SELECT * FROM group_room_reservations WHERE id = ? AND group_id = ?', [roomReservationId, groupId]);
    if (!gr) {
      return res.status(404).json({ success: false, error: 'Group room reservation not found' });
    }
    if (gr.status === 'checked_in') {
      return res.status(400).json({ success: false, error: 'Cannot cancel a room that is currently checked in' });
    }

    await db.run("UPDATE group_room_reservations SET status = 'cancelled' WHERE id = ?", [roomReservationId]);
    const newMasterStatus = await refreshGroupStatus(groupId, req.user.property_id);

    await logAudit({
      propertyId: req.user.property_id,
      userId: req.user.id,
      action: 'CANCEL_GROUP_ROOM',
      entityType: 'group_room_reservation',
      entityId: roomReservationId,
      details: { reason, newMasterStatus },
      req
    });

    res.json({ success: true, message: 'Room cancelled within group', groupStatus: newMasterStatus });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// GET /api/v1/groups/:id/bill
// Printable group advance bill. The desk prints it or sends it to the organizer.
router.get('/:id/bill', authenticateToken, requireRoles(...GROUP_ROLES), async (req, res) => {
  try {
    const invoice = await buildGroupBill(db, req.params.id, req.user.property_id, req.user.id);
    if (!invoice) return res.status(404).json({ success: false, error: 'Group reservation not found' });
    res.json({ success: true, invoice });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

router.get('/:id/bill/pdf', authenticateToken, requireRoles(...GROUP_ROLES), async (req, res) => {
  try {
    const invoice = await buildGroupBill(db, req.params.id, req.user.property_id, req.user.id);
    if (!invoice) return res.status(404).json({ success: false, error: 'Group reservation not found' });
    await sendInvoicePdf(res, invoice, `group-advance-bill-${invoice.invoice_number}.pdf`);
  } catch (err) {
    if (!res.headersSent) res.status(500).json({ success: false, error: err.message });
  }
});

router.get('/:id/whatsapp', authenticateToken, requireRoles(...GROUP_ROLES), async (req, res) => {
  try {
    const group = await db.get(
      'SELECT * FROM group_reservations WHERE id = ? AND property_id = ?',
      [req.params.id, req.user.property_id]
    );
    if (!group) return res.status(404).json({ success: false, error: 'Group reservation not found' });

    const invoice = await buildGroupBill(db, req.params.id, req.user.property_id, req.user.id);
    if (!invoice) return res.status(404).json({ success: false, error: 'Group reservation not found' });

    const phone = normalizePhone(req.query.phone || group.contact_phone, '91');
    if (!phone) {
      return res.status(400).json({
        success: false,
        error: 'Add a contact phone to the group, or pass one, to send this bill on WhatsApp.'
      });
    }

    const lines = [
      `*${invoice.property.name}*`,
      `Group Booking Bill - ${invoice.invoice_number}`,
      `Group booking no: ${group.group_booking_number}`,
      `Group: ${group.group_name}`,
      `Contact: ${group.contact_name || group.group_name}`,
      `Check-in: ${billDate(group.planned_start_date)}`,
      `Check-out: ${billDate(group.planned_end_date)}`,
      `Rooms: ${invoice.room_number || `${invoice.items.length} room(s)`}`,
      `Guests: ${invoice.guest_count}`,
      `Booking total: ${formatMoney(invoice.grand_total)}`,
      `Advance received: ${formatMoney(invoice.paid_amount)}`,
      `Balance due: ${formatMoney(invoice.balance_due)}`
    ];
    if (invoice.property.upi_id) lines.push(`Pay by UPI: ${invoice.property.upi_id}`);
    if (invoice.property.phone) lines.push(`Hotel contact: ${invoice.property.phone}`);
    lines.push('', 'Your PDF group advance bill is attached. Please contact us for any clarification.');

    const message = lines.join('\n');
    res.json({ success: true, phone, message, url: whatsappUrl(phone, message) });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// POST /api/v1/groups/:id/cancel
// Cancels a whole group block while no room of it has checked in. The desk
// can record the advance refund in the same step; the refund gets its own
// credit-note receipt and stays linked to the group and its master folio.
router.post('/:id/cancel', authenticateToken, requireRoles(...GROUP_ROLES), async (req, res) => {
  try {
    const body = req.body || {};
    const reason = body.reason;
    const group = await db.get(
      'SELECT * FROM group_reservations WHERE id = ? AND property_id = ?',
      [req.params.id, req.user.property_id]
    );
    if (!group) return res.status(404).json({ success: false, error: 'Group reservation not found' });
    if (group.status === 'cancelled') {
      return res.status(400).json({ success: false, error: 'This group is already cancelled' });
    }

    const inHouse = await db.all(
      "SELECT gr.id, r.room_number FROM group_room_reservations gr LEFT JOIN rooms r ON gr.assigned_room_id = r.id WHERE gr.group_id = ? AND gr.status IN ('checked_in','checked_out')",
      [group.id]
    );
    if (inHouse.length) {
      const numbers = inHouse.map(row => row.room_number).filter(Boolean).join(', ');
      return res.status(400).json({
        success: false,
        error: `Room ${numbers || inHouse.length} already checked in. Check out or cancel those rooms one by one, then cancel the group.`
      });
    }

    const refundInput = round2(body.refund_amount);
    const refundMethod = cleanAdvanceMethod(body.refund_method, 'cash');
    const transactionRef = String(body.transaction_ref || '').trim() || null;
    let refund = null;

    await db.transaction(async (conn) => {
      await conn.run(
        "UPDATE group_room_reservations SET status = 'cancelled' WHERE group_id = ? AND status IN ('reserved','no_show')",
        [group.id]
      );
      await conn.run(
        "UPDATE group_reservations SET status = 'cancelled', notes = COALESCE(notes, '') || ? WHERE id = ? AND property_id = ?",
        [reason ? `\nCancelled: ${String(reason).slice(0, 500)}` : '', group.id, req.user.property_id]
      );

      // Advance actually received on this group (payments carry group_id).
      const paidRow = await conn.get(
        `SELECT COALESCE(SUM(amount), 0) AS total FROM payments
         WHERE property_id = ? AND group_id = ? AND payment_type = 'advance_deposit'
           AND COALESCE(status, 'posted') = 'posted'`,
        [req.user.property_id, group.id]
      );
      const alreadyRefunded = await conn.get(
        'SELECT COALESCE(SUM(amount), 0) AS total FROM payment_refunds WHERE property_id = ? AND group_id = ?',
        [req.user.property_id, group.id]
      );
      const refundable = round2(Math.max(0, Number(paidRow.total) - Number(alreadyRefunded.total)));
      const refundAmount = round2(Math.min(Math.max(0, Number.isFinite(refundInput) ? refundInput : 0), refundable));

      if (body.record_refund && refundAmount > 0.004) {
        const refundNo = await nextDocumentNumber(conn, req.user.property_id, 'credit_note');
        const refundId = uuidv4();
        await conn.run(
          `INSERT INTO payment_refunds
           (id, receipt_number, property_id, group_id, folio_id, amount, refund_method, reason,
            transaction_ref, approved_by, created_by)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            refundId, refundNo, req.user.property_id, group.id, group.master_folio_id || null,
            refundAmount, refundMethod,
            String(reason || 'Group booking cancelled').slice(0, 300),
            transactionRef, req.user.id, req.user.id
          ]
        );
        await insertDocument(conn, {
          propertyId: req.user.property_id,
          groupId: group.id,
          folioId: group.master_folio_id || null,
          documentType: 'credit_note',
          documentNumber: refundNo,
          payload: {
            document_label: 'GROUP ADVANCE REFUND / CREDIT NOTE',
            is_tax_invoice: false,
            disclaimer: 'This records an advance refund for a cancelled group booking. It is not a tax invoice.',
            group_booking_number: group.group_booking_number,
            group_name: group.group_name,
            amount: refundAmount,
            method: refundMethod,
            reason: String(reason || 'Group booking cancelled'),
            transaction_ref: transactionRef,
            issued_at: new Date().toISOString()
          },
          totalAmount: refundAmount,
          issuedBy: req.user.id
        });
        if (group.master_folio_id) await recalcFolio(conn, group.master_folio_id);
        refund = { id: refundId, receipt_number: refundNo, amount: refundAmount, refund_method: refundMethod };
      } else if (!body.record_refund && refundable > 0.004) {
        // Older callers only cancel; the refund stays pending for the desk.
        refund = null;
      }
    });

    await logAudit({
      propertyId: req.user.property_id,
      userId: req.user.id,
      action: 'CANCEL_GROUP_RESERVATION',
      entityType: 'group_reservation',
      entityId: group.id,
      details: { reason: reason || null, groupNo: group.group_booking_number, refund },
      req
    });

    const deposit = round2(Number(group.deposit_amount) || 0);
    const message = refund
      ? `Group ${group.group_booking_number} cancelled. Refund ₹${refund.amount.toFixed(2)} recorded (${refund.receipt_number}, ${refund.refund_method}).`
      : (deposit > 0
        ? `Group ${group.group_booking_number} cancelled. Refund the advance of ₹${deposit} from the master folio.`
        : `Group ${group.group_booking_number} cancelled.`);
    res.json({
      success: true,
      message,
      deposit_amount: deposit,
      refund_required: deposit > 0 && !refund,
      refund,
      master_folio_id: group.master_folio_id || null,
      groupStatus: 'cancelled'
    });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// PATCH /api/v1/groups/:id/rooms/:roomReservationId/guest — identify or attach
// the actual guest for one group room slot and preview that guest's loyalty.
router.patch('/:id/rooms/:roomReservationId/guest', authenticateToken, requireRoles(...GROUP_ROLES), async (req, res) => {
  try {
    const group = await db.get('SELECT * FROM group_reservations WHERE id = ? AND property_id = ?', [req.params.id, req.user.property_id]);
    if (!group) return res.status(404).json({ success: false, error: 'Group reservation not found' });
    const room = await db.get('SELECT * FROM group_room_reservations WHERE id = ? AND group_id = ?', [req.params.roomReservationId, group.id]);
    if (!room) return res.status(404).json({ success: false, error: 'Group room not found' });
    const body = req.body || {};
    const guestName = String(body.guest_name || body.name || '').trim();
    let guestId = null;
    if (body.guest_id) {
      const owned = await db.get('SELECT id FROM guests WHERE id = ? AND property_id = ?', [body.guest_id, req.user.property_id]);
      if (!owned) return res.status(400).json({ success: false, error: 'Guest does not belong to this hotel.' });
      guestId = owned.id;
    } else {
      const identity = await loyalty.searchGuestIdentity(req.user.property_id, { name: guestName, phone: body.phone || body.guest_phone, email: body.email || body.guest_email });
      if (identity.auto_link) guestId = identity.candidates[0].guest_id;
      else if (guestName) {
        guestId = uuidv4();
        const parts = guestName.split(/\s+/);
        await db.run('INSERT INTO guests (id, property_id, first_name, last_name, phone, email) VALUES (?, ?, ?, ?, ?, ?)', [
          guestId, req.user.property_id, parts[0] || 'Group', parts.slice(1).join(' ') || null,
          String(body.phone || body.guest_phone || group.contact_phone || 'Not provided').trim(), String(body.email || body.guest_email || '').trim() || null
        ]);
      } else {
        return res.status(400).json({ success: false, error: 'Enter a guest name or choose a guest profile.' });
      }
    }
    const profile = await loyalty.getGuestLoyaltyProfile(req.user.property_id, guestId);
    const settings = profile ? profile.settings : await loyalty.getSettings(req.user.property_id);
    const nights = Math.max(1, nightsBetween(room.planned_check_in, room.planned_check_out));
    const baseAmount = round2(Number(room.nightly_rate || 0) * nights);
    const loyaltyResult = profile ? loyalty.calculateDiscount(profile, settings, {
      roomTotal: baseAmount, nights, rooms: 1, roomTypeId: room.room_type_id, channel: 'group', checkIn: room.planned_check_in
    }) : { eligible: false, discount_amount: 0, loyalty_tier: null };
    let breakdown = {};
    try { breakdown = JSON.parse(room.rate_breakdown || '{}'); } catch (err) { breakdown = {}; }
    breakdown.guest_status = profile ? profile.status : 'NEW_GUEST';
    breakdown.loyalty = loyaltyResult;
    breakdown.loyalty_tier = loyaltyResult.loyalty_tier || null;
    await db.run('UPDATE group_room_reservations SET guest_id = ?, guest_name = ?, rate_breakdown = ? WHERE id = ?',
      [guestId, guestName || (profile && profile.guest.name) || room.guest_name, JSON.stringify(breakdown), room.id]);
    await logAudit({
      propertyId: req.user.property_id, userId: req.user.id, action: 'GROUP_ROOM_GUEST_ASSIGNED',
      entityType: 'group_room_reservation', entityId: room.id,
      details: { group_id: group.id, guest_id: guestId, loyalty_tier: loyaltyResult.loyalty_tier || null }, req
    });
    res.json({ success: true, guest_id: guestId, profile, loyalty: loyaltyResult, message: profile && profile.status === 'REPEAT_GUEST' ? 'Repeat guest recognised' : 'Guest saved' });
  } catch (err) {
    res.status(400).json({ success: false, error: err.message });
  }
});

module.exports = router;
