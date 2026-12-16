// Repeat guest recognition and loyalty pricing.
// All guest lookups are property-scoped. The guest table stays the single
// source of identities; this service only matches and scores its rows.
const db = require('../config/database');
const { v4: uuidv4 } = require('uuid');
const pricing = require('./pricing');

const TIER_METRICS = ['stays', 'nights', 'revenue'];
const DISCOUNT_TYPES = ['percent', 'fixed'];
const DEFAULT_TIERS = [
  { name: 'First stay', metric: 'stays', min_value: 0, max_value: 0, discount_type: 'percent', discount_value: 0, sort_order: 1 },
  { name: '2 stays', metric: 'stays', min_value: 2, max_value: 2, discount_type: 'percent', discount_value: 3, sort_order: 2 },
  { name: '3-5 stays', metric: 'stays', min_value: 3, max_value: 5, discount_type: 'percent', discount_value: 5, sort_order: 3 },
  { name: '6-10 stays', metric: 'stays', min_value: 6, max_value: 10, discount_type: 'percent', discount_value: 7, sort_order: 4 },
  { name: 'More than 10 stays', metric: 'stays', min_value: 11, max_value: null, discount_type: 'percent', discount_value: 10, sort_order: 5 }
];

function normalizePhone(value, defaultCountry = '91') {
  const raw = String(value === null || value === undefined ? '' : value).trim();
  if (!raw) return '';
  const hadPlus = raw.startsWith('+');
  let digits = raw.replace(/[^0-9]/g, '');
  if (!digits) return '';
  if (!hadPlus && digits.startsWith('00')) digits = digits.slice(2);
  const cc = String(defaultCountry || '91').replace(/[^0-9]/g, '') || '91';
  if (cc === '91') {
    if (!hadPlus && digits.length === 11 && digits.startsWith('0')) digits = '91' + digits.slice(1);
    else if (!hadPlus && digits.length === 10) digits = '91' + digits;
    else if (hadPlus && digits.length === 10) digits = '91' + digits;
  }
  return digits;
}

function normalizeEmail(value) {
  return String(value === null || value === undefined ? '' : value).trim().toLowerCase();
}

function normalizeName(value) {
  return String(value === null || value === undefined ? '' : value).trim().replace(/\s+/g, ' ').toLowerCase();
}

function fullName(guest) {
  return `${(guest && guest.first_name) || ''} ${(guest && guest.last_name) || ''}`.trim();
}

async function ensurePropertyLoyalty(propertyId, conn = db) {
  const existing = await conn.get('SELECT property_id FROM loyalty_settings WHERE property_id = ?', [propertyId]);
  if (!existing) {
    await conn.run('INSERT INTO loyalty_settings (property_id) VALUES (?)', [propertyId]);
  }
  const count = await conn.get('SELECT COUNT(*) AS n FROM loyalty_tiers WHERE property_id = ?', [propertyId]);
  if (!count || Number(count.n) === 0) {
    for (const tier of DEFAULT_TIERS) {
      await conn.run(
        `INSERT INTO loyalty_tiers (id, property_id, name, metric, min_value, max_value, discount_type, discount_value, sort_order, is_active)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1)`,
        [uuidv4(), propertyId, tier.name, tier.metric, tier.min_value, tier.max_value, tier.discount_type, tier.discount_value, tier.sort_order]
      );
    }
  }
}

function parseJsonList(value) {
  if (Array.isArray(value)) return value.map(String).map(v => v.trim()).filter(Boolean);
  if (value === null || value === undefined || value === '') return [];
  try {
    const parsed = JSON.parse(value);
    return Array.isArray(parsed) ? parsed.map(String).map(v => v.trim()).filter(Boolean) : [];
  } catch (err) {
    return String(value).split(',').map(v => v.trim()).filter(Boolean);
  }
}

function normalizeSettings(row) {
  const raw = row || {};
  return {
    property_id: raw.property_id || '',
    enabled: Number(raw.enabled) === 1,
    auto_recognition: raw.auto_recognition === undefined ? true : Number(raw.auto_recognition) === 1,
    min_booking_nights: Math.max(1, Number(raw.min_booking_nights) || 1),
    max_discount_percent: Math.max(0, Math.min(100, Number(raw.max_discount_percent ?? 100))),
    max_discount_per_booking: Math.max(0, Number(raw.max_discount_per_booking) || 0),
    min_room_price: Math.max(0, Number(raw.min_room_price) || 0),
    room_type_ids: parseJsonList(raw.room_type_ids),
    channels: parseJsonList(raw.channels),
    weekdays: parseJsonList(raw.weekdays).map(Number).filter(n => Number.isInteger(n) && n >= 0 && n <= 6),
    offer_start: raw.offer_start || null,
    offer_end: raw.offer_end || null,
    allow_stacking: Number(raw.allow_stacking) === 1,
    allow_manual_override: Number(raw.allow_manual_override) === 1,
    updated_at: raw.updated_at || null
  };
}

