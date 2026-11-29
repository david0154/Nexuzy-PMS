// Server-side tax configuration: room GST, restaurant GST, local tax and
// checkout rounding. No browser-supplied tax value is ever used.
//
// Local tax supports six calculation types. Night-based types post one
// idempotent folio ledger row per chargeable night so an early check-out can
// reverse only the nights not stayed. Per-stay / per-booking types post a
// single row that is never reversed by an early check-out.
//
// Local tax is always separate from GST and never applies to restaurant or
// room-service orders: only the room stay passes through here.

const { v4: uuidv4 } = require('uuid');
const { round2, recalcFolio } = require('./billing');

const LOCAL_TAX_TYPES = [
  'fixed_per_room_per_day',
  'fixed_per_person_per_stay',
  'per_person_per_night',
  'fixed_per_room_per_night',
  'percent_of_room_tariff',
  'fixed_per_booking'
];

const LOCAL_TAX_TYPE_LABELS = {
  fixed_per_room_per_day: 'Fixed amount per day (per room)',
  fixed_per_person_per_stay: 'Fixed amount per person (per stay)',
  per_person_per_night: 'Amount per person per night',
  fixed_per_room_per_night: 'Fixed amount per room per night',
  percent_of_room_tariff: 'Percentage of room tariff',
  fixed_per_booking: 'Fixed amount per booking'
};

const ROUNDING_MODES = ['round_final', 'round_individual', 'none'];
const NIGHTLY_TYPES = [
  'fixed_per_room_per_day',
  'per_person_per_night',
  'fixed_per_room_per_night',
  'percent_of_room_tariff'
];

function asFlag(value, fallback = false) {
  if (value === undefined || value === null) return fallback;
  return value === true || value === 1 || value === '1' || value === 'true';
}

function normalizeCalculationType(value) {
  const type = String(value || '').trim();
  return LOCAL_TAX_TYPES.includes(type) ? type : 'per_person_per_night';
}

// Legacy installations stored only a boolean rounding flag; that maps to the
// "round final payable" behaviour they already had.
function normalizeRoundingMode(property) {
  const raw = String((property && property.local_tax_rounding_mode) || '').trim();
  if (ROUNDING_MODES.includes(raw)) return raw;
  return asFlag(property && property.rounding_enabled, false) ? 'round_final' : 'none';
}

function taxConfig(property) {
  const p = property || {};
  return {
    room_tax_rate: Number(p.default_room_tax_rate ?? 12),
    restaurant_tax_enabled: asFlag(p.restaurant_tax_enabled, false),
    restaurant_tax_rate: Number(p.default_restaurant_tax_rate ?? 5),
    local_tax_enabled: asFlag(p.local_tax_enabled, false),
    local_tax_name: p.local_tax_name || 'Local Tax',
    local_tax_amount: Number(p.local_tax_amount || 0),
    local_tax_max_guests: Number(p.local_tax_max_guests || 0),
    local_tax_calculation_type: normalizeCalculationType(p.local_tax_calculation_type),
    local_tax_rounding_mode: normalizeRoundingMode(p),
    rounding_enabled: normalizeRoundingMode(p) === 'round_final'
  };
}

// Restaurant GST is disabled unless an administrator explicitly enables it.
function effectiveRestaurantTaxRate(property, item) {
  if (!asFlag(property && property.restaurant_tax_enabled, false)) return 0;
  const rate = Number(item && item.tax_rate);
  if (Number.isFinite(rate)) return rate;
  return Number(property.default_restaurant_tax_rate ?? 5);
}

function normalizeRooms(rooms) {
  const value = Math.floor(Number(rooms) || 0);
  return value > 0 ? value : 1;
}

/**
 * Eligible guests for guest-based calculations.
 * 0 = every guest. A positive cap is applied per room, never above the actual
 * occupancy of the stay.
 */
function eligibleGuestCount(guests, rooms, cap) {
  const actual = Math.max(0, Math.floor(Number(guests) || 0));
  const limit = Math.max(0, Math.floor(Number(cap) || 0));
  const roomCount = normalizeRooms(rooms);
  if (limit <= 0) return actual;
  return Math.min(actual, limit * roomCount);
}

