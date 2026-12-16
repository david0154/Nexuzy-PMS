// Demand-based dynamic room pricing.
//
// The room rate stays in room_types. This service only reads live inventory and
// booking records, decides the demand level of each stay date, and gives the
// pricing engine a per-date adjustment. It never rewrites a saved reservation,
// a stay, an invoice or a payment.
//
// Everything is property-scoped. The scheduler runs inside the local Node.js
// process and needs no internet connection.

const db = require('../config/database');
const pricing = require('./pricing');

const ACTIVE_RESERVATION_STATUSES = [
  'tentative', 'awaiting_advance', 'confirmed', 'partially_paid', 'fully_prepaid'
];
const ACTIVE_STAY_STATUSES = ['occupied', 'extended'];
const ACTIVE_GROUP_STATUSES = ['reserved', 'checked_in'];
const BLOCKING_ROOM_STATUSES = ['out_of_order', 'out_of_service', 'blocked', 'maintenance'];
const LEVELS = ['normal', 'high', 'low'];
const RECOMMENDATION_STATUSES = ['pending', 'approved', 'rejected', 'expired'];

const DEFAULT_SETTINGS = {
  is_enabled: 0,
  high_demand_enabled: 1,
  high_demand_threshold: 80,
  high_adjustment_type: 'percent',
  high_adjustment_value: 15,
  max_increase_percent: 30,
  normal_demand_threshold: 70,
  low_demand_enabled: 1,
  low_demand_threshold: 40,
  low_adjustment_type: 'percent',
  low_adjustment_value: 10,
  max_discount_percent: 25,
  automatic_low_discount: 0,
  min_room_price: 0,
  max_room_price: 0,
  max_daily_change_percent: 20,
  evaluation_interval_minutes: 15,
  minimum_available_rooms: 0
};

function round2(value) {
  return Math.round((Number(value) + Number.EPSILON) * 100) / 100;
}

function dateOnly(value) {
  return String(value || '').slice(0, 10);
}

function validDate(value) {
  return /^\d{4}-\d{2}-\d{2}$/.test(dateOnly(value));
}

function today() {
  return new Date().toISOString().slice(0, 10);
}

function addDays(isoDate, days) {
  return pricing.addDays(dateOnly(isoDate), days);
}

/** Every date in [from, to). */
function dateList(from, to) {
  const list = [];
  let date = dateOnly(from);
  const end = dateOnly(to);
  while (date < end) {
    list.push(date);
    date = addDays(date, 1);
  }
  return list;
}

function numberInRange(value, min, max, fallback) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

function normalizeType(value) {
  const text = String(value || '').trim().toLowerCase();
  return ['percent', 'fixed'].includes(text) ? text : 'percent';
}

function normalizeSettings(row) {
  const out = { ...DEFAULT_SETTINGS };
  if (row) {
    for (const key of Object.keys(DEFAULT_SETTINGS)) {
      if (row[key] !== undefined && row[key] !== null) out[key] = row[key];
    }
    out.id = row.id || null;
    out.property_id = row.property_id;
  }
  out.is_enabled = Number(out.is_enabled) ? 1 : 0;
  out.high_demand_enabled = Number(out.high_demand_enabled) ? 1 : 0;
  out.low_demand_enabled = Number(out.low_demand_enabled) ? 1 : 0;
  out.automatic_low_discount = Number(out.automatic_low_discount) ? 1 : 0;
  out.high_demand_threshold = numberInRange(out.high_demand_threshold, 1, 100, 80);
  out.normal_demand_threshold = numberInRange(out.normal_demand_threshold, 0, 100, 70);
  out.low_demand_threshold = numberInRange(out.low_demand_threshold, 0, 100, 40);
  out.max_increase_percent = numberInRange(out.max_increase_percent, 0, 500, 30);
  out.max_discount_percent = numberInRange(out.max_discount_percent, 0, 100, 25);
  out.high_adjustment_value = Math.max(0, Number(out.high_adjustment_value) || 0);
  out.low_adjustment_value = Math.max(0, Number(out.low_adjustment_value) || 0);
  out.high_adjustment_type = normalizeType(out.high_adjustment_type);
  out.low_adjustment_type = normalizeType(out.low_adjustment_type);
  out.min_room_price = Math.max(0, Number(out.min_room_price) || 0);
  out.max_room_price = Math.max(0, Number(out.max_room_price) || 0);
  out.max_daily_change_percent = numberInRange(out.max_daily_change_percent, 0, 500, 20);
  out.evaluation_interval_minutes = Math.max(1, Math.round(Number(out.evaluation_interval_minutes) || 15));
  out.minimum_available_rooms = Math.max(0, Math.round(Number(out.minimum_available_rooms) || 0));
  if (out.max_room_price > 0 && out.min_room_price > out.max_room_price) {
    out.max_room_price = out.min_room_price;
  }
  return out;
}

async function getSettings(propertyId, conn = db) {
  try {
    const row = await conn.get('SELECT * FROM demand_pricing_settings WHERE property_id = ?', [propertyId]);
    return normalizeSettings(row);
  } catch (err) {
    // A database before this release simply has dynamic pricing off.
    return normalizeSettings(null);
  }
}

const NUMERIC_FIELDS = {
  high_demand_threshold: [1, 100],
  normal_demand_threshold: [0, 100],
  low_demand_threshold: [0, 100],
  max_increase_percent: [0, 500],
  max_discount_percent: [0, 100],
  high_adjustment_value: [0, 1000000],
  low_adjustment_value: [0, 1000000],
  min_room_price: [0, 10000000],
  max_room_price: [0, 10000000],
  max_daily_change_percent: [0, 500],
  evaluation_interval_minutes: [1, 1440],
  minimum_available_rooms: [0, 10000]
};

