// Booking types: overnight (default), hourly stay and same-day check-in/check-out.
//
// Both new booking types are property-level features that are OFF by default.
// They are independent from each other and never change the overnight flow.
// This module owns the settings checks, validation, timestamp helpers, ticket
// pricing and the SQL fragments used by room availability.

const TYPES = {
  OVERNIGHT: 'overnight',
  HOURLY: 'hourly',
  SAME_DAY: 'same_day'
};

const LABELS = {
  overnight: 'Overnight Stay',
  hourly: 'Hourly Stay',
  same_day: 'Same-Day Check-in & Checkout'
};

function round2(value) {
  return Math.round((Number(value) || 0) * 100) / 100;
}

function httpError(message, statusCode = 400) {
  return Object.assign(new Error(message), { statusCode });
}

function normalizeType(value, fallback = TYPES.OVERNIGHT) {
  if (value === undefined || value === null || String(value).trim() === '') return fallback;
  const key = String(value).trim().toLowerCase().replace(/[\s-]+/g, '_');
  if (key === 'overnight' || key === 'night' || key === 'nightly') return TYPES.OVERNIGHT;
  if (key === 'hourly' || key === 'hourly_stay' || key === 'hour') return TYPES.HOURLY;
  if (key === 'same_day' || key === 'sameday' || key === 'day_use' || key === 'dayuse') return TYPES.SAME_DAY;
  throw httpError('Unknown booking type. Use overnight, hourly or same_day.');
}

function normalizeTime(value, label = 'Time') {
  const text = String(value || '').trim();
  if (!/^([01]\d|2[0-3]):[0-5]\d(:[0-5]\d)?$/.test(text)) {
    throw httpError(`${label} must be a valid time (HH:MM).`);
  }
  return text.length === 5 ? `${text}:00` : text;
}

function validDate(value) {
  const text = String(value || '').slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) return null;
  const parsed = Date.parse(`${text}T00:00:00Z`);
  return Number.isFinite(parsed) ? text : null;
}

function combineDateTime(date, time = '00:00:00') {
  const day = validDate(date);
  if (!day) return null;
  const clock = normalizeTime(time || '00:00');
  return `${day} ${clock}`;
}

function parseDateTime(value) {
  if (value === undefined || value === null || String(value).trim() === '') return null;
  const raw = String(value).trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) {
    const ms = Date.parse(`${raw}T00:00:00Z`);
    return Number.isFinite(ms) ? new Date(ms) : null;
  }
  const normalized = raw.replace(' ', 'T');
  const withZone = /(Z|[+-]\d{2}:?\d{2})$/i.test(normalized) ? normalized : `${normalized}Z`;
  const ms = Date.parse(withZone);
  return Number.isFinite(ms) ? new Date(ms) : null;
}

function formatDateTime(date) {
  if (!(date instanceof Date) || Number.isNaN(date.getTime())) return null;
  return date.toISOString().slice(0, 19).replace('T', ' ');
}

function toSqlTimestamp(value) {
  const parsed = parseDateTime(value);
  return parsed ? formatDateTime(parsed) : null;
}

function dateOf(value) {
  const parsed = parseDateTime(value);
  return parsed ? parsed.toISOString().slice(0, 10) : null;
}

function minutesBetween(start, end) {
  const a = parseDateTime(start);
  const b = parseDateTime(end);
  if (!a || !b) return NaN;
  return (b.getTime() - a.getTime()) / 60000;
}

function addMinutes(value, minutes) {
  const parsed = parseDateTime(value);
  if (!parsed) return null;
  return formatDateTime(new Date(parsed.getTime() + Number(minutes) * 60000));
}

// SQL fragments for time-aware overlap. An overnight booking has no timestamps
// and keeps date-only midnight bounds, so a same-day turnover still works.
function startExpr(alias) {
  return `COALESCE(${alias}.check_in_at, ${alias}.check_in_date || ' 00:00:00')`;
}
function endExpr(alias) {
  return `COALESCE(${alias}.check_out_at, ${alias}.check_out_date || ' 00:00:00')`;
}
function stayStartExpr(alias) {
  return `COALESCE(${alias}.check_in_at, ${alias}.check_in_time)`;
}
function stayEndExpr(alias) {
  return `COALESCE(${alias}.expected_check_out_at, ${alias}.expected_check_out || ' 00:00:00')`;
}
function groupStartExpr(alias) {
  return `COALESCE(${alias}.check_in_at, ${alias}.planned_check_in || ' 00:00:00')`;
}
function groupEndExpr(alias) {
  return `COALESCE(${alias}.check_out_at, ${alias}.planned_check_out || ' 00:00:00')`;
}