async function getSettings(propertyId, conn = db) {
  await ensurePropertyLoyalty(propertyId, conn);
  const row = await conn.get('SELECT * FROM loyalty_settings WHERE property_id = ?', [propertyId]);
  return normalizeSettings(row);
}

async function saveSettings(propertyId, body = {}, staffId = null) {
  await ensurePropertyLoyalty(propertyId);
  const current = await getSettings(propertyId);
  const next = { ...current };
  const boolFields = ['enabled', 'auto_recognition', 'allow_stacking', 'allow_manual_override'];
  for (const key of boolFields) {
    if (body[key] !== undefined) next[key] = body[key] === true || body[key] === 1 || body[key] === '1' || body[key] === 'true';
  }
  const numberFields = {
    min_booking_nights: [1, 365],
    max_discount_percent: [0, 100],
    max_discount_per_booking: [0, 100000000],
    min_room_price: [0, 100000000]
  };
  for (const [key, [min, max]] of Object.entries(numberFields)) {
    if (body[key] !== undefined && body[key] !== '') {
      const value = Number(body[key]);
      if (!Number.isFinite(value) || value < min || value > max) {
        throw new Error(`${key.replace(/_/g, ' ')} must be between ${min} and ${max}.`);
      }
      next[key] = key === 'min_booking_nights' ? Math.floor(value) : value;
    }
  }
  if (body.room_type_ids !== undefined) next.room_type_ids = parseJsonList(body.room_type_ids);
  if (body.channels !== undefined) next.channels = parseJsonList(body.channels).map(c => c.toLowerCase());
  if (body.weekdays !== undefined) {
    next.weekdays = parseJsonList(body.weekdays).map(Number).filter(n => Number.isInteger(n) && n >= 0 && n <= 6);
  }
  for (const key of ['offer_start', 'offer_end']) {
    if (body[key] !== undefined) {
      const value = String(body[key] || '').trim();
      if (value && !pricing.validDate(value)) throw new Error('Offer dates must use YYYY-MM-DD.');
      next[key] = value || null;
    }
  }
  if (next.offer_start && next.offer_end && next.offer_end < next.offer_start) {
    throw new Error('Offer end date must be on or after the offer start date.');
  }
  await db.run(
    `UPDATE loyalty_settings SET enabled = ?, auto_recognition = ?, min_booking_nights = ?, max_discount_percent = ?,
       max_discount_per_booking = ?, min_room_price = ?, room_type_ids = ?, channels = ?, weekdays = ?,
       offer_start = ?, offer_end = ?, allow_stacking = ?, allow_manual_override = ?, updated_at = CURRENT_TIMESTAMP
     WHERE property_id = ?`,
    [
      next.enabled ? 1 : 0, next.auto_recognition ? 1 : 0, next.min_booking_nights, next.max_discount_percent,
      next.max_discount_per_booking, next.min_room_price, JSON.stringify(next.room_type_ids), JSON.stringify(next.channels),
      JSON.stringify(next.weekdays), next.offer_start, next.offer_end, next.allow_stacking ? 1 : 0,
      next.allow_manual_override ? 1 : 0, propertyId
    ]
  );
  return { ...next, staff_id: staffId };
}

async function listTiers(propertyId, conn = db) {
  await ensurePropertyLoyalty(propertyId, conn);
  const rows = await conn.all(
    'SELECT * FROM loyalty_tiers WHERE property_id = ? ORDER BY sort_order ASC, min_value ASC, created_at ASC',
    [propertyId]
  );
  return rows.map(row => ({
    ...row,
    min_value: Number(row.min_value) || 0,
    max_value: row.max_value === null || row.max_value === undefined ? null : Number(row.max_value),
    discount_value: Number(row.discount_value) || 0,
    sort_order: Number(row.sort_order) || 0,
    is_active: Number(row.is_active) === 1
  }));
}

