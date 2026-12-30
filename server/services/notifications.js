// Staff notification inbox.
//
// Every new booking — taken at the front desk or received from the Nexuzy
// Booking website, paid or unpaid — writes one row here. The PMS header polls
// the unread count, so reception notices an online request even when nobody is
// looking at the reservations screen.
//
// Writing a notification must never fail a booking, so create() is defensive:
// the caller can ignore its result. Reads are always scoped to one property.

const { v4: uuidv4 } = require('uuid');
const db = require('../config/database');

const TYPES = {
  BOOKING_NEW: 'booking.new',
  BOOKING_WEBSITE: 'booking.website',
  BOOKING_WEBSITE_REJECTED: 'booking.website_rejected',
  BOOKING_CANCELLED: 'booking.cancelled'
};

const SEVERITIES = ['info', 'success', 'warning', 'critical'];

function clampLimit(value, fallback = 50, max = 200) {
  const number = Number(value);
  if (!Number.isFinite(number) || number <= 0) return fallback;
  return Math.min(max, Math.floor(number));
}

async function create(propertyId, {
  type,
  title,
  message = null,
  severity = 'info',
  entityType = null,
  entityId = null,
  link = null,
  metadata = null
} = {}) {
  if (!propertyId || !type || !title) return null;
  const id = uuidv4();
  try {
    await db.run(
      `INSERT INTO notifications
       (id, property_id, type, title, message, severity, entity_type, entity_id, link, metadata, is_read)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0)`,
      [
        id,
        propertyId,
        String(type),
        String(title).slice(0, 250),
        message ? String(message).slice(0, 2000) : null,
        SEVERITIES.includes(severity) ? severity : 'info',
        entityType ? String(entityType) : null,
        entityId ? String(entityId) : null,
        link ? String(link) : null,
        metadata ? JSON.stringify(metadata) : null
      ]
    );
    // Optional Nexuzy PMS Cloud: relay the alert to remote staff when that
    // switch is on. This never blocks or fails the local notification.
    try {
      const cloudAgent = require('./cloud/agent');
      Promise.resolve(cloudAgent.publishNotification(propertyId, {
        id,
        type: String(type),
        title: String(title),
        message: message ? String(message) : '',
        severity: SEVERITIES.includes(severity) ? severity : 'info',
        entityType: entityType || null,
        entityId: entityId || null,
        link: link || null
      })).catch(() => {});
    } catch (cloudErr) { /* cloud is optional */ }
    return id;
  } catch (err) {
    // An inbox row is an alert, never part of the financial transaction.
    console.warn(`Notification not recorded: ${err.message}`);
    return null;
  }
}

async function list(propertyId, { limit = 50, unreadOnly = false } = {}) {
  const params = [propertyId];
  let where = 'property_id = ?';
  if (unreadOnly) where += ' AND COALESCE(is_read, 0) = 0';
  params.push(clampLimit(limit));
  const rows = await db.all(
    `SELECT id, type, title, message, severity, entity_type, entity_id, link,
            metadata, is_read, read_at, created_at
     FROM notifications
     WHERE ${where}
     ORDER BY created_at DESC, rowid DESC
     LIMIT ?`,
    params
  );
  return rows.map((row) => {
    let metadata = null;
    if (row.metadata) {
      try { metadata = JSON.parse(row.metadata); } catch (err) { metadata = null; }
    }
    return { ...row, metadata };
  });
}

async function unreadCount(propertyId) {
  const row = await db.get(
    'SELECT COUNT(*) AS total FROM notifications WHERE property_id = ? AND COALESCE(is_read, 0) = 0',
    [propertyId]
  );
  return Number(row && row.total) || 0;
}

async function markRead(propertyId, id) {
  const row = await db.get(
    'SELECT id FROM notifications WHERE id = ? AND property_id = ?',
    [id, propertyId]
  );
  if (!row) return false;
  await db.run(
    "UPDATE notifications SET is_read = 1, read_at = CURRENT_TIMESTAMP WHERE id = ? AND property_id = ?",
    [id, propertyId]
  );
  return true;
}

async function markAllRead(propertyId) {
  await db.run(
    "UPDATE notifications SET is_read = 1, read_at = CURRENT_TIMESTAMP WHERE property_id = ? AND COALESCE(is_read, 0) = 0",
    [propertyId]
  );
  return unreadCount(propertyId);
}

// Compact, human-readable booking alert used by both booking entry points.
async function bookingCreated(propertyId, reservation, { source = 'front_desk', unpaid = null } = {}) {
  if (!reservation) return null;
  const isWebsite = source === 'website' || reservation.booking_source === 'website';
  const paymentStatus = String(reservation.payment_status || 'unpaid');
  const isUnpaid = unpaid === null ? paymentStatus === 'unpaid' : Boolean(unpaid);
  const dates = `${String(reservation.check_in_date || '').slice(0, 10)} → ${String(reservation.check_out_date || '').slice(0, 10)}`;
  const amount = Number(reservation.total_amount || 0);
  const websiteReference = reservation.website_reference || reservation.website_booking_id || null;
  const lines = [
    `${reservation.room_number ? `Room ${reservation.room_number} · ` : ''}${dates}`,
    `Total ₹${amount.toLocaleString('en-IN')} · ${isUnpaid ? 'UNPAID' : paymentStatus.replace(/_/g, ' ').toUpperCase()}`
  ];
  if (reservation.guest_name) lines.push(`Guest: ${reservation.guest_name}`);
  if (isWebsite && websiteReference) lines.push(`Website ref: ${websiteReference} · PMS ref: ${reservation.booking_reference || '—'}`);
  if (!reservation.room_number) lines.push(`Rooms: ${Number(reservation.room_count) || 1} unassigned — open Room Allocation`);
  return create(propertyId, {
    type: isWebsite ? TYPES.BOOKING_WEBSITE : TYPES.BOOKING_NEW,
    title: isWebsite
      ? `Website booking ${reservation.booking_reference || ''}${isUnpaid ? ' (unpaid)' : ''}`.trim()
      : `New booking ${reservation.booking_reference || ''}`.trim(),
    message: lines.join('\n'),
    severity: isWebsite ? (isUnpaid ? 'warning' : 'success') : (isUnpaid ? 'info' : 'success'),
    entityType: 'reservation',
    entityId: reservation.id,
    link: reservation.id ? `/api/v1/reservations/${reservation.id}` : null,
    metadata: {
      source,
      booking_reference: reservation.booking_reference || null,
      website_booking_id: reservation.website_booking_id || null,
      website_reference: websiteReference,
      payment_status: paymentStatus,
      status: reservation.status || null,
      check_in: reservation.check_in_date || null,
      check_out: reservation.check_out_date || null,
      total_amount: amount,
      guest_name: reservation.guest_name || null
    }
  });
}

module.exports = {
  TYPES,
  create,
  list,
  unreadCount,
  markRead,
  markAllRead,
  bookingCreated
};
