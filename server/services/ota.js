// OTA booking management: manual entry of reservations received from external
// booking platforms. This is bookkeeping inside Nexuzy PMS, not a channel
// manager, and it never contacts an OTA.
//
// Financial rule: money the guest paid the OTA is NOT hotel cash. It is stored
// on the reservation as ota_paid_amount, and OTA remittances are recorded in
// the separate ota_settlements ledger. Guest payments at the property keep
// using the normal PMS payment system.

const { round2 } = require('./billing');

const BOOKING_SOURCES = [
  { value: 'direct', label: 'Direct Booking' },
  { value: 'otc', label: 'OTC Booking' },
  { value: 'website', label: 'Hotel Website (Nexuzy Booking)' },
  { value: 'makemytrip', label: 'MakeMyTrip' },
  { value: 'goibibo', label: 'Goibibo' },
  { value: 'booking_com', label: 'Booking.com' },
  { value: 'agoda', label: 'Agoda' },
  { value: 'expedia', label: 'Expedia' },
  { value: 'other_ota', label: 'Other OTA' }
];

const BOOKING_SOURCE_VALUES = BOOKING_SOURCES.map(s => s.value);

// Legacy free-text sources already in older databases.
const SOURCE_ALIASES = {
  direct_booking: 'direct',
  direct: 'direct',
  otc: 'otc',
  otc_booking: 'otc',
  over_the_counter: 'otc',
  counter: 'otc',
  walk_in: 'otc',
  walkin: 'otc',
  website_booking: 'website',
  booking_website: 'website',
  hotel_website: 'website',
  nexuzy_booking: 'website',
  online: 'website',
  mmt: 'makemytrip',
  make_my_trip: 'makemytrip',
  goibibo: 'goibibo',
  goibibo_com: 'goibibo',
  booking: 'booking_com',
  bookingcom: 'booking_com',
  booking_com: 'booking_com',
  agoda: 'agoda',
  expedia: 'expedia',
  other: 'other_ota',
  other_ota: 'other_ota',
  ota: 'other_ota'
};

const OTA_BOOKING_STATUSES = ['confirmed', 'pending', 'modified', 'cancelled'];
const OTA_PAYMENT_STATUSES = ['paid_to_ota', 'pay_at_hotel', 'partially_paid', 'payment_pending'];
const HOTEL_COLLECTION_STATUSES = ['not_received', 'partially_received', 'fully_received'];
const COMMISSION_TYPES = ['percentage', 'fixed'];
const SETTLEMENT_STATUSES = ['not_settled', 'partially_settled', 'fully_settled'];

const LABELS = {
  booking_source: Object.fromEntries(BOOKING_SOURCES.map(s => [s.value, s.label])),
  ota_booking_status: {
    confirmed: 'Confirmed', pending: 'Pending', modified: 'Modified', cancelled: 'Cancelled'
  },
  ota_payment_status: {
    paid_to_ota: 'Paid to OTA',
    pay_at_hotel: 'Pay at Hotel',
    partially_paid: 'Partially Paid',
    payment_pending: 'Payment Pending'
  },
  hotel_collection_status: {
    not_received: 'Not Received', partially_received: 'Partially Received', fully_received: 'Fully Received'
  },
  commission_type: { percentage: 'Percentage', fixed: 'Fixed Amount' },
  settlement_status: {
    not_settled: 'Not Settled', partially_settled: 'Partially Settled', fully_settled: 'Fully Settled'
  }
};

function normalizeBookingSource(raw) {
  const key = String(raw === undefined || raw === null ? '' : raw)
    .trim()
    .toLowerCase()
    .replace(/[\s.-]+/g, '_');
  if (BOOKING_SOURCE_VALUES.includes(key)) return key;
  if (SOURCE_ALIASES[key]) return SOURCE_ALIASES[key];
  return 'direct';
}

// The hotel's own Nexuzy Booking website is a direct channel, not an OTA: it
// never has OTA commission, prepayment or settlement fields.
function isOtaSource(source) {
  const normalized = normalizeBookingSource(source);
  return normalized !== 'direct' && normalized !== 'website' && normalized !== 'otc';
}

function sourceLabel(source) {
  return LABELS.booking_source[normalizeBookingSource(source)] || 'Direct Booking';
}

function cleanText(value, max) {
  if (value === undefined || value === null) return null;
  const text = String(value).trim();
  if (!text) return null;
  return text.length > max ? text.slice(0, max) : text;
}

function toAmount(value) {
  if (value === undefined || value === null || value === '') return 0;
  const number = Number(value);
  return Number.isFinite(number) ? round2(number) : 0;
}

function isValidDate(value) {
  return !value || /^\d{4}-\d{2}-\d{2}$/.test(String(value));
}

function normalizeReference(value) {
  if (value === undefined || value === null) return '';
  return String(value).trim().replace(/\s+/g, ' ').toUpperCase();
}

class OtaValidationError extends Error {
  constructor(message) {
    super(message);
    this.statusCode = 400;
  }
}

/**
 * Builds the OTA column set from a request body.
 * Throws on invalid input instead of silently discarding it.
 */