// Requested range as SQL timestamps. A date-only value means the full day
// boundary, matching the overnight reservation behaviour.
function requestRange(checkIn, checkOut) {
  const start = toSqlTimestamp(checkIn);
  const end = toSqlTimestamp(checkOut);
  return { start, end };
}

function isFeatureEnabled(property, type) {
  if (type === TYPES.HOURLY) return Number(property && property.hourly_stay_enabled) === 1;
  if (type === TYPES.SAME_DAY) return Number(property && property.same_day_enabled) === 1;
  return true;
}

function assertEnabled(property, type) {
  const normalized = normalizeType(type);
  if (normalized === TYPES.OVERNIGHT) return normalized;
  if (!isFeatureEnabled(property, normalized)) {
    throw httpError(`${LABELS[normalized]} is disabled for this property. Enable it in Settings before booking.`, 403);
  }
  return normalized;
}

function featureSummary(property) {
  const p = property || {};
  return {
    booked_type: 'overnight',
    hourly_stay_enabled: Number(p.hourly_stay_enabled) === 1,
    same_day_enabled: Number(p.same_day_enabled) === 1,
    hourly: {
      base_price: Number(p.hourly_base_price) || 0,
      min_hours: Number(p.hourly_min_hours) || 1,
      max_hours: Number(p.hourly_max_hours) || 12,
      extra_hour_price: Number(p.hourly_extra_hour_price) || 0,
      grace_minutes: Number(p.hourly_grace_minutes ?? 15),
      late_checkout_charge: Number(p.hourly_late_checkout_charge) || 0,
      custom_duration_enabled: Number(p.hourly_custom_duration_enabled) === 1
    },
    same_day: {
      rate: Number(p.same_day_rate) || 0,
      checkin_time: p.same_day_checkin_time || p.checkin_time || '09:00',
      checkout_time: p.same_day_checkout_time || p.checkout_time || '18:00',
      grace_minutes: Number(p.same_day_grace_minutes ?? 15),
      late_checkout_charge: Number(p.same_day_late_checkout_charge) || 0
    }
  };
}

function hourlyConfig(property, roomType) {
  const p = property || {};
  const basePrice = Number(roomType && roomType.hourly_rate) > 0
    ? Number(roomType.hourly_rate)
    : Number(p.hourly_base_price) || 0;
  const minHours = Math.max(0.5, Number(p.hourly_min_hours) || 1);
  const maxHours = Math.max(minHours, Number(p.hourly_max_hours) || 12);
  const extraRaw = Number(p.hourly_extra_hour_price);
  const extraHourPrice = extraRaw > 0 ? extraRaw : round2(basePrice / minHours);
  return {
    basePrice,
    minHours,
    maxHours,
    extraHourPrice,
    graceMinutes: Math.max(0, Number(p.hourly_grace_minutes ?? 15) || 0),
    lateCheckoutCharge: Math.max(0, Number(p.hourly_late_checkout_charge) || 0),
    customDurationEnabled: Number(p.hourly_custom_duration_enabled) === 1
  };
}

function sameDayConfig(property, roomType) {
  const p = property || {};
  const rate = Number(roomType && roomType.same_day_rate) > 0
    ? Number(roomType.same_day_rate)
    : Number(p.same_day_rate) || 0;
  return {
    rate,
    checkinTime: normalizeTime(p.same_day_checkin_time || p.checkin_time || '09:00', 'Same-day check-in time'),
    checkoutTime: normalizeTime(p.same_day_checkout_time || p.checkout_time || '18:00', 'Same-day checkout time'),
    graceMinutes: Math.max(0, Number(p.same_day_grace_minutes ?? 15) || 0),
    lateCheckoutCharge: Math.max(0, Number(p.same_day_late_checkout_charge) || 0)
  };
}

function validateHours(value, config, label = 'Hourly duration') {
  const hours = Number(value);
  if (!Number.isFinite(hours) || hours <= 0) {
    throw httpError(`${label} must be greater than zero hours.`);
  }
  if (hours < config.minHours) {
    throw httpError(`${label} must be at least ${config.minHours} hour(s).`);
  }
  if (hours > config.maxHours) {
    throw httpError(`${label} cannot be more than ${config.maxHours} hour(s).`);
  }
  if (!config.customDurationEnabled && Math.abs(hours - Math.round(hours)) > 0.0001) {
    throw httpError('Custom hourly duration is disabled. Choose or enter whole hours.');
  }
  return round2(hours);
}

