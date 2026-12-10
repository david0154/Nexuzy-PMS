// Hotel performance analytics: occupancy, ADR and RevPAR by day, with the
// revenue trend and booking sources. All figures are property-scoped and use
// posted folio charges, settled restaurant bills and real stays.

const express = require('express');
const router = express.Router();
const db = require('../../config/database');
const { authenticateToken, requireRoles } = require('../../middleware/auth');

const REPORT_ROLES = ['admin', 'general_manager', 'front_desk', 'cashier', 'accountant'];

function round2(value) {
  return Math.round((Number(value) || 0) * 100) / 100;
}

function validDate(value) {
  return /^\d{4}-\d{2}-\d{2}$/.test(String(value || ''));
}

function eachDate(from, to) {
  const dates = [];
  const cursor = new Date(`${from}T00:00:00Z`);
  const end = new Date(`${to}T00:00:00Z`);
  while (cursor <= end && dates.length < 370) {
    dates.push(cursor.toISOString().slice(0, 10));
    cursor.setUTCDate(cursor.getUTCDate() + 1);
  }
  return dates;
}

// GET /api/v1/reports/analytics?from=&to=
router.get('/analytics', authenticateToken, requireRoles(...REPORT_ROLES), async (req, res) => {
  try {
    const propertyId = req.user.property_id;
    const today = new Date().toISOString().slice(0, 10);
    const from = validDate(req.query.from) ? req.query.from : `${today.slice(0, 7)}-01`;
    const to = validDate(req.query.to) ? req.query.to : today;
    if (from > to) return res.status(400).json({ success: false, error: 'The start date must be before the end date.' });

    const dates = eachDate(from, to);
    const totalRoomsRow = await db.get('SELECT COUNT(*) AS total FROM rooms WHERE property_id = ?', [propertyId]);
    const totalRooms = Number(totalRoomsRow.total) || 0;

    const stays = await db.all(
      `SELECT date(check_in_time) AS check_in, date(expected_check_out) AS check_out
       FROM stays
       WHERE property_id = ? AND status != 'cancelled'
         AND date(check_in_time) <= date(?) AND date(expected_check_out) >= date(?)`,
      [propertyId, to, from]
    );

    const roomRevenue = await db.all(
      `SELECT date(fe.date) AS day, COALESCE(SUM(fe.quantity * fe.unit_price), 0) AS net
       FROM folio_entries fe
       JOIN folios f ON fe.folio_id = f.id
       WHERE fe.is_transferred = 0 AND f.property_id = ? AND fe.department = 'room_rent'
         AND date(fe.date) BETWEEN date(?) AND date(?)
         AND NOT EXISTS (SELECT 1 FROM stays s JOIN reservations r ON r.id = s.reservation_id
                          WHERE s.id = f.stay_id AND r.status = 'cancelled')
       GROUP BY date(fe.date)`,
      [propertyId, from, to]
    );

    const otherRevenue = await db.all(
      `SELECT date(fe.date) AS day, COALESCE(SUM(fe.quantity * fe.unit_price), 0) AS net
       FROM folio_entries fe
       JOIN folios f ON fe.folio_id = f.id
       WHERE fe.is_transferred = 0 AND f.property_id = ? AND fe.department != 'room_rent'
         AND date(fe.date) BETWEEN date(?) AND date(?)
         AND NOT EXISTS (SELECT 1 FROM stays s JOIN reservations r ON r.id = s.reservation_id
                          WHERE s.id = f.stay_id AND r.status = 'cancelled')
       GROUP BY date(fe.date)`,
      [propertyId, from, to]
    );

    const restaurantRevenue = await db.all(
      `SELECT date(COALESCE(settled_at, created_at)) AS day, COALESCE(SUM(subtotal), 0) AS net
       FROM restaurant_orders
       WHERE property_id = ? AND status = 'settled'
         AND date(COALESCE(settled_at, created_at)) BETWEEN date(?) AND date(?)
       GROUP BY date(COALESCE(settled_at, created_at))`,
      [propertyId, from, to]
    );

    const sources = await db.all(
      `SELECT COALESCE(NULLIF(booking_source, ''), 'direct') AS source,
              COUNT(*) AS bookings,
              COALESCE(SUM(total_amount), 0) AS value
       FROM reservations
       WHERE property_id = ? AND status != 'cancelled'
         AND date(created_at) BETWEEN date(?) AND date(?)
       GROUP BY source
       ORDER BY bookings DESC`,
      [propertyId, from, to]
    );

    const roomByDay = new Map(roomRevenue.map(row => [String(row.day).slice(0, 10), Number(row.net) || 0]));
    const otherByDay = new Map(otherRevenue.map(row => [String(row.day).slice(0, 10), Number(row.net) || 0]));
    const restaurantByDay = new Map(restaurantRevenue.map(row => [String(row.day).slice(0, 10), Number(row.net) || 0]));

    let soldNights = 0;
    let roomTotal = 0;
    let restaurantTotal = 0;
    let otherTotal = 0;

    const daily = dates.map((day) => {
      const sold = stays.filter(stay => stay.check_in <= day && stay.check_out >= day).length;
      const rooms = round2(roomByDay.get(day) || 0);
      const restaurant = round2(restaurantByDay.get(day) || 0);
      const other = round2(otherByDay.get(day) || 0);
      soldNights += sold;
      roomTotal = round2(roomTotal + rooms);
      restaurantTotal = round2(restaurantTotal + restaurant);
      otherTotal = round2(otherTotal + other);
      return {
        date: day,
        sold_rooms: sold,
        total_rooms: totalRooms,
        occupancy_percentage: totalRooms > 0 ? round2((sold / totalRooms) * 100) : 0,
        adr: sold > 0 ? round2(rooms / sold) : 0,
        revpar: totalRooms > 0 ? round2(rooms / totalRooms) : 0,
        room_revenue: rooms,
        restaurant_revenue: restaurant,
        other_revenue: other,
        total_revenue: round2(rooms + restaurant + other)
      };
    });

    const availableNights = totalRooms * dates.length;
    const occupancy = availableNights > 0 ? soldNights / availableNights : 0;
    const adr = soldNights > 0 ? roomTotal / soldNights : 0;
    const revpar = availableNights > 0 ? roomTotal / availableNights : 0;
    const netTotal = round2(roomTotal + restaurantTotal + otherTotal);

    res.json({
      success: true,
      from,
      to,
      days: dates.length,
      summary: {
        total_rooms: totalRooms,
        available_room_nights: availableNights,
        sold_room_nights: soldNights,
        occupancy_percentage: round2(occupancy * 100),
        adr: round2(adr),
        revpar: round2(revpar),
        room_revenue: roomTotal,
        restaurant_revenue: restaurantTotal,
        other_revenue: otherTotal,
        total_revenue: netTotal
      },
      revenue_mix: [
        { key: 'room', label: 'Rooms', amount: roomTotal },
        { key: 'restaurant', label: 'Restaurant', amount: restaurantTotal },
        { key: 'other', label: 'Other', amount: otherTotal }
      ].map(row => ({
        ...row,
        share_percentage: netTotal > 0 ? round2((row.amount / netTotal) * 100) : 0
      })),
      booking_sources: sources.map(row => ({
        source: row.source,
        bookings: Number(row.bookings) || 0,
        value: round2(row.value)
      })),
      daily
    });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

module.exports = router;