function cleanTier(propertyId, input, index) {
  const metric = TIER_METRICS.includes(String(input.metric || 'stays')) ? String(input.metric || 'stays') : 'stays';
  const discountType = DISCOUNT_TYPES.includes(String(input.discount_type || 'percent')) ? String(input.discount_type || 'percent') : 'percent';
  const minValue = Number(input.min_value);
  const maxRaw = input.max_value;
  const maxValue = maxRaw === null || maxRaw === undefined || maxRaw === '' ? null : Number(maxRaw);
  const discountValue = Number(input.discount_value);
  if (!Number.isFinite(minValue) || minValue < 0) throw new Error('Tier minimum value must be zero or greater.');
  if (maxValue !== null && (!Number.isFinite(maxValue) || maxValue < minValue)) throw new Error('Tier maximum value must be empty or at least the minimum.');
  if (!Number.isFinite(discountValue) || discountValue < 0) throw new Error('Tier discount must be zero or greater.');
  if (discountType === 'percent' && discountValue > 100) throw new Error('A percentage tier discount cannot be more than 100%.');
  return {
    id: input.id && String(input.id).trim() ? String(input.id).trim() : uuidv4(),
    property_id: propertyId,
    name: String(input.name || `Tier ${index + 1}`).trim().slice(0, 80) || `Tier ${index + 1}`,
    metric,
    min_value: minValue,
    max_value: maxValue,
    discount_type: discountType,
    discount_value: discountValue,
    sort_order: Number.isFinite(Number(input.sort_order)) ? Number(input.sort_order) : index + 1,
    is_active: input.is_active === undefined ? true : Boolean(input.is_active && input.is_active !== '0' && input.is_active !== 'false')
  };
}