function validateSettingsPatch(current, body) {
  const patch = {};
  for (const key of ['is_enabled', 'high_demand_enabled', 'low_demand_enabled', 'automatic_low_discount']) {
    if (body[key] !== undefined) patch[key] = body[key] ? 1 : 0;
  }
  for (const key of ['high_adjustment_type', 'low_adjustment_type']) {
    if (body[key] !== undefined) {
      const type = String(body[key]).toLowerCase();
      if (!['percent', 'fixed'].includes(type)) {
        throw new Error('Adjustment type must be percent or fixed.');
      }
      patch[key] = type;
    }
  }
  for (const [key, [min, max]] of Object.entries(NUMERIC_FIELDS)) {
    if (body[key] === undefined) continue;
    const value = Number(body[key]);
    if (!Number.isFinite(value) || value < min || value > max) {
      throw new Error(`${key.replace(/_/g, ' ')} must be between ${min} and ${max}.`);
    }
    patch[key] = value;
  }
  const merged = { ...current, ...patch };
  if (merged.normal_demand_threshold > merged.high_demand_threshold) {
    throw new Error('The normal-demand threshold cannot be above the high-demand threshold.');
  }
  if (merged.low_demand_threshold > merged.normal_demand_threshold) {
    throw new Error('The low-demand threshold cannot be above the normal-demand threshold.');
  }
  if (merged.min_room_price > 0 && merged.max_room_price > 0 && merged.min_room_price > merged.max_room_price) {
    throw new Error('The minimum room price cannot be above the maximum room price.');
  }
  return patch;
}

async function saveSettings(propertyId, patch) {
  const existing = await db.get('SELECT id FROM demand_pricing_settings WHERE property_id = ?', [propertyId]);
  if (!existing) {
    const merged = { ...DEFAULT_SETTINGS, ...patch };
    await db.run(
      `INSERT INTO demand_pricing_settings
       (id, property_id, is_enabled, high_demand_enabled, high_demand_threshold, high_adjustment_type,
        high_adjustment_value, max_increase_percent, normal_demand_threshold, low_demand_enabled,
        low_demand_threshold, low_adjustment_type, low_adjustment_value, max_discount_percent,
        automatic_low_discount, min_room_price, max_room_price, max_daily_change_percent,
        evaluation_interval_minutes, minimum_available_rooms, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)`,
      [
        require('uuid').v4(), propertyId,
        Number(merged.is_enabled) ? 1 : 0, Number(merged.high_demand_enabled) ? 1 : 0,
        merged.high_demand_threshold, merged.high_adjustment_type, merged.high_adjustment_value,
        merged.max_increase_percent, merged.normal_demand_threshold,
        Number(merged.low_demand_enabled) ? 1 : 0, merged.low_demand_threshold,
        merged.low_adjustment_type, merged.low_adjustment_value, merged.max_discount_percent,
        Number(merged.automatic_low_discount) ? 1 : 0, merged.min_room_price, merged.max_room_price,
        merged.max_daily_change_percent, merged.evaluation_interval_minutes, merged.minimum_available_rooms
      ]
    );
    return getSettings(propertyId);
  }
  const keys = Object.keys(patch);
  if (!keys.length) return getSettings(propertyId);
  await db.run(
    `UPDATE demand_pricing_settings SET ${keys.map(key => `${key} = ?`).join(', ')}, updated_at = CURRENT_TIMESTAMP
     WHERE property_id = ?`,
    [...keys.map(key => patch[key]), propertyId]
  );
  return getSettings(propertyId);
}

// ---------------------------------------------------------------
// Inventory and booking reads (all property-scoped)
// ---------------------------------------------------------------

function capabilitySupports(capability, acType) {
  return pricing.capabilitySupports(capability, acType);
}

function roomState(rooms) {
  return rooms.map(room => ({
    id: room.id,
    roomTypeId: room.room_type_id,
    capability: pricing.normalizeCoolingCapability(room.cooling_capability, room.ac_type),
    sellingAc: pricing.normalizeAcType(room.ac_type) || 'ac',
    sellable: !BLOCKING_ROOM_STATUSES.includes(String(room.operational_status || '').toLowerCase())
  }));
}

/**
 * One sample of the hotel for a date window. It counts every booking that
 * covers a date, so a reservation and its stay are never counted twice: a
 * checked-in stay is counted from the stay, and its reservation is skipped.
 */
