const express = require('express');
const router = express.Router();
const { v4: uuidv4 } = require('uuid');
const db = require('../../config/database');
const { authenticateToken, requireRoles } = require('../../middleware/auth');
const { logAudit } = require('../../middleware/audit');
const pricing = require('../../services/pricing');

const MANAGER_ROLES = ['admin', 'general_manager'];
const OPERATIONAL_STATUSES = ['available', 'occupied', 'out_of_order', 'out_of_service', 'blocked'];
const HOUSEKEEPING_STATUSES = ['clean', 'dirty', 'cleaning', 'inspected', 'dnd'];
const MAINTENANCE_STATUSES = ['ok', 'reported', 'under_repair'];
// Operational status is changed by reception, housekeeping and maintenance;
// kitchen, waiter and store logins cannot block or release rooms.
const ROOM_STATUS_ROLES = ['admin', 'general_manager', 'front_desk', 'cashier', 'housekeeping', 'maintenance'];

function numberOrDefault(value, fallback) {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function countRows(rows) {
  const map = new Map();
  for (const row of rows || []) {
    const raw = String(row.cooling_capability || row.ac_type || 'ac').toLowerCase();
    const key = raw === 'both' ? 'both' : (raw === 'non_ac' ? 'non_ac' : 'ac');
    const current = map.get(row.room_type_id) || { ac: 0, non_ac: 0, both: 0, total: 0 };
    current[key] += Number(row.total) || 0;
    current.total += Number(row.total) || 0;
    map.set(row.room_type_id, current);
  }
  return map;
}

// One physical room counts once. A 'both' room is listed in its own column and
// is still part of the category total, never counted as two rooms.
async function roomTypeCounts(propertyId) {
  const rows = await db.all(
    `SELECT room_type_id,
            CASE WHEN lower(COALESCE(NULLIF(trim(cooling_capability), ''), ac_type, 'ac')) = 'both' THEN 'both'
                 WHEN lower(COALESCE(NULLIF(trim(cooling_capability), ''), ac_type, 'ac')) = 'non_ac' THEN 'non_ac'
                 ELSE 'ac' END AS cooling_capability,
            COUNT(*) AS total
     FROM rooms WHERE property_id = ?
     GROUP BY room_type_id, cooling_capability`,
    [propertyId]
  );
  return countRows(rows);
}

// Reads and validates the cooling configuration from a room form.
function coolingCapabilityValue(value, fallbackAcType) {
  const text = String(value === undefined || value === null ? '' : value)
    .trim().toLowerCase().replace(/[\s-]+/g, '_');
  if (!text) return pricing.normalizeCoolingCapability(null, fallbackAcType);
  const map = {
    ac: 'ac', ac_only: 'ac',
    non_ac: 'non_ac', nonac: 'non_ac', non_ac_only: 'non_ac',
    both: 'both', ac_non_ac: 'both', any: 'both'
  };
  if (!map[text]) {
    const err = new Error('Cooling configuration must be AC only, Non-AC only or Both');
    err.statusCode = 400;
    throw err;
  }
  return map[text];
}

// Blocks a capability change that would invalidate a live or future booking.
const ACTIVE_BOOKING_STATUSES = ['tentative', 'awaiting_advance', 'confirmed', 'partially_paid', 'fully_prepaid', 'checked_in'];

async function coolingChangeBlocker(room, capability) {
  if (capability === 'both') return null;
  const stay = await db.get(
    "SELECT stay_number FROM stays WHERE room_id = ? AND status IN ('occupied', 'extended') LIMIT 1",
    [room.id]
  );
  if (stay) {
    return `Room ${room.room_number} is occupied. Check out the guest before changing its cooling configuration.`;
  }
  const opposite = capability === 'ac' ? 'non_ac' : 'ac';
  const holder = ACTIVE_BOOKING_STATUSES.map(() => '?').join(',');
  const booking = await db.get(
    `SELECT booking_reference, check_in_date FROM reservations
     WHERE property_id = ? AND assigned_room_id = ?
       AND status IN (${holder})
       AND date(check_out_date) >= date('now')
       AND lower(COALESCE(ac_preference, '')) = ?
     LIMIT 1`,
    [room.property_id, room.id, ...ACTIVE_BOOKING_STATUSES, opposite]
  );
  if (booking) {
    return `Booking ${booking.booking_reference} from ${booking.check_in_date} needs ${pricing.acLabel(opposite)}. Move or cancel that booking first.`;
  }
  const group = await db.get(
    `SELECT guest_name, planned_check_in FROM group_room_reservations
     WHERE assigned_room_id = ? AND status IN ('reserved', 'checked_in')
       AND date(planned_check_out) >= date('now')
       AND lower(COALESCE(ac_type, 'ac')) = ?
     LIMIT 1`,
    [room.id, opposite]
  );
  if (group) {
    return `A group booking from ${group.planned_check_in} needs ${pricing.acLabel(opposite)} in this room. Reassign that slot first.`;
  }
  return null;
}

// Adds the inventory and the effective rates the screens need. A legacy
// category reports its single base_rate for both variants, so nothing changes
// until the hotel enables independent pricing.
function decorateRoomType(type, counts, rules) {
  const ac = counts || { ac: 0, non_ac: 0, both: 0, total: 0 };
  const acRate = pricing.baseRateFor(type, 'ac');
  const nonAcRate = pricing.baseRateFor(type, 'non_ac');
  return {
    ...type,
    ac_pricing_enabled: pricing.variantPricingEnabled(type) ? 1 : 0,
    ac_sale_mode: pricing.saleMode(type),
    ac_base_rate: type.ac_base_rate === null || type.ac_base_rate === undefined ? null : Number(type.ac_base_rate),
    non_ac_base_rate: type.non_ac_base_rate === null || type.non_ac_base_rate === undefined ? null : Number(type.non_ac_base_rate),
    effective_ac_rate: acRate,
    effective_non_ac_rate: nonAcRate,
    ac_rate_difference: pricing.round2(acRate - nonAcRate),
    ac_room_count: ac.ac,
    non_ac_room_count: ac.non_ac,
    both_room_count: ac.both || 0,
    total_room_count: ac.total,
    ac_room_counts: { ac: ac.ac, non_ac: ac.non_ac, both: ac.both || 0 },
    ac_options: pricing.categoryAcOptions(type),
    rate_rules: rules || []
  };
}

function variantFields(body, existing = {}) {
  const enabled = body.ac_pricing_enabled !== undefined
    ? (body.ac_pricing_enabled ? 1 : 0)
    : Number(existing.ac_pricing_enabled || 0);
  const mode = body.ac_sale_mode !== undefined
    ? String(body.ac_sale_mode || '').trim().toLowerCase()
    : pricing.saleMode(existing);
  if (!['ac', 'non_ac', 'both'].includes(mode)) {
    const err = new Error('AC availability must be AC only, Non-AC only or both');
    err.statusCode = 400;
    throw err;
  }
  const rate = (value, fallback) => {
    if (value === undefined) return fallback === undefined ? null : fallback;
    if (value === null || value === '') return null;
    const parsed = Number(value);
    if (!Number.isFinite(parsed) || parsed < 0) {
      const err = new Error('AC and Non-AC rates must be zero or greater');
      err.statusCode = 400;
      throw err;
    }
    return pricing.round2(parsed);
  };
  const acBaseRate = rate(body.ac_base_rate, existing.ac_base_rate);
  const nonAcBaseRate = rate(body.non_ac_base_rate, existing.non_ac_base_rate);

  if (enabled) {
    if ((mode === 'ac' || mode === 'both') && !(acBaseRate > 0)) {
      const err = new Error('Enter the AC room rate for this category');
      err.statusCode = 400;
      throw err;
    }
    if ((mode === 'non_ac' || mode === 'both') && !(nonAcBaseRate > 0)) {
      const err = new Error('Enter the Non-AC room rate for this category');
      err.statusCode = 400;
      throw err;
    }
  }
  // base_rate stays the legacy reference. When pricing is first enabled and a
  // legacy value exists, the selected variant keeps that value instead of
  // silently raising or lowering the hotel's rate.
  return { ac_pricing_enabled: enabled, ac_sale_mode: mode, ac_base_rate: acBaseRate, non_ac_base_rate: nonAcBaseRate };
}

// GET /api/v1/room-types
router.get('/types', authenticateToken, async (req, res) => {
  try {
    const [roomTypes, counts] = await Promise.all([
      db.all(
        `SELECT rt.*, (SELECT COUNT(*) FROM rooms r WHERE r.room_type_id = rt.id) AS room_count
         FROM room_types rt WHERE rt.property_id = ?
         ORDER BY rt.base_rate ASC, rt.name ASC`,
        [req.user.property_id]
      ),
      roomTypeCounts(req.user.property_id)
    ]);
    const rules = await pricing.loadRateRules(db, req.user.property_id);
    const decorated = roomTypes.map(type => decorateRoomType(
      type,
      counts.get(type.id),
      rules.filter(rule => !rule.room_type_id || rule.room_type_id === type.id)
    ));
    res.json({ success: true, roomTypes: decorated });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// POST /api/v1/room-types
router.post('/types', authenticateToken, requireRoles(...MANAGER_ROLES), async (req, res) => {
  try {
    const { name, code, base_rate, max_occupancy, extra_adult_rate, tax_rate, hsn_sac, amenities, description } = req.body;
    if (!String(name || '').trim()) return res.status(400).json({ success: false, error: 'Room type name is required' });
    if (!String(code || '').trim()) return res.status(400).json({ success: false, error: 'Room type code is required' });
    if (!Number.isFinite(Number(base_rate)) || Number(base_rate) < 0) {
      return res.status(400).json({ success: false, error: 'Base rate must be zero or greater' });
    }
    if (!Number.isFinite(Number(tax_rate ?? 12)) || Number(tax_rate ?? 12) < 0 || Number(tax_rate ?? 12) > 28) {
      return res.status(400).json({ success: false, error: 'GST rate must be between 0 and 28' });
    }
    let variants;
    try {
      variants = variantFields(req.body);
    } catch (err) {
      return res.status(err.statusCode || 400).json({ success: false, error: err.message });
    }

    const duplicate = await db.get(
      `SELECT id FROM room_types WHERE property_id = ?
       AND (name = ? COLLATE NOCASE OR code = ? COLLATE NOCASE)`,
      [req.user.property_id, String(name).trim(), String(code).trim()]
    );
    if (duplicate) return res.status(409).json({ success: false, error: 'A room type with this name or code already exists' });

    const id = uuidv4();
    await db.run(
      `INSERT INTO room_types (id, property_id, name, code, base_rate, ac_pricing_enabled,
         ac_sale_mode, ac_base_rate, non_ac_base_rate, max_occupancy, extra_adult_rate, tax_rate, hsn_sac, amenities, description)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        id, req.user.property_id, String(name).trim(), String(code).trim().toUpperCase(),
        Number(base_rate), variants.ac_pricing_enabled, variants.ac_sale_mode,
        variants.ac_base_rate, variants.non_ac_base_rate,
        numberOrDefault(max_occupancy, 2), numberOrDefault(extra_adult_rate, 500),
        numberOrDefault(tax_rate, 12), hsn_sac || '996311', amenities || null, description || null
      ]
    );
    await logAudit({
      propertyId: req.user.property_id, userId: req.user.id, action: 'CREATE_ROOM_TYPE',
      entityType: 'room_type', entityId: id,
      details: { name, code, base_rate, ...variants }, req
    });
    res.status(201).json({ success: true, message: 'Room type created', id });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// PATCH /api/v1/room-types/:id
router.patch('/types/:id', authenticateToken, requireRoles(...MANAGER_ROLES), async (req, res) => {
  try {
    const roomType = await db.get('SELECT * FROM room_types WHERE id = ? AND property_id = ?', [req.params.id, req.user.property_id]);
    if (!roomType) return res.status(404).json({ success: false, error: 'Room type not found' });

    const name = req.body.name !== undefined ? String(req.body.name).trim() : roomType.name;
    const code = req.body.code !== undefined ? String(req.body.code).trim().toUpperCase() : roomType.code;
    if (!name || !code) return res.status(400).json({ success: false, error: 'Room type name and code are required' });
    const baseRate = req.body.base_rate !== undefined ? Number(req.body.base_rate) : Number(roomType.base_rate);
    if (!Number.isFinite(baseRate) || baseRate < 0) {
      return res.status(400).json({ success: false, error: 'Base rate must be zero or greater' });
    }
    const taxRate = req.body.tax_rate !== undefined ? Number(req.body.tax_rate) : Number(roomType.tax_rate);
    if (!Number.isFinite(taxRate) || taxRate < 0 || taxRate > 28) {
      return res.status(400).json({ success: false, error: 'GST rate must be between 0 and 28' });
    }
    let variants;
    try {
      variants = variantFields(req.body, roomType);
    } catch (err) {
      return res.status(err.statusCode || 400).json({ success: false, error: err.message });
    }
    const duplicate = await db.get(
      `SELECT id FROM room_types WHERE property_id = ? AND id != ?
       AND (name = ? COLLATE NOCASE OR code = ? COLLATE NOCASE)`,
      [req.user.property_id, roomType.id, name, code]
    );
    if (duplicate) return res.status(409).json({ success: false, error: 'A room type with this name or code already exists' });

    await db.run(
      `UPDATE room_types SET name = ?, code = ?, base_rate = ?, ac_pricing_enabled = ?,
         ac_sale_mode = ?, ac_base_rate = ?, non_ac_base_rate = ?,
         max_occupancy = ?, extra_adult_rate = ?, tax_rate = ?, hsn_sac = ?, amenities = ?, description = ?
       WHERE id = ?`,
      [
        name, code, baseRate, variants.ac_pricing_enabled, variants.ac_sale_mode,
        variants.ac_base_rate, variants.non_ac_base_rate,
        req.body.max_occupancy !== undefined ? numberOrDefault(req.body.max_occupancy, roomType.max_occupancy) : roomType.max_occupancy,
        req.body.extra_adult_rate !== undefined ? numberOrDefault(req.body.extra_adult_rate, roomType.extra_adult_rate) : roomType.extra_adult_rate,
        taxRate,
        req.body.hsn_sac !== undefined ? req.body.hsn_sac : roomType.hsn_sac,
        req.body.amenities !== undefined ? req.body.amenities : roomType.amenities,
        req.body.description !== undefined ? req.body.description : roomType.description,
        roomType.id
      ]
    );
    await logAudit({
      propertyId: req.user.property_id, userId: req.user.id, action: 'UPDATE_ROOM_TYPE',
      entityType: 'room_type', entityId: roomType.id,
      beforeValue: {
        name: roomType.name, code: roomType.code, base_rate: roomType.base_rate, tax_rate: roomType.tax_rate,
        ac_pricing_enabled: roomType.ac_pricing_enabled, ac_sale_mode: roomType.ac_sale_mode,
        ac_base_rate: roomType.ac_base_rate, non_ac_base_rate: roomType.non_ac_base_rate
      },
      afterValue: { name, code, base_rate: baseRate, tax_rate: taxRate, ...variants }, req
    });
    res.json({ success: true, message: 'Room type updated' });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// DELETE /api/v1/room-types/:id — only when no rooms or bookings reference it
router.delete('/types/:id', authenticateToken, requireRoles(...MANAGER_ROLES), async (req, res) => {
  try {
    const roomType = await db.get('SELECT * FROM room_types WHERE id = ? AND property_id = ?', [req.params.id, req.user.property_id]);
    if (!roomType) return res.status(404).json({ success: false, error: 'Room type not found' });
    const rooms = await db.get('SELECT COUNT(*) AS count FROM rooms WHERE room_type_id = ?', [roomType.id]);
    if (Number(rooms.count) > 0) {
      return res.status(409).json({ success: false, error: 'Move or delete the rooms using this type first' });
    }
    const reservations = await db.get('SELECT COUNT(*) AS count FROM reservations WHERE room_type_id = ?', [roomType.id]);
    const groups = await db.get('SELECT COUNT(*) AS count FROM group_room_reservations WHERE room_type_id = ?', [roomType.id]);
    if (Number(reservations.count) + Number(groups.count) > 0) {
      return res.status(409).json({ success: false, error: 'This room type is referenced by bookings and cannot be deleted' });
    }
    await db.run('DELETE FROM room_types WHERE id = ?', [roomType.id]);
    await logAudit({
      propertyId: req.user.property_id, userId: req.user.id, action: 'DELETE_ROOM_TYPE',
      entityType: 'room_type', entityId: roomType.id, beforeValue: roomType, req
    });
    res.json({ success: true, message: 'Room type deleted' });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// GET /api/v1/rooms
router.get('/', authenticateToken, async (req, res) => {
  try {
    const rooms = await db.all(
      `SELECT r.*, rt.name as room_type_name, rt.code as room_type_code, rt.base_rate, rt.tax_rate,
              rt.ac_pricing_enabled, rt.ac_sale_mode, rt.ac_base_rate, rt.non_ac_base_rate,
              s.id as active_stay_id, s.stay_number, g.first_name || ' ' || COALESCE(g.last_name, '') as current_guest_name
       FROM rooms r
       JOIN room_types rt ON r.room_type_id = rt.id
       LEFT JOIN stays s ON s.room_id = r.id AND s.status = 'occupied'
       LEFT JOIN guests g ON s.primary_guest_id = g.id
       WHERE r.property_id = ?
       ORDER BY r.room_number ASC`,
      [req.user.property_id]
    );
    res.json({
      success: true,
      rooms: rooms.map(room => {
        const capability = pricing.roomCapability(room);
        const rate = pricing.baseRateFor(room, room.ac_type);
        return {
          ...room,
          rate,
          cooling_capability: capability,
          cooling_label: pricing.capabilityLabel(capability),
          ac_type: pricing.normalizeAcType(room.ac_type) || 'ac',
          ac_label: pricing.acLabel(room.ac_type),
          ac_rate: pricing.baseRateFor(room, 'ac'),
          non_ac_rate: pricing.baseRateFor(room, 'non_ac')
        };
      })
    });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// POST /api/v1/rooms
router.post('/', authenticateToken, requireRoles(...MANAGER_ROLES), async (req, res) => {
  try {
    const {
      room_number, room_type_id, floor, building, features,
      bed_type = 'queen', ac_type = 'ac', cooling_capability,
      smoking_allowed = 0, accessible = 0, view_type = null, max_occupancy = null
    } = req.body;
    if (!String(room_number || '').trim()) return res.status(400).json({ success: false, error: 'Room number is required' });
    if (!room_type_id) return res.status(400).json({ success: false, error: 'Room type is required' });

    let capability;
    try {
      capability = coolingCapabilityValue(cooling_capability !== undefined ? cooling_capability : ac_type, ac_type);
    } catch (err) {
      return res.status(err.statusCode || 400).json({ success: false, error: err.message });
    }
    const legacyAcType = capability === 'both'
      ? (ac_type === 'non_ac' ? 'non_ac' : 'ac')
      : capability;

    const roomType = await db.get('SELECT * FROM room_types WHERE id = ? AND property_id = ?', [room_type_id, req.user.property_id]);
    if (!roomType) return res.status(400).json({ success: false, error: 'Room type not found' });
    const duplicate = await db.get(
      'SELECT id FROM rooms WHERE property_id = ? AND room_number = ? COLLATE NOCASE',
      [req.user.property_id, String(room_number).trim()]
    );
    if (duplicate) return res.status(409).json({ success: false, error: `Room ${room_number} already exists` });

    const id = uuidv4();
    await db.run(
      `INSERT INTO rooms (id, property_id, room_number, room_type_id, floor, building,
                          operational_status, housekeeping_status, features,
                          bed_type, ac_type, cooling_capability, smoking_allowed, accessible, view_type, max_occupancy)
       VALUES (?, ?, ?, ?, ?, ?, 'available', 'clean', ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        id, req.user.property_id, String(room_number).trim(), roomType.id,
        floor || 'Floor 1', building || 'Main Wing', features || null,
        ['single', 'double', 'queen', 'king', 'twin'].includes(bed_type) ? bed_type : 'queen',
        legacyAcType, capability,
        smoking_allowed ? 1 : 0, accessible ? 1 : 0, view_type || null,
        Number(max_occupancy) > 0 ? Number(max_occupancy) : null
      ]
    );
    await logAudit({
      propertyId: req.user.property_id, userId: req.user.id, action: 'CREATE_ROOM',
      entityType: 'room', entityId: id, details: { room_number, room_type: roomType.name, floor }, req
    });
    try { require('../../services/website-sync').notifyRoomInventory(req.user.property_id); } catch (syncErr) { /* website sync is optional */ }
    res.status(201).json({ success: true, message: 'Room created', id });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// PATCH /api/v1/rooms/:id/status
router.patch('/:id/status', authenticateToken, requireRoles(...ROOM_STATUS_ROLES), async (req, res) => {
  try {
    const { id } = req.params;
    const { operational_status, housekeeping_status, maintenance_status } = req.body;
    const room = await db.get('SELECT * FROM rooms WHERE id = ? AND property_id = ?', [id, req.user.property_id]);
    if (!room) return res.status(404).json({ success: false, error: 'Room not found' });
    if (operational_status && !OPERATIONAL_STATUSES.includes(operational_status)) {
      return res.status(400).json({ success: false, error: 'Invalid operational status' });
    }
    if (housekeeping_status && !HOUSEKEEPING_STATUSES.includes(housekeeping_status)) {
      return res.status(400).json({ success: false, error: 'Invalid housekeeping status' });
    }
    if (maintenance_status && !MAINTENANCE_STATUSES.includes(maintenance_status)) {
      return res.status(400).json({ success: false, error: 'Invalid maintenance status' });
    }

    // A room under repair or with a blocking maintenance ticket cannot be put
    // back on sale by a normal status update.
    if (operational_status === 'available') {
      const blocking = await db.get(
        `SELECT COUNT(*) AS count FROM maintenance_tickets
         WHERE property_id = ? AND room_id = ? AND blocks_room = 1
           AND status IN ('open', 'in_progress', 'waiting_parts')`,
        [req.user.property_id, room.id]
      );
      const underRepair = (maintenance_status || room.maintenance_status) === 'under_repair';
      if ((Number(blocking.count) > 0 || underRepair) && !['admin', 'general_manager'].includes(req.user.role)) {
        return res.status(409).json({
          success: false,
          error: 'This room has a blocking maintenance issue. A manager must resolve it before the room can be sold.'
        });
      }
    }

    await db.run(
      `UPDATE rooms
       SET operational_status = COALESCE(?, operational_status),
           housekeeping_status = COALESCE(?, housekeeping_status),
           maintenance_status = COALESCE(?, maintenance_status)
       WHERE id = ?`,
      [operational_status, housekeeping_status, maintenance_status, id]
    );

    await logAudit({
      propertyId: req.user.property_id,
      userId: req.user.id,
      action: 'UPDATE_ROOM_STATUS',
      entityType: 'room',
      entityId: id,
      beforeValue: {
        operational_status: room.operational_status,
        housekeeping_status: room.housekeeping_status,
        maintenance_status: room.maintenance_status
      },
      details: req.body,
      req
    });

    try { require('../../services/website-sync').notifyRoomInventory(req.user.property_id); } catch (syncErr) { /* website sync is optional */ }
    const updated = await db.get('SELECT * FROM rooms WHERE id = ?', [id]);
    res.json({ success: true, room: updated });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// PATCH /api/v1/rooms/:id — room number, type, floor and features
router.patch('/:id', authenticateToken, requireRoles(...MANAGER_ROLES), async (req, res) => {
  try {
    const room = await db.get('SELECT * FROM rooms WHERE id = ? AND property_id = ?', [req.params.id, req.user.property_id]);
    if (!room) return res.status(404).json({ success: false, error: 'Room not found' });

    const roomNumber = req.body.room_number !== undefined ? String(req.body.room_number).trim() : room.room_number;
    if (!roomNumber) return res.status(400).json({ success: false, error: 'Room number is required' });
    const roomTypeId = req.body.room_type_id || room.room_type_id;
    const roomType = await db.get('SELECT * FROM room_types WHERE id = ? AND property_id = ?', [roomTypeId, req.user.property_id]);
    if (!roomType) return res.status(400).json({ success: false, error: 'Room type not found' });
    const duplicate = await db.get(
      'SELECT id FROM rooms WHERE property_id = ? AND room_number = ? COLLATE NOCASE AND id != ?',
      [req.user.property_id, roomNumber, room.id]
    );
    if (duplicate) return res.status(409).json({ success: false, error: `Room ${roomNumber} already exists` });

    const currentCapability = pricing.roomCapability(room);
    const requestedCapability = req.body.cooling_capability !== undefined
      ? req.body.cooling_capability
      : (req.body.ac_type !== undefined ? req.body.ac_type : currentCapability);
    let capability;
    try {
      capability = coolingCapabilityValue(requestedCapability, room.ac_type);
    } catch (err) {
      return res.status(err.statusCode || 400).json({ success: false, error: err.message });
    }
    if (capability !== currentCapability) {
      const blocker = await coolingChangeBlocker(room, capability);
      if (blocker) return res.status(409).json({ success: false, error: blocker });
    }
    const legacyAcType = capability === 'both'
      ? (pricing.normalizeAcType(room.ac_type) || 'ac')
      : capability;

    await db.run(
      `UPDATE rooms
       SET room_number = ?, room_type_id = ?, floor = ?, building = ?, features = ?,
           bed_type = ?, ac_type = ?, cooling_capability = ?, smoking_allowed = ?, accessible = ?, view_type = ?, max_occupancy = ?
       WHERE id = ?`,
      [
        roomNumber, roomType.id,
        req.body.floor !== undefined ? req.body.floor : room.floor,
        req.body.building !== undefined ? req.body.building : room.building,
        req.body.features !== undefined ? req.body.features : room.features,
        req.body.bed_type !== undefined
          ? (['single', 'double', 'queen', 'king', 'twin'].includes(req.body.bed_type) ? req.body.bed_type : room.bed_type)
          : room.bed_type,
        legacyAcType, capability,
        req.body.smoking_allowed !== undefined ? (req.body.smoking_allowed ? 1 : 0) : room.smoking_allowed,
        req.body.accessible !== undefined ? (req.body.accessible ? 1 : 0) : room.accessible,
        req.body.view_type !== undefined ? req.body.view_type : room.view_type,
        req.body.max_occupancy !== undefined && Number(req.body.max_occupancy) > 0
          ? Number(req.body.max_occupancy) : room.max_occupancy,
        room.id
      ]
    );
    await logAudit({
      propertyId: req.user.property_id, userId: req.user.id, action: 'UPDATE_ROOM',
      entityType: 'room', entityId: room.id,
      beforeValue: { room_number: room.room_number, room_type_id: room.room_type_id, floor: room.floor, cooling_capability: currentCapability },
      afterValue: { room_number: roomNumber, room_type_id: roomType.id, floor: req.body.floor ?? room.floor, cooling_capability: capability }, req
    });
    try { require('../../services/website-sync').notifyRoomInventory(req.user.property_id); } catch (syncErr) { /* website sync is optional */ }
    res.json({ success: true, message: 'Room updated' });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// DELETE /api/v1/rooms/:id — preserves all historical records
router.delete('/:id', authenticateToken, requireRoles(...MANAGER_ROLES), async (req, res) => {
  try {
    const room = await db.get('SELECT * FROM rooms WHERE id = ? AND property_id = ?', [req.params.id, req.user.property_id]);
    if (!room) return res.status(404).json({ success: false, error: 'Room not found' });

    const checks = [
      ['stays', 'SELECT COUNT(*) AS count FROM stays WHERE room_id = ?'],
      ['reservations', 'SELECT COUNT(*) AS count FROM reservations WHERE assigned_room_id = ?'],
      ['group bookings', 'SELECT COUNT(*) AS count FROM group_room_reservations WHERE assigned_room_id = ?'],
      ['restaurant orders', 'SELECT COUNT(*) AS count FROM restaurant_orders WHERE room_id = ?']
    ];
    for (const [label, sql] of checks) {
      const row = await db.get(sql, [room.id]);
      if (Number(row.count) > 0) {
        return res.status(409).json({
          success: false,
          error: `Room ${room.room_number} is referenced by ${label}. Keep it for history or mark it out of service instead.`
        });
      }
    }

    await db.run('DELETE FROM rooms WHERE id = ?', [room.id]);
    await logAudit({
      propertyId: req.user.property_id, userId: req.user.id, action: 'DELETE_ROOM',
      entityType: 'room', entityId: room.id, beforeValue: room, req
    });
    try { require('../../services/website-sync').notifyRoomInventory(req.user.property_id); } catch (syncErr) { /* website sync is optional */ }
    res.json({ success: true, message: 'Room deleted' });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// GET /api/v1/rooms/availability
// Checks commercial availability between check_in and check_out dates
router.get('/availability', authenticateToken, async (req, res) => {
  try {
    const { check_in, check_out, room_type_id, ac_type } = req.query;
    const wantedAc = pricing.normalizeAcType(ac_type);
    if (!check_in || !check_out) {
      return res.status(400).json({ success: false, error: 'check_in and check_out dates are required' });
    }

    // Query rooms that are sellable and have no overlapping active stay or booking.
    // Blocked, out-of-service and out-of-order rooms are never offered for sale.
    let query = `
      SELECT r.*, rt.name as room_type_name, rt.base_rate, rt.tax_rate,
             rt.ac_pricing_enabled, rt.ac_sale_mode, rt.ac_base_rate, rt.non_ac_base_rate
      FROM rooms r
      JOIN room_types rt ON r.room_type_id = rt.id
      WHERE r.property_id = ?
        AND r.operational_status NOT IN ('out_of_order', 'out_of_service', 'blocked')
        -- An occupied room can be booked for today only when the current
        -- guest is checking out today (or is already due out). If the guest
        -- leaves on a later day, the room stays blocked for that arrival.
        AND NOT (
          r.operational_status = 'occupied'
          AND date(?) <= date('now')
          AND EXISTS (
            SELECT 1 FROM stays s0
            WHERE s0.room_id = r.id
              AND s0.status IN ('occupied', 'extended')
              AND date(s0.expected_check_out) > date(?)
          )
        )
        AND r.id NOT IN (
          -- Stays overlapping
          SELECT s.room_id FROM stays s
          WHERE s.status IN ('occupied', 'extended')
            AND date(s.check_in_time) < date(?)
            AND date(s.expected_check_out) > date(?)
        )
        AND r.id NOT IN (
          -- Reservations holding the room, including unpaid/tentative holds
          SELECT res.assigned_room_id FROM reservations res
          WHERE res.assigned_room_id IS NOT NULL
            AND res.status IN ('tentative', 'awaiting_advance', 'confirmed', 'partially_paid', 'fully_prepaid', 'checked_in')
            AND date(res.check_in_date) < date(?)
            AND date(res.check_out_date) > date(?)
        )
        AND r.id NOT IN (
          -- Every room allocated to a live booking, including the second and
          -- later rooms of a multi-room booking
          SELECT ra.room_id FROM room_allocations ra
          JOIN reservations res ON res.id = ra.reservation_id
          WHERE ra.allocation_status IN ('assigned', 'checked_in')
            AND res.status IN ('tentative', 'awaiting_advance', 'confirmed', 'partially_paid', 'fully_prepaid', 'checked_in')
            AND date(res.check_in_date) < date(?)
            AND date(res.check_out_date) > date(?)
        )
        AND r.id NOT IN (
          -- Group rooms overlapping
          SELECT gr.assigned_room_id FROM group_room_reservations gr
          WHERE gr.assigned_room_id IS NOT NULL
            AND gr.status IN ('reserved', 'checked_in')
            AND date(gr.planned_check_in) < date(?)
            AND date(gr.planned_check_out) > date(?)
        )
    `;

    const params = [
      req.user.property_id,
      check_in, check_in,
      check_out, check_in,
      check_out, check_in,
      check_out, check_in,
      check_out, check_in
    ];

    if (room_type_id) {
      query += ' AND r.room_type_id = ?';
      params.push(room_type_id);
    }
    if (wantedAc) {
      query += " AND (lower(COALESCE(r.cooling_capability, '')) = 'both' OR lower(COALESCE(r.ac_type, 'ac')) = ?)";
      params.push(wantedAc);
    }

    query += ' ORDER BY r.room_number ASC';

    const availableRooms = await db.all(query, params);
    const priced = availableRooms.map(room => {
      // A 'both' room is priced for the cooling type the guest picked.
      const sellingAc = wantedAc || pricing.normalizeAcType(room.ac_type) || 'ac';
      const capability = pricing.roomCapability(room);
      return {
        ...room,
        rate: pricing.baseRateFor(room, sellingAc),
        cooling_capability: capability,
        cooling_label: pricing.capabilityLabel(capability),
        ac_type: sellingAc,
        ac_label: pricing.acLabel(sellingAc)
      };
    });

    res.json({
      success: true,
      check_in,
      check_out,
      ac_type: wantedAc,
      total_available: priced.length,
      rooms: priced
    });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// ---------------------------------------------------------------------
// Rate rules (seasonal, weekend, custom) — additive, variant aware
// ---------------------------------------------------------------------

function validateRateRule(body, existing = {}) {
  const ruleType = String(body.rule_type !== undefined ? body.rule_type : existing.rule_type || 'seasonal').toLowerCase();
  if (!pricing.RULE_TYPES.includes(ruleType)) {
    return { error: 'Rule type must be seasonal, weekend or custom' };
  }
  const acType = body.ac_type !== undefined ? pricing.normalizeAcType(body.ac_type) : pricing.normalizeAcType(existing.ac_type);
  if (body.ac_type !== undefined && String(body.ac_type).toLowerCase() !== 'any' && !acType) {
    return { error: 'Rule AC type must be any, ac or non_ac' };
  }
  const adjustmentType = String(body.adjustment_type !== undefined ? body.adjustment_type : existing.adjustment_type || 'percent').toLowerCase();
  if (!['percent', 'fixed', 'price'].includes(adjustmentType)) {
    return { error: 'Adjustment type must be percent, fixed or price' };
  }
  const value = body.adjustment_value !== undefined ? Number(body.adjustment_value) : Number(existing.adjustment_value || 0);
  if (!Number.isFinite(value) || (adjustmentType !== 'percent' && value < 0)) {
    return { error: 'Enter a valid adjustment value' };
  }
  const price = body.price !== undefined && body.price !== null && body.price !== '' ? Number(body.price) : null;
  if (price !== null && (!Number.isFinite(price) || price < 0)) {
    return { error: 'A fixed price must be zero or greater' };
  }
  const start = body.start_date !== undefined ? pricing.dateOnly(body.start_date) : pricing.dateOnly(existing.start_date);
  const end = body.end_date !== undefined ? pricing.dateOnly(body.end_date) : pricing.dateOnly(existing.end_date);
  if (start && !pricing.validDate(start)) return { error: 'Start date must be YYYY-MM-DD' };
  if (end && !pricing.validDate(end)) return { error: 'End date must be YYYY-MM-DD' };
  if (start && end && end < start) return { error: 'End date must be after the start date' };
  return {
    value: {
      room_type_id: body.room_type_id !== undefined ? (body.room_type_id || null) : (existing.room_type_id || null),
      name: body.name !== undefined ? String(body.name || '').trim() || null : (existing.name || null),
      rule_type: ruleType,
      start_date: start || null,
      end_date: end || null,
      days_of_week: body.days_of_week !== undefined ? String(body.days_of_week || '').trim() || null : (existing.days_of_week || null),
      adjustment_type: adjustmentType,
      adjustment_value: value,
      price: adjustmentType === 'price' ? price : null,
      priority: body.priority !== undefined ? Math.floor(Number(body.priority) || 0) : Number(existing.priority || 0),
      min_nights: body.min_nights !== undefined ? Math.max(0, Math.floor(Number(body.min_nights) || 0)) : Number(existing.min_nights || 0),
      stop_sell: body.stop_sell !== undefined ? (body.stop_sell ? 1 : 0) : Number(existing.stop_sell || 0),
      ac_type: body.ac_type !== undefined ? (String(body.ac_type).toLowerCase() === 'any' ? 'any' : acType) : (existing.ac_type || 'any'),
      is_active: body.is_active !== undefined ? (body.is_active ? 1 : 0) : Number(existing.is_active ?? 1)
    }
  };
}

router.get('/rate-rules', authenticateToken, async (req, res) => {
  try {
    const rows = await db.all(
      'SELECT * FROM rate_rules WHERE property_id = ? ORDER BY priority DESC, created_at ASC',
      [req.user.property_id]
    );
    res.json({ success: true, rules: rows });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

router.post('/rate-rules', authenticateToken, requireRoles(...MANAGER_ROLES), async (req, res) => {
  try {
    const parsed = validateRateRule(req.body);
    if (parsed.error) return res.status(400).json({ success: false, error: parsed.error });
    const rule = parsed.value;
    if (rule.room_type_id) {
      const owned = await db.get('SELECT id FROM room_types WHERE id = ? AND property_id = ?', [rule.room_type_id, req.user.property_id]);
      if (!owned) return res.status(404).json({ success: false, error: 'Room type not found' });
    }
    const id = uuidv4();
    await db.run(
      `INSERT INTO rate_rules (id, property_id, room_type_id, name, rule_type, start_date, end_date,
         days_of_week, adjustment_type, adjustment_value, price, priority, min_nights, stop_sell, ac_type, is_active)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [id, req.user.property_id, rule.room_type_id, rule.name, rule.rule_type, rule.start_date, rule.end_date,
        rule.days_of_week, rule.adjustment_type, rule.adjustment_value, rule.price, rule.priority,
        rule.min_nights, rule.stop_sell, rule.ac_type, rule.is_active]
    );
    await logAudit({
      propertyId: req.user.property_id, userId: req.user.id, action: 'CREATE_RATE_RULE',
      entityType: 'rate_rule', entityId: id, details: rule, req
    });
    res.status(201).json({ success: true, message: 'Rate rule created', id });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

router.patch('/rate-rules/:id', authenticateToken, requireRoles(...MANAGER_ROLES), async (req, res) => {
  try {
    const existing = await db.get('SELECT * FROM rate_rules WHERE id = ? AND property_id = ?', [req.params.id, req.user.property_id]);
    if (!existing) return res.status(404).json({ success: false, error: 'Rate rule not found' });
    const parsed = validateRateRule(req.body, existing);
    if (parsed.error) return res.status(400).json({ success: false, error: parsed.error });
    const rule = parsed.value;
    if (rule.room_type_id) {
      const owned = await db.get('SELECT id FROM room_types WHERE id = ? AND property_id = ?', [rule.room_type_id, req.user.property_id]);
      if (!owned) return res.status(404).json({ success: false, error: 'Room type not found' });
    }
    await db.run(
      `UPDATE rate_rules SET room_type_id = ?, name = ?, rule_type = ?, start_date = ?, end_date = ?,
         days_of_week = ?, adjustment_type = ?, adjustment_value = ?, price = ?, priority = ?,
         min_nights = ?, stop_sell = ?, ac_type = ?, is_active = ?
       WHERE id = ? AND property_id = ?`,
      [rule.room_type_id, rule.name, rule.rule_type, rule.start_date, rule.end_date, rule.days_of_week,
        rule.adjustment_type, rule.adjustment_value, rule.price, rule.priority, rule.min_nights,
        rule.stop_sell, rule.ac_type, rule.is_active, existing.id, req.user.property_id]
    );
    await logAudit({
      propertyId: req.user.property_id, userId: req.user.id, action: 'UPDATE_RATE_RULE',
      entityType: 'rate_rule', entityId: existing.id, beforeValue: existing, afterValue: rule, req
    });
    res.json({ success: true, message: 'Rate rule updated' });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

router.delete('/rate-rules/:id', authenticateToken, requireRoles(...MANAGER_ROLES), async (req, res) => {
  try {
    const existing = await db.get('SELECT * FROM rate_rules WHERE id = ? AND property_id = ?', [req.params.id, req.user.property_id]);
    if (!existing) return res.status(404).json({ success: false, error: 'Rate rule not found' });
    await db.run('DELETE FROM rate_rules WHERE id = ? AND property_id = ?', [existing.id, req.user.property_id]);
    await logAudit({
      propertyId: req.user.property_id, userId: req.user.id, action: 'DELETE_RATE_RULE',
      entityType: 'rate_rule', entityId: existing.id, beforeValue: existing, req
    });
    res.json({ success: true, message: 'Rate rule deleted' });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

module.exports = router;
