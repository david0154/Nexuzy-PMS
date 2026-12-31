const express = require('express');
const router = express.Router();
const { v4: uuidv4 } = require('uuid');
const db = require('../../config/database');
const { authenticateToken, requireRoles } = require('../../middleware/auth');
const { logAudit } = require('../../middleware/audit');
const {
  recalcFolio,
  allocateAdvanceToFolio,
  buildCheckoutPreview,
  confirmCheckoutPreview,
  createFolioInvoice,
  recordPayment,
  billableNights,
  postStayRoomNights,
  round2,
  requestedBillingMode,
  applyWithoutGstAdjustment,
  applyIncludingGstAdjustment
} = require('../../services/billing');
const {
  postLocalTaxForStay,
  applyCheckoutRounding
} = require('../../services/tax');
const { nextDocumentNumber } = require('../../services/documents');
const {
  recommendRooms,
  assertRoomAssignable,
  markAllocationCheckedIn,
  insertAllocation,
  releaseStayAllocation,
  transferStayRoom,
  findConflicts
} = require('../../services/allocation');
const pricing = require('../../services/pricing');
const demandPricing = require('../../services/demand-pricing');
const loyalty = require('../../services/loyalty');
const bookingTypes = require('../../services/booking-types');
const gstin = require('../../services/gstin');

const APPROVER_ROLES = ['admin', 'general_manager'];
// Only reception-side roles may create or change a stay.
const STAY_WRITE_ROLES = ['admin', 'general_manager', 'front_desk', 'cashier'];
// Room-service captains and waiters need the in-house list; kitchen, store and
// maintenance logins do not see guest names.
const STAY_READ_ROLES = ['admin', 'general_manager', 'front_desk', 'cashier', 'captain', 'waiter', 'housekeeping'];

function snapshotMatchesPreview(snapshot, preview) {
  try {
    const saved = JSON.parse(snapshot.snapshot_json).totals;
    return Math.abs(Number(saved.gross_charges) - Number(preview.totals.gross_charges)) < 0.01 &&
      Math.abs(Number(saved.total_tax) - Number(preview.totals.total_tax)) < 0.01;
  } catch (err) {
    return false;
  }
}