function buildOtaFields(body, existing = {}) {
  const source = normalizeBookingSource(
    body.booking_source !== undefined ? body.booking_source : existing.booking_source
  );
  const ota = isOtaSource(source);

  const platformName = ota && source === 'other_ota'
    ? cleanText(body.ota_platform_name !== undefined ? body.ota_platform_name : existing.ota_platform_name, 120)
    : null;
  if (ota && source === 'other_ota' && !platformName && body.ota_platform_name !== undefined) {
    throw new OtaValidationError('OTA Platform Name is required when the booking source is Other OTA.');
  }

  const rawReference = body.ota_reference !== undefined ? body.ota_reference : existing.ota_reference;
  const reference = ota ? cleanText(rawReference, 120) : null;
  if (ota && !reference) {
    throw new OtaValidationError('OTA Booking Reference Number is required for an OTA booking.');
  }

  const bookingStatus = ota
    ? String(body.ota_booking_status !== undefined ? body.ota_booking_status : (existing.ota_booking_status || 'confirmed')).trim().toLowerCase()
    : null;
  if (ota && !OTA_BOOKING_STATUSES.includes(bookingStatus)) {
    throw new OtaValidationError('OTA Booking Status must be one of: Confirmed, Pending, Modified, Cancelled.');
  }

  const bookingDate = ota
    ? cleanText(body.ota_booking_date !== undefined ? body.ota_booking_date : existing.ota_booking_date, 10)
    : null;
  if (bookingDate && !isValidDate(bookingDate)) {
    throw new OtaValidationError('OTA Booking Date must be a valid date (YYYY-MM-DD).');
  }

  const paymentStatus = ota
    ? String(body.ota_payment_status !== undefined ? body.ota_payment_status : (existing.ota_payment_status || 'payment_pending')).trim().toLowerCase()
    : null;
  if (ota && !OTA_PAYMENT_STATUSES.includes(paymentStatus)) {
    throw new OtaValidationError('OTA Payment Status must be one of: Paid to OTA, Pay at Hotel, Partially Paid, Payment Pending.');
  }

  const commissionTypeRaw = String(
    body.ota_commission_type !== undefined ? body.ota_commission_type : (existing.ota_commission_type || 'percentage')
  ).trim().toLowerCase();
  const commissionType = COMMISSION_TYPES.includes(commissionTypeRaw) ? commissionTypeRaw : 'percentage';

  const collectionStatusRaw = String(
    body.hotel_collection_status !== undefined
      ? body.hotel_collection_status
      : (existing.hotel_collection_status || 'not_received')
  ).trim().toLowerCase();
  if (ota && !HOTEL_COLLECTION_STATUSES.includes(collectionStatusRaw)) {
    throw new OtaValidationError('Hotel Collection Status must be one of: Not Received, Partially Received, Fully Received.');
  }

  const paidAmount = toAmount(body.ota_paid_amount !== undefined ? body.ota_paid_amount : existing.ota_paid_amount);
  const hotelReceived = toAmount(
    body.hotel_received_amount !== undefined ? body.hotel_received_amount : existing.hotel_received_amount
  );
  const commissionRate = toAmount(
    body.ota_commission_rate !== undefined ? body.ota_commission_rate : existing.ota_commission_rate
  );
  const commissionAmountInput = toAmount(
    body.ota_commission_amount !== undefined ? body.ota_commission_amount : existing.ota_commission_amount
  );
  for (const [label, value] of [
    ['Amount paid by guest to OTA', paidAmount],
    ['Amount received by hotel', hotelReceived],
    ['OTA commission rate', commissionRate],
    ['OTA commission amount', commissionAmountInput]
  ]) {
    if (value < 0) throw new OtaValidationError(`${label} cannot be negative.`);
  }

  const fields = {
    booking_source: source,
    ota_platform_name: platformName,
    ota_reference: reference,
    ota_booking_status: bookingStatus,
    ota_booking_date: bookingDate,
    ota_payment_status: paymentStatus,
    ota_paid_amount: paidAmount,
    hotel_received_amount: hotelReceived,
    ota_commission_type: ota ? commissionType : null,
    ota_commission_rate: ota ? commissionRate : 0,
    ota_commission_amount: ota ? commissionAmountInput : 0,
    ota_booking_notes: ota ? cleanText(body.ota_booking_notes !== undefined ? body.ota_booking_notes : existing.ota_booking_notes, 2000) : null,
    ota_payment_method: cleanText(body.ota_payment_method !== undefined ? body.ota_payment_method : existing.ota_payment_method, 60),
    ota_payment_reference: cleanText(body.ota_payment_reference !== undefined ? body.ota_payment_reference : existing.ota_payment_reference, 120),
    ota_payment_date: cleanText(body.ota_payment_date !== undefined ? body.ota_payment_date : existing.ota_payment_date, 10),
    hotel_collection_status: ota ? collectionStatusRaw : null,
    internal_notes: cleanText(body.internal_notes !== undefined ? body.internal_notes : existing.internal_notes, 2000)
  };
  if (fields.ota_payment_date && !isValidDate(fields.ota_payment_date)) {
    throw new OtaValidationError('Payment Date must be a valid date (YYYY-MM-DD).');
  }
  return fields;
}