function eligibleGuestsForStay(stay, property, rooms) {
  const guests = Math.max(0, Number(stay.adults || 0) + Number(stay.children || 0));
  return eligibleGuestCount(guests, rooms, (property && property.local_tax_max_guests) || 0);
}

function roundLine(value, mode) {
  const number = Number(value) || 0;
  if (mode === 'round_individual') return Math.round(number);
  return round2(number);
}

/**
 * Calculates the local tax for a period.
 * roomTariff is the taxable room tariff for the whole period (room rent only,
 * never restaurant or unrelated charges).
 */
function computeLocalTax(config, { rooms = 1, guests = 0, nights = 0, roomTariff = 0 } = {}) {
  const roomCount = normalizeRooms(rooms);
  const nightCount = Math.max(0, Math.floor(Number(nights) || 0));
  const amount = Math.max(0, Number(config.local_tax_amount) || 0);
  const type = normalizeCalculationType(config.local_tax_calculation_type);
  const eligible = eligibleGuestCount(guests, roomCount, config.local_tax_max_guests);
  const mode = config.local_tax_rounding_mode || 'none';

  let total = 0;
  let basis = '';
  switch (type) {
    case 'fixed_per_room_per_day':
    case 'fixed_per_room_per_night':
      total = amount * roomCount * nightCount;
      basis = `${roomCount} room${roomCount === 1 ? '' : 's'} x ${nightCount} night${nightCount === 1 ? '' : 's'}`;
      break;
    case 'fixed_per_person_per_stay':
      total = amount * eligible;
      basis = `${eligible} eligible guest${eligible === 1 ? '' : 's'}`;
      break;
    case 'per_person_per_night':
      total = amount * eligible * nightCount;
      basis = `${eligible} eligible guest${eligible === 1 ? '' : 's'} x ${nightCount} night${nightCount === 1 ? '' : 's'}`;
      break;
    case 'percent_of_room_tariff':
      total = (Math.max(0, Number(roomTariff) || 0) * amount) / 100;
      basis = `${amount}% of taxable room tariff`;
      break;
    case 'fixed_per_booking':
    default:
      total = amount;
      basis = 'per booking';
      break;
  }

  return {
    type,
    type_label: LOCAL_TAX_TYPE_LABELS[type],
    rooms: roomCount,
    guests: eligible,
    actual_guests: Math.max(0, Math.floor(Number(guests) || 0)),
    nights: nightCount,
    amount,
    total: roundLine(total, mode),
    unrounded_total: round2(total),
    basis,
    rounding_mode: mode
  };
}

function stayNights(stay) {
  const start = String(stay.check_in_time || '').slice(0, 10);
  const end = String(stay.expected_check_out || '').slice(0, 10);
  if (!start || !end) return [];
  const startDate = new Date(`${start}T00:00:00Z`);
  const endDate = new Date(`${end}T00:00:00Z`);
  if (Number.isNaN(startDate.getTime()) || Number.isNaN(endDate.getTime())) return [];
  const nights = [];
  const cursor = new Date(startDate);
  let guard = 0;
  while (cursor < endDate && guard < 366) {
    nights.push(cursor.toISOString().slice(0, 10));
    cursor.setUTCDate(cursor.getUTCDate() + 1);
    guard += 1;
  }
  return nights;
}

async function roomCountForStay(conn, stay) {
  if (!stay || !stay.reservation_id) return 1;
  const row = await conn.get(
    'SELECT COALESCE(room_count, 1) AS room_count FROM reservations WHERE id = ?',
    [stay.reservation_id]
  ).catch(() => null);
  const count = row ? Number(row.room_count) : 1;
  return count > 0 ? count : 1;
}

/**
 * Posts local tax ledger rows for every eligible, not-yet-charged period.
 * Must run inside db.transaction(). Idempotent keys make repeated calls safe.
 */
