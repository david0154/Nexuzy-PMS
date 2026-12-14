// One authoritative server-side room pricing resolver.
//
// A room category can sell AC rooms, Non-AC rooms, or both, each at its own
// nightly rate. Physical rooms keep their own ac_type; the category rate only
// decides the money. Legacy categories (ac_pricing_enabled = 0) keep using
// base_rate for every room, so an upgraded hotel is never repriced by itself.
//
// Nothing here trusts a browser-supplied price: callers pass the category and
// the requested cooling type, and the rate comes from the database.

const RULE_TYPES = ['seasonal', 'weekend', 'custom'];
const ADJUSTMENT_TYPES = ['percent', 'fixed', 'price'];

function round2(value) {
  return Math.round((Number(value) + Number.EPSILON) * 100) / 100;
}

function dateOnly(value) {
  return String(value || '').slice(0, 10);
}

function validDate(value) {
  return /^\d{4}-\d{2}-\d{2}$/.test(dateOnly(value));
}

function addDays(isoDate, days) {
  const d = new Date(`${dateOnly(isoDate)}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

function nightsBetween(from, to) {
  const start = Date.parse(`${dateOnly(from)}T00:00:00Z`);
  const end = Date.parse(`${dateOnly(to)}T00:00:00Z`);
  if (Number.isNaN(start) || Number.isNaN(end) || end <= start) return 0;
  return Math.round((end - start) / 86400000);
}

function normalizeAcType(value) {
  const text = String(value || '').trim().toLowerCase().replace(/[\s-]+/g, '_');
  if (text === 'non_ac' || text === 'nonac' || text === 'non ac') return 'non_ac';
  if (text === 'ac') return 'ac';
  return null;
}

function acLabel(acType) {
  return normalizeAcType(acType) === 'non_ac' ? 'Non-AC' : 'AC';
}

/**
 * Physical room cooling capability: 'ac', 'non_ac' or 'both'.
 * A room without the new column falls back to its legacy ac_type.
 */
function normalizeCoolingCapability(value, fallbackAcType = null) {
  const text = String(value === null || value === undefined ? '' : value)
    .trim().toLowerCase().replace(/[\s-]+/g, '_');
  if (text === 'both' || text === 'ac_non_ac' || text === 'any') return 'both';
  if (text === 'non_ac' || text === 'nonac') return 'non_ac';
  if (text === 'ac') return 'ac';
  return normalizeAcType(fallbackAcType) || 'ac';
}

function roomCapability(room) {
  if (!room) return 'ac';
  return normalizeCoolingCapability(room.cooling_capability, room.ac_type);
}

/** True when the physical room can be sold as the requested cooling type. */
function capabilitySupports(capability, acType) {
  const wanted = normalizeAcType(acType);
  if (!wanted) return true;
  return normalizeCoolingCapability(capability) === 'both' || normalizeCoolingCapability(capability) === wanted;
}

function capabilityLabel(value) {
  const capability = normalizeCoolingCapability(value);
  if (capability === 'both') return 'AC / Non-AC';
  return capability === 'non_ac' ? 'Non-AC' : 'AC';
}

/** Cooling type this room sells for a booking, honouring a 'both' room. */
function sellingAcType(room, requested = null) {
  return normalizeAcType(requested) || normalizeAcType(room && room.ac_type) || 'ac';
}

function flag(value) {
  return value === true || value === 1 || value === '1' || value === 'true';
}

/** Category selling mode: 'ac', 'non_ac' or 'both'. */
function saleMode(roomType) {
  const raw = String((roomType && roomType.ac_sale_mode) || '').trim().toLowerCase();
  if (raw === 'ac' || raw === 'non_ac' || raw === 'both') return raw;
  return 'both';
}

/**
 * True when the category has independent variant prices switched on.
 * A category without the new columns (an old backup) behaves as legacy.
 */
function variantPricingEnabled(roomType) {
  return Boolean(roomType) && flag(roomType.ac_pricing_enabled);
}

/**
 * Effective base nightly rate for one cooling type.
 *
 * Fallback order (documented for legacy installs):
 *  1. the variant rate when variant pricing is enabled and the rate is set;
 *  2. the category base_rate, which is never changed by the migration;
 *  3. 0 only when the category itself has no rate (invalid data).
 */
function baseRateFor(roomType, acType) {
  if (!roomType) return 0;
  const type = normalizeAcType(acType) || 'ac';
  const legacy = Number(roomType.base_rate) || 0;
  if (!variantPricingEnabled(roomType)) return legacy;
  const variant = Number(type === 'non_ac' ? roomType.non_ac_base_rate : roomType.ac_base_rate);
  if (Number.isFinite(variant) && variant >= 0) return round2(variant);
  return round2(legacy);
}

/**
 * Cooling type that must be sold for this category.
 * Single-variant categories force their only type. A mixed category needs an
 * explicit guest choice; the property policy is used only when the caller has
 * no preference (automatic allocation, legacy integrations).
 */
function resolveAcType(roomType, requested = null, policy = null) {
  const mode = saleMode(roomType);
  if (mode === 'ac') return 'ac';
  if (mode === 'non_ac') return 'non_ac';
  const choice = normalizeAcType(requested);
  if (choice) return choice;
  const policyChoice = normalizeAcType(policy);
  if (policyChoice) return policyChoice;
  return 'ac';
}

/** Whether a cooling preference is required to price this category. */
function requiresAcChoice(roomType) {
  return saleMode(roomType) === 'both' && variantPricingEnabled(roomType);
}

function categoryAcOptions(roomType) {
  const mode = saleMode(roomType);
  if (mode === 'ac') return ['ac'];
  if (mode === 'non_ac') return ['non_ac'];
  return ['ac', 'non_ac'];
}

function ruleApplies(rule, date, nights, acType) {
  if (!rule) return false;
  const ruleAc = normalizeAcType(rule.ac_type);
  if (ruleAc && acType && ruleAc !== acType) return false;
  if (rule.min_nights && nights && nights < Number(rule.min_nights)) return false;
  const start = dateOnly(rule.start_date);
  const end = dateOnly(rule.end_date);
  if (start && date < start) return false;
  if (end && date > end) return false;
  if (rule.days_of_week !== null && rule.days_of_week !== undefined && String(rule.days_of_week).trim() !== '') {
    const allowed = String(rule.days_of_week).split(',').map(Number).filter(n => Number.isInteger(n) && n >= 0 && n <= 6);
    const dow = new Date(`${date}T00:00:00Z`).getUTCDay();
    if (allowed.length && !allowed.includes(dow)) return false;
  }
  return true;
}

function sortedRules(rules) {
  return [...(rules || [])]
    .filter(rule => rule && (rule.is_active === undefined || flag(rule.is_active)))
    .sort((a, b) => (Number(b.priority) || 0) - (Number(a.priority) || 0) || String(a.id).localeCompare(String(b.id)));
}

/**
 * Nightly rate for one date, one cooling type.
 * Only the highest-priority matching rule for the date is applied, so two
 * overlapping rules can never stack into a price the hotel never set. A fixed
 * 'price' rule replaces the rate; a percent or fixed rule adjusts it.
 * Returns { rate, stop_sell, applied[], base_rate }.
 */
function nightlyRate(roomType, acType, date, rules = [], nights = null) {
  const type = normalizeAcType(acType) || 'ac';
  const base = baseRateFor(roomType, type);
  let rate = base;
  let stopSell = false;
  const applied = [];
  const seen = new Set();
  for (const rule of sortedRules(rules)) {
    if (rule.id && seen.has(rule.id)) continue;
    if (!ruleApplies(rule, dateOnly(date), nights, type)) continue;
    if (rule.id) seen.add(rule.id);
    if (flag(rule.stop_sell)) {
      stopSell = true;
      applied.push({ id: rule.id, name: rule.name, type: 'stop_sell', value: 0 });
      break;
    }
    const adjustmentType = String(rule.adjustment_type || '').trim().toLowerCase();
    const value = Number(rule.adjustment_value);
    const fixedPrice = rule.price !== null && rule.price !== undefined && rule.price !== ''
      ? Number(rule.price) : null;
    if (fixedPrice !== null && Number.isFinite(fixedPrice) && fixedPrice >= 0) {
      rate = fixedPrice;
      applied.push({ id: rule.id, name: rule.name, type: 'price', value: fixedPrice });
    } else if (adjustmentType === 'percent' && Number.isFinite(value)) {
      rate = rate * (1 + value / 100);
      applied.push({ id: rule.id, name: rule.name, type: 'percent', value });
    } else if ((adjustmentType === 'fixed' || adjustmentType === 'amount') && Number.isFinite(value)) {
      rate = rate + value;
      applied.push({ id: rule.id, name: rule.name, type: 'fixed', value });
    }
    break;
  }
  return { rate: round2(Math.max(0, rate)), base_rate: round2(base), stop_sell: stopSell, applied };
}

async function loadRateRules(conn, propertyId, roomTypeId = null) {
  try {
    const rows = roomTypeId
      ? await conn.all(
        'SELECT * FROM rate_rules WHERE property_id = ? AND is_active = 1 AND (room_type_id IS NULL OR room_type_id = ?)',
        [propertyId, roomTypeId]
      )
      : await conn.all('SELECT * FROM rate_rules WHERE property_id = ? AND is_active = 1', [propertyId]);
    return rows || [];
  } catch (err) {
    // An older database without the additive table still prices from base_rate.
    return [];
  }
}

/**
 * Full stay quote for one room line.
 * Input: category, cooling type, dates, rooms, guests, discount and rate rules.
 * Output: selected variant, base nightly rate, adjusted nightly, extra guest
 * charges, room subtotal, discount, taxable amount, GST and final total.
 */
/**
 * Applies one demand entry to a rate, after the seasonal and custom rules.
 * The entry comes from the server only. It never stacks: the adjustment is
 * calculated once from the rate that the rules produced.
 */
function applyDemand(rate, entry) {
  if (!entry || !entry.level || entry.level === 'normal') {
    return { rate, level: (entry && entry.level) || 'normal', adjustment: 0 };
  }
  const value = Number(entry.adjustment_value) || 0;
  const type = entry.adjustment_type === 'fixed' ? 'fixed' : 'percent';
  let adjustment = type === 'fixed' ? value : rate * (value / 100);
  const cap = Number(entry.max_increase_percent);
  if (adjustment > 0 && Number.isFinite(cap) && cap > 0) {
    adjustment = Math.min(adjustment, rate * (cap / 100));
  }
  const next = Math.max(0, rate + adjustment);
  return { rate: next, level: entry.level, adjustment: round2(next - rate) };
}

function clampPrice(rate, protection) {
  let value = rate;
  if (protection) {
    const min = Number(protection.min_price);
    const max = Number(protection.max_price);
    if (Number.isFinite(min) && min > 0 && value < min) value = min;
    if (Number.isFinite(max) && max > 0 && value > max) value = max;
  }
  return Math.max(0, value);
}

function quote(roomType, {
  acType = null,
  checkIn,
  checkOut,
  rooms = 1,
  adults = 1,
  children = 0,
  discount = 0,
  taxRate = null,
  rules = [],
  policy = null,
  demand = null,
  priceProtection = null
} = {}) {
  const nights = Math.max(1, nightsBetween(checkIn, checkOut));
  const roomCount = Math.max(1, Math.floor(Number(rooms) || 1));
  const selectedAc = resolveAcType(roomType, acType, policy);
  const dates = [];
  const nightly = [];
  const stopSellDates = [];
  const appliedRules = [];
  const demandByDate = (demand && demand.by_date) || null;
  const protection = priceProtection || (demand && demand.price_protection) || null;
  const levelRank = { normal: 0, low: 1, high: 2 };
  let demandLevel = 'normal';
  let occupancyTotal = 0;
  let occupancyCount = 0;
  let demandAdjustmentTotal = 0;
  let preDemandTotal = 0;
  let roomTotal = 0;
  for (let i = 0; i < nights; i += 1) {
    const date = addDays(checkIn, i);
    const priced = nightlyRate(roomType, selectedAc, date, rules, nights);
    const entry = demandByDate ? demandByDate[date] : null;
    const applied = applyDemand(priced.rate, entry);
    const finalRate = round2(clampPrice(applied.rate, protection));
    if (applied.level && levelRank[applied.level] > levelRank[demandLevel]) demandLevel = applied.level;
    if (entry && Number.isFinite(Number(entry.occupancy_percent))) {
      occupancyTotal += Number(entry.occupancy_percent);
      occupancyCount += 1;
    }
    demandAdjustmentTotal = round2(demandAdjustmentTotal + (finalRate - priced.rate));
    preDemandTotal = round2(preDemandTotal + priced.rate);
    dates.push(date);
    nightly.push(finalRate);
    roomTotal = round2(roomTotal + finalRate * roomCount);
    if (priced.stop_sell) stopSellDates.push(date);
    for (const item of priced.applied) appliedRules.push({ ...item, date });
  }

  const capacity = Number(roomType && roomType.max_occupancy) || 2;
  const adultCapacity = Math.max(1, capacity * roomCount);
  const extraAdults = Math.max(0, Math.floor(Number(adults) || 0) - adultCapacity);
  const extraAdultRate = Number(roomType && roomType.extra_adult_rate) || 0;
  const extraAdultTotal = round2(extraAdults * extraAdultRate * nights);
  const subtotal = round2(roomTotal + extraAdultTotal);
  const discountValue = round2(Math.min(Math.max(0, Number(discount) || 0), subtotal));
  const taxable = round2(subtotal - discountValue);
  const gstRate = Number.isFinite(Number(taxRate)) ? Number(taxRate) : Number(roomType && roomType.tax_rate) || 0;
  const gst = round2(taxable * (gstRate / 100));
  const total = round2(taxable + gst);
  const averageRate = round2(roomTotal / (nights * roomCount));

  return {
    ac_type: selectedAc,
    ac_label: acLabel(selectedAc),
    nights,
    rooms: roomCount,
    dates,
    nightly_rates: nightly,
    base_nightly_rate: round2(baseRateFor(roomType, selectedAc)),
    average_nightly_rate: averageRate,
    rate_per_night: averageRate,
    room_total: roomTotal,
    extra_adults: extraAdults,
    extra_adult_rate: extraAdultRate,
    extra_adult_total: extraAdultTotal,
    subtotal,
    discount: discountValue,
    taxable_amount: taxable,
    gst_rate: gstRate,
    gst,
    total,
    applied_rules: appliedRules,
    stop_sell: stopSellDates.length > 0,
    stop_sell_dates: stopSellDates,
    // Demand details are additive. A hotel without dynamic pricing sees
    // 'normal' and the same numbers as before.
    demand_level: demandLevel,
    occupancy_percent: occupancyCount ? round2(occupancyTotal / occupancyCount) : null,
    original_base_rate: round2(baseRateFor(roomType, selectedAc)),
    pre_demand_rate: round2(preDemandTotal / (nights * roomCount)),
    demand_adjustment: round2(demandAdjustmentTotal / (nights * roomCount)),
    final_nightly_rate: averageRate
  };
}

module.exports = {
  normalizeCoolingCapability,
  roomCapability,
  capabilitySupports,
  capabilityLabel,
  sellingAcType,
  RULE_TYPES,
  ADJUSTMENT_TYPES,
  round2,
  dateOnly,
  validDate,
  addDays,
  nightsBetween,
  normalizeAcType,
  acLabel,
  saleMode,
  variantPricingEnabled,
  baseRateFor,
  resolveAcType,
  requiresAcChoice,
  categoryAcOptions,
  nightlyRate,
  loadRateRules,
  quote
};