async function loadWindow(conn, propertyId, from, to) {
  const rooms = roomState(await conn.all(
    'SELECT id, room_type_id, cooling_capability, ac_type, operational_status FROM rooms WHERE property_id = ?',
    [propertyId]
  ));
  const stays = await conn.all(
    `SELECT s.room_id, date(s.check_in_time) AS from_date, date(s.expected_check_out) AS to_date
     FROM stays s
     WHERE s.property_id = ? AND s.status IN (${ACTIVE_STAY_STATUSES.map(() => '?').join(',')})
       AND date(s.expected_check_out) > date(?) AND date(s.check_in_time) < date(?)`,
    [propertyId, ...ACTIVE_STAY_STATUSES, from, to]
  );
  const reservations = await conn.all(
    `SELECT res.id, res.room_type_id, res.ac_preference, res.room_count,
            res.check_in_date AS from_date, res.check_out_date AS to_date,
            ra.room_id AS allocated_room_id, res.assigned_room_id
     FROM reservations res
     LEFT JOIN room_allocations ra ON ra.reservation_id = res.id AND ra.allocation_status IN ('assigned', 'checked_in')
     WHERE res.property_id = ? AND res.status IN (${ACTIVE_RESERVATION_STATUSES.map(() => '?').join(',')})
       AND date(res.check_out_date) > date(?) AND date(res.check_in_date) < date(?)`,
    [propertyId, ...ACTIVE_RESERVATION_STATUSES, from, to]
  );
  const groupSlots = await conn.all(
    `SELECT gr.id, gr.room_type_id, gr.ac_type, gr.assigned_room_id,
            gr.planned_check_in AS from_date, gr.planned_check_out AS to_date
     FROM group_room_reservations gr
     JOIN group_reservations g ON gr.group_id = g.id
     WHERE g.property_id = ? AND gr.status IN (${ACTIVE_GROUP_STATUSES.map(() => '?').join(',')})
       AND date(gr.planned_check_out) > date(?) AND date(gr.planned_check_in) < date(?)`,
    [propertyId, ...ACTIVE_GROUP_STATUSES, from, to]
  );
  return { rooms, stays, reservations, groupSlots };
}

function covers(date, from, to) {
  return dateOnly(from) <= date && date < dateOnly(to);
}

/**
 * Occupancy for one category and cooling type on one date.
 * Returns total sellable rooms, booked rooms and the occupancy percentage.
 */
function occupancyFor(window, roomTypeId, acType, date) {
  const typeRooms = window.rooms.filter(room => room.roomTypeId === roomTypeId);
  const sellable = typeRooms.filter(room => room.sellable && capabilitySupports(room.capability, acType));
  const bookedRooms = new Set();

  for (const stay of window.stays) {
    if (!covers(date, stay.from_date, stay.to_date)) continue;
    const room = typeRooms.find(item => item.id === stay.room_id);
    if (!room || !room.sellable) continue;
    if (!capabilitySupports(room.capability, acType)) continue;
    bookedRooms.add(room.id);
  }
  for (const res of window.reservations) {
    if (!covers(date, res.from_date, res.to_date)) continue;
    const roomId = res.allocated_room_id || res.assigned_room_id;
    if (roomId) {
      const room = typeRooms.find(item => item.id === roomId);
      if (!room || !room.sellable || !capabilitySupports(room.capability, acType)) continue;
      bookedRooms.add(room.id);
      continue;
    }
    if (res.room_type_id !== roomTypeId) continue;
    const wanted = pricing.normalizeAcType(res.ac_preference);
    if (wanted && wanted !== acType) continue;
    // An unassigned booking still removes a room from sale for that date.
    // The key is the same for AC and Non-AC passes, so a Both room booking is
    // never counted twice in the daily total.
    const count = Math.max(1, Math.round(Number(res.room_count) || 1));
    for (let i = 0; i < count; i += 1) bookedRooms.add(`res-${res.id}-${i}`);
  }
  for (const slot of window.groupSlots) {
    if (!covers(date, slot.from_date, slot.to_date)) continue;
    if (slot.assigned_room_id) {
      const room = typeRooms.find(item => item.id === slot.assigned_room_id);
      if (!room || !room.sellable || !capabilitySupports(room.capability, acType)) continue;
      bookedRooms.add(room.id);
      continue;
    }
    if (slot.room_type_id !== roomTypeId) continue;
    const slotAc = pricing.normalizeAcType(slot.ac_type) || 'ac';
    if (slotAc !== acType) continue;
    bookedRooms.add(`grp-${slot.id}`);
  }

  const total = sellable.length;
  const booked = Math.min(total, bookedRooms.size);
  return {
    total_sellable_rooms: total,
    booked_rooms: booked,
    available_rooms: Math.max(0, total - booked),
    occupancy_percent: total ? round2((booked / total) * 100) : 0,
    // The keys let the daily summary combine AC and Non-AC without counting a
    // room twice when it is set to AC / Non-AC (Both).
    booked_keys: bookedRooms
  };
}

// Occupancy for the whole hotel on one date: every sellable room counts once,
// and every booking (any category) counts once. The high-demand limit is set
// for the hotel, not for one category, so when total bookings cross the limit
// every category gets the increase.
function propertyOccupancyFor(window, roomTypes, date) {
  const keys = new Set();
  for (const roomType of roomTypes || []) {
    for (const type of pricing.categoryAcOptions(roomType)) {
      const occ = occupancyFor(window, roomType.id, type, date);
      for (const key of occ.booked_keys || []) keys.add(key);
    }
  }
  const total = window.rooms.filter(room => room.sellable).length;
  const booked = Math.min(total, keys.size);
  return {
    total_sellable_rooms: total,
    booked_rooms: booked,
    available_rooms: Math.max(0, total - booked),
    occupancy_percent: total ? round2((booked / total) * 100) : 0
  };
}

// ---------------------------------------------------------------
// Demand level and adjustment
// ---------------------------------------------------------------