// Price for an hourly booking. The base price covers the first min_hours;
// every hour above the minimum is charged at the additional-hour price.
function hourlyCharge(property, roomType, hours) {
  const config = hourlyConfig(property, roomType);
  if (!(config.basePrice > 0)) {
    throw httpError('Hourly Stay tariff is not configured for this property. Set the hourly base price in Settings.', 400);
  }
  const totalHours = validateHours(hours, config);
  const extraHours = Math.max(0, round2(totalHours - config.minHours));
  const extraAmount = round2(extraHours * config.extraHourPrice);
  const roomAmount = round2(config.basePrice + extraAmount);
  const taxRate = Number(roomType && roomType.tax_rate !== undefined ? roomType.tax_rate : property.default_room_tax_rate) || 0;
  const gstAmount = round2(roomAmount * (taxRate / 100));
  return {
    booking_type: TYPES.HOURLY,
    hours: totalHours,
    base_price: config.basePrice,
    min_hours: config.minHours,
    max_hours: config.maxHours,
    extra_hours: extraHours,
    extra_hour_price: config.extraHourPrice,
    extra_amount: extraAmount,
    room_amount: roomAmount,
    tax_rate: taxRate,
    gst_amount: gstAmount,
    total: round2(roomAmount + gstAmount)
  };
}

function sameDayCharge(property, roomType) {
  const config = sameDayConfig(property, roomType);
  if (!(config.rate > 0)) {
    throw httpError('Same-Day tariff is not configured for this property. Set the same-day rate in Settings.', 400);
  }
  const roomAmount = round2(config.rate);
  const taxRate = Number(roomType && roomType.tax_rate !== undefined ? roomType.tax_rate : property.default_room_tax_rate) || 0;
  const gstAmount = round2(roomAmount * (taxRate / 100));
  return {
    booking_type: TYPES.SAME_DAY,
    rate: roomAmount,
    checkin_time: config.checkinTime,
    checkout_time: config.checkoutTime,
    room_amount: roomAmount,
    tax_rate: taxRate,
    gst_amount: gstAmount,
    total: round2(roomAmount + gstAmount)
  };
}

function lateCheckoutCharge(property, roomType, bookingType) {
  if (bookingType === TYPES.HOURLY) return Math.max(0, Number(hourlyConfig(property, roomType).lateCheckoutCharge) || 0);
  if (bookingType === TYPES.SAME_DAY) return Math.max(0, Number(sameDayConfig(property, roomType).lateCheckoutCharge) || 0);
  return 0;
}

function resolveStart(value) {
  if (value === undefined || value === null || String(value).trim() === '') {
    throw httpError('A valid booking start date and time is required.');
  }
  const parsed = parseDateTime(value);
  if (!parsed) throw httpError('Booking start date and time is not valid.');
  return formatDateTime(parsed);
}

function resolveEnd(value) {
  const parsed = parseDateTime(value);
  if (!parsed) throw httpError('Booking end date and time is not valid.');
  return formatDateTime(parsed);
}

// Normalises the hourly request into start/end timestamps and pricing.
function normalizeHourlyRequest(property, roomType, body = {}) {
  const config = hourlyConfig(property, roomType);
  let startAt;
  if (body.check_in_at) {
    startAt = resolveStart(body.check_in_at);
  } else {
    const date = validDate(body.check_in_date);
    if (!date) throw httpError('Check-in date is required for an hourly booking.');
    const time = body.check_in_time || property.checkin_time || '00:00';
    startAt = resolveStart(combineDateTime(date, time));
  }
  const rawHours = body.hourly_hours !== undefined ? body.hourly_hours : body.hours;
  let hours;
  if (rawHours !== undefined && rawHours !== null && String(rawHours).trim() !== '') {
    hours = validateHours(rawHours, config);
  } else if (body.check_out_at) {
    const derivedMinutes = minutesBetween(startAt, body.check_out_at);
    if (!Number.isFinite(derivedMinutes) || derivedMinutes <= 0) {
      throw httpError('Check-out date and time must be after check-in date and time.');
    }
    hours = validateHours(derivedMinutes / 60, config);
  } else {
    throw httpError('Enter the number of hours for an hourly booking.');
  }
  const endAt = addMinutes(startAt, hours * 60);
  const charge = hourlyCharge(property, roomType, hours);
  return {
    booking_type: TYPES.HOURLY,
    start_at: startAt,
    end_at: endAt,
    hours,
    check_in_date: dateOf(startAt),
    check_out_date: dateOf(endAt),
    hourly_rate: config.basePrice,
    charge
  };
}