// GET /api/v1/stays/booking-options — booking types and tariffs available to
// staff. Front desk and cashier roles need this to hide disabled booking types.
router.get('/booking-options', authenticateToken, requireRoles(...STAY_READ_ROLES), async (req, res) => {
  try {
    const property = await db.get('SELECT * FROM properties WHERE id = ?', [req.user.property_id]);
    if (!property) return res.status(404).json({ success: false, error: 'Property not found' });
    res.json({ success: true, ...bookingTypes.featureSummary(property) });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// GET /api/v1/stays/in-house
router.get('/in-house', authenticateToken, requireRoles(...STAY_READ_ROLES), async (req, res) => {
  try {
    const stays = await db.all(
      `SELECT s.*, 
              r.room_number, r.floor, r.building,
              rt.name as room_type_name,
              g.first_name || ' ' || COALESCE(g.last_name, '') as guest_name,
              g.phone as guest_phone, g.email as guest_email,
              f.id as folio_id, f.folio_number, f.total_charges, f.total_payments, f.balance
       FROM stays s
       JOIN rooms r ON s.room_id = r.id
       JOIN room_types rt ON r.room_type_id = rt.id
       JOIN guests g ON s.primary_guest_id = g.id
       LEFT JOIN folios f ON f.stay_id = s.id
       WHERE s.status = 'occupied' AND s.property_id = ?
       ORDER BY r.room_number ASC`,
      [req.user.property_id]
    );
    res.json({ success: true, in_house_count: stays.length, stays });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// GET /api/v1/stays/arrivals
router.get('/arrivals', authenticateToken, requireRoles(...STAY_READ_ROLES), async (req, res) => {
  try {
    const today = new Date().toISOString().slice(0, 10);
    // Individual reservations arriving today
    const indArrivals = await db.all(
      `SELECT res.*, 
              g.first_name || ' ' || COALESCE(g.last_name, '') as guest_name,
              g.phone as guest_phone,
              rt.name as room_type_name,
              r.room_number,
              (SELECT GROUP_CONCAT(rm.room_number, ', ') FROM (
                 SELECT rm2.room_number FROM room_allocations ra2
                 JOIN rooms rm2 ON rm2.id = ra2.room_id
                 WHERE ra2.reservation_id = res.id
                   AND ra2.allocation_status IN ('assigned', 'checked_in')
                 ORDER BY rm2.room_number COLLATE NOCASE
               ) rm) as room_numbers
       FROM reservations res
       JOIN guests g ON res.guest_id = g.id
       JOIN room_types rt ON res.room_type_id = rt.id
       LEFT JOIN rooms r ON res.assigned_room_id = r.id
       WHERE res.check_in_date = ? AND res.status = 'confirmed' AND res.property_id = ?`,
      [today, req.user.property_id]
    );

    // Group rooms arriving today
    const grpArrivals = await db.all(
      `SELECT gr.*, grp.group_name, grp.group_booking_number,
              rt.name as room_type_name, r.room_number
       FROM group_room_reservations gr
       JOIN group_reservations grp ON gr.group_id = grp.id
       JOIN room_types rt ON gr.room_type_id = rt.id
       LEFT JOIN rooms r ON gr.assigned_room_id = r.id
       WHERE gr.planned_check_in = ? AND gr.status = 'reserved' AND grp.property_id = ?`,
      [today, req.user.property_id]
    );

    res.json({
      success: true,
      today,
      individual_arrivals: indArrivals,
      group_arrivals: grpArrivals,
      total: indArrivals.length + grpArrivals.length
    });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// GET /api/v1/stays/departures
router.get('/departures', authenticateToken, requireRoles(...STAY_READ_ROLES), async (req, res) => {
  try {
    const today = new Date().toISOString().slice(0, 10);
    const departures = await db.all(
      `SELECT s.*, 
              r.room_number,
              g.first_name || ' ' || COALESCE(g.last_name, '') as guest_name,
              f.balance
       FROM stays s
       JOIN rooms r ON s.room_id = r.id
       JOIN guests g ON s.primary_guest_id = g.id
       LEFT JOIN folios f ON f.stay_id = s.id
       WHERE s.expected_check_out = ? AND s.status = 'occupied' AND s.property_id = ?`,
      [today, req.user.property_id]
    );
    res.json({ success: true, today, departures, total: departures.length });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// POST /api/v1/stays/check-in-reservation (Check in an existing confirmed reservation)
router.post('/check-in-reservation', authenticateToken, requireRoles(...STAY_WRITE_ROLES), async (req, res) => {
  try {
    const { reservation_id, assigned_room_id, auto_assign = false } = req.body;
    const resv = await db.get(
      `SELECT res.*, rt.tax_rate FROM reservations res
       JOIN room_types rt ON res.room_type_id = rt.id
       WHERE res.id = ? AND res.property_id = ?`,
      [reservation_id, req.user.property_id]
    );

    if (!resv) return res.status(404).json({ success: false, error: 'Reservation not found for this property' });
    const resvBookingType = resv.booking_type || 'overnight';
    const isNonOvernight = resvBookingType !== 'overnight';
    const bookedRoomCount = Math.max(1, Number(resv.room_count) || 1);
    // A multi-room booking may be checked in again for the rooms that are
    // still only assigned (a staggered arrival, or the first press that only
    // reached one room before this fix).
    if (resv.status !== 'confirmed' && resv.status !== 'checked_in') {
      return res.status(400).json({ success: false, error: `Reservation is in ${resv.status} status` });
    }

    const property = await db.get('SELECT * FROM properties WHERE id = ?', [req.user.property_id]);
    if (!property) return res.status(404).json({ success: false, error: 'Property not found' });

    const allocatedRooms = await db.all(
      `SELECT ra.room_id, r.room_number
       FROM room_allocations ra JOIN rooms r ON r.id = ra.room_id
       WHERE ra.property_id = ? AND ra.reservation_id = ? AND ra.allocation_status = 'assigned'
       ORDER BY r.room_number COLLATE NOCASE`,
      [req.user.property_id, reservation_id]
    );

    // Split guests across the booked rooms for suitability checks. A 4-guest,
    // 2-room reservation needs rooms that sleep 2, not one that sleeps 4.
    const adultsPerRoom = Math.max(1, Math.ceil((Number(resv.adult_count) || 1) / bookedRoomCount));
    const childrenPerRoom = Math.max(0, Math.ceil((Number(resv.child_count) || 0) / bookedRoomCount));

    if (resv.status === 'checked_in' && !allocatedRooms.length) {
      return res.status(409).json({ success: false, error: 'Every room on this reservation is already checked in.' });
    }

    let targetRoomIds = allocatedRooms.map(row => row.room_id);
    if (!targetRoomIds.length) {
      let roomId = assigned_room_id || resv.assigned_room_id;
      if (!roomId || bookedRoomCount > 1) {
        const recommended = await recommendRooms(db, req.user.property_id, {
          check_in: resv.check_in_date,
          check_out: resv.check_out_date,
          room_type_id: resv.room_type_id,
          adults: adultsPerRoom,
          children: childrenPerRoom,
          bed_preference: resv.bed_preference,
          ac_preference: resv.ac_preference,
          floor_preference: resv.floor_preference,
          accessibility_required: Boolean(Number(resv.accessibility_required)),
          smoking_preference: resv.smoking_preference,
          amenities_preference: resv.amenities_preference,
          immediate: true,
          limit: 50
        });
        const chosen = roomId
          ? [recommended.rooms.find(item => item.id === roomId) || { id: roomId }].concat(recommended.rooms.filter(item => item.id !== roomId))
          : recommended.rooms;
        const shouldAuto = Boolean(auto_assign) || Boolean(Number(property.auto_assign_on_checkin)) ||
          String(property.room_assignment_mode || '') === 'auto' || String(resv.assignment_mode || '') === 'auto';
        if (!recommended.best || !shouldAuto) {
          return res.status(409).json({
            success: false,
            error: recommended.best
              ? 'This reservation has no room assigned. Confirm the recommended room or choose another room.'
              : 'No suitable room is available for this reservation. Change the dates or room type, or free a room.',
            requires_room_selection: true,
            recommendation: recommended.best,
            recommendations: recommended.rooms
          });
        }
        if (chosen.length < bookedRoomCount) {
          return res.status(409).json({
            success: false,
            error: `Only ${chosen.length} of ${bookedRoomCount} booked rooms are available for these dates.`,
            requires_room_selection: true,
            recommendations: recommended.rooms
          });
        }
        targetRoomIds = (roomId ? [roomId] : []).concat(
          chosen.map(item => item.id).filter(id => id !== roomId)
        ).slice(0, bookedRoomCount);
      } else {
        targetRoomIds = [roomId];
      }
    }

    // Every room is checked before anything is written.
    const roomsToCheckIn = [];
    for (const targetRoomId of targetRoomIds) {
      const target = await db.get('SELECT * FROM rooms WHERE id = ? AND property_id = ?', [targetRoomId, req.user.property_id]);
      if (!target) return res.status(404).json({ success: false, error: 'Assigned room does not belong to this property' });
      if (target.operational_status === 'occupied') {
        return res.status(400).json({ success: false, error: `Room ${target.room_number} is already occupied` });
      }
      if (['out_of_order', 'out_of_service', 'blocked'].includes(target.operational_status)) {
        return res.status(409).json({
          success: false,
          error: `Room ${target.room_number} is ${target.operational_status.replace(/_/g, ' ')} and cannot be assigned`
        });
      }
      roomsToCheckIn.push(target);
    }
    if (!roomsToCheckIn.length) {
      return res.status(409).json({ success: false, error: 'Every room on this reservation is already checked in.' });
    }

    const room = roomsToCheckIn[0];
    const checkInTime = new Date().toISOString().replace('T', ' ').substring(0, 19);
    const checkedIn = [];

    await db.transaction(async (conn) => {
      const taxRate = resv.tax_rate || 12.0;
      // The advance belongs to the whole booking. Every booked room must show
      // its equal share on its own bill, so the share is moved to each room
      // folio as that room is checked in.
      const advanceTotal = round2(Number(resv.deposit_paid) || 0);
      const advanceShare = round2(advanceTotal / bookedRoomCount);
      let advanceAllocated = round2(Number(resv.advance_allocated) || 0);

      // Apply the booking discount and additional charges saved on the
      // reservation when the guest checks in, so the folio bill matches the
      // quoted booking total. The discount reduces room rent only, and GST is
      // charged on the discounted room rent.
      const stayNights = isNonOvernight ? 1 : Math.max(1, Math.round(
        (Date.parse(`${resv.check_out_date}T00:00:00Z`) - Date.parse(`${resv.check_in_date}T00:00:00Z`)) / 86400000
      ) || 1);
      let resvSnapshot = {};
      try { resvSnapshot = JSON.parse(resv.tax_snapshot || '{}') || {}; } catch (err) { resvSnapshot = {}; }
      const hasDiscountSplit = resvSnapshot.loyalty_discount !== undefined || resvSnapshot.promotion_discount !== undefined;
      const bookingDiscountRaw = hasDiscountSplit
        ? Number(resvSnapshot.loyalty_discount || 0) + Number(resvSnapshot.promotion_discount || 0)
        : Number(resvSnapshot.discount || 0);
      const roomTotalAll = round2(Number(resv.rate_per_night) * stayNights * bookedRoomCount);
      const appliedBookingDiscount = round2(Math.min(Math.max(0, bookingDiscountRaw), roomTotalAll));
      const perRoomDiscount = round2(appliedBookingDiscount / bookedRoomCount);
      const bookingExtraCharges = Math.max(0, round2(Number(resvSnapshot.additional_charges || 0)));
      const existingStayRow = await conn.get(
        "SELECT COUNT(*) AS count FROM stays WHERE property_id = ? AND reservation_id = ? AND status != 'cancelled'",
        [req.user.property_id, reservation_id]
      );
      let roomIndex = Number(existingStayRow && existingStayRow.count) || 0;
      let extraChargesPosted = roomIndex > 0;

      for (const target of roomsToCheckIn) {
        const roomDiscount = roomIndex === bookedRoomCount - 1
          ? round2(appliedBookingDiscount - perRoomDiscount * (bookedRoomCount - 1))
          : perRoomDiscount;
        roomIndex += 1;
        const discountedRoomTotal = round2(Math.max(0, Number(resv.rate_per_night) * stayNights - roomDiscount));
        const stayNightlyRate = round2(discountedRoomTotal / stayNights);
        // Re-validate inside the write transaction: another device may have
        // occupied this room after the screen was loaded.
        await assertRoomAssignable(conn, {
          propertyId: req.user.property_id,
          roomId: target.id,
          checkIn: resv.check_in_at || resv.check_in_date,
          checkOut: resv.check_out_at || resv.check_out_date,
          excludeReservationId: reservation_id,
          immediate: true,
          requireReady: false
        });

        const stayId = uuidv4();
        const stayNo = `STY-${Date.now().toString().slice(-6)}-${target.room_number}`;
        const folioId = uuidv4();
        const folioNo = `FOL-${target.room_number}-${Date.now().toString().slice(-4)}`;

        const effectiveCheckInTime = isNonOvernight && resv.check_in_at ? resv.check_in_at : checkInTime;
        // Remember the cooling type the guest booked, so the instant edit
        // window can show and change AC / Non-AC on a Both room.
        const bookedAc = pricing.normalizeAcType(resv.ac_preference);
        const stayAc = bookedAc && pricing.capabilitySupports(pricing.roomCapability(target), bookedAc)
          ? bookedAc
          : (pricing.normalizeAcType(target.ac_type) || 'ac');
        await conn.run(
          `INSERT INTO stays (id, stay_number, property_id, reservation_id, room_id, primary_guest_id, check_in_time, expected_check_out, status, nightly_rate, adults, children, checked_in_by,
                              booking_type, expected_check_out_at, hourly_hours, hourly_rate, same_day_rate, ac_preference)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'occupied', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [stayId, stayNo, req.user.property_id, reservation_id, target.id, resv.guest_id, effectiveCheckInTime, resv.check_out_date, stayNightlyRate, adultsPerRoom, childrenPerRoom, req.user.id,
            resvBookingType, isNonOvernight ? resv.check_out_at : null, isNonOvernight ? resv.hourly_hours : null,
            isNonOvernight ? resv.hourly_rate : null, isNonOvernight ? resv.same_day_rate : null, stayAc]
        );

        await conn.run(
          `INSERT INTO folios (id, folio_number, property_id, stay_id, folio_type, status, total_charges, total_payments, balance)
           VALUES (?, ?, ?, ?, 'room', 'open', 0, 0, 0)`,
          [folioId, folioNo, req.user.property_id, stayId]
        );

        const firstNightTax = round2(stayNightlyRate * (taxRate / 100));
        // A Both room prints the cooling type the guest booked and pays for.
        const roomAcLabel = pricing.acLabel(stayAc);
        const roomChargeDescription = isNonOvernight
          ? (resvBookingType === 'hourly'
            ? `Hourly Stay - ${Number(resv.hourly_hours) || 0} hour(s) (${roomAcLabel})`
            : `Same-Day Stay (${roomAcLabel})`)
          : `Night 1 Room Rent (${roomAcLabel})`;
        await conn.run(
          `INSERT INTO folio_entries (id, folio_id, date, department, description, quantity, unit_price, tax_rate, tax_amount, total_amount, created_by, idempotency_key)
           VALUES (?, ?, date('now'), 'room_rent', ?, 1, ?, ?, ?, ?, ?, ?)`,
          [uuidv4(), folioId, roomChargeDescription, stayNightlyRate, taxRate, firstNightTax, round2(stayNightlyRate + firstNightTax), req.user.id, `stay-room-charge:${stayId}`]
        );
        if (!extraChargesPosted && bookingExtraCharges > 0.004) {
          await conn.run(
            `INSERT INTO folio_entries (id, folio_id, date, department, description, quantity, unit_price, tax_rate, tax_amount, total_amount, created_by)
             VALUES (?, ?, date('now'), 'other', 'Additional charges', 1, ?, 0, 0, ?, ?)`,
            [uuidv4(), folioId, bookingExtraCharges, bookingExtraCharges, req.user.id]
          );
          extraChargesPosted = true;
        }

        if (bookedRoomCount > 1) {
          // One equal share per room. The last room takes the rounding
          // remainder so no money is left on the booking after check-in.
          const remainingAdvance = round2(advanceTotal - advanceAllocated);
          const take = round2(Math.min(advanceShare, remainingAdvance));
          if (take > 0) {
            const moved = await allocateAdvanceToFolio(conn, {
              propertyId: req.user.property_id,
              folioId,
              reservationId: reservation_id,
              amount: take,
              roomNumber: target.room_number,
              userId: req.user.id,
              notes: `Advance share of booking for Room ${target.room_number}`
            });
            advanceAllocated = round2(advanceAllocated + moved);
            await conn.run(
              'UPDATE reservations SET advance_allocated = ? WHERE id = ?',
              [advanceAllocated, reservation_id]
            );
          }
        } else {
          // A one-room booking keeps every advance payment on its only folio.
          await conn.run(
            'UPDATE payments SET folio_id = ? WHERE reservation_id = ? AND property_id = ?',
            [folioId, reservation_id, req.user.property_id]
          );
        }

        await conn.run("UPDATE rooms SET operational_status = 'occupied' WHERE id = ? AND property_id = ?", [target.id, req.user.property_id]);

        const marked = await markAllocationCheckedIn(conn, {
          propertyId: req.user.property_id,
          reservationId: reservation_id,
          stayId,
          userId: req.user.id,
          roomId: target.id
        });
        if (!marked) {
          await insertAllocation(conn, {
            propertyId: req.user.property_id,
            reservationId: reservation_id,
            stayId,
            roomId: target.id,
            guestId: resv.guest_id,
            status: 'checked_in',
            userId: req.user.id,
            reason: 'Assigned at check-in'
          });
        }

        const freshStay = await conn.get('SELECT * FROM stays WHERE id = ?', [stayId]);
        await postLocalTaxForStay(conn, property, freshStay, { userId: req.user.id });
        await recalcFolio(conn, folioId);

        checkedIn.push({ stayId, stayNo, roomId: target.id, roomNumber: target.room_number });
      }

      // The reservation is in-house only after every booked room has a stay.
      const remaining = await conn.get(
        "SELECT COUNT(*) AS count FROM room_allocations WHERE property_id = ? AND reservation_id = ? AND allocation_status = 'assigned'",
        [req.user.property_id, reservation_id]
      );
      const firstRoomId = checkedIn[0].roomId;
      await conn.run(
        "UPDATE reservations SET status = 'checked_in', assigned_room_id = COALESCE(assigned_room_id, ?) WHERE id = ? AND property_id = ?",
        [firstRoomId, reservation_id, req.user.property_id]
      );
      if (Number(remaining && remaining.count || 0) > 0) {
        // Some booked rooms are still unassigned; reception is told, but the
        // guests who have arrived keep their rooms.
        await conn.run(
          'UPDATE reservations SET updated_at = CURRENT_TIMESTAMP WHERE id = ? AND property_id = ?',
          [reservation_id, req.user.property_id]
        );
      }
    });

    await logAudit({
      propertyId: req.user.property_id,
      userId: req.user.id,
      action: 'CHECK_IN_RESERVATION',
      entityType: 'stay',
      entityId: checkedIn[0].stayId,
      details: {
        reservation_id,
        room_numbers: checkedIn.map(item => item.roomNumber),
        rooms_checked_in: checkedIn.length
      },
      req
    });

    res.json({
      success: true,
      message: checkedIn.length > 1
        ? `Checked into Rooms ${checkedIn.map(item => item.roomNumber).join(', ')}`
        : `Checked into Room ${room.room_number}`,
      stayId: checkedIn[0].stayId,
      stayNo: checkedIn[0].stayNo,
      stayIds: checkedIn.map(item => item.stayId),
      rooms: checkedIn
    });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// POST /api/v1/stays/walk-in (Instant Walk-In Check In)
router.post('/walk-in', authenticateToken, requireRoles(...STAY_WRITE_ROLES), async (req, res) => {
  try {
    let {
      first_name, last_name, phone, email, id_type, id_number, address, city, state, country,
      room_id, nights, rate_per_night,
      deposit_paid, adults, children, auto_assign = false,
      room_type_id, bed_preference, ac_preference, floor_preference,
      accessibility_required, smoking_preference, amenities_preference,
      guest_id, apply_loyalty, loyalty_override_percent, loyalty_override_reason
    } = req.body;

    if (!first_name || !phone) {
      return res.status(400).json({ success: false, error: 'First name and phone are required' });
    }

    let requestedBookingType;
    try {
      requestedBookingType = bookingTypes.normalizeType(req.body.booking_type || req.body.bookingType, 'overnight');
    } catch (typeErr) {
      return res.status(400).json({ success: false, error: typeErr.message });
    }
    const isNonOvernight = requestedBookingType !== 'overnight';
    const stayNights = isNonOvernight ? 1 : (Number(nights) || 1);
    if (!isNonOvernight) {
      if (!Number.isInteger(stayNights) || stayNights < 1 || stayNights > 365) {
        return res.status(400).json({ success: false, error: 'Nights must be a whole number between 1 and 365' });
      }
      if (rate_per_night !== undefined && rate_per_night !== null && rate_per_night !== ''
        && (!(Number(rate_per_night) > 0) || Number(rate_per_night) > 1000000)) {
        return res.status(400).json({ success: false, error: 'Room rate must be greater than zero' });
      }
    }
    if (deposit_paid !== undefined && !(Number(deposit_paid) >= 0)) {
      return res.status(400).json({ success: false, error: 'Deposit must be zero or greater' });
    }

    const adultCount = Number.isInteger(Number(adults)) && Number(adults) >= 1 ? Number(adults) : 1;
    const childCount = Number.isInteger(Number(children)) && Number(children) >= 0 ? Number(children) : 0;

    const property = await db.get('SELECT * FROM properties WHERE id = ?', [req.user.property_id]);
    if (!property) return res.status(404).json({ success: false, error: 'Property not found' });
    if (isNonOvernight && !bookingTypes.isFeatureEnabled(property, requestedBookingType)) {
      return res.status(403).json({ success: false, error: bookingTypes.assertEnabled(property, requestedBookingType).message });
    }

    const nowIso = new Date().toISOString();
    const nowText = nowIso.slice(0, 19).replace('T', ' ');
    const todayDate = nowIso.slice(0, 10);
    let checkInTime = nowText;
    let checkInAt = null;
    let checkOutAt = null;
    let hourlyHours = null;
    let expectedCheckOut;
    if (isNonOvernight) {
      if (req.body.check_in_at) {
        checkInAt = bookingTypes.toSqlTimestamp(req.body.check_in_at);
      } else {
        const datePart = bookingTypes.validDate(req.body.check_in_date) || todayDate;
        const timePart = req.body.check_in_time || nowText.slice(11, 16);
        checkInAt = bookingTypes.toSqlTimestamp(bookingTypes.combineDateTime(datePart, timePart));
      }
      if (!checkInAt) return res.status(400).json({ success: false, error: 'Enter a valid booking start date and time' });
      checkInTime = checkInAt;
      if (requestedBookingType === 'hourly') {
        const rawHours = req.body.hourly_hours !== undefined ? req.body.hourly_hours : req.body.hours;
        const derived = req.body.check_out_at ? bookingTypes.minutesBetween(checkInAt, req.body.check_out_at) / 60 : NaN;
        hourlyHours = Number.isFinite(Number(rawHours)) && rawHours !== '' && rawHours !== null && rawHours !== undefined ? Number(rawHours) : derived;
        if (!Number.isFinite(hourlyHours) || hourlyHours <= 0) {
          return res.status(400).json({ success: false, error: 'Enter the number of hours for an hourly booking.' });
        }
        checkOutAt = req.body.check_out_at ? bookingTypes.toSqlTimestamp(req.body.check_out_at) : bookingTypes.addMinutes(checkInAt, hourlyHours * 60);
      } else {
        checkOutAt = req.body.check_out_at ? bookingTypes.toSqlTimestamp(req.body.check_out_at) : null;
        expectedCheckOut = bookingTypes.dateOf(checkInAt);
      }
      expectedCheckOut = requestedBookingType === 'same_day' ? bookingTypes.dateOf(checkInAt) : bookingTypes.dateOf(checkOutAt);
    } else {
      const expDate = new Date();
      expDate.setDate(expDate.getDate() + stayNights);
      expectedCheckOut = expDate.toISOString().slice(0, 10);
    }

    if (!room_id) {
      const recommended = await recommendRooms(db, req.user.property_id, {
        check_in: isNonOvernight ? checkInTime : checkInTime.slice(0, 10),
        check_out: isNonOvernight ? (checkOutAt || bookingTypes.addMinutes(checkInAt, 24 * 60)) : expectedCheckOut,
        room_type_id,
        adults: adultCount,
        children: childCount,
        bed_preference,
        ac_preference,
        floor_preference,
        accessibility_required: Boolean(accessibility_required),
        smoking_preference,
        amenities_preference,
        max_rate: Number(rate_per_night),
        immediate: true,
        limit: 5
      });
      const shouldAuto = Boolean(auto_assign) || String(property.room_assignment_mode || '') === 'auto' || Boolean(Number(property.auto_assign_on_checkin));
      if (!recommended.best || !shouldAuto) {
        return res.status(409).json({
          success: false,
          error: recommended.best
            ? 'Confirm the recommended room or choose another available room.'
            : 'No suitable room is available for these guest requirements and dates.',
          requires_room_selection: true,
          recommendation: recommended.best,
          recommendations: recommended.rooms
        });
      }
      room_id = recommended.best.id;
      rate_per_night = rate_per_night || recommended.best.rate;
    }

    const room = await db.get(
      `SELECT r.*, rt.name AS room_type_name, rt.tax_rate, rt.max_occupancy, rt.extra_adult_rate,
              rt.ac_pricing_enabled, rt.ac_sale_mode, rt.ac_base_rate, rt.non_ac_base_rate,
              rt.hourly_rate, rt.same_day_rate
       FROM rooms r JOIN room_types rt ON r.room_type_id = rt.id
       WHERE r.id = ? AND r.property_id = ?`,
      [room_id, req.user.property_id]
    );
    if (!room) return res.status(404).json({ success: false, error: 'Room not found for this property' });
    let nonOvernight = null;
    if (isNonOvernight) {
      try {
        nonOvernight = bookingTypes.normalizeNonOvernightRequest(property, room, {
          ...req.body,
          check_in_at: checkInAt,
          hours: req.body.hourly_hours !== undefined ? req.body.hourly_hours : req.body.hours
        });
        // Staff can type a manual room rate. Auto-filled form rates keep the
        // server tariff.
        if (req.body.rate_is_auto !== true) {
          const manualRate = req.body.rate_per_night !== undefined ? req.body.rate_per_night : req.body.manual_rate;
          nonOvernight = bookingTypes.applyManualRoomRate(property, room, nonOvernight, manualRate);
        }
      } catch (typeErr) {
        return res.status(typeErr.statusCode || 400).json({ success: false, error: typeErr.message });
      }
      checkInTime = nonOvernight.start_at;
      checkOutAt = nonOvernight.end_at;
      hourlyHours = nonOvernight.booking_type === 'hourly' ? nonOvernight.hours : null;
      expectedCheckOut = nonOvernight.check_out_date;
    }
    // A room set to Both can be sold as AC or as Non-AC. Only a room fixed to
    // the other type is refused, so a Both room never loses the guest's choice.
    const roomAc = pricing.normalizeAcType(room.ac_type) || 'ac';
    const requestedAc = pricing.normalizeAcType(ac_preference);
    const supportsRequested = requestedAc
      ? pricing.capabilitySupports(pricing.roomCapability(room), requestedAc)
      : false;
    if (requestedAc && !supportsRequested) {
      return res.status(409).json({
        success: false,
        error: `Room ${room.room_number} is ${pricing.capabilityLabel(pricing.roomCapability(room))}, not ${pricing.acLabel(requestedAc)}. Choose a matching room.`
      });
    }
    // The cooling type the guest chose decides the price of a Both room.
    const sellingAc = supportsRequested ? requestedAc : roomAc;
    if (nonOvernight) {
      // Server tariff, or the staff manual rate applied above, is the room charge.
      rate_per_night = nonOvernight.charge.room_amount;
    } else {
      // The physical room decides the cooling type; the category decides the
      // price. A browser-supplied rate is ignored once variant pricing is on.
      const walkInRules = await pricing.loadRateRules(db, req.user.property_id, room.room_type_id);
      const walkInType = await db.get('SELECT * FROM room_types WHERE id = ? AND property_id = ?', [room.room_type_id, req.user.property_id]);
      const walkInDemand = walkInType
        ? await demandPricing.quoteContext(
          req.user.property_id, walkInType, sellingAc, checkInTime.slice(0, 10), expectedCheckOut
        )
        : null;
      const walkInQuote = pricing.quote(room, {
        acType: sellingAc,
        checkIn: checkInTime.slice(0, 10),
        checkOut: expectedCheckOut,
        rooms: 1,
        adults: adultCount,
        children: childCount,
        rules: walkInRules,
        demand: walkInDemand
      });
      if (walkInQuote.stop_sell) {
        return res.status(409).json({ success: false, error: `This room is closed for sale on ${walkInQuote.stop_sell_dates.join(', ')}` });
      }
      // A rate typed by the desk is a deliberate room rate and is kept. The
      // server quote is only the fallback when the field is empty, so a Both
      // room always starts at its own published rate.
      const typedRate = Number(rate_per_night);
      if (typedRate > 1000000) {
        return res.status(400).json({ success: false, error: 'Room rate must be 10,00,000 or less' });
      }
      const useAutoRate = req.body.rate_is_auto === true || !(typedRate > 0);
      rate_per_night = useAutoRate ? walkInQuote.rate_per_night : typedRate;
      if (!(Number(rate_per_night) > 0)) {
        return res.status(400).json({ success: false, error: 'A valid room rate is required' });
      }
    }
    if (room.operational_status === 'occupied') {
      return res.status(400).json({ success: false, error: `Room ${room.room_number} is already occupied` });
    }
    if (['out_of_order', 'out_of_service', 'blocked'].includes(room.operational_status)) {
      return res.status(409).json({ success: false, error: `Room ${room.room_number} is ${room.operational_status.replace(/_/g, ' ')}` });
    }

    // Repeat guest recognition. An existing guest_id must belong to this
    // property. A typed nightly rate is preserved unless loyalty is explicitly
    // applied; the discount is stored in the audit trail either way.
    let existingGuest = null;
    if (guest_id) {
      existingGuest = await db.get('SELECT * FROM guests WHERE id = ? AND property_id = ?', [guest_id, req.user.property_id]);
      if (!existingGuest) return res.status(400).json({ success: false, error: 'Guest does not belong to this hotel' });
    }
    const originalRate = Number(rate_per_night);
    let walkInLoyalty = { eligible: false, discount_amount: 0, loyalty_tier: null, reason: existingGuest ? 'loyalty_off' : 'new_guest' };
    let walkInDiscount = 0;
    let loyaltyProfile = null;
    let loyaltySettings = null;
    let overrideUsed = false;
    if (existingGuest) {
      loyaltyProfile = await loyalty.getGuestLoyaltyProfile(req.user.property_id, existingGuest.id);
      loyaltySettings = loyaltyProfile ? loyaltyProfile.settings : await loyalty.getSettings(req.user.property_id);
      if (apply_loyalty === true && loyaltySettings.enabled && loyaltyProfile) {
        walkInLoyalty = loyalty.calculateDiscount(loyaltyProfile, loyaltySettings, {
          roomTotal: round2(originalRate * stayNights), nights: stayNights, rooms: 1,
          roomTypeId: room.room_type_id, channel: 'walk_in', checkIn: checkInTime.slice(0, 10)
        });
        walkInDiscount = walkInLoyalty.discount_amount || 0;
      }
      if (loyalty_override_percent !== undefined && loyalty_override_percent !== null && loyalty_override_percent !== '') {
        if (!loyaltySettings.allow_manual_override || !APPROVER_ROLES.includes(req.user.role)) {
          return res.status(403).json({ success: false, error: 'Manual loyalty discount override is not allowed for this user.' });
        }
        const percent = Number(loyalty_override_percent);
        if (!Number.isFinite(percent) || percent < 0 || percent > 100) {
          return res.status(400).json({ success: false, error: 'Override discount percent must be between 0 and 100.' });
        }
        const override = loyalty.combineDiscounts({
          roomTotal: round2(originalRate * stayNights), nights: stayNights, rooms: 1,
          loyaltyAmount: round2(originalRate * stayNights) * (percent / 100), otherAmount: 0, settings: loyaltySettings
        });
        walkInDiscount = override.loyalty_discount;
        walkInLoyalty = { ...walkInLoyalty, eligible: walkInDiscount > 0, discount_amount: walkInDiscount, applied_percent: percent, reason: 'manual_override', loyalty_tier: walkInLoyalty.loyalty_tier || 'Manual override' };
        overrideUsed = true;
      }
      if (walkInDiscount > 0) {
        const discountedTotal = Math.max(0, round2(originalRate * stayNights) - walkInDiscount);
        const nextNightly = round2(discountedTotal / stayNights);
        if (nextNightly > 0) rate_per_night = nextNightly;
      }
    }
    const guestId = existingGuest ? existingGuest.id : uuidv4();
    const stayId = uuidv4();
    const stayNo = `STY-WLK-${Date.now().toString().slice(-6)}-${room.room_number}`;
    const folioId = uuidv4();
    const folioNo = `FOL-${room.room_number}-${Date.now().toString().slice(-4)}`;

    await db.transaction(async (conn) => {
      await assertRoomAssignable(conn, {
        propertyId: req.user.property_id,
        roomId: room_id,
        checkIn: isNonOvernight ? checkInTime : checkInTime.slice(0, 10),
        checkOut: isNonOvernight ? checkOutAt : expectedCheckOut,
        immediate: true,
        requireReady: false
      });

      // 1. Use the recognised guest profile, or create a new guest. The
      // address is optional, but a walk-in can give it, so the guest record
      // and the GST bill carry the real billing address.
      if (!existingGuest) {
        await conn.run(
          `INSERT INTO guests (id, property_id, first_name, last_name, phone, email, id_type, id_number, address, city, state, country)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            guestId, req.user.property_id, first_name, last_name || null, phone, email || null,
            id_type || null, id_number || null,
            String(address || '').trim().slice(0, 300) || null,
            String(city || '').trim().slice(0, 80) || null,
            String(state || '').trim().slice(0, 80) || null,
            String(country || '').trim().slice(0, 80) || 'India'
          ]
        );
      }

      // 2. Create Stay
      await conn.run(
        `INSERT INTO stays (id, stay_number, property_id, room_id, primary_guest_id, check_in_time, expected_check_out, status, nightly_rate, adults, children, checked_in_by,
                            booking_type, expected_check_out_at, hourly_hours, hourly_rate, same_day_rate, ac_preference)
         VALUES (?, ?, ?, ?, ?, ?, ?, 'occupied', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [stayId, stayNo, req.user.property_id, room_id, guestId, checkInTime, expectedCheckOut, rate_per_night, adultCount, childCount, req.user.id,
          requestedBookingType, isNonOvernight ? checkOutAt : null, hourlyHours,
          isNonOvernight && requestedBookingType === 'hourly' && nonOvernight ? nonOvernight.hourly_rate : null,
          isNonOvernight && requestedBookingType === 'same_day' && nonOvernight ? nonOvernight.same_day_rate : null, sellingAc]
      );

      // 3. Create Folio & post initial charge
      const taxRate = room.tax_rate || 12.0;
      const deposit = Number(deposit_paid) || 0;

      await conn.run(
        `INSERT INTO folios (id, folio_number, property_id, stay_id, folio_type, status, total_charges, total_payments, balance)
         VALUES (?, ?, ?, ?, 'room', 'open', 0, 0, 0)`,
        [folioId, folioNo, req.user.property_id, stayId]
      );

      const firstNightTax = round2(Number(rate_per_night) * (taxRate / 100));
      const walkInAcLabel = pricing.acLabel(sellingAc);
      const walkInChargeLabel = isNonOvernight
        ? (requestedBookingType === 'hourly'
          ? `Hourly Stay - ${Number(hourlyHours) || 0} hour(s) (${walkInAcLabel})`
          : `Same-Day Stay (${walkInAcLabel})`)
        : `Night 1 Room Rent (${walkInAcLabel})`;
      await conn.run(
        `INSERT INTO folio_entries (id, folio_id, date, department, description, quantity, unit_price, tax_rate, tax_amount, total_amount, created_by, idempotency_key)
         VALUES (?, ?, date('now'), 'room_rent', ?, 1, ?, ?, ?, ?, ?, ?)`,
        [uuidv4(), folioId, walkInChargeLabel, rate_per_night, taxRate, firstNightTax, round2(Number(rate_per_night) + firstNightTax), req.user.id, `stay-room-charge:${stayId}`]
      );

      if (deposit > 0) {
        // The receipt series is shared by every money entry, so a walk-in
        // deposit can never repeat a number that is already in use.
        const receiptNo = await nextDocumentNumber(conn, req.user.property_id, 'advance_receipt');
        await conn.run(
          `INSERT INTO payments (id, receipt_number, property_id, folio_id, amount, payment_method, payment_type, cashier_id, notes)
           VALUES (?, ?, ?, ?, ?, 'cash', 'advance_deposit', ?, 'Walk-in initial deposit')`,
          [uuidv4(), receiptNo, req.user.property_id, folioId, deposit, req.user.id]
        );
      }

      // 4. Update room to occupied and record the allocation history.
      await conn.run("UPDATE rooms SET operational_status = 'occupied' WHERE id = ? AND property_id = ?", [room_id, req.user.property_id]);
      await insertAllocation(conn, {
        propertyId: req.user.property_id,
        stayId,
        roomId: room_id,
        guestId,
        status: 'checked_in',
        userId: req.user.id,
        reason: auto_assign ? 'Automatic walk-in assignment' : 'Walk-in assignment'
      });

      const freshStay = await conn.get('SELECT * FROM stays WHERE id = ?', [stayId]);
      await postLocalTaxForStay(conn, property, freshStay, { userId: req.user.id });
      await recalcFolio(conn, folioId);
    });

    try {
      await loyalty.recordAudit(req.user.property_id, {
        guest_id: guestId, stay_id: stayId, booking_channel: 'walk_in',
        loyalty_tier: walkInLoyalty.loyalty_tier || null,
        completed_stays_at_quote: loyaltyProfile ? loyaltyProfile.completed_stays : 0,
        completed_nights_at_quote: loyaltyProfile ? loyaltyProfile.completed_nights : 0,
        lifetime_revenue_at_quote: loyaltyProfile ? loyaltyProfile.lifetime_revenue : 0,
        base_room_amount: round2(originalRate * stayNights), extra_guest_charges: 0,
        loyalty_discount: walkInDiscount, final_room_amount: round2(originalRate * stayNights - walkInDiscount),
        taxable_amount: round2(originalRate * stayNights - walkInDiscount),
        staff_id: req.user.id, override_reason: overrideUsed ? String(loyalty_override_reason || '').slice(0, 300) : null,
        breakdown: { original_rate: originalRate, final_rate: rate_per_night, nights: stayNights, loyalty: walkInLoyalty }
      });
    } catch (auditErr) {
      console.warn('Loyalty audit could not be saved:', auditErr.message);
    }

    await logAudit({
      propertyId: req.user.property_id,
      userId: req.user.id,
      action: 'WALK_IN_CHECK_IN',
      entityType: 'stay',
      entityId: stayId,
      details: { room_number: room.room_number, guest: first_name, guest_id: guestId, loyalty_discount: walkInDiscount },
      req
    });

    res.json({
      success: true,
      message: `Walk-in check-in complete for Room ${room.room_number}`,
      stayId,
      stayNo,
      room: { id: room.id, room_number: room.room_number },
      loyalty: {
        eligible: Boolean(walkInLoyalty.eligible), loyalty_tier: walkInLoyalty.loyalty_tier || null,
        discount_amount: walkInDiscount, discount_type: walkInLoyalty.discount_type || 'percent',
        discount_value: walkInLoyalty.discount_value || 0, original_rate: originalRate,
        final_rate: rate_per_night, reason: walkInLoyalty.reason || null, override: overrideUsed
      },
      housekeeping_warning: !['clean', 'inspected'].includes(room.housekeeping_status)
        ? `Room ${room.room_number} is ${String(room.housekeeping_status).replace(/_/g, ' ')}; housekeeping should complete it.`
        : null
    });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// ---------------------------------------------------------------
// Instant walk-in booking edit (Admin / General Manager only)
// Works only after check-in and only when the edit option is on.
// ---------------------------------------------------------------
const BOOKING_EDIT_ROLES = ['admin', 'general_manager'];

async function instantEditAllowed(req, res) {
  const property = await db.get('SELECT booking_edit_enabled FROM properties WHERE id = ?', [req.user.property_id]);
  if (!Number(property && property.booking_edit_enabled)) {
    res.status(403).json({ success: false, error: 'Booking edit option is disabled in Settings.' });
    return false;
  }
  return true;
}

router.get('/:id/edit-info', authenticateToken, requireRoles(...BOOKING_EDIT_ROLES), async (req, res) => {
  try {
    if (!(await instantEditAllowed(req, res))) return;
    const stay = await db.get(
      `SELECT s.*, r.room_number, r.room_type_id, r.ac_type, r.cooling_capability, rt.name AS room_type_name, rt.tax_rate,
              g.first_name AS guest_first_name, g.last_name AS guest_last_name,
              g.phone AS guest_phone, g.email AS guest_email,
              f.id AS folio_id, f.folio_number
       FROM stays s
       JOIN rooms r ON r.id = s.room_id
       JOIN room_types rt ON rt.id = r.room_type_id
       JOIN guests g ON g.id = s.primary_guest_id
       LEFT JOIN folios f ON f.stay_id = s.id
       WHERE s.id = ? AND s.property_id = ?
       ORDER BY f.created_at DESC LIMIT 1`,
      [req.params.id, req.user.property_id]
    );
    if (!stay) return res.status(404).json({ success: false, error: 'Stay not found for this property' });
    if (stay.status !== 'occupied') return res.status(400).json({ success: false, error: 'Only an occupied stay can be edited here' });
    if (stay.reservation_id || stay.group_room_reservation_id) {
      return res.status(400).json({ success: false, error: 'This is a reservation stay. Edit the reservation before check-in, or use room move / extend after check-in.' });
    }
    if (!pricing.normalizeAcType(stay.ac_preference)) {
      stay.ac_preference = pricing.normalizeAcType(stay.ac_type) || 'ac';
    }
    const rooms = await db.all(
      `SELECT r.id, r.room_number, r.room_type_id, r.ac_type, r.cooling_capability, rt.name AS room_type_name,
              r.operational_status, r.housekeeping_status,
              (SELECT s2.id FROM stays s2 WHERE s2.room_id = r.id AND s2.status = 'occupied' LIMIT 1) AS occupied_stay_id
       FROM rooms r JOIN room_types rt ON rt.id = r.room_type_id
       WHERE r.property_id = ? ORDER BY r.room_number ASC`,
      [req.user.property_id]
    );
    res.json({ success: true, stay, rooms });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

router.patch('/:id/edit', authenticateToken, requireRoles(...BOOKING_EDIT_ROLES), async (req, res) => {
  try {
    if (!(await instantEditAllowed(req, res))) return;
    const stay = await db.get(
      `SELECT s.*, r.room_number, r.room_type_id, g.first_name AS guest_first_name,
              g.last_name AS guest_last_name, g.phone AS guest_phone, g.email AS guest_email
       FROM stays s JOIN rooms r ON r.id = s.room_id JOIN guests g ON g.id = s.primary_guest_id
       WHERE s.id = ? AND s.property_id = ?`,
      [req.params.id, req.user.property_id]
    );
    if (!stay) return res.status(404).json({ success: false, error: 'Stay not found for this property' });
    if (stay.status !== 'occupied') return res.status(400).json({ success: false, error: 'Only an occupied stay can be edited' });
    if (stay.reservation_id || stay.group_room_reservation_id) {
      return res.status(400).json({ success: false, error: 'This is a reservation stay. Edit the reservation before check-in, or use room move / extend after check-in.' });
    }

    const targetRoomId = req.body.room_id || stay.room_id;
    const targetRoom = await db.get(
      `SELECT r.*, rt.name AS room_type_name FROM rooms r
       JOIN room_types rt ON rt.id = r.room_type_id
       WHERE r.id = ? AND r.property_id = ?`,
      [targetRoomId, req.user.property_id]
    );
    if (!targetRoom) return res.status(404).json({ success: false, error: 'Room not found for this property' });
    let effectiveAc;
    if (req.body.ac_preference !== undefined && req.body.ac_preference !== null && String(req.body.ac_preference).trim() !== '') {
      const wantedAc = pricing.normalizeAcType(req.body.ac_preference);
      if (!wantedAc) return res.status(400).json({ success: false, error: 'AC / Non-AC must be AC or Non-AC' });
      if (!pricing.capabilitySupports(pricing.roomCapability(targetRoom), wantedAc)) {
        return res.status(409).json({
          success: false,
          error: `Room ${targetRoom.room_number} is ${pricing.capabilityLabel(pricing.roomCapability(targetRoom))}, not ${pricing.acLabel(wantedAc)}. Choose a matching room.`
        });
      }
      effectiveAc = wantedAc;
    } else {
      const savedAc = pricing.normalizeAcType(stay.ac_preference);
      effectiveAc = savedAc && pricing.capabilitySupports(pricing.roomCapability(targetRoom), savedAc)
        ? savedAc
        : (pricing.normalizeAcType(targetRoom.ac_type) || 'ac');
    }

    const checkInDate = String(req.body.check_in_date || String(stay.check_in_time).slice(0, 10)).slice(0, 10);
    const checkOutDate = String(req.body.check_out_date || req.body.expected_check_out || stay.expected_check_out).slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(checkInDate) || !/^\d{4}-\d{2}-\d{2}$/.test(checkOutDate) || checkOutDate <= checkInDate) {
      return res.status(400).json({ success: false, error: 'Check-out date must be after check-in date' });
    }
    const nightlyRate = req.body.nightly_rate !== undefined ? Number(req.body.nightly_rate) : Number(stay.nightly_rate);
    if (!(nightlyRate > 0) || nightlyRate > 1000000) {
      return res.status(400).json({ success: false, error: 'Room rate must be greater than zero and 10,00,000 or less' });
    }
    const roomId = targetRoomId;
    const guestData = req.body.guest_data || {};
    if (guestData.first_name !== undefined && !String(guestData.first_name || '').trim()) {
      return res.status(400).json({ success: false, error: 'Guest first name is required' });
    }
    if (guestData.phone !== undefined && !String(guestData.phone || '').trim()) {
      return res.status(400).json({ success: false, error: 'Guest phone is required' });
    }

    const result = await db.transaction(async (conn) => {
      const property = await conn.get('SELECT * FROM properties WHERE id = ?', [req.user.property_id]);
      const guestUpdates = [];
      const guestParams = [];
      const addGuest = (column, value) => { guestUpdates.push(`${column} = ?`); guestParams.push(value); };
      if (guestData.first_name !== undefined) addGuest('first_name', String(guestData.first_name || '').trim());
      if (guestData.last_name !== undefined) addGuest('last_name', String(guestData.last_name || '').trim() || null);
      if (guestData.phone !== undefined) addGuest('phone', String(guestData.phone || '').trim());
      if (guestData.email !== undefined) addGuest('email', String(guestData.email || '').trim() || null);
      if (guestUpdates.length) {
        await conn.run(
          `UPDATE guests SET ${guestUpdates.join(', ')} WHERE id = ? AND property_id = ?`,
          [...guestParams, stay.primary_guest_id, req.user.property_id]
        );
      }

      const originalTime = String(stay.check_in_time || '').slice(10, 19) || ' 00:00:00';
      await conn.run(
        `UPDATE stays SET check_in_time = ?, expected_check_out = ?, nightly_rate = ?, ac_preference = ? WHERE id = ? AND property_id = ?`,
        [`${checkInDate}${originalTime}`, checkOutDate, nightlyRate, effectiveAc, stay.id, req.user.property_id]
      );

      if (roomId !== stay.room_id) {
        await transferStayRoom(conn, {
          propertyId: req.user.property_id,
          stayId: stay.id,
          newRoomId: roomId,
          userId: req.user.id,
          reason: 'Edited instant walk-in booking',
          property
        });
      }

      const folio = await conn.get('SELECT id FROM folios WHERE stay_id = ? ORDER BY created_at DESC LIMIT 1', [stay.id]);
      if (folio) {
        const finalRoom = await conn.get(
          `SELECT rt.tax_rate FROM rooms r JOIN room_types rt ON rt.id = r.room_type_id WHERE r.id = ?`,
          [roomId]
        );
        const taxRate = Number(finalRoom && finalRoom.tax_rate) || 12;
        const nights = Math.max(1, Math.round((new Date(`${checkOutDate}T00:00:00Z`) - new Date(`${checkInDate}T00:00:00Z`)) / 86400000));
        await conn.run("DELETE FROM folio_entries WHERE folio_id = ? AND department = 'room_rent'", [folio.id]);
        await conn.run("DELETE FROM folio_entries WHERE folio_id = ? AND department = 'local_tax' AND reference_id = ?", [folio.id, stay.id]);
        for (let index = 0; index < nights; index += 1) {
          const day = new Date(`${checkInDate}T00:00:00Z`);
          day.setUTCDate(day.getUTCDate() + index);
          const nightDate = day.toISOString().slice(0, 10);
          const taxAmount = round2(nightlyRate * (taxRate / 100));
          await conn.run(
            `INSERT INTO folio_entries
             (id, folio_id, date, department, description, quantity, unit_price, tax_rate, tax_amount, total_amount, created_by)
             VALUES (?, ?, ?, 'room_rent', ?, 1, ?, ?, ?, ?, ?)`,
            [uuidv4(), folio.id, nightDate, `Room rent - Night ${index + 1} (${pricing.acLabel(effectiveAc)})`, nightlyRate, taxRate, taxAmount, round2(nightlyRate + taxAmount), req.user.id]
          );
        }
        const freshStay = await conn.get('SELECT * FROM stays WHERE id = ?', [stay.id]);
        await postLocalTaxForStay(conn, property, freshStay, { userId: req.user.id, nights });
        await recalcFolio(conn, folio.id);
      }
      return conn.get(
        `SELECT s.*, r.room_number, g.first_name || ' ' || COALESCE(g.last_name, '') AS guest_name,
                g.phone AS guest_phone, g.email AS guest_email
         FROM stays s JOIN rooms r ON r.id = s.room_id JOIN guests g ON g.id = s.primary_guest_id
         WHERE s.id = ?`,
        [stay.id]
      );
    });

    await logAudit({
      propertyId: req.user.property_id,
      userId: req.user.id,
      action: 'EDIT_INSTANT_BOOKING',
      entityType: 'stay',
      entityId: stay.id,
      beforeValue: {
        check_in_time: stay.check_in_time, expected_check_out: stay.expected_check_out,
        room_id: stay.room_id, nightly_rate: stay.nightly_rate, ac_preference: stay.ac_preference,
        guest_first_name: stay.guest_first_name, guest_last_name: stay.guest_last_name
      },
      afterValue: {
        check_in_time: result.check_in_time, expected_check_out: result.expected_check_out,
        room_id: result.room_id, nightly_rate: result.nightly_rate, ac_preference: result.ac_preference,
        guest_name: result.guest_name
      },
      req
    });
    res.json({ success: true, message: 'Instant booking updated', stay: result });
  } catch (err) {
    res.status(err.statusCode || 400).json({ success: false, error: err.message });
  }
});

// ---------------------------------------------------------------
// Checkout bill preview, confirmation, invoice and final checkout
// ---------------------------------------------------------------
const CHECKOUT_ROLES = ['admin', 'general_manager', 'front_desk', 'cashier'];

router.get('/:id/checkout-preview', authenticateToken, requireRoles(...CHECKOUT_ROLES), async (req, res) => {
  try {
    const preview = await buildCheckoutPreview(db, req.params.id, req.user.property_id, {
      checkout_date: req.query.checkout_date || null,
      billing_mode: req.query.gst_mode || 'with_gst'
    });
    if (!preview) return res.status(404).json({ success: false, error: 'Stay not found for this property' });
    res.json({ success: true, preview });
  } catch (err) {
    res.status(400).json({ success: false, error: err.message });
  }
});

// POST /api/v1/stays/:id/discount — checkout discount on room rent.
// The discount is a negative folio entry, so the final bill and tax invoice
// print it as its own line. It never changes GST already charged on extras.
router.post('/:id/discount', authenticateToken, requireRoles(...CHECKOUT_ROLES), async (req, res) => {
  try {
    const stay = await db.get(
      `SELECT s.*, f.id AS folio_id, f.status AS folio_status, r.room_number
       FROM stays s
       JOIN rooms r ON s.room_id = r.id
       JOIN folios f ON f.stay_id = s.id
       WHERE s.id = ? AND s.property_id = ?
       ORDER BY f.created_at DESC LIMIT 1`,
      [req.params.id, req.user.property_id]
    );
    if (!stay) return res.status(404).json({ success: false, error: 'Stay not found for this property' });
    if (stay.status === 'checked_out') return res.status(400).json({ success: false, error: 'This stay is already checked out' });
    if (stay.folio_status === 'closed') return res.status(400).json({ success: false, error: 'The guest folio is already closed' });

    const reason = String(req.body.reason || '').trim().slice(0, 200);
    const percent = Math.max(0, Math.min(100, Number(req.body.percent) || 0));
    const inputAmount = Math.max(0, Number(req.body.amount) || 0);
    if (!(percent > 0) && !(inputAmount > 0)) {
      return res.status(400).json({ success: false, error: 'Enter a discount amount or percentage' });
    }

    const result = await db.transaction(async (conn) => {
      await postStayRoomNights(conn, { stay, userId: req.user.id, checkoutDate: req.body.checkout_date || null });
      const entries = await conn.all('SELECT * FROM folio_entries WHERE folio_id = ?', [stay.folio_id]);
      const roomNet = round2(entries
        .filter(e => e.department === 'room_rent')
        .reduce((sum, e) => sum + Number(e.quantity) * Number(e.unit_price), 0));
      const used = round2(entries
        .filter(e => e.department === 'discount' && e.reference_type === 'checkout_discount')
        .reduce((sum, e) => sum + Math.abs(Number(e.total_amount) || 0), 0));
      let wanted = inputAmount > 0 ? inputAmount : round2(roomNet * (percent / 100));
      wanted = round2(Math.min(Math.max(0, wanted), Math.max(0, roomNet - used)));
      if (!(wanted > 0.004)) {
        throw new Error('The discount cannot be more than the room rent still open on this bill');
      }
      await conn.run(
        `INSERT INTO folio_entries
         (id, folio_id, date, department, description, quantity, unit_price, tax_rate, tax_amount,
          total_amount, reference_type, created_by)
         VALUES (?, ?, date('now'), 'discount', ?, 1, ?, 0, 0, ?, 'checkout_discount', ?)`,
        [
          uuidv4(), stay.folio_id,
          'Discount',
          -wanted, -wanted, req.user.id
        ]
      );
      await recalcFolio(conn, stay.folio_id);
      return { amount: wanted };
    });

    await logAudit({
      propertyId: req.user.property_id,
      userId: req.user.id,
      action: 'CHECKOUT_DISCOUNT',
      entityType: 'stay',
      entityId: req.params.id,
      details: { room_number: stay.room_number, discount: result.amount, percent, reason },
      req
    });

    const preview = await buildCheckoutPreview(db, req.params.id, req.user.property_id, {
      checkout_date: req.body.checkout_date || null,
      billing_mode: req.body.billing_mode || 'with_gst'
    });
    res.json({
      success: true,
      message: `Discount ₹${result.amount.toFixed(2)} applied to Room ${stay.room_number}`,
      billing_mode: preview.billing_mode,
      discount_amount: result.amount,
      preview
    });
  } catch (err) {
    res.status(400).json({ success: false, error: err.message });
  }
});

router.post('/:id/checkout-preview/confirm', authenticateToken, requireRoles(...CHECKOUT_ROLES), async (req, res) => {
  try {
    const stay = await db.get(
      "SELECT * FROM stays WHERE id = ? AND property_id = ? AND status = 'occupied'",
      [req.params.id, req.user.property_id]
    );
    if (!stay) return res.status(404).json({ success: false, error: 'Active stay not found for this property' });
    const property = await db.get('SELECT * FROM properties WHERE id = ?', [req.user.property_id]);
    const checkoutDate = req.body.checkout_date || null;

    const result = await db.transaction(async (conn) => {
      // Catch up the room nights and local tax this stay is actually billed for.
      await postStayRoomNights(conn, { stay, userId: req.user.id, checkoutDate });
      await postLocalTaxForStay(conn, property, stay, {
        userId: req.user.id,
        nights: billableNights(stay, checkoutDate)
      });
      if (gstin.hasAnyBillingValue(req.body)) {
        const folioRow = await conn.get('SELECT id FROM folios WHERE stay_id = ? ORDER BY created_at DESC LIMIT 1', [req.params.id]);
        if (folioRow) await gstin.applyCheckoutBilling(conn, { propertyId: req.user.property_id, folioId: folioRow.id, input: req.body, userId: req.user.id });
      }
      const requestedMode = requestedBillingMode(req.body.billing_mode);
      if (requestedMode === 'without_gst' || requestedMode === 'including_gst') {
        const folioRow = await conn.get('SELECT id FROM folios WHERE stay_id = ? ORDER BY created_at DESC LIMIT 1', [req.params.id]);
        if (!folioRow) throw new Error('Active folio not found');
        if (requestedMode === 'without_gst') {
          await applyWithoutGstAdjustment(conn, {
            propertyId: req.user.property_id, folioId: folioRow.id, stayId: req.params.id, userId: req.user.id
          });
        } else {
          await applyIncludingGstAdjustment(conn, {
            propertyId: req.user.property_id, folioId: folioRow.id, stayId: req.params.id, userId: req.user.id
          });
        }
      }
      const preview = await buildCheckoutPreview(conn, req.params.id, req.user.property_id, {
        checkout_date: checkoutDate,
        billing_mode: req.body.billing_mode || 'with_gst'
      });
      if (!preview) throw new Error('Stay not found');
      const snapshot = await confirmCheckoutPreview(conn, {
        propertyId: req.user.property_id,
        stayId: req.params.id,
        preview,
        userId: req.user.id,
        notes: req.body.notes || null
      });
      return { snapshot, preview };
    });

    await logAudit({
      propertyId: req.user.property_id,
      userId: req.user.id,
      action: 'CONFIRM_CHECKOUT_BILL',
      entityType: 'stay',
      entityId: req.params.id,
      details: {
        snapshot_id: result.snapshot.id,
        billing_mode: result.preview.billing_mode || 'with_gst',
        total_charges: result.preview.totals.gross_charges,
        total_payments: result.preview.totals.total_payments,
        balance: result.preview.totals.balance,
        room_number: result.preview.stay.room_number
      },
      req
    });

    res.json({
      success: true,
      message: 'Bill preview confirmed. You can now issue the final invoice and check out.',
      snapshot_id: result.snapshot.id,
      preview: result.preview
    });
  } catch (err) {
    res.status(400).json({ success: false, error: err.message });
  }
});

router.post('/:id/invoice', authenticateToken, requireRoles(...CHECKOUT_ROLES), async (req, res) => {
  try {
    const stay = await db.get(
      `SELECT s.*, f.id AS folio_id FROM stays s LEFT JOIN folios f ON f.stay_id = s.id
       WHERE s.id = ? AND s.property_id = ?`,
      [req.params.id, req.user.property_id]
    );
    if (!stay) return res.status(404).json({ success: false, error: 'Stay not found for this property' });
    if (!stay.folio_id) return res.status(400).json({ success: false, error: 'Active folio not found' });

    const checkoutDate = req.body.checkout_date || null;
    // Turn the bill preview's remaining nights into real ledger rows, so the
    // locked tax invoice carries every night of the stay.
    await db.transaction(async (conn) => {
      await postStayRoomNights(conn, { stay, userId: req.user.id, checkoutDate });
      if (gstin.hasAnyBillingValue(req.body)) {
        await gstin.applyCheckoutBilling(conn, { propertyId: req.user.property_id, folioId: stay.folio_id, input: req.body, userId: req.user.id });
      }
      const requestedMode = requestedBillingMode(req.body.billing_mode);
      if (requestedMode === 'without_gst') {
        await applyWithoutGstAdjustment(conn, {
          propertyId: req.user.property_id, folioId: stay.folio_id, stayId: stay.id, userId: req.user.id
        });
      } else if (requestedMode === 'including_gst') {
        await applyIncludingGstAdjustment(conn, {
          propertyId: req.user.property_id, folioId: stay.folio_id, stayId: stay.id, userId: req.user.id
        });
      }
    });

    const snapshot = await db.get(
      "SELECT * FROM checkout_snapshots WHERE stay_id = ? AND status IN ('confirmed','invoice_issued') ORDER BY confirmed_at DESC LIMIT 1",
      [req.params.id]
    );
    if (!snapshot && !(req.body.allow_override && APPROVER_ROLES.includes(req.user.role))) {
      return res.status(409).json({
        success: false,
        error: 'Confirm the checkout bill preview before generating the final invoice.',
        requires_bill_confirmation: true
      });
    }

    if (snapshot) {
      const preview = await buildCheckoutPreview(db, req.params.id, req.user.property_id, {
        checkout_date: checkoutDate,
        billing_mode: req.body.billing_mode || 'with_gst'
      });
      if (!preview) return res.status(404).json({ success: false, error: 'Stay not found' });
      if (!snapshotMatchesPreview(snapshot, preview) &&
          !(req.body.allow_override && APPROVER_ROLES.includes(req.user.role))) {
        return res.status(409).json({
          success: false,
          error: 'The bill changed after it was confirmed. Review and confirm the bill again before invoicing.',
          requires_bill_confirmation: true
        });
      }
    }

    const result = await db.transaction(async (conn) => {
      return createFolioInvoice(conn, {
        propertyId: req.user.property_id,
        folioId: stay.folio_id,
        userId: req.user.id,
        snapshotId: snapshot ? snapshot.id : null
      });
    });

    await logAudit({
      propertyId: req.user.property_id,
      userId: req.user.id,
      action: result.duplicate ? 'INVOICE_DUPLICATE_BLOCKED' : 'GENERATE_FINAL_INVOICE',
      entityType: 'stay',
      entityId: req.params.id,
      details: { invoice_number: result.invoice.invoice_number, duplicate: result.duplicate },
      req
    });

    res.json({
      success: true,
      duplicate: result.duplicate,
      invoice: result.invoice,
      message: result.duplicate
        ? `Invoice ${result.invoice.invoice_number} already exists.`
        : 'Final tax invoice generated'
    });
  } catch (err) {
    res.status(400).json({ success: false, error: err.message });
  }
});

router.post('/:id/check-out', authenticateToken, requireRoles(...CHECKOUT_ROLES), async (req, res) => {
  try {
    const { id } = req.params;
    const { allow_override = false, refund_acknowledged = false } = req.body;
    const canOverride = Boolean(allow_override) && APPROVER_ROLES.includes(req.user.role);

    const stay = await db.get(
      `SELECT s.*, r.room_number, f.id as folio_id, f.status AS folio_status
       FROM stays s
       JOIN rooms r ON s.room_id = r.id
       LEFT JOIN folios f ON f.stay_id = s.id
       WHERE s.id = ? AND s.property_id = ?`,
      [id, req.user.property_id]
    );
    if (!stay) return res.status(404).json({ success: false, error: 'Stay not found for this property' });
    if (stay.status === 'checked_out') return res.status(400).json({ success: false, error: 'Stay is already checked out' });
    if (!stay.folio_id) return res.status(400).json({ success: false, error: 'Active folio not found' });

    const checkoutDate = req.body.checkout_date || null;
    // Post the nights still owed for this stay before the bill is reviewed, so
    // every night of a multi-night booking is on the final bill.
    const property = await db.get('SELECT * FROM properties WHERE id = ?', [req.user.property_id]);
    await db.transaction(async (conn) => {
      await postStayRoomNights(conn, { stay, userId: req.user.id, checkoutDate });
      if (property) {
        await postLocalTaxForStay(conn, property, stay, {
          userId: req.user.id,
          nights: billableNights(stay, checkoutDate)
        });
      }
      if (gstin.hasAnyBillingValue(req.body)) {
        await gstin.applyCheckoutBilling(conn, { propertyId: req.user.property_id, folioId: stay.folio_id, input: req.body, userId: req.user.id });
      }
      const requestedMode = requestedBillingMode(req.body.billing_mode);
      if (requestedMode === 'without_gst') {
        await applyWithoutGstAdjustment(conn, {
          propertyId: req.user.property_id, folioId: stay.folio_id, stayId: stay.id, userId: req.user.id
        });
      } else if (requestedMode === 'including_gst') {
        await applyIncludingGstAdjustment(conn, {
          propertyId: req.user.property_id, folioId: stay.folio_id, stayId: stay.id, userId: req.user.id
        });
      }
    });

    const preview = await buildCheckoutPreview(db, id, req.user.property_id, {
      checkout_date: checkoutDate,
      billing_mode: req.body.billing_mode || 'with_gst'
    });
    if (!preview) return res.status(404).json({ success: false, error: 'Stay not found' });

    const snapshot = await db.get(
      "SELECT * FROM checkout_snapshots WHERE stay_id = ? AND status IN ('confirmed','invoice_issued') ORDER BY confirmed_at DESC LIMIT 1",
      [id]
    );

    if (!snapshot && !canOverride) {
      return res.status(409).json({
        success: false,
        error: 'Review and confirm the checkout bill before completing checkout.',
        requires_bill_confirmation: true,
        preview
      });
    }

    if (snapshot && !snapshotMatchesPreview(snapshot, preview) && !canOverride) {
      return res.status(409).json({
        success: false,
        error: 'The bill changed after it was confirmed. Review and confirm the bill again before checkout.',
        requires_bill_confirmation: true,
        preview
      });
    }

    if (preview.totals.balance_due > 0.004 && !canOverride) {
      return res.status(400).json({
        success: false,
        error: `Cannot checkout: Room ${stay.room_number} has an unpaid balance of ₹${preview.totals.balance_due}. Settle the folio before checkout.`,
        balance_due: preview.totals.balance_due
      });
    }

    if (preview.totals.refund_due > 0.004 && !refund_acknowledged && !canOverride) {
      return res.status(409).json({
        success: false,
        error: `Guest is owed a refund of ₹${preview.totals.refund_due}. Process the refund or acknowledge it before checkout.`,
        refund_due: preview.totals.refund_due,
        requires_refund_acknowledgement: true
      });
    }

    let invoice = preview.existing_invoice;
    if (snapshot) {
      const invoiceResult = await db.transaction(async (conn) => {
        return createFolioInvoice(conn, {
          propertyId: req.user.property_id,
          folioId: stay.folio_id,
          userId: req.user.id,
          snapshotId: snapshot.id
        });
      });
      invoice = invoiceResult.invoice;
    }

    const checkOutTime = new Date().toISOString().replace('T', ' ').substring(0, 19);
    await db.transaction(async (conn) => {
      await conn.run(
        "UPDATE stays SET status = 'checked_out', actual_check_out_time = ?, checked_out_by = ? WHERE id = ?",
        [checkOutTime, req.user.id, id]
      );

      await conn.run(
        "UPDATE folios SET status = 'closed', closed_at = CURRENT_TIMESTAMP, closed_by = ? WHERE id = ?",
        [req.user.id, stay.folio_id]
      );

      await releaseStayAllocation(conn, {
        propertyId: req.user.property_id,
        stayId: id,
        reservationId: stay.reservation_id,
        userId: req.user.id,
        reason: 'Checked out'
      });
      await conn.run(
        "UPDATE rooms SET operational_status = 'available', housekeeping_status = 'dirty' WHERE id = ? AND property_id = ?",
        [stay.room_id, req.user.property_id]
      );

      await conn.run(
        `INSERT INTO housekeeping_tasks (id, property_id, room_id, task_type, status, priority, notes)
         VALUES (?, ?, ?, 'checkout_cleaning', 'dirty', 'high', ?)`,
        [uuidv4(), req.user.property_id, stay.room_id, `Checkout cleaning for Room ${stay.room_number}`]
      );

      if (stay.reservation_id) {
        await conn.run("UPDATE reservations SET status = 'checked_out' WHERE id = ?", [stay.reservation_id]);
      }
      if (stay.group_room_reservation_id) {
        await conn.run(
          "UPDATE group_room_reservations SET status = 'checked_out', actual_check_out = ? WHERE id = ?",
          [checkOutTime, stay.group_room_reservation_id]
        );
      }

      // The permanent room QR stays; only the stay-bound guest sessions end.
      await conn.run(
        "UPDATE guest_sessions SET status = 'revoked', revoked_at = CURRENT_TIMESTAMP, revoked_by = ? WHERE stay_id = ?",
        [req.user.id, id]
      );

      await recalcFolio(conn, stay.folio_id);
    });

    await logAudit({
      propertyId: req.user.property_id,
      userId: req.user.id,
      action: 'CHECK_OUT_STAY',
      entityType: 'stay',
      entityId: id,
      details: {
        room_number: stay.room_number,
        balance: preview.totals.balance,
        refund_due: preview.totals.refund_due,
        invoice_number: invoice ? invoice.invoice_number : null,
        bill_confirmed: Boolean(snapshot),
        override_used: canOverride && !snapshot
      },
      req
    });

    // Checkout also ends any internet Room QR session through Nexuzy PMS Cloud.
    // Local sessions are already revoked above; the cloud push is retried offline.
    try {
      require('../../services/cloud/agent').notifyCheckout(req.user.property_id, [id], 'checked_out').catch(() => {});
    } catch (cloudErr) { /* cloud is optional */ }
    try { require('../../services/without-gst-cleanup').notifyCheckout(req.user.property_id); } catch (cleanupErr) { /* cleanup is best effort */ }

    res.json({
      success: true,
      message: `Room ${stay.room_number} checked out successfully. Housekeeping notified.`,
      invoice: invoice || null,
      balance: preview.totals.balance,
      refund_due: preview.totals.refund_due
    });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// POST /api/v1/stays/:id/checkout-payment
// One combined financial checkout: server computes room + restaurant + local tax,
// applies optional rounding, collects the balance, issues the invoice and closes
// the stay. The browser never sends a payable amount.
router.post('/:id/checkout-payment', authenticateToken, requireRoles(...CHECKOUT_ROLES), async (req, res) => {
  try {
    const method = String(req.body.payment_method || '').toLowerCase();
    if (!['cash', 'upi', 'card'].includes(method)) {
      return res.status(400).json({ success: false, error: 'Choose Cash, UPI or Card' });
    }
    const key = String(req.headers['idempotency-key'] || req.body.idempotency_key || '').trim() || null;
    const refundAcknowledged = Boolean(req.body.refund_acknowledged);

    const result = await db.transaction(async (conn) => {
      const stay = await conn.get(
        `SELECT s.*, r.room_number, f.id AS folio_id, f.folio_number, f.status AS folio_status
         FROM stays s
         JOIN rooms r ON s.room_id = r.id
         JOIN folios f ON f.stay_id = s.id
         WHERE s.id = ? AND s.property_id = ?
         ORDER BY f.created_at DESC LIMIT 1`,
        [req.params.id, req.user.property_id]
      );
      if (!stay) {
        const error = new Error('Stay not found for this property');
        error.statusCode = 404;
        throw error;
      }

      if (key) {
        const replay = await conn.get(
          "SELECT * FROM idempotency_records WHERE property_id = ? AND scope = 'checkout' AND idempotency_key = ?",
          [req.user.property_id, key]
        );
        if (replay) {
          const invoice = await conn.get('SELECT * FROM invoices WHERE folio_id = ? ORDER BY created_at DESC LIMIT 1', [stay.folio_id]);
          return { duplicate: true, stay, invoice: invoice || null, payment: null, preview: null };
        }
      }

      if (stay.status === 'checked_out') {
        const error = new Error('This stay is already checked out');
        error.statusCode = 409;
        throw error;
      }
      if (stay.folio_status === 'closed') {
        const error = new Error('The guest folio is already closed');
        error.statusCode = 409;
        throw error;
      }

      const property = await conn.get('SELECT * FROM properties WHERE id = ?', [req.user.property_id]);
      if (!property) throw new Error('Property not found');

      const checkoutDate = req.body.checkout_date || null;
      if (gstin.hasAnyBillingValue(req.body)) {
        await gstin.applyCheckoutBilling(conn, { propertyId: req.user.property_id, folioId: stay.folio_id, input: req.body, userId: req.user.id });
      }
      await postStayRoomNights(conn, { stay, userId: req.user.id, checkoutDate });
      await postLocalTaxForStay(conn, property, stay, {
        userId: req.user.id,
        nights: billableNights(stay, checkoutDate)
      });
      const requestedMode = requestedBillingMode(req.body.billing_mode);
      if (requestedMode === 'without_gst') {
        await applyWithoutGstAdjustment(conn, {
          propertyId: req.user.property_id, folioId: stay.folio_id, stayId: stay.id, userId: req.user.id
        });
      } else if (requestedMode === 'including_gst') {
        await applyIncludingGstAdjustment(conn, {
          propertyId: req.user.property_id, folioId: stay.folio_id, stayId: stay.id, userId: req.user.id
        });
      }
      const rounding = await applyCheckoutRounding(conn, {
        property, folioId: stay.folio_id, stayId: stay.id, userId: req.user.id
      });

      let preview = await buildCheckoutPreview(conn, stay.id, req.user.property_id, {
        checkout_date: checkoutDate,
        billing_mode: req.body.billing_mode || 'with_gst'
      });
      if (!preview) throw new Error('Stay could not be loaded for checkout');

      let refundDue = round2(preview.totals.refund_due);
      if (refundDue > 0.004 && !refundAcknowledged) {
        const error = new Error(`Guest is owed a refund of ${preview.property.currency_symbol || 'Rs'}${refundDue.toFixed(2)}. Process or acknowledge the refund before checkout.`);
        error.statusCode = 409;
        error.details = { refund_due: refundDue, requires_refund_acknowledgement: true };
        throw error;
      }

      const payable = round2(preview.totals.balance_due);
      let payment = null;
      if (payable > 0.004) {
        const receipt = await recordPayment(conn, {
          propertyId: req.user.property_id,
          folioId: stay.folio_id,
          amount: payable,
          paymentMethod: method,
          paymentType: 'settlement',
          cashierId: req.user.id,
          transactionRef: req.body.transaction_ref || null,
          notes: `Combined checkout payment for Room ${stay.room_number}`,
          idempotencyKey: key ? `checkout-payment:${key}` : null,
          device: req.headers['user-agent'] || null,
          receiptPayload: {
            document_label: 'CHECKOUT PAYMENT RECEIPT',
            is_tax_invoice: false,
            disclaimer: 'This document acknowledges money received. It is not a tax invoice.',
            folio_number: stay.folio_number,
            room_number: stay.room_number,
            amount: payable,
            payment_method: method,
            transaction_ref: req.body.transaction_ref || null,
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
          await conn.run(`UPDATE cashier_shifts SET ${field} = ${field} + ? WHERE id = ?`, [payable, shift.id]);
        }
      }

      preview = await buildCheckoutPreview(conn, stay.id, req.user.property_id, {
        checkout_date: checkoutDate,
        billing_mode: req.body.billing_mode || 'with_gst'
      });
      const snapshot = await confirmCheckoutPreview(conn, {
        propertyId: req.user.property_id,
        stayId: stay.id,
        preview,
        userId: req.user.id,
        notes: 'Confirmed by combined checkout payment'
      });
      const invoiceResult = await createFolioInvoice(conn, {
        propertyId: req.user.property_id,
        folioId: stay.folio_id,
        userId: req.user.id,
        snapshotId: snapshot.id
      });

      const checkOutTime = new Date().toISOString().replace('T', ' ').substring(0, 19);
      await conn.run(
        "UPDATE stays SET status = 'checked_out', actual_check_out_time = ?, checked_out_by = ? WHERE id = ? AND property_id = ?",
        [checkOutTime, req.user.id, stay.id, req.user.property_id]
      );
      await conn.run(
        "UPDATE folios SET status = 'closed', closed_at = CURRENT_TIMESTAMP, closed_by = ? WHERE id = ?",
        [req.user.id, stay.folio_id]
      );
      await releaseStayAllocation(conn, {
        propertyId: req.user.property_id,
        stayId: stay.id,
        reservationId: stay.reservation_id,
        userId: req.user.id,
        reason: 'Checked out with payment'
      });
      await conn.run(
        "UPDATE rooms SET operational_status = 'available', housekeeping_status = 'dirty' WHERE id = ? AND property_id = ?",
        [stay.room_id, req.user.property_id]
      );
      await conn.run(
        `INSERT INTO housekeeping_tasks (id, property_id, room_id, task_type, status, priority, notes)
         VALUES (?, ?, ?, 'checkout_cleaning', 'dirty', 'high', ?)`,
        [uuidv4(), req.user.property_id, stay.room_id, `Checkout cleaning for Room ${stay.room_number}`]
      );
      if (stay.reservation_id) {
        await conn.run(
          "UPDATE reservations SET status = 'checked_out', updated_at = CURRENT_TIMESTAMP WHERE id = ? AND property_id = ?",
          [stay.reservation_id, req.user.property_id]
        );
      }
      if (stay.group_room_reservation_id) {
        await conn.run(
          "UPDATE group_room_reservations SET status = 'checked_out', actual_check_out = ? WHERE id = ?",
          [checkOutTime, stay.group_room_reservation_id]
        );
      }

      await conn.run(
        "UPDATE guest_sessions SET status = 'revoked', revoked_at = CURRENT_TIMESTAMP, revoked_by = ? WHERE stay_id = ?",
        [req.user.id, stay.id]
      );
      await recalcFolio(conn, stay.folio_id);

      if (key) {
        await conn.run(
          `INSERT OR IGNORE INTO idempotency_records (id, property_id, scope, idempotency_key, reference_id)
           VALUES (?, ?, 'checkout', ?, ?)`,
          [uuidv4(), req.user.property_id, key, stay.id]
        );
      }

      return {
        duplicate: false,
        stay,
        preview,
        invoice: invoiceResult.invoice,
        payment,
        rounding,
        payable,
        refund_due: refundDue
      };
    });

    if (result.duplicate) {
      return res.json({
        success: true,
        duplicate: true,
        message: 'This checkout was already completed.',
        invoice: result.invoice
      });
    }

    await logAudit({
      propertyId: req.user.property_id,
      userId: req.user.id,
      action: 'COMBINED_CHECKOUT_PAYMENT',
      entityType: 'stay',
      entityId: result.stay.id,
      details: {
        room_number: result.stay.room_number,
        billing_mode: result.preview ? result.preview.billing_mode : 'with_gst',
        payable: result.payable,
        payment_method: method,
        receipt_number: result.payment ? result.payment.receipt_number : null,
        rounding_adjustment: result.rounding ? result.rounding.adjustment : 0,
        invoice_number: result.invoice ? result.invoice.invoice_number : null,
        refund_due: result.refund_due
      },
      req
    });

    try {
      require('../../services/cloud/agent').notifyCheckout(req.user.property_id, [result.stay.id], 'checked_out').catch(() => {});
    } catch (cloudErr) { /* cloud is optional */ }
    try { require('../../services/without-gst-cleanup').notifyCheckout(req.user.property_id); } catch (cleanupErr) { /* cleanup is best effort */ }

    res.json({
      success: true,
      message: `Room ${result.stay.room_number} checked out. Invoice and receipt generated.`,
      duplicate: false,
      stay_number: result.stay.stay_number,
      room_number: result.stay.room_number,
      payment: result.payment ? {
        receipt_number: result.payment.receipt_number,
        amount: result.payment.amount,
        payment_method: result.payment.payment_method
      } : null,
      amount_collected: result.payable,
      rounding: {
        enabled: Boolean(result.rounding && result.rounding.applied),
        adjustment: result.rounding ? result.rounding.adjustment : 0
      },
      refund_due: result.refund_due,
      invoice: result.invoice,
      totals: result.preview ? result.preview.totals : null,
      invoice_pdf_url: `/api/v1/folios/${result.stay.folio_id}/invoice/pdf`
    });
  } catch (err) {
    res.status(err.statusCode || 500).json({
      success: false,
      error: err.message,
      ...(err.details || {})
    });
  }
});

// POST /api/v1/stays/:id/room-move (Transfer guest to another room)
router.post('/:id/room-move', authenticateToken, requireRoles(...STAY_WRITE_ROLES), async (req, res) => {
  try {
    const { id } = req.params;
    const { target_room_id, reason } = req.body;

    if (!target_room_id) return res.status(400).json({ success: false, error: 'target_room_id is required' });
    if (!reason || !String(reason).trim()) {
      return res.status(400).json({ success: false, error: 'A reason is required for a room change' });
    }

    const result = await db.transaction(async (conn) => {
      const property = await conn.get('SELECT * FROM properties WHERE id = ?', [req.user.property_id]);
      return transferStayRoom(conn, {
        propertyId: req.user.property_id,
        stayId: id,
        newRoomId: target_room_id,
        userId: req.user.id,
        reason: String(reason).trim(),
        property
      });
    });

    await logAudit({
      propertyId: req.user.property_id,
      userId: req.user.id,
      action: 'ROOM_MOVE',
      entityType: 'stay',
      entityId: id,
      details: {
        from: result.previous_room_number,
        to: result.room.room_number,
        reason,
        guest_session_updated: true
      },
      req
    });

    res.json({
      success: true,
      message: `Guest moved from Room ${result.previous_room_number} to Room ${result.room.room_number}`,
      room: result.room,
      previous_room_id: result.previous_room_id
    });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// GET /api/v1/stays/:id/whatsapp — pre-filled WhatsApp message for the final bill
router.get('/:id/whatsapp', authenticateToken, requireRoles(...CHECKOUT_ROLES), async (req, res) => {
  try {
    const preview = await buildCheckoutPreview(db, req.params.id, req.user.property_id);
    if (!preview) return res.status(404).json({ success: false, error: 'Stay not found for this property' });

    const { normalizePhone, whatsappUrl, formatMoney } = require('../../services/whatsapp');
    const phone = normalizePhone(
      req.query.phone || preview.stay.guest.phone,
      preview.property.phone_country_code || '91'
    );
    if (!phone) {
      return res.status(400).json({
        success: false,
        error: 'A valid guest phone number with country code is required to send a WhatsApp bill.'
      });
    }

    const t = preview.totals;
    const lines = [
      `*${preview.property.name}*`,
      `Checkout Bill - Room ${preview.stay.room_number}`,
      `Guest: ${preview.stay.guest.name}`,
      preview.stay.booking_reference ? `Booking: ${preview.stay.booking_reference}` : null,
      `${String(preview.stay.check_in_time).slice(0, 10)} to ${preview.stay.expected_check_out} (${preview.stay.nights} night(s))`,
      `Total charges: ${formatMoney(t.gross_charges)}`,
      `Payments received: ${formatMoney(t.total_payments)}`,
      `Balance due: ${formatMoney(t.balance_due)}`
    ].filter(Boolean);
    if (preview.property.upi_id) lines.push(`Pay by UPI: ${preview.property.upi_id}`);
    if (preview.property.phone) lines.push(`Hotel contact: ${preview.property.phone}`);
    lines.push('', 'Your PDF bill is attached. Thank you for staying with us.');

    const message = lines.join('\n');
    res.json({ success: true, phone, message, url: whatsappUrl(phone, message) });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// POST /api/v1/stays/:id/extend (Extend an occupied stay's departure date)
router.post('/:id/extend', authenticateToken, requireRoles(...STAY_WRITE_ROLES), async (req, res) => {
  try {
    const stay = await db.get(
      `SELECT s.*, r.room_number, r.room_type_id, rt.tax_rate, rt.hourly_rate, rt.same_day_rate
       FROM stays s JOIN rooms r ON s.room_id = r.id JOIN room_types rt ON r.room_type_id = rt.id
       WHERE s.id = ? AND s.property_id = ?`,
      [req.params.id, req.user.property_id]
    );
    if (!stay) return res.status(404).json({ success: false, error: 'Stay not found for this property' });
    if (stay.status !== 'occupied') {
      return res.status(400).json({ success: false, error: 'Only an occupied stay can be extended' });
    }
    const property = await db.get('SELECT * FROM properties WHERE id = ?', [req.user.property_id]);
    const stayType = stay.booking_type || 'overnight';

    // Hourly extension: buy additional hours at the configured additional-hour price.
    if (stayType === 'hourly') {
      const extra = bookingTypes.hourlyExtensionCharge(property, stay, req.body.hours !== undefined ? req.body.hours : (req.body.additional_hours !== undefined ? req.body.additional_hours : 1));
      const currentEnd = stay.expected_check_out_at || bookingTypes.combineDateTime(stay.expected_check_out, '00:00');
      const newEnd = bookingTypes.addMinutes(currentEnd, extra.hours * 60);
      const conflicts = await findConflicts(db, {
        propertyId: req.user.property_id, roomId: stay.room_id,
        checkIn: stay.check_in_time, checkOut: newEnd, excludeStayId: stay.id
      });
      if (conflicts.length) {
        return res.status(409).json({ success: false, error: `Room ${stay.room_number} cannot be extended: ${conflicts.join('; ')}` });
      }
      const taxRate = Number(stay.tax_rate || 0);
      const gst = round2(extra.amount * taxRate / 100);
      const total = round2(extra.amount + gst);
      await db.transaction(async (conn) => {
        const folio = await conn.get('SELECT id FROM folios WHERE stay_id = ? ORDER BY created_at DESC LIMIT 1', [stay.id]);
        if (!folio) throw new Error('Active folio not found for this stay');
        await conn.run(
          `INSERT INTO folio_entries (id, folio_id, date, department, description, quantity, unit_price, tax_rate, tax_amount, total_amount, created_by, idempotency_key)
           VALUES (?, ?, date('now'), 'room_rent', ?, 1, ?, ?, ?, ?, ?, ?)`,
          [uuidv4(), folio.id, `Hourly Stay - additional ${extra.hours} hour(s)`, extra.price_per_hour, taxRate, gst, total, req.user.id, `hourly-extend:${stay.id}:${newEnd}`]
        );
        await conn.run(
          `UPDATE stays SET expected_check_out_at = ?, expected_check_out = ?, hourly_hours = COALESCE(hourly_hours, 0) + ? WHERE id = ? AND property_id = ?`,
          [newEnd, bookingTypes.dateOf(newEnd), extra.hours, stay.id, req.user.property_id]
        );
        if (stay.reservation_id) {
          await conn.run(
            `UPDATE reservations SET check_out_at = ?, check_out_date = ?, hourly_hours = COALESCE(hourly_hours, 0) + ?, updated_at = CURRENT_TIMESTAMP, version = version + 1
             WHERE id = ? AND property_id = ?`,
            [newEnd, bookingTypes.dateOf(newEnd), extra.hours, stay.reservation_id, req.user.property_id]
          );
        }
        await recalcFolio(conn, folio.id);
      });
      await logAudit({
        propertyId: req.user.property_id, userId: req.user.id, action: 'EXTEND_HOURLY_STAY',
        entityType: 'stay', entityId: stay.id,
        details: { room_number: stay.room_number, extra_hours: extra.hours, extra_charge: extra.amount, new_check_out_at: newEnd }, req
      });
      return res.json({
        success: true,
        message: `Room ${stay.room_number} extended by ${extra.hours} hour(s) to ${newEnd}`,
        extra_hours: extra.hours,
        new_check_out_at: newEnd,
        extra_room_charges: extra.amount,
        gst_amount: gst,
        total_charge: total
      });
    }

    // Same-day late checkout: keep the same calendar date and apply the late fee.
    if (stayType === 'same_day') {
      const currentEnd = stay.expected_check_out_at || bookingTypes.combineDateTime(stay.expected_check_out, property.same_day_checkout_time || '18:00');
      const newEnd = req.body.check_out_at
        ? bookingTypes.toSqlTimestamp(req.body.check_out_at)
        : bookingTypes.addMinutes(currentEnd, 60);
      if (!newEnd) return res.status(400).json({ success: false, error: 'Enter a valid late checkout time' });
      if (bookingTypes.dateOf(newEnd) !== bookingTypes.dateOf(stay.check_in_time)) {
        return res.status(400).json({ success: false, error: 'Same-Day late checkout must stay on the same calendar date.' });
      }
      if (newEnd <= currentEnd) {
        return res.status(400).json({ success: false, error: 'Late checkout time must be after the expected checkout time.' });
      }
      const conflicts = await findConflicts(db, {
        propertyId: req.user.property_id, roomId: stay.room_id,
        checkIn: stay.check_in_time, checkOut: newEnd, excludeStayId: stay.id
      });
      if (conflicts.length) {
        return res.status(409).json({ success: false, error: `Room ${stay.room_number} cannot be extended: ${conflicts.join('; ')}` });
      }
      const lateCharge = round2(bookingTypes.lateCheckoutCharge(property, stay, 'same_day'));
      await db.transaction(async (conn) => {
        const folio = await conn.get('SELECT id FROM folios WHERE stay_id = ? ORDER BY created_at DESC LIMIT 1', [stay.id]);
        if (!folio) throw new Error('Active folio not found for this stay');
        if (lateCharge > 0) {
          await conn.run(
            `INSERT INTO folio_entries (id, folio_id, date, department, description, quantity, unit_price, tax_rate, tax_amount, total_amount, created_by, idempotency_key)
             VALUES (?, ?, date('now'), 'room_rent', 'Same-Day Late Checkout Charge', 1, ?, 0, 0, ?, ?, ?)`,
            [uuidv4(), folio.id, lateCharge, lateCharge, req.user.id, `sameday-late:${stay.id}:${newEnd}`]
          );
        }
        await conn.run(
          `UPDATE stays SET expected_check_out_at = ?, late_checkout_charge = COALESCE(late_checkout_charge, 0) + ? WHERE id = ? AND property_id = ?`,
          [newEnd, lateCharge, stay.id, req.user.property_id]
        );
        if (stay.reservation_id) {
          await conn.run(
            'UPDATE reservations SET check_out_at = ?, updated_at = CURRENT_TIMESTAMP, version = version + 1 WHERE id = ? AND property_id = ?',
            [newEnd, stay.reservation_id, req.user.property_id]
          );
        }
        await recalcFolio(conn, folio.id);
      });
      await logAudit({
        propertyId: req.user.property_id, userId: req.user.id, action: 'EXTEND_SAME_DAY_STAY',
        entityType: 'stay', entityId: stay.id,
        details: { room_number: stay.room_number, new_check_out_at: newEnd, late_checkout_charge: lateCharge }, req
      });
      return res.json({
        success: true,
        message: `Room ${stay.room_number} late checkout moved to ${newEnd}`,
        new_check_out_at: newEnd,
        late_checkout_charge: lateCharge
      });
    }

    const nights = Number(req.body.nights);
    if (!Number.isInteger(nights) || nights < 1 || nights > 365) {
      return res.status(400).json({ success: false, error: 'Extension must be a whole number of nights between 1 and 365' });
    }

    const base = new Date(`${String(stay.expected_check_out).slice(0, 10)}T00:00:00Z`);
    if (Number.isNaN(base.getTime())) {
      return res.status(400).json({ success: false, error: 'The stay has an invalid departure date' });
    }
    base.setUTCDate(base.getUTCDate() + nights);
    const newCheckOut = base.toISOString().slice(0, 10);

    await db.transaction(async (conn) => {
      await conn.run('UPDATE stays SET expected_check_out = ? WHERE id = ? AND property_id = ?', [newCheckOut, stay.id, req.user.property_id]);
      if (stay.reservation_id) {
        await conn.run(
          `UPDATE reservations SET check_out_date = ?, updated_at = CURRENT_TIMESTAMP, version = version + 1
           WHERE id = ? AND property_id = ?`,
          [newCheckOut, stay.reservation_id, req.user.property_id]
        );
      }
      const freshStay = await conn.get('SELECT * FROM stays WHERE id = ?', [stay.id]);
      await postLocalTaxForStay(conn, property, freshStay, { userId: req.user.id });
    });

    await logAudit({
      propertyId: req.user.property_id,
      userId: req.user.id,
      action: 'EXTEND_STAY',
      entityType: 'stay',
      entityId: stay.id,
      beforeValue: { expected_check_out: stay.expected_check_out },
      afterValue: { expected_check_out: newCheckOut },
      details: { room_number: stay.room_number, nights, nightly_rate: stay.nightly_rate },
      req
    });

    res.json({
      success: true,
      message: `Room ${stay.room_number} extended by ${nights} night(s) to ${newCheckOut}`,
      previous_check_out: String(stay.expected_check_out).slice(0, 10),
      new_check_out: newCheckOut,
      extra_room_charges: round2(Number(stay.nightly_rate) * nights)
    });
  } catch (err) {
    res.status(err.statusCode || 500).json({ success: false, error: err.message });
  }
});

module.exports = router;