// High demand follows the total hotel occupancy limit and applies to every
// room category. Low-demand offers still follow the occupancy of the category
// they belong to, so an empty category can be discounted on its own.
function decideDemandLevel(categoryOcc, propertyOcc, settings, previous) {
  const high = Number(settings.high_demand_threshold);
  const normal = Number(settings.normal_demand_threshold);
  const low = Number(settings.low_demand_threshold);
  const totalOcc = propertyOcc ? propertyOcc.occupancy_percent : categoryOcc.occupancy_percent;
  if (settings.high_demand_enabled && totalOcc >= high) return 'high';
  // Hysteresis: a high-demand day stays high until total occupancy drops under
  // the normal threshold, so the price does not switch back and forth.
  if (settings.high_demand_enabled && previous === 'high' && totalOcc > normal) return 'high';
  if (settings.low_demand_enabled && categoryOcc.occupancy_percent <= low) return 'low';
  return 'normal';
}

function decideLevel(occ, settings, previous) {
  const high = Number(settings.high_demand_threshold);
  const normal = Number(settings.normal_demand_threshold);
  const low = Number(settings.low_demand_threshold);
  if (settings.high_demand_enabled && occ >= high) return 'high';
  if (settings.high_demand_enabled && previous === 'high' && occ > normal) return 'high';
  if (settings.low_demand_enabled && occ <= low) return 'low';
  return 'normal';
}

function highAdjustment(baseRate, settings) {
  let amount = settings.high_adjustment_type === 'fixed'
    ? Number(settings.high_adjustment_value) || 0
    : baseRate * ((Number(settings.high_adjustment_value) || 0) / 100);
  const cap = Number(settings.max_increase_percent) || 0;
  if (cap > 0) amount = Math.min(amount, baseRate * (cap / 100));
  const dailyCap = Number(settings.max_daily_change_percent) || 0;
  if (dailyCap > 0) amount = Math.min(amount, baseRate * (dailyCap / 100));
  return round2(Math.max(0, amount));
}

function lowAdjustment(baseRate, settings) {
  let amount = settings.low_adjustment_type === 'fixed'
    ? Number(settings.low_adjustment_value) || 0
    : baseRate * ((Number(settings.low_adjustment_value) || 0) / 100);
  const cap = Number(settings.max_discount_percent) || 0;
  if (cap > 0) amount = Math.min(amount, baseRate * (cap / 100));
  return -round2(Math.min(Math.max(0, amount), baseRate));
}

function clampToProtection(rate, settings) {
  let value = rate;
  if (Number(settings.min_room_price) > 0) value = Math.max(value, Number(settings.min_room_price));
  if (Number(settings.max_room_price) > 0) value = Math.min(value, Number(settings.max_room_price));
  return round2(Math.max(0, value));
}

function settingsForClient(settings) {
  return {
    is_enabled: Number(settings.is_enabled) ? 1 : 0,
    high_demand_enabled: Number(settings.high_demand_enabled) ? 1 : 0,
    high_demand_threshold: settings.high_demand_threshold,
    high_adjustment_type: settings.high_adjustment_type,
    high_adjustment_value: settings.high_adjustment_value,
    max_increase_percent: settings.max_increase_percent,
    normal_demand_threshold: settings.normal_demand_threshold,
    low_demand_enabled: Number(settings.low_demand_enabled) ? 1 : 0,
    low_demand_threshold: settings.low_demand_threshold,
    low_adjustment_type: settings.low_adjustment_type,
    low_adjustment_value: settings.low_adjustment_value,
    max_discount_percent: settings.max_discount_percent,
    automatic_low_discount: Number(settings.automatic_low_discount) ? 1 : 0,
    min_room_price: settings.min_room_price,
    max_room_price: settings.max_room_price,
    max_daily_change_percent: settings.max_daily_change_percent,
    evaluation_interval_minutes: settings.evaluation_interval_minutes,
    minimum_available_rooms: settings.minimum_available_rooms
  };
}

async function previousLevels(conn, propertyId, roomTypeId, acType, dates) {
  if (!dates.length) return new Map();
  const rows = await conn.all(
    `SELECT stay_date, demand_level FROM demand_pricing_snapshots
     WHERE property_id = ? AND room_type_id = ? AND ac_type = ?
       AND stay_date IN (${dates.map(() => '?').join(',')})`,
    [propertyId, roomTypeId, acType, ...dates]
  ).catch(() => []);
  return new Map((rows || []).map(row => [dateOnly(row.stay_date), row.demand_level]));
}

async function approvedRecommendations(conn, propertyId, roomTypeId, acType, dates) {
  if (!dates.length) return new Map();
  const rows = await conn.all(
    `SELECT * FROM demand_pricing_recommendations
     WHERE property_id = ? AND room_type_id = ? AND ac_type = ? AND status = 'approved'
       AND start_date <= ? AND end_date >= ?`,
    [propertyId, roomTypeId, acType, dates[dates.length - 1], dates[0]]
  ).catch(() => []);
  const map = new Map();
  for (const row of rows || []) {
    for (const date of dates) {
      if (dateOnly(row.start_date) <= date && date <= dateOnly(row.end_date)) map.set(date, row);
    }
  }
  return map;
}

/**
 * The demand map for one category and cooling type over a stay.
 * Returns null when dynamic pricing is off, so the caller keeps the old price.
 */