async function replaceTiers(propertyId, tiersInput = []) {
  if (!Array.isArray(tiersInput)) throw new Error('Tiers must be an array.');
  const clean = tiersInput.map((tier, index) => cleanTier(propertyId, tier || {}, index));
  await ensurePropertyLoyalty(propertyId);
  await db.transaction(async (conn) => {
    await conn.run('DELETE FROM loyalty_tiers WHERE property_id = ?', [propertyId]);
    for (const tier of clean) {
      await conn.run(
        `INSERT INTO loyalty_tiers (id, property_id, name, metric, min_value, max_value, discount_type, discount_value, sort_order, is_active)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [tier.id, tier.property_id, tier.name, tier.metric, tier.min_value, tier.max_value, tier.discount_type,
          tier.discount_value, tier.sort_order, tier.is_active ? 1 : 0]
      );
    }
  });
  return listTiers(propertyId);
}

// Finds matching guest rows for a property. Never returns rows from another
// property and never merges people: a shared mobile/email with another name is
// only a "possible" match that needs staff confirmation.
async function searchGuestIdentity(propertyId, input = {}, conn = db) {
  const name = normalizeName(input.name || `${input.first_name || ''} ${input.last_name || ''}`);
  const rawPhone = input.phone || input.mobile || '';
  const email = normalizeEmail(input.email || '');
  const guests = await conn.all('SELECT * FROM guests WHERE property_id = ? ORDER BY created_at DESC LIMIT 2000', [propertyId]);
  const matches = [];
  for (const guest of guests) {
    const gName = normalizeName(fullName(guest));
    const gPhone = normalizePhone(guest.phone);
    const gEmail = normalizeEmail(guest.email);
    const phoneMatch = Boolean(normalizePhone(rawPhone) && normalizePhone(rawPhone) === gPhone);
    const emailMatch = Boolean(email && email === gEmail);
    const nameMatch = Boolean(name && name === gName);
    let matchType = null;
    let requiresConfirmation = false;
    if ((phoneMatch || emailMatch) && nameMatch) {
      matchType = 'strong';
    } else if (phoneMatch || emailMatch) {
      matchType = 'possible';
      requiresConfirmation = true;
    } else if (nameMatch) {
      matchType = 'name_only';
      requiresConfirmation = true;
    } else if (name && name.length >= 2 && gName.includes(name)) {
      matchType = 'suggestion';
      requiresConfirmation = true;
    }
    if (!matchType) continue;
    matches.push({
      guest_id: guest.id,
      guest,
      name: fullName(guest),
      phone: guest.phone,
      email: guest.email,
      match_type: matchType,
      requires_confirmation: requiresConfirmation,
      score: matchType === 'strong' ? 100 : matchType === 'possible' ? 70 : matchType === 'name_only' ? 50 : 20
    });
  }
  // Show completed-stay history on each candidate and put repeat guests first
  // when two profiles match the same name or phone. Staff can then pick the
  // real returning guest instead of a duplicate empty profile.
  if (matches.length) {
    const ids = matches.map(m => m.guest_id);
    const marks = ids.map(() => '?').join(',');
    const stayStats = await conn.all(
      `SELECT primary_guest_id AS guest_id, COUNT(*) AS completed_stays,
              MAX(COALESCE(actual_check_out_time, expected_check_out)) AS last_checkout
         FROM stays
        WHERE property_id = ? AND status = 'checked_out' AND actual_check_out_time IS NOT NULL
          AND primary_guest_id IN (${marks})
        GROUP BY primary_guest_id`,
      [propertyId, ...ids]
    ).catch(() => []);
    const statsById = new Map(stayStats.map(row => [row.guest_id, row]));
    for (const match of matches) {
      const stats = statsById.get(match.guest_id);
      match.completed_stays = stats ? Number(stats.completed_stays) || 0 : 0;
      match.last_checkout = stats ? stats.last_checkout || null : null;
      match.repeat_guest = match.completed_stays > 0;
    }
  }
  matches.sort((a, b) => (b.score - a.score)
    || ((b.completed_stays || 0) - (a.completed_stays || 0))
    || String(b.last_checkout || '').localeCompare(String(a.last_checkout || '')));
  const strong = matches.filter(m => m.match_type === 'strong');
  const autoLink = strong.length === 1;
  const requiresConfirmation = matches.length > 0 && (!autoLink || matches.length > 1);
  return {
    matched: matches.length > 0 || Boolean(name || rawPhone || email) && Boolean(autoLink),
    auto_link: autoLink,
    requires_confirmation: requiresConfirmation,
    multiple: matches.length > 1,
    candidates: matches.slice(0, 25)
  };
}

function stayNights(checkIn, checkOut) {
  const start = Date.parse(`${String(checkIn || '').slice(0, 10)}T00:00:00Z`);
  const end = Date.parse(`${String(checkOut || '').slice(0, 10)}T00:00:00Z`);
  if (Number.isNaN(start) || Number.isNaN(end) || end <= start) return 1;
  return Math.max(1, Math.round((end - start) / 86400000));
}

async function getGuestLoyaltyProfile(propertyId, guestId, conn = db) {
  const guest = await conn.get('SELECT * FROM guests WHERE id = ? AND property_id = ?', [guestId, propertyId]);
  if (!guest) return null;

  const stayRows = await conn.all(
    `SELECT s.id AS stay_id, s.check_in_time, s.actual_check_out_time, s.expected_check_out,
            s.room_id, s.nightly_rate, r.room_number, rt.name AS room_type_name,
            res.id AS reservation_id, res.booking_reference, res.booking_source,
            COALESCE((SELECT SUM(f.total_payments) FROM folios f WHERE f.stay_id = s.id AND f.property_id = s.property_id), 0) AS stay_revenue
     FROM stays s
     LEFT JOIN rooms r ON r.id = s.room_id AND r.property_id = s.property_id
     LEFT JOIN room_types rt ON rt.id = r.room_type_id AND rt.property_id = s.property_id
     LEFT JOIN reservations res ON res.id = s.reservation_id AND res.property_id = s.property_id
     WHERE s.property_id = ? AND s.primary_guest_id = ? AND s.status = 'checked_out' AND s.actual_check_out_time IS NOT NULL
     ORDER BY COALESCE(s.actual_check_out_time, s.expected_check_out) DESC`,
    [propertyId, guestId]
  );

  // Some older completed stays exist only as a checked-out reservation.
  const reservationOnly = await conn.all(
    `SELECT res.id AS reservation_id, res.booking_reference, res.booking_source, res.check_in_date, res.check_out_date,
            res.room_type_id, res.rate_per_night, rt.name AS room_type_name, r.room_number
     FROM reservations res
     LEFT JOIN stays s ON s.reservation_id = res.id AND s.property_id = res.property_id
     LEFT JOIN room_types rt ON rt.id = res.room_type_id AND rt.property_id = res.property_id
     LEFT JOIN rooms r ON r.id = res.assigned_room_id AND r.property_id = res.property_id
     WHERE res.property_id = ? AND res.guest_id = ? AND res.status = 'checked_out' AND s.id IS NULL
     ORDER BY res.check_out_date DESC`,
    [propertyId, guestId]
  );

  const history = [];
  let totalNights = 0;
  let lifetimeRevenue = 0;
  for (const row of stayRows) {
    const checkInDate = String(row.check_in_time || '').slice(0, 10);
    const checkOutDate = String(row.actual_check_out_time || row.expected_check_out || '').slice(0, 10);
    const nights = stayNights(checkInDate, checkOutDate);
    totalNights += nights;
    const revenue = Number(row.stay_revenue) || 0;
    lifetimeRevenue += revenue;
    history.push({
      stay_id: row.stay_id,
      reservation_id: row.reservation_id,
      booking_reference: row.booking_reference || null,
      check_in: checkInDate,
      check_out: checkOutDate || null,
      room_number: row.room_number || null,
      room_type: row.room_type_name || null,
      channel: row.booking_source || 'direct',
      nights,
      revenue: Math.round(revenue * 100) / 100
    });
  }
  for (const row of reservationOnly) {
    const nights = stayNights(row.check_in_date, row.check_out_date);
    totalNights += nights;
    history.push({
      stay_id: null,
      reservation_id: row.reservation_id,
      booking_reference: row.booking_reference || null,
      check_in: String(row.check_in_date || '').slice(0, 10),
      check_out: String(row.check_out_date || '').slice(0, 10) || null,
      room_number: row.room_number || null,
      room_type: row.room_type_name || null,
      channel: row.booking_source || 'direct',
      nights,
      revenue: 0
    });
  }
  history.sort((a, b) => String(b.check_out || '').localeCompare(String(a.check_out || '')));
  const completedStays = history.length;
  const last = history[0] || null;
  const settings = await getSettings(propertyId, conn);
  const tiers = await listTiers(propertyId, conn);
  const metrics = { stays: completedStays, nights: totalNights, revenue: lifetimeRevenue };
  // System slabs are fixed: 0 stays 0%, 2 stays 3%, 3-5 stays 5%, 6-10 stays
  // 7%, more than 10 stays 10%. If the saved tier rows are empty or do not
  // match the guest, fall back to the system slabs so a repeat guest never
  // shows "No loyalty tier".
  const pickTier = (list) => {
    const eligible = list.filter(tier => {
      if (tier.is_active === false) return false;
      const value = metrics[tier.metric] || 0;
      return value >= Number(tier.min_value || 0) && (tier.max_value === null || tier.max_value === undefined || value <= Number(tier.max_value));
    });
    eligible.sort((a, b) => (b.min_value - a.min_value) || (b.discount_value - a.discount_value) || ((b.sort_order || 0) - (a.sort_order || 0)));
    return eligible[0] || null;
  };
  let tier = completedStays > 0 ? pickTier(tiers) : null;
  if (completedStays > 0 && !tier) {
    tier = pickTier(DEFAULT_TIERS.map(row => ({ ...row, discount_type: row.discount_type || 'percent' })));
  }

  return {
    status: completedStays > 0 ? 'REPEAT_GUEST' : 'NEW_GUEST',
    guest: {
      id: guest.id,
      name: fullName(guest),
      first_name: guest.first_name,
      last_name: guest.last_name,
      phone: guest.phone,
      email: guest.email
    },
    completed_stays: completedStays,
    completed_nights: totalNights,
    last_checkout: last ? last.check_out : null,
    previous_room_category: last ? last.room_type : null,
    previous_booking_channel: last ? last.channel : null,
    lifetime_revenue: Math.round(lifetimeRevenue * 100) / 100,
    history: history.slice(0, 20),
    loyalty_enabled: settings.enabled,
    loyalty_tier: tier ? { id: tier.id, name: tier.name, metric: tier.metric, min_value: tier.min_value, max_value: tier.max_value, discount_type: tier.discount_type, discount_value: tier.discount_value } : null,
    eligible_discount: tier ? { type: tier.discount_type, value: tier.discount_value } : { type: 'percent', value: 0 },
    tiers: (tiers.length ? tiers : DEFAULT_TIERS)
      .filter(t => t.is_active !== false)
      .map(t => ({ name: t.name, metric: t.metric, discount_type: t.discount_type, discount_value: Number(t.discount_value) || 0 })),
    settings
  };
}

function channelAllowed(settings, channel) {
  if (!settings.channels.length) return true;
  const wanted = String(channel || 'direct').toLowerCase();
  const aliases = { walkin: 'walk_in', walk_in: 'walk_in', website: 'website', online: 'website', group: 'group', direct: 'direct', counter: 'direct' };
  const normalized = aliases[wanted] || wanted;
  return settings.channels.includes('all') || settings.channels.includes(normalized);
}

// Applies the hotel loyalty policy to a completed room quote. Discounts apply to
// room rent only, never to GST or extra-guest charges.
function calculateDiscount(profile, settings, context = {}) {
  const roomTotal = Math.max(0, Number(context.roomTotal) || 0);
  const base = {
    eligible: false,
    reason: null,
    loyalty_tier: profile && profile.loyalty_tier ? profile.loyalty_tier.name : null,
    discount_type: 'percent',
    discount_value: 0,
    discount_amount: 0,
    applied_percent: 0,
    room_total: pricing.round2(roomTotal)
  };
  if (!profile) return { ...base, reason: 'guest_not_found' };
  if (profile.status !== 'REPEAT_GUEST') return { ...base, reason: 'new_guest' };
  if (!settings || !settings.enabled) return { ...base, reason: 'loyalty_disabled' };
  if (!profile.loyalty_tier) return { ...base, reason: 'no_tier' };
  const nights = Math.max(1, Number(context.nights) || 1);
  const rooms = Math.max(1, Number(context.rooms) || 1);
  if (nights < settings.min_booking_nights) return { ...base, reason: 'minimum_nights' };
  if (context.roomTypeId && settings.room_type_ids.length && !settings.room_type_ids.includes(String(context.roomTypeId))) {
    return { ...base, reason: 'room_type_not_eligible' };
  }
  if (!channelAllowed(settings, context.channel)) return { ...base, reason: 'channel_not_eligible' };
  const checkIn = String(context.checkIn || '').slice(0, 10);
  if (checkIn && pricing.validDate(checkIn)) {
    if (settings.offer_start && checkIn < settings.offer_start) return { ...base, reason: 'before_offer' };
    if (settings.offer_end && checkIn > settings.offer_end) return { ...base, reason: 'after_offer' };
    if (settings.weekdays.length) {
      const day = new Date(`${checkIn}T00:00:00Z`).getUTCDay();
      if (!settings.weekdays.includes(day)) return { ...base, reason: 'weekday_not_eligible' };
    }
  }
  const tier = profile.loyalty_tier;
  const type = tier.discount_type === 'fixed' ? 'fixed' : 'percent';
  let value = Math.max(0, Number(tier.discount_value) || 0);
  let amount = 0;
  if (type === 'percent') {
    value = Math.min(value, settings.max_discount_percent);
    amount = pricing.round2(roomTotal * (value / 100));
  } else {
    amount = value;
    const percentCap = pricing.round2(roomTotal * (settings.max_discount_percent / 100));
    amount = Math.min(amount, percentCap);
  }
  if (settings.max_discount_per_booking > 0) amount = Math.min(amount, settings.max_discount_per_booking);
  if (settings.min_room_price > 0) {
    const floor = pricing.round2(settings.min_room_price * nights * rooms);
    amount = Math.min(amount, Math.max(0, roomTotal - floor));
  }
  amount = Math.max(0, Math.min(roomTotal, pricing.round2(amount)));
  return {
    eligible: amount > 0,
    reason: amount > 0 ? 'eligible' : 'zero_discount',
    loyalty_tier: tier.name,
    discount_type: type,
    discount_value: value,
    discount_amount: amount,
    applied_percent: roomTotal > 0 ? pricing.round2((amount / roomTotal) * 100) : 0,
    room_total: pricing.round2(roomTotal)
  };
}

// Combines a loyalty discount with an existing manual/coupon/promotion discount.
// Without stacking permission the bigger permitted discount wins; stacking is
// still capped by the hotel's maximum discount rules.
function combineDiscounts({ roomTotal, nights = 1, rooms = 1, loyaltyAmount = 0, otherAmount = 0, settings}) {
  const total = Math.max(0, Number(roomTotal) || 0);
  const loyalty = Math.max(0, Number(loyaltyAmount) || 0);
  const other = Math.max(0, Number(otherAmount) || 0);
  let amount;
  if (settings && settings.allow_stacking) amount = loyalty + other;
  else amount = Math.max(loyalty, other);
  let cap = total;
  if (settings) {
    const maxPercent = Math.max(0, Math.min(100, Number(settings.max_discount_percent ?? 100)));
    cap = Math.min(cap, total * (maxPercent / 100));
    if (settings.max_discount_per_booking > 0) cap = Math.min(cap, settings.max_discount_per_booking);
    if (settings.min_room_price > 0) {
      const floor = settings.min_room_price * Math.max(1, nights) * Math.max(1, rooms);
      cap = Math.min(cap, Math.max(0, total - floor));
    }
  }
  amount = Math.max(0, Math.min(total, cap, pricing.round2(amount)));
  // When stacking is off, only the larger discount is actually applied. Keep
  // the audit fields honest: the losing discount must be reported as 0.
  const stacking = Boolean(settings && settings.allow_stacking);
  const loyaltyWins = loyalty >= other;
  const appliedLoyalty = stacking ? Math.min(loyalty, amount) : (loyaltyWins ? Math.min(loyalty, amount) : 0);
  const appliedOther = stacking ? other : (loyaltyWins ? 0 : amount);
  return {
    room_total: pricing.round2(total),
    loyalty_discount: pricing.round2(appliedLoyalty),
    other_discount: pricing.round2(appliedOther),
    combined_discount: pricing.round2(amount),
    stacking,
    capped: loyalty + other > amount + 0.004
  };
}

async function recordQuote(propertyId, quote, userId = null, conn = db) {
  const id = uuidv4();
  await conn.run(
    `INSERT INTO loyalty_quotes (id, property_id, guest_id, room_type_id, check_in, check_out, nights, rooms, channel, breakdown, created_by)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      id, propertyId, quote.guest_id || null, quote.room_type_id || null,
      quote.check_in || null, quote.check_out || null, quote.nights || null, quote.rooms || null,
      quote.channel || 'direct', JSON.stringify(quote), userId
    ]
  );
  return id;
}

async function recordAudit(propertyId, row = {}, conn = db) {
  const id = uuidv4();
  await conn.run(
    `INSERT INTO loyalty_discount_audit
       (id, property_id, guest_id, booking_id, stay_id, booking_channel, loyalty_tier,
        completed_stays_at_quote, completed_nights_at_quote, lifetime_revenue_at_quote,
        base_room_amount, seasonal_adjustment, demand_adjustment, extra_guest_charges,
        loyalty_discount, promotion_discount, final_room_amount, taxable_amount, gst_amount,
        total_amount, staff_id, override_reason, breakdown)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      id, propertyId, row.guest_id || null, row.booking_id || null, row.stay_id || null,
      row.booking_channel || 'direct', row.loyalty_tier || null,
      row.completed_stays_at_quote || 0, row.completed_nights_at_quote || 0, row.lifetime_revenue_at_quote || 0,
      row.base_room_amount || 0, row.seasonal_adjustment || 0, row.demand_adjustment || 0, row.extra_guest_charges || 0,
      row.loyalty_discount || 0, row.promotion_discount || 0, row.final_room_amount || 0, row.taxable_amount || 0,
      row.gst_amount || 0, row.total_amount || 0, row.staff_id || null, row.override_reason || null,
      JSON.stringify(row.breakdown || {})
    ]
  );
  return id;
}

async function loyaltyReport(propertyId, { from = null, to = null } = {}) {
  const params = [propertyId];
  let dateFilter = '';
  if (from) { dateFilter += ' AND date(COALESCE(s.check_in_time, res.check_in_date)) >= ?'; params.push(from); }
  if (to) { dateFilter += ' AND date(COALESCE(s.check_in_time, res.check_in_date)) <= ?'; params.push(to); }

  const stayGuests = await db.all(
    `SELECT DISTINCT g.id AS guest_id, g.first_name, g.last_name, g.phone, g.email,
            s.id AS stay_id, COALESCE(s.check_in_time, res.check_in_date) AS check_in_date,
            res.booking_source, COALESCE(res.rate_per_night, s.nightly_rate, 0) AS rate_per_night,
            res.check_in_date, res.check_out_date
     FROM guests g
     LEFT JOIN stays s ON s.primary_guest_id = g.id AND s.property_id = g.property_id
     LEFT JOIN reservations res ON res.id = s.reservation_id AND res.property_id = g.property_id
     WHERE g.property_id = ? ${dateFilter}`,
    params
  );

  // Completed stays per guest for the date range.
  const completed = await db.all(
    `SELECT g.id AS guest_id, g.first_name, g.last_name,
            COUNT(DISTINCT s.id) AS completed_stays,
            COALESCE(SUM(COALESCE(f.total_payments, 0)), 0) AS revenue
     FROM guests g
     JOIN stays s ON s.primary_guest_id = g.id AND s.property_id = g.property_id AND s.status = 'checked_out' AND s.actual_check_out_time IS NOT NULL
     LEFT JOIN folios f ON f.stay_id = s.id AND f.folio_type = 'room'
     WHERE g.property_id = ? ${from ? 'AND date(s.check_in_time) >= ?' : ''} ${to ? 'AND date(s.check_in_time) <= ?' : ''}
     GROUP BY g.id`,
    [propertyId, ...(from ? [from] : []), ...(to ? [to] : [])]
  );

  const guestIds = stayGuests.map(row => row.guest_id);
  const profiles = [];
  for (const id of guestIds.slice(0, 500)) {
    const profile = await getGuestLoyaltyProfile(propertyId, id);
    if (profile) profiles.push(profile);
  }
  const repeatGuests = profiles.filter(p => p.status === 'REPEAT_GUEST');
  const newGuests = profiles.filter(p => p.status === 'NEW_GUEST');
  const totalGuests = profiles.length;
  const repeatRevenue = completed.filter(row => {
    const profile = profiles.find(p => p.guest.id === row.guest_id);
    return profile && profile.status === 'REPEAT_GUEST';
  }).reduce((sum, row) => sum + (Number(row.revenue) || 0), 0);
  const discountRows = await db.all(
    `SELECT COALESCE(loyalty_discount, 0) AS loyalty_discount, booking_channel, loyalty_tier, guest_id
     FROM loyalty_discount_audit WHERE property_id = ?
       ${from ? 'AND date(created_at) >= ?' : ''} ${to ? 'AND date(created_at) <= ?' : ''}`,
    [propertyId, ...(from ? [from] : []), ...(to ? [to] : [])]
  );
  const loyaltyDiscountTotal = discountRows.reduce((sum, row) => sum + (Number(row.loyalty_discount) || 0), 0);
  const byChannel = {};
  for (const row of discountRows) {
    const key = row.booking_channel || 'direct';
    byChannel[key] = byChannel[key] || { channel: key, uses: 0, discount: 0 };
    byChannel[key].uses += 1;
    byChannel[key].discount += Number(row.loyalty_discount) || 0;
  }
  const byTier = {};
  for (const row of discountRows) {
    const key = row.loyalty_tier || 'None';
    byTier[key] = byTier[key] || { tier: key, uses: 0, discount: 0 };
    byTier[key].uses += 1;
    byTier[key].discount += Number(row.loyalty_discount) || 0;
  }
  const frequent = repeatGuests.slice().sort((a, b) => b.completed_stays - a.completed_stays || b.lifetime_revenue - a.lifetime_revenue).slice(0, 10)
    .map(p => ({
      guest_id: p.guest.id, name: p.guest.name, completed_stays: p.completed_stays,
      completed_nights: p.completed_nights, lifetime_revenue: p.lifetime_revenue,
      loyalty_tier: p.loyalty_tier ? p.loyalty_tier.name : null
    }));
  const repeatRevenueAvg = repeatGuests.length ? repeatRevenue / repeatGuests.length : 0;
  return {
    from: from || null,
    to: to || null,
    total_repeat_guests: repeatGuests.length,
    total_new_guests: newGuests.length,
    repeat_guest_percentage: totalGuests ? pricing.round2((repeatGuests.length / totalGuests) * 100) : 0,
    repeat_booking_revenue: pricing.round2(repeatRevenue),
    loyalty_discounts: pricing.round2(loyaltyDiscountTotal),
    average_repeat_booking_value: pricing.round2(repeatRevenueAvg),
    most_frequent_guests: frequent,
    loyalty_by_channel: Object.values(byChannel),
    loyalty_by_tier: Object.values(byTier).sort((a, b) => b.uses - a.uses),
    returning_trends: profiles.slice(0, 100).map(p => ({ name: p.guest.name, completed_stays: p.completed_stays, last_checkout: p.last_checkout }))
  };
}

module.exports = {
  DEFAULT_TIERS,
  normalizePhone,
  normalizeEmail,
  normalizeName,
  fullName,
  ensurePropertyLoyalty,
  normalizeSettings,
  getSettings,
  saveSettings,
  listTiers,
  replaceTiers,
  searchGuestIdentity,
  getGuestLoyaltyProfile,
  calculateDiscount,
  combineDiscounts,
  channelAllowed,
  recordQuote,
  recordAudit,
  loyaltyReport
};