async function postLocalTaxForStay(conn, property, stay, { userId = null, nights = null } = {}) {
  const config = taxConfig(property);
  if (!config.local_tax_enabled || !(config.local_tax_amount > 0)) {
    return { posted: 0, amount: 0 };
  }

  const folio = await conn.get('SELECT * FROM folios WHERE stay_id = ?', [stay.id]);
  if (!folio || folio.status === 'closed') return { posted: 0, amount: 0 };

  const rooms = await roomCountForStay(conn, stay);
  const actualGuests = Math.max(0, Number(stay.adults || 0) + Number(stay.children || 0));
  if (!(actualGuests > 0)) return { posted: 0, amount: 0 };

  const allNights = stayNights(stay);
  const targetNights = Number(nights) > 0 ? Math.min(Number(nights), allNights.length) : allNights.length;
  if (!(targetNights > 0)) return { posted: 0, amount: 0 };

  const nightlyRate = Number(stay.nightly_rate) || 0;
  const type = normalizeCalculationType(config.local_tax_calculation_type);
  const isNightly = NIGHTLY_TYPES.includes(type);
  const mode = config.local_tax_rounding_mode;

  let posted = 0;
  let amount = 0;

  if (isNightly) {
    const billable = allNights.slice(0, targetNights);
    for (const night of billable) {
      const key = `local-tax:${stay.id}:${night}`;
      const existing = await conn.get(
        'SELECT id FROM folio_entries WHERE folio_id = ? AND idempotency_key = ?',
        [folio.id, key]
      );
      if (existing) continue;

      const computed = computeLocalTax(config, {
        rooms,
        guests: actualGuests,
        nights: 1,
        roomTariff: type === 'percent_of_room_tariff' ? nightlyRate * rooms : 0
      });
      if (!(computed.total > 0)) continue;

      await conn.run(
        `INSERT INTO folio_entries
         (id, folio_id, date, department, description, quantity, unit_price, tax_rate, tax_amount,
          total_amount, reference_id, reference_type, created_by, idempotency_key)
         VALUES (?, ?, ?, 'local_tax', ?, ?, ?, 0, 0, ?, ?, 'local_tax', ?, ?)`,
        [
          uuidv4(), folio.id, night,
          `${config.local_tax_name} (${computed.basis})`,
          computed.guests || 1,
          computed.total,
          computed.total,
          stay.id, userId, key
        ]
      );
      posted += 1;
      amount = round2(amount + computed.total);
    }

    // An early check-out bills fewer nights than were charged at check-in, so
    // the tax already posted for the nights not stayed is reversed once.
    if (targetNights < allNights.length) {
      const cutoff = allNights[targetNights - 1];
      const excessRows = await conn.all(
        `SELECT * FROM folio_entries
         WHERE folio_id = ? AND department = 'local_tax' AND total_amount > 0 AND date > ?`,
        [folio.id, cutoff]
      );
      const excess = round2(excessRows.reduce((sum, row) => sum + Number(row.total_amount || 0), 0));
      const key = `local-tax-adjust:${stay.id}:${targetNights}`;
      const existingAdjustment = excess > 0.004
        ? await conn.get('SELECT id FROM folio_entries WHERE folio_id = ? AND idempotency_key = ?', [folio.id, key])
        : null;
      if (excess > 0.004 && !existingAdjustment) {
        await conn.run(
          `INSERT INTO folio_entries
           (id, folio_id, date, department, description, quantity, unit_price, tax_rate, tax_amount,
            total_amount, reference_id, reference_type, created_by, idempotency_key)
           VALUES (?, ?, date('now'), 'local_tax', ?, 1, ?, 0, 0, ?, ?, 'local_tax', ?, ?)`,
          [
            uuidv4(), folio.id,
            `${config.local_tax_name} adjustment - early check-out`,
            -excess, -excess, stay.id, userId, key
          ]
        );
        posted += 1;
        amount = round2(amount - excess);
      }
    }
  } else {
    // Per-stay and per-booking charges are posted once for the reservation.
    const key = `local-tax:${stay.id}:stay`;
    const existing = await conn.get(
      'SELECT id FROM folio_entries WHERE folio_id = ? AND idempotency_key = ?',
      [folio.id, key]
    );
    if (!existing) {
      const computed = computeLocalTax(config, {
        rooms,
        guests: actualGuests,
        nights: targetNights,
        roomTariff: nightlyRate * rooms * targetNights
      });
      if (computed.total > 0) {
        await conn.run(
          `INSERT INTO folio_entries
           (id, folio_id, date, department, description, quantity, unit_price, tax_rate, tax_amount,
            total_amount, reference_id, reference_type, created_by, idempotency_key)
           VALUES (?, ?, date('now'), 'local_tax', ?, 1, ?, 0, 0, ?, ?, 'local_tax', ?, ?)`,
          [
            uuidv4(), folio.id,
            `${config.local_tax_name} (${computed.basis})`,
            computed.total, computed.total, stay.id, userId, key
          ]
        );
        posted += 1;
        amount = round2(amount + computed.total);
      }
    }
  }

  if (posted > 0) await recalcFolio(conn, folio.id);
  return { posted, amount };
}