async function quoteContext(propertyId, roomType, acType, checkIn, checkOut, conn = db) {
  if (!roomType) return null;
  const settings = await getSettings(propertyId, conn);
  if (!settings.is_enabled) return null;
  const dates = dateList(checkIn, checkOut);
  if (!dates.length) return null;
  const type = pricing.normalizeAcType(acType) || 'ac';
  const window = await loadWindow(conn, propertyId, dates[0], addDays(dates[dates.length - 1], 1));
  const roomTypes = await conn.all('SELECT * FROM room_types WHERE property_id = ?', [propertyId]);
  const previous = await previousLevels(conn, propertyId, roomType.id, type, dates);
  const approved = settings.automatic_low_discount
    ? await approvedRecommendations(conn, propertyId, roomType.id, type, dates)
    : new Map();
  const baseRate = pricing.baseRateFor(roomType, type);
  const byDate = {};
  for (const date of dates) {
    const occ = occupancyFor(window, roomType.id, type, date);
    const propertyOcc = propertyOccupancyFor(window, roomTypes, date);
    const level = decideDemandLevel(occ, propertyOcc, settings, previous.get(date));
    let adjustmentType = 'fixed';
    let adjustmentValue = 0;
    const approvedRow = level === 'low' ? approved.get(date) : null;
    if (level === 'high') {
      const amount = highAdjustment(baseRate, settings);
      adjustmentValue = amount;
    } else if (level === 'low' && settings.automatic_low_discount) {
      const amount = approvedRow
        ? -round2(Math.max(0, baseRate - Number(approvedRow.suggested_rate)))
        : lowAdjustment(baseRate, settings);
      adjustmentValue = amount;
    } else if (level === 'low' && approvedRow) {
      // An approved offer is a suggestion until the hotel turns automatic low
      // pricing on. It is shown, but the rate does not change by itself.
      adjustmentValue = 0;
    }
    byDate[date] = {
      level,
      occupancy_percent: occ.occupancy_percent,
      total_sellable_rooms: occ.total_sellable_rooms,
      booked_rooms: occ.booked_rooms,
      property_occupancy_percent: propertyOcc.occupancy_percent,
      property_total_sellable_rooms: propertyOcc.total_sellable_rooms,
      property_booked_rooms: propertyOcc.booked_rooms,
      threshold_basis: 'property_total',
      adjustment_type: adjustmentType,
      adjustment_value: adjustmentValue,
      max_increase_percent: settings.max_increase_percent
    };
  }
  return {
    by_date: byDate,
    price_protection: {
      min_price: settings.min_room_price,
      max_price: settings.max_room_price
    }
  };
}

// ---------------------------------------------------------------
// Snapshots and recommendations
// ---------------------------------------------------------------

async function evaluateProperty(propertyId, { days = 30, conn = db } = {}) {
  const settings = await getSettings(propertyId, conn);
  if (!settings.is_enabled) return { enabled: false, snapshots: 0, recommendations: 0 };
  const roomTypes = await conn.all('SELECT * FROM room_types WHERE property_id = ?', [propertyId]);
  const from = today();
  const dates = [];
  for (let i = 0; i < Math.max(1, Math.min(90, Number(days) || 30)); i += 1) dates.push(addDays(from, i));
  const window = await loadWindow(conn, propertyId, dates[0], addDays(dates[dates.length - 1], 1));
  const propertyOccByDate = new Map(dates.map(date => [date, propertyOccupancyFor(window, roomTypes, date)]));
  let snapshots = 0;
  let created = 0;
  for (const roomType of roomTypes) {
    const hasRooms = window.rooms.some(room => room.roomTypeId === roomType.id);
    if (!hasRooms) continue;
    for (const type of pricing.categoryAcOptions(roomType)) {
      const previous = await previousLevels(conn, propertyId, roomType.id, type, dates);
      for (const date of dates) {
        const occ = occupancyFor(window, roomType.id, type, date);
        if (!occ.total_sellable_rooms) continue;
        const level = decideDemandLevel(occ, propertyOccByDate.get(date), settings, previous.get(date));
        const baseRate = pricing.baseRateFor(roomType, type);
        const adjustment = level === 'high'
          ? highAdjustment(baseRate, settings)
          : (level === 'low' && settings.automatic_low_discount ? lowAdjustment(baseRate, settings) : 0);
        const sellingRate = clampToProtection(baseRate + adjustment, settings);
        await conn.run(
          `INSERT INTO demand_pricing_snapshots
           (id, property_id, room_type_id, ac_type, stay_date, total_sellable_rooms, booked_rooms,
            occupancy_percent, demand_level, base_rate, selling_rate, calculated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
           ON CONFLICT(property_id, room_type_id, ac_type, stay_date) DO UPDATE SET
             total_sellable_rooms = excluded.total_sellable_rooms,
             booked_rooms = excluded.booked_rooms,
             occupancy_percent = excluded.occupancy_percent,
             demand_level = excluded.demand_level,
             base_rate = excluded.base_rate,
             selling_rate = excluded.selling_rate,
             calculated_at = CURRENT_TIMESTAMP`,
          [
            require('uuid').v4(), propertyId, roomType.id, type, date,
            occ.total_sellable_rooms, occ.booked_rooms, occ.occupancy_percent, level,
            round2(baseRate), sellingRate
          ]
        );
        snapshots += 1;
        if (level === 'low' && settings.low_demand_enabled) {
          created += await upsertLowRecommendation(conn, {
            propertyId, roomType, type, date, baseRate, occ, settings
          });
        }
      }
    }
  }
  return { enabled: true, snapshots, recommendations: created };
}