function normalizeSameDayRequest(property, roomType, body = {}) {
  const config = sameDayConfig(property, roomType);
  let startAt;
  if (body.check_in_at) {
    startAt = resolveStart(body.check_in_at);
  } else {
    const date = validDate(body.check_in_date);
    if (!date) throw httpError('Check-in date is required for a same-day booking.');
    const time = body.check_in_time || config.checkinTime;
    startAt = resolveStart(combineDateTime(date, time));
  }
  const day = dateOf(startAt);
  let endAt;
  if (body.check_out_at) {
    endAt = resolveEnd(body.check_out_at);
  } else {
    const endTime = body.check_out_time || body.checkout_time || config.checkoutTime;
    endAt = resolveEnd(combineDateTime(body.check_out_date && validDate(body.check_out_date) ? body.check_out_date : day, endTime));
  }
  if (dateOf(endAt) !== day) {
    throw httpError(`Same-Day ${body.check_out_at ? 'check-out' : 'checkout'} must be on the same calendar date as check-in.`);
  }
  if (!(Date.parse(endAt.replace(' ', 'T') + 'Z') > Date.parse(startAt.replace(' ', 'T') + 'Z'))) {
    throw httpError('Same-Day check-out time must be after check-in time.');
  }
  const charge = sameDayCharge(property, roomType);
  return {
    booking_type: TYPES.SAME_DAY,
    start_at: startAt,
    end_at: endAt,
    hours: round2(minutesBetween(startAt, endAt) / 60),
    check_in_date: day,
    check_out_date: day,
    same_day_rate: config.rate,
    charge
  };
}

// Staff may type a manual room rate for an hourly or same-day booking. The
// rate is the room charge before GST; GST is recalculated from the room type.
// External channels (website sync) never call this helper.
function applyManualRoomRate(property, roomType, normalized, rawRate) {
  if (!normalized || normalized.booking_type === TYPES.OVERNIGHT) return normalized;
  if (rawRate === undefined || rawRate === null || String(rawRate).trim() === '') return normalized;
  const rate = Number(rawRate);
  if (!(rate > 0)) return normalized;
  if (rate > 1000000) throw httpError('Room rate must be 10,00,000 or less.', 400);
  const taxRate = Number(roomType && roomType.tax_rate !== undefined ? roomType.tax_rate : property.default_room_tax_rate) || 0;
  const roomAmount = round2(rate);
  const gstAmount = round2(roomAmount * (taxRate / 100));
  normalized.charge.room_amount = roomAmount;
  normalized.charge.gst_amount = gstAmount;
  normalized.charge.total = round2(roomAmount + gstAmount);
  normalized.manual_rate = true;
  if (normalized.booking_type === TYPES.HOURLY) normalized.hourly_rate = roomAmount;
  else normalized.same_day_rate = roomAmount;
  return normalized;
}

function normalizeNonOvernightRequest(property, roomType, body = {}) {
  const type = normalizeType(body.booking_type || body.bookingType || body.stay_type, TYPES.OVERNIGHT);
  assertEnabled(property, type);
  if (type === TYPES.HOURLY) return normalizeHourlyRequest(property, roomType, body);
  if (type === TYPES.SAME_DAY) return normalizeSameDayRequest(property, roomType, body);
  return { booking_type: TYPES.OVERNIGHT };
}

// Charge for extending an existing hourly stay by extra hours.
function hourlyExtensionCharge(property, roomType, extraHours) {
  const config = hourlyConfig(property, roomType);
  const hours = Number(extraHours);
  if (!Number.isFinite(hours) || hours <= 0) throw httpError('Additional hours must be greater than zero.');
  if (!config.customDurationEnabled && Math.abs(hours - Math.round(hours)) > 0.0001) {
    throw httpError('Custom hourly duration is disabled. Enter whole additional hours.');
  }
  const amount = round2(hours * config.extraHourPrice);
  if (!(amount > 0)) throw httpError('Additional-hour price is not configured for this property.', 400);
  return { hours: round2(hours), amount, price_per_hour: config.extraHourPrice };
}

module.exports = {
  TYPES,
  LABELS,
  normalizeType,
  normalizeTime,
  validDate,
  combineDateTime,
  parseDateTime,
  formatDateTime,
  toSqlTimestamp,
  dateOf,
  minutesBetween,
  addMinutes,
  requestRange,
  startExpr,
  endExpr,
  stayStartExpr,
  stayEndExpr,
  groupStartExpr,
  groupEndExpr,
  isFeatureEnabled,
  assertEnabled,
  featureSummary,
  hourlyConfig,
  sameDayConfig,
  validateHours,
  hourlyCharge,
  sameDayCharge,
  lateCheckoutCharge,
  normalizeHourlyRequest,
  normalizeSameDayRequest,
  normalizeNonOvernightRequest,
  applyManualRoomRate,
  hourlyExtensionCharge,
  round2
};