/**
 * Read-only estimate used by reservation quotations. The authoritative charge
 * is still posted to the folio at check-in / night audit.
 */
function estimateLocalTax(property, { rooms, guests, nights, nightlyRate }) {
  const config = taxConfig(property);
  if (!config.local_tax_enabled || !(config.local_tax_amount > 0)) {
    return {
      enabled: false,
      amount: 0,
      breakdown: null
    };
  }
  const computed = computeLocalTax(config, {
    rooms,
    guests,
    nights,
    roomTariff: Number(nightlyRate || 0) * normalizeRooms(rooms) * Math.max(0, Number(nights) || 0)
  });
  return {
    enabled: true,
    name: config.local_tax_name,
    amount: computed.total,
    breakdown: computed
  };
}

async function folioBalance(conn, folioId) {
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
  return round2(Number(charges.total) - Number(payments.total) + Number(refunds.total));
}

/**
 * Applies the "round final payable" adjustment as a transparent ledger line.
 * Idempotent per stay, so retries cannot round twice. Only the round_final
 * rounding mode triggers this.
 */
async function applyCheckoutRounding(conn, { property, folioId, stayId, userId = null }) {
  const config = taxConfig(property);
  if (config.local_tax_rounding_mode !== 'round_final') {
    return { applied: false, adjustment: 0, balance: await folioBalance(conn, folioId) };
  }

  const key = `rounding:${stayId}`;
  const existing = await conn.get(
    'SELECT * FROM folio_entries WHERE folio_id = ? AND idempotency_key = ?',
    [folioId, key]
  );
  if (existing) {
    return {
      applied: true,
      already_applied: true,
      adjustment: Number(existing.total_amount),
      balance: await folioBalance(conn, folioId)
    };
  }

  const balance = await folioBalance(conn, folioId);
  if (balance <= 0.004) return { applied: false, adjustment: 0, balance };

  const rounded = Math.round(balance);
  const adjustment = round2(rounded - balance);
  if (Math.abs(adjustment) < 0.005) return { applied: false, adjustment: 0, balance };

  await conn.run(
    `INSERT INTO folio_entries
     (id, folio_id, date, department, description, quantity, unit_price, tax_rate, tax_amount,
      total_amount, reference_id, reference_type, created_by, idempotency_key)
     VALUES (?, ?, date('now'), 'rounding', ?, 1, ?, 0, 0, ?, ?, 'rounding', ?, ?)`,
    [
      uuidv4(), folioId,
      adjustment >= 0 ? 'Rounding adjustment' : 'Rounding adjustment (credit)',
      adjustment, adjustment, stayId, userId, key
    ]
  );
  await recalcFolio(conn, folioId);

  return {
    applied: true,
    adjustment,
    balance,
    rounded_balance: rounded,
    new_balance: await folioBalance(conn, folioId)
  };
}

module.exports = {
  LOCAL_TAX_TYPES,
  LOCAL_TAX_TYPE_LABELS,
  ROUNDING_MODES,
  taxConfig,
  effectiveRestaurantTaxRate,
  eligibleGuestCount,
  eligibleGuestsForStay,
  normalizeCalculationType,
  normalizeRoundingMode,
  computeLocalTax,
  estimateLocalTax,
  stayNights,
  postLocalTaxForStay,
  folioBalance,
  applyCheckoutRounding
};