async function upsertLowRecommendation(conn, { propertyId, roomType, type, date, baseRate, occ, settings }) {
  const existing = await conn.get(
    `SELECT id FROM demand_pricing_recommendations
     WHERE property_id = ? AND room_type_id = ? AND ac_type = ? AND start_date = ? AND end_date = ?`,
    [propertyId, roomType.id, type, date, date]
  );
  if (existing) return 0;
  let discount = settings.low_adjustment_type === 'fixed'
    ? (baseRate > 0 ? (Number(settings.low_adjustment_value) || 0) / baseRate * 100 : 0)
    : Number(settings.low_adjustment_value) || 0;
  if (settings.max_discount_percent > 0) discount = Math.min(discount, settings.max_discount_percent);
  discount = round2(Math.max(0, Math.min(100, discount)));
  let suggested = clampToProtection(baseRate * (1 - discount / 100), settings);
  if (suggested >= baseRate) return 0;
  const reason = occ.occupancy_percent === 0
    ? `No rooms sold yet for ${date} (0% occupancy).`
    : `Only ${occ.booked_rooms} of ${occ.total_sellable_rooms} rooms are sold for ${date} (${occ.occupancy_percent}% occupancy).`;
  await conn.run(
    `INSERT INTO demand_pricing_recommendations
     (id, property_id, room_type_id, ac_type, start_date, end_date, original_rate, suggested_rate,
      discount_percent, reason, status, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', CURRENT_TIMESTAMP)`,
    [
      require('uuid').v4(), propertyId, roomType.id, type, date, date,
      round2(baseRate), suggested, discount, reason
    ]
  );
  return 1;
}

async function listRecommendations(propertyId, { status = null, limit = 100 } = {}) {
  const params = [propertyId];
  let filter = '';
  if (status && RECOMMENDATION_STATUSES.includes(status)) {
    filter = 'AND r.status = ?';
    params.push(status);
  }
  params.push(Math.max(1, Math.min(500, Number(limit) || 100)));
  return db.all(
    `SELECT r.*, rt.name AS room_type_name
     FROM demand_pricing_recommendations r
     JOIN room_types rt ON rt.id = r.room_type_id
     WHERE r.property_id = ? ${filter}
     ORDER BY CASE r.status WHEN 'pending' THEN 0 ELSE 1 END, r.start_date ASC
     LIMIT ?`,
    params
  );
}

async function decideRecommendation(propertyId, id, status, userId, suggestedRate = null) {
  if (!['approved', 'rejected', 'expired'].includes(status)) {
    throw new Error('Status must be approved, rejected or expired.');
  }
  const row = await db.get(
    'SELECT * FROM demand_pricing_recommendations WHERE id = ? AND property_id = ?',
    [id, propertyId]
  );
  if (!row) throw new Error('Recommendation not found for this property.');
  if (status === 'approved' && suggestedRate !== null && suggestedRate !== undefined) {
    const rate = Number(suggestedRate);
    if (!Number.isFinite(rate) || rate <= 0) throw new Error('Enter a valid suggested rate.');
    const discount = row.original_rate > 0
      ? round2(Math.max(0, 100 - (rate / row.original_rate) * 100)) : 0;
    await db.run(
      `UPDATE demand_pricing_recommendations
       SET suggested_rate = ?, discount_percent = ?, status = 'approved', approved_by = ?,
           approved_at = CURRENT_TIMESTAMP WHERE id = ? AND property_id = ?`,
      [round2(rate), discount, userId, id, propertyId]
    );
    return db.get('SELECT * FROM demand_pricing_recommendations WHERE id = ?', [id]);
  }
  await db.run(
    `UPDATE demand_pricing_recommendations
     SET status = ?, approved_by = ?, approved_at = CURRENT_TIMESTAMP WHERE id = ? AND property_id = ?`,
    [status, userId, id, propertyId]
  );
  return db.get('SELECT * FROM demand_pricing_recommendations WHERE id = ?', [id]);
}

// ---------------------------------------------------------------
// Dashboard analytics
// ---------------------------------------------------------------