/**
 * Commission and the expected hotel settlement, derived on the server.
 * The booking amount comes from the authoritative reservation total.
 */
function computeOtaFinancials(fields, bookingAmount, existing = {}) {
  const amount = Math.max(0, toAmount(bookingAmount));
  const type = fields.ota_commission_type || 'percentage';
  const rate = Math.max(0, toAmount(fields.ota_commission_rate));
  let commission = 0;
  if (type === 'percentage') {
    commission = round2(amount * (rate / 100));
  } else {
    commission = round2(fields.ota_commission_amount || 0);
  }
  if (commission > amount) commission = amount;

  const actual = round2(existing.actual_settlement !== undefined
    ? existing.actual_settlement
    : (fields.actual_settlement || 0));
  const expected = round2(amount - commission);

  return {
    ota_commission_amount: commission,
    expected_settlement: expected,
    actual_settlement: actual,
    settlement_status: deriveSettlementStatus(actual, expected)
  };
}

function deriveSettlementStatus(actual, expected) {
  const settled = round2(actual);
  const due = round2(expected);
  if (!(settled > 0)) return 'not_settled';
  if (due <= 0 || settled + 0.004 >= due) return 'fully_settled';
  return 'partially_settled';
}

function deriveCollectionStatus(received, bookingAmount) {
  const amount = round2(received);
  const total = round2(bookingAmount);
  if (!(amount > 0)) return 'not_received';
  if (total <= 0 || amount + 0.004 >= total) return 'fully_received';
  return 'partially_received';
}

/**
 * Duplicate OTA reference lookup. Matches the unique index: same property,
 * same platform, case-insensitive and whitespace-insensitive reference.
 * Cancelled bookings are included because their reference stays reserved.
 */
async function findDuplicateReference(conn, { propertyId, bookingSource, otaReference, platformName, excludeReservationId = null }) {
  if (!otaReference || !isOtaSource(bookingSource)) return null;
  const params = [
    propertyId,
    normalizeBookingSource(bookingSource),
    normalizeReference(otaReference),
    normalizeBookingSource(bookingSource) === 'other_ota' ? normalizeReference(platformName) : ''
  ];
  let sql = `SELECT id, booking_reference, status, guest_id
             FROM reservations
             WHERE property_id = ?
               AND booking_source = ?
               AND lower(trim(ota_reference)) = lower(?)
               AND lower(trim(COALESCE(ota_platform_name, ''))) = lower(?)`;
  if (excludeReservationId) {
    sql += ' AND id != ?';
    params.push(excludeReservationId);
  }
  sql += ' LIMIT 1';
  return conn.get(sql, params);
}

async function recalculateActualSettlement(conn, reservationId) {
  const row = await conn.get(
    'SELECT COALESCE(SUM(amount), 0) AS total FROM ota_settlements WHERE reservation_id = ?',
    [reservationId]
  );
  const actual = round2(Number(row.total) || 0);
  const reservation = await conn.get('SELECT * FROM reservations WHERE id = ?', [reservationId]);
  if (!reservation) return { actual_settlement: actual, settlement_status: 'not_settled' };
  const expected = round2(Number(reservation.expected_settlement) || 0);
  const status = deriveSettlementStatus(actual, expected);
  await conn.run(
    'UPDATE reservations SET actual_settlement = ?, settlement_status = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?',
    [actual, status, reservationId]
  );
  return { actual_settlement: actual, settlement_status: status };
}

function decorateOta(reservation) {
  if (!reservation) return reservation;
  const source = normalizeBookingSource(reservation.booking_source);
  return {
    ...reservation,
    booking_source: source,
    booking_source_label: LABELS.booking_source[source],
    ota_booking_status_label: reservation.ota_booking_status
      ? LABELS.ota_booking_status[reservation.ota_booking_status] : null,
    ota_payment_status_label: reservation.ota_payment_status
      ? LABELS.ota_payment_status[reservation.ota_payment_status] : null,
    hotel_collection_status_label: reservation.hotel_collection_status
      ? LABELS.hotel_collection_status[reservation.hotel_collection_status] : null,
    settlement_status_label: reservation.settlement_status
      ? LABELS.settlement_status[reservation.settlement_status] : null,
    is_ota: isOtaSource(source),
  };
}

module.exports = {
  BOOKING_SOURCES,
  BOOKING_SOURCE_VALUES,
  OTA_BOOKING_STATUSES,
  OTA_PAYMENT_STATUSES,
  HOTEL_COLLECTION_STATUSES,
  COMMISSION_TYPES,
  SETTLEMENT_STATUSES,
  LABELS,
  OtaValidationError,
  normalizeBookingSource,
  isOtaSource,
  sourceLabel,
  normalizeReference,
  cleanText,
  buildOtaFields,
  computeOtaFinancials,
  deriveSettlementStatus,
  deriveCollectionStatus,
  findDuplicateReference,
  recalculateActualSettlement,
  decorateOta
};