async function analytics(propertyId, { from = null, to = null, roomTypeId = null } = {}) {
  const start = validDate(from) ? dateOnly(from) : today();
  const end = validDate(to) ? dateOnly(to) : addDays(start, 29);
  const dates = dateList(start, addDays(end, 1));
  const settings = await getSettings(propertyId);
  const rooms = roomState(await db.all(
    'SELECT id, room_type_id, cooling_capability, ac_type, operational_status FROM rooms WHERE property_id = ?',
    [propertyId]
  ));
  const roomTypes = await db.all('SELECT * FROM room_types WHERE property_id = ? ORDER BY name', [propertyId]);
  const window = await loadWindow(db, propertyId, start, addDays(end, 1));
  const propertyOccByDate = new Map(dates.map(date => [date, propertyOccupancyFor(window, roomTypes, date)]));
  const snapshots = await db.all(
    `SELECT * FROM demand_pricing_snapshots
     WHERE property_id = ? AND stay_date BETWEEN ? AND ?
     ORDER BY stay_date ASC`,
    [propertyId, start, end]
  ).catch(() => []);

  const categoryRows = [];
  const trend = [];
  const dayTotals = new Map();
  const dayBookedKeys = new Map();
  // A physical room is one room on the calendar, even when it can sell as AC
  // or Non-AC. Count each sellable room once for the chosen category filter.
  const physicalSellable = window.rooms
    .filter(room => room.sellable && (!roomTypeId || room.roomTypeId === roomTypeId))
    .length;
  for (const date of dates) {
    let dayBooked = 0;
    let dayRate = 0;
    let rateCount = 0;
    const dateBookedKeys = new Set();
    for (const roomType of roomTypes) {
      if (roomTypeId && roomType.id !== roomTypeId) continue;
      for (const type of pricing.categoryAcOptions(roomType)) {
        const occ = occupancyFor(window, roomType.id, type, date);
        if (occ.booked_keys) for (const key of occ.booked_keys) dateBookedKeys.add(key);
        if (!occ.total_sellable_rooms) continue;
        const level = decideDemandLevel(
          occ, propertyOccByDate.get(date), settings,
          (snapshots.find(s => s.room_type_id === roomType.id && s.ac_type === type
            && dateOnly(s.stay_date) === date) || {}).demand_level
        );
        const base = pricing.baseRateFor(roomType, type);
        const snap = snapshots.find(s => s.room_type_id === roomType.id && s.ac_type === type
          && dateOnly(s.stay_date) === date);
        const selling = snap ? Number(snap.selling_rate) : base;
        categoryRows.push({
          room_type_id: roomType.id,
          room_type_name: roomType.name,
          ac_type: type,
          ac_label: pricing.acLabel(type),
          stay_date: date,
          total_sellable_rooms: occ.total_sellable_rooms,
          booked_rooms: occ.booked_rooms,
          occupancy_percent: occ.occupancy_percent,
          demand_level: level,
          base_rate: round2(base),
          selling_rate: round2(selling)
        });
        dayRate += Number(selling) || 0;
        rateCount += 1;
      }
    }
    const dayTotal = physicalSellable;
    dayBooked = Math.min(dayTotal, dateBookedKeys.size);
    dayTotals.set(date, dayTotal);
    dayBookedKeys.set(date, dayBooked);
    trend.push({
      date,
      total_sellable_rooms: dayTotal,
      booked_rooms: dayBooked,
      occupancy_percent: dayTotal ? round2((dayBooked / dayTotal) * 100) : 0,
      average_selling_rate: rateCount ? round2(dayRate / rateCount) : 0
    });
  }

  const categoryMap = new Map();
  for (const row of categoryRows) {
    const key = `${row.room_type_id}|${row.ac_type}`;
    const entry = categoryMap.get(key) || {
      room_type_id: row.room_type_id,
      room_type_name: row.room_type_name,
      ac_type: row.ac_type,
      ac_label: row.ac_label,
      total_sellable_rooms: 0,
      booked_rooms: 0,
      base_rate: row.base_rate,
      selling_rate: 0,
      days: 0,
      high_days: 0,
      normal_days: 0,
      low_days: 0
    };
    entry.total_sellable_rooms += row.total_sellable_rooms;
    entry.booked_rooms += row.booked_rooms;
    entry.selling_rate += row.selling_rate;
    entry.days += 1;
    if (row.demand_level === 'high') entry.high_days += 1;
    else if (row.demand_level === 'low') entry.low_days += 1;
    else entry.normal_days += 1;
    categoryMap.set(key, entry);
  }
  const categories = [...categoryMap.values()].map(entry => ({
    ...entry,
    occupancy_percent: entry.total_sellable_rooms
      ? round2((entry.booked_rooms / entry.total_sellable_rooms) * 100) : 0,
    average_selling_rate: entry.days ? round2(entry.selling_rate / entry.days) : 0
  }));

  const acCount = { ac: { total: 0, booked: 0 }, non_ac: { total: 0, booked: 0 } };
  for (const category of categories) {
    if (acCount[category.ac_type]) {
      acCount[category.ac_type].total += category.total_sellable_rooms;
      acCount[category.ac_type].booked += category.booked_rooms;
    }
  }

  const sellableRooms = rooms.filter(room => room.sellable).length;
  const occupiedToday = trend.length ? trend[0].booked_rooms : 0;
  const totalToday = trend.length ? trend[0].total_sellable_rooms : 0;
  const avgSelling = categories.length
    ? round2(categories.reduce((sum, c) => sum + c.average_selling_rate, 0) / categories.length) : 0;
  const potential = round2(categories.reduce(
    (sum, c) => sum + Math.max(0, (c.average_selling_rate - c.base_rate) * c.booked_rooms), 0
  ));
  const pending = await db.get(
    "SELECT COUNT(*) AS n FROM demand_pricing_recommendations WHERE property_id = ? AND status = 'pending'",
    [propertyId]
  ).catch(() => ({ n: 0 }));

  // One row per date for the calendar view: occupancy, average rate and the
  // demand level of that day.
  const daily = dates.map(date => {
    const rows = categoryRows.filter(row => row.stay_date === date);
    const total = dayTotals.has(date) ? dayTotals.get(date) : 0;
    const booked = dayBookedKeys.has(date) ? dayBookedKeys.get(date) : 0;
    const selling = rows.length
      ? round2(rows.reduce((sum, row) => sum + row.selling_rate, 0) / rows.length) : 0;
    const base = rows.length
      ? round2(rows.reduce((sum, row) => sum + row.base_rate, 0) / rows.length) : 0;
    return {
      date,
      total_sellable_rooms: total,
      booked_rooms: booked,
      available_rooms: Math.max(0, total - booked),
      occupancy_percent: total ? round2((booked / total) * 100) : 0,
      average_selling_rate: selling,
      average_base_rate: base,
      high_days: rows.filter(row => row.demand_level === 'high').length,
      low_days: rows.filter(row => row.demand_level === 'low').length,
      demand_level: rows.some(row => row.demand_level === 'high')
        ? 'high'
        : (rows.length && rows.every(row => row.demand_level === 'low') ? 'low' : 'normal')
    };
  });

  return {
    settings: settingsForClient(settings),
    kpi: {
      total_sellable_rooms: sellableRooms,
      occupied_or_reserved_rooms: occupiedToday,
      occupancy_percent: totalToday ? round2((occupiedToday / totalToday) * 100) : 0,
      high_demand_categories: categories.filter(c => c.high_days > 0).length,
      normal_demand_categories: categories.filter(c => c.normal_days >= c.days).length,
      low_demand_categories: categories.filter(c => c.low_days > 0).length,
      average_selling_rate: avgSelling,
      potential_revenue_improvement: potential,
      pending_recommendations: Number(pending.n) || 0
    },
    categories,
    trend,
    daily,
    ac_split: [
      { ac_type: 'ac', label: 'AC', total: acCount.ac.total, booked: acCount.ac.booked },
      { ac_type: 'non_ac', label: 'Non-AC', total: acCount.non_ac.total, booked: acCount.non_ac.booked }
    ],
    from: start,
    to: end
  };
}

async function pricePreview(propertyId, input = {}) {
  // Accept both the camelCase names used by the API docs and the snake_case
  // names sent by HTML forms, so a quotation preview never fails on a field name.
  const roomTypeId = input.roomTypeId || input.room_type_id;
  const acType = input.acType !== undefined ? input.acType : input.ac_type;
  const checkIn = input.checkIn || input.check_in;
  const checkOut = input.checkOut || input.check_out;
  const rooms = input.rooms === undefined ? 1 : input.rooms;
  const adults = input.adults === undefined ? 1 : input.adults;
  const children = input.children === undefined ? 0 : input.children;
  if (!roomTypeId) throw new Error('Choose a room category.');
  const roomType = await db.get('SELECT * FROM room_types WHERE id = ? AND property_id = ?', [roomTypeId, propertyId]);
  if (!roomType) throw new Error('Room category not found for this property.');
  if (!validDate(checkIn) || !validDate(checkOut)) throw new Error('Enter valid check-in and check-out dates.');
  if (pricing.nightsBetween(checkIn, checkOut) <= 0) throw new Error('Check-out must be after check-in.');
  const property = await db.get('SELECT * FROM properties WHERE id = ?', [propertyId]);
  const type = pricing.resolveAcType(roomType, acType, property && property.default_ac_preference);
  const rules = await pricing.loadRateRules(db, propertyId, roomType.id);
  const demand = await quoteContext(propertyId, roomType, type, checkIn, checkOut);
  const quote = pricing.quote(roomType, {
    acType: type, checkIn, checkOut,
    rooms: Number(rooms) || 1, adults: Number(adults) || 1, children: Number(children) || 0,
    rules, demand
  });
  return {
    room_type: roomType.name,
    ac_type: type,
    ac_label: pricing.acLabel(type),
    demand_enabled: Boolean(demand),
    nightly_rates: quote.nightly_rates,
    base_nightly_rate: quote.base_nightly_rate,
    pre_demand_rate: quote.pre_demand_rate,
    final_nightly_rate: quote.final_nightly_rate,
    demand_adjustment: quote.demand_adjustment,
    demand_level: quote.demand_level,
    occupancy_percent: quote.occupancy_percent,
    room_total: quote.room_total,
    gst: quote.gst,
    total: quote.total
  };
}

// ---------------------------------------------------------------
// Background evaluation (inside the one Node.js process)
// ---------------------------------------------------------------

let timer = null;
let running = false;

async function evaluateAllProperties() {
  if (running) return;
  running = true;
  try {
    const properties = await db.all('SELECT id FROM properties');
    for (const property of properties) {
      try {
        const settings = await getSettings(property.id);
        if (!Number(settings.is_enabled)) continue;
        // Each hotel sets its own evaluation interval. The timer ticks every
        // five minutes and skips a property that was evaluated recently.
        const last = await db.get(
          'SELECT MAX(calculated_at) AS last FROM demand_pricing_snapshots WHERE property_id = ?',
          [property.id]
        );
        if (last && last.last) {
          const stamp = String(last.last).replace(' ', 'T');
          const age = (Date.now() - new Date(`${stamp}Z`).getTime()) / 60000;
          if (Number.isFinite(age) && age >= 0 && age < Number(settings.evaluation_interval_minutes)) continue;
        }
        await evaluateProperty(property.id);
      } catch (err) {
        console.warn(`Demand pricing evaluation failed for ${property.id}: ${err.message}`);
      }
    }
  } catch (err) {
    // The database may still be starting. The next tick retries.
  } finally {
    running = false;
  }
}

function start() {
  if (process.env.NXB_DISABLE_JOBS === '1') return;
  if (timer || global.__nexuzyDemandPricingScheduler) return;
  global.__nexuzyDemandPricingScheduler = true;
  const tick = () => { evaluateAllProperties(); };
  timer = setInterval(tick, 5 * 60 * 1000);
  if (timer.unref) timer.unref();
  // Run once shortly after boot, so a restart never loses an evaluation.
  const first = setTimeout(tick, 20 * 1000);
  if (first.unref) first.unref();
}

function stop() {
  if (timer) {
    clearInterval(timer);
    timer = null;
  }
  global.__nexuzyDemandPricingScheduler = false;
}

module.exports = {
  DEFAULT_SETTINGS,
  LEVELS,
  getSettings,
  settingsForClient,
  validateSettingsPatch,
  saveSettings,
  quoteContext,
  evaluateProperty,
  evaluateAllProperties,
  listRecommendations,
  decideRecommendation,
  analytics,
  pricePreview,
  occupancyFor,
  loadWindow,
  decideLevel,
  start,
  stop
};
