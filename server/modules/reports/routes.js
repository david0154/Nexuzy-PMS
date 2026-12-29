const express = require('express');
const router = express.Router();
const db = require('../../config/database');
const { authenticateToken, requireRoles } = require('../../middleware/auth');
const loyalty = require('../../services/loyalty');

// Financial reporting is a management/cashier responsibility. Operational
// screens stay open so a kitchen or housekeeping login cannot read revenue.
const REPORT_ROLES = ['admin', 'general_manager', 'front_desk', 'cashier'];

function round2(value) {
  return Math.round((Number(value) || 0) * 100) / 100;
}

// A folio with the Without GST settlement row has no GST taxable supply.
// Reports keep its room and service revenue, but they never count its
// original tax rows as collected GST.
const WITHOUT_GST_FOLIO_SQL = `EXISTS (SELECT 1 FROM folio_entries adj
  WHERE adj.folio_id = fe.folio_id AND adj.is_transferred = 0
    AND (adj.department = 'gst_adjustment' OR adj.reference_type = 'without_gst'))`;

// GET /api/v1/reports/dashboard
// Management figures are not available to kitchen, waiter, housekeeping,
// maintenance or store logins.
router.get('/dashboard', authenticateToken, requireRoles(...REPORT_ROLES), async (req, res) => {
  try {
    const prop = await db.get('SELECT * FROM properties WHERE id = ?', [req.user.property_id]);
    const bizDate = prop ? prop.business_date : new Date().toISOString().slice(0, 10);

    // Room totals and operational counts in one pass.
    const roomStats = await db.get(
      `SELECT COUNT(*) AS total,
              SUM(CASE WHEN operational_status = 'occupied' THEN 1 ELSE 0 END) AS occupied,
              SUM(CASE WHEN housekeeping_status = 'dirty' THEN 1 ELSE 0 END) AS dirty,
              SUM(CASE WHEN housekeeping_status IN ('clean','inspected') THEN 1 ELSE 0 END) AS clean,
              SUM(CASE WHEN operational_status = 'out_of_order' THEN 1 ELSE 0 END) AS out_of_order
       FROM rooms WHERE property_id = ?`,
      [req.user.property_id]
    );
    const totalRooms = Number(roomStats.total) || 0;
    const occupiedRooms = Number(roomStats.occupied) || 0;
    const dirtyRooms = Number(roomStats.dirty) || 0;
    const cleanRooms = Number(roomStats.clean) || 0;
    const oooRooms = Number(roomStats.out_of_order) || 0;
    const availableRooms = totalRooms - occupiedRooms - oooRooms;
    const occupancyRate = totalRooms > 0 ? Math.round((occupiedRooms / totalRooms) * 100) : 0;

    // Every remaining dashboard figure in one scalar query instead of a dozen
    // sequential round trips to SQLite.
    const counters = await db.get(
      `SELECT
         (SELECT COUNT(*) FROM stays WHERE status = 'occupied' AND property_id = ?) AS in_house,
         (SELECT COUNT(*) FROM reservations WHERE check_in_date = ? AND status = 'confirmed' AND property_id = ?) AS arrivals,
         (SELECT COUNT(*) FROM stays WHERE expected_check_out = ? AND status = 'occupied' AND property_id = ?) AS departures,
         (SELECT COUNT(*) FROM restaurant_tables WHERE status = 'occupied' AND property_id = ?) AS active_tables,
         (SELECT COUNT(*) FROM kitchen_tickets kt JOIN restaurant_orders o ON kt.order_id = o.id
          WHERE kt.status IN ('new','preparing') AND o.property_id = ?) AS open_kots,
         (SELECT COALESCE(SUM(f.balance), 0) FROM folios f
           WHERE f.balance > 0 AND f.property_id = ?
             AND NOT EXISTS (SELECT 1 FROM stays s JOIN reservations r ON r.id = s.reservation_id
                              WHERE s.id = f.stay_id AND r.status = 'cancelled')) AS unpaid_folios,
         (SELECT COALESCE(SUM(p.amount), 0) FROM payments p
           WHERE date(p.created_at) = date('now') AND p.property_id = ?
             AND NOT EXISTS (SELECT 1 FROM reservations r
                              WHERE r.id = p.reservation_id AND r.status = 'cancelled')) AS collections_today,
         (SELECT COUNT(*) FROM reservations WHERE status = 'cancelled'
            AND date(cancelled_at) = date('now') AND property_id = ?) AS cancelled_today,
         (SELECT COALESCE(SUM(amount), 0) FROM hotel_expenses WHERE status = 'posted' AND date(expense_date) = date('now') AND property_id = ?) AS expenses_today,
         (SELECT COUNT(*) FROM group_reservations WHERE status IN ('confirmed','partially_checked_in','fully_checked_in','partially_checked_out') AND property_id = ?) AS active_groups,
         (SELECT COUNT(*) FROM guest_requests WHERE status IN ('pending','accepted','in_progress') AND property_id = ?) AS open_guest_requests,
         (SELECT COUNT(*) FROM room_qr_codes WHERE property_id = ? AND is_active = 1) AS active_room_qr`,
      [
        req.user.property_id, bizDate, req.user.property_id, bizDate, req.user.property_id,
        req.user.property_id, req.user.property_id, req.user.property_id, req.user.property_id,
        req.user.property_id, req.user.property_id, req.user.property_id, req.user.property_id,
        req.user.property_id
      ]
    );
    const inHouseCount = Number(counters.in_house) || 0;
    const arrivalsCount = Number(counters.arrivals) || 0;
    const departuresCount = Number(counters.departures) || 0;
    const activeTables = Number(counters.active_tables) || 0;
    const openKots = Number(counters.open_kots) || 0;
    const activeGroups = Number(counters.active_groups) || 0;
    const openGuestRequests = Number(counters.open_guest_requests) || 0;
    const activeRoomQr = Number(counters.active_room_qr) || 0;
    const unpaidTotal = round2(counters.unpaid_folios);
    const collectionsToday = round2(counters.collections_today);
    const expensesToday = round2(counters.expenses_today);
    const cancelledToday = Number(counters.cancelled_today) || 0;

    res.json({
      success: true,
      business_date: bizDate,
      hotel_metrics: {
        total_rooms: totalRooms,
        occupied_rooms: occupiedRooms,
        available_rooms: availableRooms,
        dirty_rooms: dirtyRooms,
        clean_rooms: cleanRooms,
        out_of_order_rooms: oooRooms,
        occupancy_percentage: occupancyRate,
        in_house_guests: inHouseCount,
        today_arrivals: arrivalsCount,
        today_departures: departuresCount,
        active_groups: activeGroups,
        open_guest_requests: openGuestRequests,
        active_room_qr: activeRoomQr
      },
      restaurant_metrics: {
        occupied_tables: activeTables,
        open_kots: openKots
      },
      financial_metrics: {
        total_collections_today: collectionsToday,
        expenses_today: expensesToday,
        net_today: round2(collectionsToday - expensesToday),
        outstanding_folios_total: unpaidTotal,
        // Cancelled bookings are kept in history and reports, but they never
        // count as today's revenue or collection.
        cancelled_bookings_today: cancelledToday
      }
    });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// GET /api/v1/reports/revenue (Department Breakdown)
router.get('/revenue', authenticateToken, requireRoles(...REPORT_ROLES), async (req, res) => {
  try {
    const revByDept = await db.all(
      `SELECT fe.department, 
              COUNT(*) as transaction_count,
              SUM(fe.quantity * fe.unit_price) as net_amount,
              SUM(CASE WHEN ${WITHOUT_GST_FOLIO_SQL} THEN 0 ELSE fe.tax_amount END) as tax_amount,
              SUM(CASE WHEN ${WITHOUT_GST_FOLIO_SQL} THEN fe.quantity * fe.unit_price ELSE fe.total_amount END) as gross_amount
       FROM folio_entries fe
       JOIN folios f ON fe.folio_id = f.id
       WHERE fe.is_transferred = 0 AND fe.department != 'gst_adjustment' AND f.property_id = ?
         AND NOT EXISTS (SELECT 1 FROM stays s JOIN reservations r ON r.id = s.reservation_id
                          WHERE s.id = f.stay_id AND r.status = 'cancelled')
       GROUP BY fe.department
       ORDER BY gross_amount DESC`,
      [req.user.property_id]
    );

    const directRestaurantSales = await db.get(
      `SELECT COUNT(*) as count, SUM(subtotal) as net, SUM(tax_amount) as tax, SUM(total_amount) as gross
       FROM restaurant_orders
       WHERE status = 'settled' AND property_id = ?`,
      [req.user.property_id]
    );

    res.json({
      success: true,
      department_revenue: revByDept,
      direct_restaurant_sales: directRestaurantSales
    });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// GET /api/v1/reports/room-mix
// Separate AC and Non-AC revenue and occupancy. Room rent is attributed to the
// physical room the guest stayed in, so a mixed category is split correctly.
router.get('/room-mix', authenticateToken, requireRoles(...REPORT_ROLES), async (req, res) => {
  try {
    const from = req.query.from ? String(req.query.from).slice(0, 10) : null;
    const to = req.query.to ? String(req.query.to).slice(0, 10) : null;
    const params = [req.user.property_id];
    let dateFilter = '';
    if (from) { dateFilter += ' AND fe.date >= ?'; params.push(from); }
    if (to) { dateFilter += ' AND fe.date <= ?'; params.push(to); }

    const revenue = await db.all(
      `SELECT CASE WHEN lower(COALESCE(r.ac_type, 'ac')) = 'non_ac' THEN 'non_ac' ELSE 'ac' END AS ac_type,
              COUNT(DISTINCT s.id) AS stays,
              COALESCE(SUM(fe.quantity * fe.unit_price), 0) AS net_amount,
              COALESCE(SUM(CASE WHEN ${WITHOUT_GST_FOLIO_SQL} THEN 0 ELSE fe.tax_amount END), 0) AS tax_amount,
              COALESCE(SUM(CASE WHEN ${WITHOUT_GST_FOLIO_SQL} THEN fe.quantity * fe.unit_price ELSE fe.total_amount END), 0) AS gross_amount
       FROM folio_entries fe
       JOIN folios f ON fe.folio_id = f.id
       JOIN stays s ON f.stay_id = s.id
       JOIN rooms r ON s.room_id = r.id
       WHERE f.property_id = ? AND fe.department = 'room_rent' AND fe.is_transferred = 0
         AND NOT EXISTS (SELECT 1 FROM reservations res
                          WHERE res.id = s.reservation_id AND res.status = 'cancelled')${dateFilter}
       GROUP BY ac_type`,
      params
    );

    // Inventory follows the physical room capability, so a Both room is
    // reported once in its own column, never as two rooms.
    const rooms = await db.all(
      `SELECT CASE WHEN lower(COALESCE(NULLIF(trim(cooling_capability), ''), ac_type, 'ac')) = 'both' THEN 'both'
                   WHEN lower(COALESCE(NULLIF(trim(cooling_capability), ''), ac_type, 'ac')) = 'non_ac' THEN 'non_ac'
                   ELSE 'ac' END AS ac_type,
              COUNT(*) AS total,
              SUM(CASE WHEN operational_status = 'occupied' THEN 1 ELSE 0 END) AS occupied
       FROM rooms WHERE property_id = ? GROUP BY ac_type`,
      [req.user.property_id]
    );

    const bookings = await db.all(
      `SELECT CASE WHEN lower(COALESCE(ac_preference, 'ac')) = 'non_ac' THEN 'non_ac' ELSE 'ac' END AS ac_type,
              COUNT(*) AS bookings,
              COALESCE(SUM(room_count), 0) AS rooms
       FROM reservations WHERE property_id = ?
         AND status NOT IN ('cancelled', 'no_show')
       GROUP BY ac_type`,
      [req.user.property_id]
    );

    const shape = (rows, key) => {
      const out = { ac: 0, non_ac: 0, both: 0 };
      for (const row of rows) {
        const bucket = row.ac_type === 'both' ? 'both' : (row.ac_type === 'non_ac' ? 'non_ac' : 'ac');
        out[bucket] = Number(row[key]) || 0;
      }
      return out;
    };
    const revenueMap = new Map(revenue.map(row => [row.ac_type, row]));
    const occupancyMap = new Map(rooms.map(row => [row.ac_type, row]));
    const bookingMap = new Map(bookings.map(row => [row.ac_type, row]));
    const side = (key) => {
      const rev = revenueMap.get(key) || {};
      const room = occupancyMap.get(key) || {};
      const book = bookingMap.get(key) || {};
      const total = Number(room.total) || 0;
      const occupied = Number(room.occupied) || 0;
      return {
        ac_type: key,
        ac_label: key === 'both' ? 'AC / Non-AC' : (key === 'non_ac' ? 'Non-AC' : 'AC'),
        total_rooms: total,
        occupied_rooms: occupied,
        occupancy_percentage: total > 0 ? Math.round((occupied / total) * 100) : 0,
        stays: Number(rev.stays) || 0,
        revenue_net: round2(rev.net_amount),
        revenue_tax: round2(rev.tax_amount),
        revenue_gross: round2(rev.gross_amount),
        bookings: Number(book.bookings) || 0,
        booked_rooms: Number(book.rooms) || 0
      };
    };

    res.json({
      success: true,
      from,
      to,
      ac: side('ac'),
      non_ac: side('non_ac'),
      both: side('both'),
      totals: {
        revenue: round2(revenue.reduce((sum, row) => sum + Number(row.net_amount || 0), 0)),
        rooms: shape(rooms, 'total'),
        occupied: shape(rooms, 'occupied'),
        bookings: shape(bookings, 'bookings')
      }
    });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// GET /api/v1/reports/tax-ledger?from=&to=&invoice_number=
// GST output account built from issued tax invoices. Each invoice carries its
// own CGST/SGST/IGST so the ledger and the invoice can be reconciled. Tax is
// never hotel revenue: only the taxable value counts as sales.
router.get('/tax-ledger', authenticateToken, requireRoles(...REPORT_ROLES), async (req, res) => {
  try {
    const validDate = (value) => /^\d{4}-\d{2}-\d{2}$/.test(String(value || ''));
    const today = new Date().toISOString().slice(0, 10);
    const from = validDate(req.query.from) ? req.query.from : `${today.slice(0, 7)}-01`;
    const to = validDate(req.query.to) ? req.query.to : today;
    const invoiceNumber = String(req.query.invoice_number || '').trim();

    const params = [req.user.property_id, from, to];
    let sql = `SELECT id, invoice_number, invoice_date, subtotal,
                      cgst_amount, sgst_amount, igst_amount, total_tax, grand_total
               FROM invoices
               WHERE property_id = ? AND invoice_type = 'tax_invoice' AND status != 'cancelled'
                 AND COALESCE(billing_mode, 'with_gst') != 'without_gst'
                 AND date(invoice_date) BETWEEN date(?) AND date(?)`;
    if (invoiceNumber) {
      sql += ' AND invoice_number LIKE ?';
      params.push(`%${invoiceNumber}%`);
    }
    sql += ' ORDER BY invoice_date DESC, invoice_number DESC';
    const invoices = await db.all(sql, params);

    const totals = invoices.reduce((acc, row) => {
      acc.taxable_value = round2(acc.taxable_value + Number(row.subtotal || 0));
      acc.cgst_output = round2(acc.cgst_output + Number(row.cgst_amount || 0));
      acc.sgst_output = round2(acc.sgst_output + Number(row.sgst_amount || 0));
      acc.igst_output = round2(acc.igst_output + Number(row.igst_amount || 0));
      acc.total_tax = round2(acc.total_tax + Number(row.total_tax || 0));
      acc.grand_total = round2(acc.grand_total + Number(row.grand_total || 0));
      return acc;
    }, { taxable_value: 0, cgst_output: 0, sgst_output: 0, igst_output: 0, total_tax: 0, grand_total: 0 });

    const monthlyMap = new Map();
    for (const row of invoices) {
      const month = String(row.invoice_date || '').slice(0, 7);
      if (!monthlyMap.has(month)) {
        monthlyMap.set(month, { month, taxable_value: 0, cgst_output: 0, sgst_output: 0, igst_output: 0, total_tax: 0, invoice_count: 0 });
      }
      const entry = monthlyMap.get(month);
      entry.taxable_value = round2(entry.taxable_value + Number(row.subtotal || 0));
      entry.cgst_output = round2(entry.cgst_output + Number(row.cgst_amount || 0));
      entry.sgst_output = round2(entry.sgst_output + Number(row.sgst_amount || 0));
      entry.igst_output = round2(entry.igst_output + Number(row.igst_amount || 0));
      entry.total_tax = round2(entry.total_tax + Number(row.total_tax || 0));
      entry.invoice_count += 1;
    }

    res.json({
      success: true,
      from,
      to,
      opening_balance: 0,
      accounts: totals,
      monthly: [...monthlyMap.values()].sort((a, b) => b.month.localeCompare(a.month)),
      invoices
    });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// GET /api/v1/reports/profit-loss?from=&to=
// Revenue comes from posted folio charges plus restaurant bills settled directly
// in the outlet. Orders posted to a room are already in folio_entries, so they
// are excluded here to avoid double counting. Expenses come from the hotel
// expense ledger. Profit is revenue excluding GST minus operating expenses.
router.get('/profit-loss', authenticateToken, requireRoles(...REPORT_ROLES), async (req, res) => {
  try {
    const today = new Date().toISOString().slice(0, 10);
    const validDate = (value) => /^\d{4}-\d{2}-\d{2}$/.test(String(value || ''));
    const from = validDate(req.query.from) ? req.query.from : `${today.slice(0, 7)}-01`;
    const to = validDate(req.query.to) ? req.query.to : today;

    const folioByDepartment = await db.all(
      `SELECT fe.department, COUNT(*) AS transaction_count,
              COALESCE(SUM(fe.quantity * fe.unit_price), 0) AS net_amount,
              COALESCE(SUM(CASE WHEN ${WITHOUT_GST_FOLIO_SQL} THEN 0 ELSE fe.tax_amount END), 0) AS tax_amount,
              COALESCE(SUM(CASE WHEN ${WITHOUT_GST_FOLIO_SQL} THEN fe.quantity * fe.unit_price ELSE fe.total_amount END), 0) AS gross_amount
       FROM folio_entries fe
       JOIN folios f ON fe.folio_id = f.id
       WHERE fe.is_transferred = 0 AND fe.department != 'gst_adjustment' AND f.property_id = ? AND date(fe.date) BETWEEN date(?) AND date(?)
         AND NOT EXISTS (SELECT 1 FROM stays s JOIN reservations r ON r.id = s.reservation_id
                          WHERE s.id = f.stay_id AND r.status = 'cancelled')
       GROUP BY fe.department
       ORDER BY gross_amount DESC`,
      [req.user.property_id, from, to]
    );

    const directRestaurant = await db.get(
      `SELECT COUNT(*) AS count,
              COALESCE(SUM(subtotal), 0) AS net,
              COALESCE(SUM(tax_amount), 0) AS tax,
              COALESCE(SUM(total_amount), 0) AS gross
       FROM restaurant_orders
       WHERE status = 'settled' AND property_id = ?
         AND date(COALESCE(settled_at, created_at)) BETWEEN date(?) AND date(?)`,
      [req.user.property_id, from, to]
    );

    const expensesByCategory = await db.all(
      `SELECT category, COUNT(*) AS entries,
              COALESCE(SUM(amount), 0) AS total,
              COALESCE(SUM(tax_amount), 0) AS tax
       FROM hotel_expenses
       WHERE status = 'posted' AND property_id = ? AND date(expense_date) BETWEEN date(?) AND date(?)
       GROUP BY category
       ORDER BY total DESC`,
      [req.user.property_id, from, to]
    );

    // Revenue and expenses by month in one grouped pass.
    const monthlyRows = await db.all(
      `SELECT month, COALESCE(SUM(revenue), 0) AS revenue, COALESCE(SUM(expense), 0) AS expenses
       FROM (
         SELECT substr(fe.date, 1, 7) AS month, fe.quantity * fe.unit_price AS revenue, 0 AS expense
         FROM folio_entries fe
         JOIN folios f ON fe.folio_id = f.id
         WHERE fe.is_transferred = 0 AND fe.department != 'gst_adjustment' AND f.property_id = ? AND date(fe.date) BETWEEN date(?) AND date(?)
         UNION ALL
         SELECT substr(COALESCE(settled_at, created_at), 1, 7), subtotal, 0
         FROM restaurant_orders
         WHERE status = 'settled' AND property_id = ?
           AND date(COALESCE(settled_at, created_at)) BETWEEN date(?) AND date(?)
         UNION ALL
         SELECT substr(expense_date, 1, 7), 0, amount
         FROM hotel_expenses
         WHERE status = 'posted' AND property_id = ? AND date(expense_date) BETWEEN date(?) AND date(?)
       )
       GROUP BY month
       ORDER BY month`,
      [req.user.property_id, from, to, req.user.property_id, from, to, req.user.property_id, from, to]
    );

    const departmentRows = folioByDepartment.map(row => ({
      department: row.department,
      transaction_count: Number(row.transaction_count),
      net_amount: round2(row.net_amount),
      tax_amount: round2(row.tax_amount),
      gross_amount: round2(row.gross_amount)
    }));
    if (Number(directRestaurant.count) > 0) {
      departmentRows.push({
        department: 'restaurant_direct',
        transaction_count: Number(directRestaurant.count),
        net_amount: round2(directRestaurant.net),
        tax_amount: round2(directRestaurant.tax),
        gross_amount: round2(directRestaurant.gross)
      });
    }

    const grossRevenue = round2(
      departmentRows.reduce((sum, row) => sum + row.gross_amount, 0)
    );
    const taxCollected = round2(
      departmentRows.reduce((sum, row) => sum + row.tax_amount, 0)
    );
    const netRevenue = round2(grossRevenue - taxCollected);
    const totalExpenses = round2(
      expensesByCategory.reduce((sum, row) => sum + Number(row.total || 0), 0)
    );
    const netProfit = round2(netRevenue - totalExpenses);

    const monthly = monthlyRows
      .filter(row => row.month)
      .map(row => {
        const revenue = round2(row.revenue);
        const expenses = round2(row.expenses);
        return { month: row.month, revenue, expenses, profit: round2(revenue - expenses) };
      });

    res.json({
      success: true,
      from,
      to,
      summary: {
        gross_revenue: grossRevenue,
        tax_collected: taxCollected,
        net_revenue: netRevenue,
        total_expenses: totalExpenses,
        net_profit: netProfit,
        margin_percent: netRevenue > 0 ? Math.round((netProfit / netRevenue) * 1000) / 10 : 0
      },
      revenue_by_department: departmentRows,
      expenses_by_category: expensesByCategory.map(row => ({
        category: row.category,
        entries: Number(row.entries),
        total: round2(row.total),
        tax: round2(row.tax)
      })),
      monthly
    });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// GET /api/v1/reports/tax?from=&to=&format=csv (GST India summary)
// The CSV is the working paper a hotel hands to its accountant for GSTR-1/3B:
// taxable value and CGST/SGST split per tax rate, with the period in the file.
router.get('/tax', authenticateToken, requireRoles(...REPORT_ROLES), async (req, res) => {
  try {
    const from = String(req.query.from || '').slice(0, 10) || '1970-01-01';
    const to = String(req.query.to || '').slice(0, 10) || new Date().toISOString().slice(0, 10);
    const gstData = await db.all(
      `SELECT fe.tax_rate,
              SUM(fe.quantity * fe.unit_price) as taxable_value,
              SUM(fe.tax_amount) as total_gst,
              SUM(fe.tax_amount / 2) as cgst,
              SUM(fe.tax_amount / 2) as sgst
       FROM folio_entries fe
       JOIN folios f ON fe.folio_id = f.id
       WHERE fe.tax_rate > 0 AND fe.is_transferred = 0 AND f.property_id = ?
         AND NOT (${WITHOUT_GST_FOLIO_SQL})
         AND date(fe.date) >= date(?) AND date(fe.date) <= date(?)
       GROUP BY fe.tax_rate
       ORDER BY fe.tax_rate`,
      [req.user.property_id, from, to]
    );

    if (String(req.query.format || '').toLowerCase() === 'csv') {
      const csvCell = (value) => {
        const text = value === null || value === undefined ? '' : String(value);
        return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
      };
      const lines = [
        'gst_rate_percent,taxable_value,cgst,sgst,total_gst',
        ...gstData.map(row => [
          Number(row.tax_rate),
          round2(Number(row.taxable_value) || 0),
          round2(Number(row.cgst) || 0),
          round2(Number(row.sgst) || 0),
          round2(Number(row.total_gst) || 0)
        ].map(csvCell).join(','))
      ];
      const totals = gstData.reduce((sum, row) => ({
        taxable: sum.taxable + (Number(row.taxable_value) || 0),
        cgst: sum.cgst + (Number(row.cgst) || 0),
        sgst: sum.sgst + (Number(row.sgst) || 0),
        gst: sum.gst + (Number(row.total_gst) || 0)
      }), { taxable: 0, cgst: 0, sgst: 0, gst: 0 });
      lines.push(['TOTAL', round2(totals.taxable), round2(totals.cgst), round2(totals.sgst), round2(totals.gst)].map(csvCell).join(','));
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="gst-summary-${from}-to-${to}.csv"`);
      return res.send('\uFEFF' + lines.join('\r\n'));
    }

    res.json({
      success: true,
      from,
      to,
      gst_breakdown: gstData
    });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// GET /api/v1/reports/audit (Audit trail logs)
router.get('/audit', authenticateToken, requireRoles(...REPORT_ROLES), async (req, res) => {
  try {
    const logs = await db.all(
      `SELECT a.*, u.full_name as user_full_name, u.role as user_role
       FROM audit_logs a
       LEFT JOIN users u ON a.user_id = u.id
       WHERE a.property_id = ?
       ORDER BY a.created_at DESC LIMIT 100`,
      [req.user.property_id]
    );
    res.json({ success: true, logs });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// GET /api/v1/reports/performance?from=&to=&format=csv
// Occupancy, ADR, RevPAR, room-type performance, reservation conversion and
// housekeeping/restaurant throughput, all scoped to the authenticated property.
router.get('/performance', authenticateToken, requireRoles(...REPORT_ROLES), async (req, res) => {
  try {
    const today = new Date().toISOString().slice(0, 10);
    const validDate = (value) => /^\d{4}-\d{2}-\d{2}$/.test(String(value || ''));
    const from = validDate(req.query.from) ? req.query.from : `${today.slice(0, 7)}-01`;
    const to = validDate(req.query.to) ? req.query.to : today;
    const propertyId = req.user.property_id;
    const days = Math.max(1, Math.round((new Date(`${to}T00:00:00Z`) - new Date(`${from}T00:00:00Z`)) / 86400000) + 1);

    const rooms = await db.get('SELECT COUNT(*) AS total FROM rooms WHERE property_id = ?', [propertyId]);
    const totalRooms = Number(rooms.total) || 0;

    const roomRevenue = await db.get(
      `SELECT COALESCE(SUM(fe.quantity * fe.unit_price), 0) AS net,
              COALESCE(SUM(CASE WHEN ${WITHOUT_GST_FOLIO_SQL} THEN 0 ELSE fe.tax_amount END), 0) AS tax,
              COALESCE(SUM(CASE WHEN ${WITHOUT_GST_FOLIO_SQL} THEN fe.quantity * fe.unit_price ELSE fe.total_amount END), 0) AS gross
       FROM folio_entries fe
       JOIN folios f ON fe.folio_id = f.id
       WHERE f.property_id = ? AND fe.department = 'room_rent'
         AND date(fe.date) BETWEEN date(?) AND date(?)`,
      [propertyId, from, to]
    );

    const roomNights = await db.get(
      `SELECT COALESCE(SUM(
          MAX(0, MIN(julianday(date(s.expected_check_out)), julianday(date(?)) + 1)
                 - MAX(julianday(date(s.check_in_time)), julianday(date(?))))), 0) AS nights
       FROM stays s
       WHERE s.property_id = ?
         AND date(s.check_in_time) <= date(?)
         AND date(s.expected_check_out) >= date(?)`,
      [to, from, propertyId, to, from]
    );

    const restaurant = await db.get(
      `SELECT COUNT(*) AS orders, COALESCE(SUM(total_amount), 0) AS gross,
              COALESCE(SUM(subtotal), 0) AS net, COALESCE(SUM(tax_amount), 0) AS tax
       FROM restaurant_orders
       WHERE property_id = ? AND status IN ('settled','posted_to_room')
         AND date(COALESCE(settled_at, created_at)) BETWEEN date(?) AND date(?)`,
      [propertyId, from, to]
    );

    const reservations = await db.all(
      `SELECT status, COUNT(*) AS count FROM reservations
       WHERE property_id = ? AND date(created_at) BETWEEN date(?) AND date(?)
       GROUP BY status`,
      [propertyId, from, to]
    );
    const reservationTotal = reservations.reduce((sum, row) => sum + Number(row.count), 0) || 0;
    const reservationCount = (statuses) => reservations
      .filter(row => statuses.includes(row.status))
      .reduce((sum, row) => sum + Number(row.count), 0);

    const roomTypePerformance = await db.all(
      `SELECT rt.name AS room_type, COUNT(DISTINCT s.id) AS stays,
              COALESCE(SUM(fe.quantity * fe.unit_price), 0) AS net_revenue
       FROM stays s
       JOIN rooms r ON s.room_id = r.id
       JOIN room_types rt ON r.room_type_id = rt.id
       LEFT JOIN folios f ON f.stay_id = s.id
       LEFT JOIN folio_entries fe ON fe.folio_id = f.id AND fe.department = 'room_rent'
         AND date(fe.date) BETWEEN date(?) AND date(?)
       WHERE s.property_id = ?
         AND date(s.check_in_time) <= date(?) AND date(s.expected_check_out) >= date(?)
       GROUP BY rt.id, rt.name
       ORDER BY net_revenue DESC`,
      [from, to, propertyId, to, from]
    );

    const housekeeping = await db.get(
      `SELECT COUNT(*) AS tasks,
              SUM(CASE WHEN status IN ('cleaned','inspected','ready') THEN 1 ELSE 0 END) AS completed,
              AVG(CASE WHEN completed_at IS NOT NULL
                       THEN (julianday(completed_at) - julianday(created_at)) * 24 * 60 END) AS avg_minutes
       FROM housekeeping_tasks
       WHERE property_id = ? AND date(created_at) BETWEEN date(?) AND date(?)`,
      [propertyId, from, to]
    );

    const guestRequests = await db.get(
      `SELECT COUNT(*) AS total,
              SUM(CASE WHEN status = 'completed' THEN 1 ELSE 0 END) AS completed
       FROM guest_requests
       WHERE property_id = ? AND date(created_at) BETWEEN date(?) AND date(?)`,
      [propertyId, from, to]
    );

    const availableRoomNights = totalRooms * days;
    const soldRoomNights = Math.max(0, Number(roomNights.nights) || 0);
    const netRoomRevenue = round2(roomRevenue.net);
    const occupancy = availableRoomNights > 0 ? soldRoomNights / availableRoomNights : 0;
    const adr = soldRoomNights > 0 ? netRoomRevenue / soldRoomNights : 0;
    const revpar = availableRoomNights > 0 ? netRoomRevenue / availableRoomNights : 0;
    const restaurantOrders = Number(restaurant.orders) || 0;

    const payload = {
      success: true,
      from,
      to,
      days,
      occupancy: {
        total_rooms: totalRooms,
        available_room_nights: availableRoomNights,
        occupied_room_nights: soldRoomNights,
        occupancy_percentage: round2(occupancy * 100)
      },
      rates: {
        adr: round2(adr),
        revpar: round2(revpar),
        room_revenue_net: netRoomRevenue,
        room_tax: round2(roomRevenue.tax),
        room_revenue_gross: round2(roomRevenue.gross)
      },
      restaurant: {
        orders: restaurantOrders,
        net_sales: round2(restaurant.net),
        tax: round2(restaurant.tax),
        gross_sales: round2(restaurant.gross),
        average_order_value: restaurantOrders ? round2(Number(restaurant.gross) / restaurantOrders) : 0
      },
      reservations: {
        created: reservationTotal,
        confirmed_or_stayed: reservationCount(['confirmed', 'partially_paid', 'fully_prepaid', 'checked_in', 'checked_out']),
        cancelled: reservationCount(['cancelled']),
        no_show: reservationCount(['no_show']),
        conversion_rate: reservationTotal ? round2((reservationCount(['checked_in', 'checked_out']) / reservationTotal) * 100) : 0,
        cancellation_rate: reservationTotal ? round2((reservationCount(['cancelled']) / reservationTotal) * 100) : 0,
        no_show_rate: reservationTotal ? round2((reservationCount(['no_show']) / reservationTotal) * 100) : 0
      },
      room_types: roomTypePerformance.map(row => ({
        room_type: row.room_type,
        stays: Number(row.stays),
        net_revenue: round2(row.net_revenue)
      })),
      housekeeping: {
        tasks: Number(housekeeping.tasks) || 0,
        completed: Number(housekeeping.completed) || 0,
        average_minutes: housekeeping.avg_minutes ? round2(housekeeping.avg_minutes) : null
      },
      guest_requests: {
        total: Number(guestRequests.total) || 0,
        completed: Number(guestRequests.completed) || 0
      },
      notes: ['Kitchen preparation time requires per-ticket ready timestamps and is not reported here.']
    };

    if (String(req.query.format || '').toLowerCase() === 'csv') {
      const lines = [
        'metric,value',
        `from,${from}`,
        `to,${to}`,
        `total_rooms,${totalRooms}`,
        `available_room_nights,${availableRoomNights}`,
        `occupied_room_nights,${soldRoomNights}`,
        `occupancy_percentage,${payload.occupancy.occupancy_percentage}`,
        `adr,${payload.rates.adr}`,
        `revpar,${payload.rates.revpar}`,
        `room_revenue_net,${payload.rates.room_revenue_net}`,
        `restaurant_orders,${restaurantOrders}`,
        `restaurant_gross_sales,${payload.restaurant.gross_sales}`,
        `housekeeping_tasks,${payload.housekeeping.tasks}`,
        `guest_requests,${payload.guest_requests.total}`
      ];
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="hotel-performance-${from}-to-${to}.csv"`);
      return res.send(lines.join('\n'));
    }

    res.json(payload);
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// GET /api/v1/reports/ota
// Manual OTA booking reporting. Figures are read from the reservation and the
// separate OTA settlement ledger, never from guest payment rows, so OTA money
// is not double-counted as hotel cash.
router.get('/ota', authenticateToken, requireRoles(...REPORT_ROLES), async (req, res) => {
  try {
    const propertyId = req.user.property_id;
    const today = new Date().toISOString().slice(0, 10);
    const from = String(req.query.from || '').slice(0, 10) || `${today.slice(0, 4)}-01-01`;
    const to = String(req.query.to || '').slice(0, 10) || today;
    const where = [
      'res.property_id = ?',
      "res.booking_source != 'direct'",
      'date(res.check_in_date) >= date(?)',
      'date(res.check_in_date) <= date(?)'
    ];
    const params = [propertyId, from, to];
    if (req.query.booking_source) {
      where.push('res.booking_source = ?');
      params.push(String(req.query.booking_source));
    }

    const rows = await db.all(
      `SELECT res.booking_source,
              COUNT(*) AS bookings,
              SUM(CASE WHEN res.status = 'cancelled' THEN 1 ELSE 0 END) AS cancelled,
              SUM(CASE WHEN res.ota_booking_status = 'modified' OR res.ota_modified_at IS NOT NULL THEN 1 ELSE 0 END) AS modified,
              SUM(CASE WHEN res.ota_payment_status = 'paid_to_ota' THEN 1 ELSE 0 END) AS prepaid_bookings,
              SUM(CASE WHEN res.ota_payment_status = 'pay_at_hotel' THEN 1 ELSE 0 END) AS pay_at_hotel_bookings,
              SUM(CASE WHEN res.ota_payment_status = 'partially_paid' THEN 1 ELSE 0 END) AS partially_paid_bookings,
              SUM(CASE WHEN res.ota_payment_status = 'payment_pending' THEN 1 ELSE 0 END) AS pending_bookings,
              COALESCE(SUM(res.total_amount), 0) AS gross_booking_value,
              COALESCE(SUM(res.ota_paid_amount), 0) AS ota_collected,
              COALESCE(SUM(res.hotel_received_amount), 0) AS hotel_collected,
              COALESCE(SUM(res.ota_commission_amount), 0) AS commission,
              COALESCE(SUM(res.expected_settlement), 0) AS expected_settlement,
              COALESCE(SUM(res.actual_settlement), 0) AS actual_settlement,
              COALESCE(SUM(res.expected_settlement - res.actual_settlement), 0) AS outstanding_settlement
       FROM reservations res
       WHERE ${where.join(' AND ')}
       GROUP BY res.booking_source`,
      params
    );

    const sources = rows.map(row => ({
      ...row,
      gross_booking_value: round2(row.gross_booking_value),
      ota_collected: round2(row.ota_collected),
      hotel_collected: round2(row.hotel_collected),
      commission: round2(row.commission),
      expected_settlement: round2(row.expected_settlement),
      actual_settlement: round2(row.actual_settlement),
      outstanding_settlement: round2(row.outstanding_settlement)
    }));

    const totals = sources.reduce((acc, row) => {
      for (const key of ['bookings', 'cancelled', 'modified', 'prepaid_bookings', 'pay_at_hotel_bookings',
        'partially_paid_bookings', 'pending_bookings']) {
        acc[key] = Number(acc[key]) + Number(row[key] || 0);
      }
      for (const key of ['gross_booking_value', 'ota_collected', 'hotel_collected', 'commission',
        'expected_settlement', 'actual_settlement', 'outstanding_settlement']) {
        acc[key] = round2(Number(acc[key]) + Number(row[key] || 0));
      }
      return acc;
    }, {
      bookings: 0, cancelled: 0, modified: 0, prepaid_bookings: 0, pay_at_hotel_bookings: 0,
      partially_paid_bookings: 0, pending_bookings: 0, gross_booking_value: 0, ota_collected: 0,
      hotel_collected: 0, commission: 0, expected_settlement: 0, actual_settlement: 0,
      outstanding_settlement: 0
    });

    const settlements = await db.all(
      `SELECT s.*, res.booking_reference, res.ota_reference, res.booking_source
       FROM ota_settlements s
       JOIN reservations res ON s.reservation_id = res.id
       WHERE s.property_id = ? AND date(COALESCE(s.settlement_date, s.created_at)) >= date(?)
         AND date(COALESCE(s.settlement_date, s.created_at)) <= date(?)
       ORDER BY date(COALESCE(s.settlement_date, s.created_at)) DESC`,
      [propertyId, from, to]
    );

    const payload = {
      success: true,
      from,
      to,
      sources,
      totals,
      settlements,
      definitions: {
        gross_booking_value: 'Total reservation value as booked through the OTA, including taxes and charges.',
        ota_collected: 'Money the guest paid the OTA. This is not hotel cash.',
        hotel_collected: 'Money the hotel collected directly from the guest.',
        commission: 'OTA commission retained or invoiced by the platform.',
        expected_settlement: 'Booking value less OTA commission.',
        actual_settlement: 'Remittances recorded in the OTA settlement ledger.',
        outstanding_settlement: 'Expected settlement not yet received.'
      }
    };

    if (String(req.query.format || '').toLowerCase() === 'csv') {
      const lines = ['source,bookings,cancelled,modified,gross_booking_value,ota_collected,hotel_collected,commission,expected_settlement,actual_settlement,outstanding_settlement'];
      for (const row of sources) {
        lines.push([row.booking_source, row.bookings, row.cancelled, row.modified,
          row.gross_booking_value, row.ota_collected, row.hotel_collected, row.commission,
          row.expected_settlement, row.actual_settlement, row.outstanding_settlement].join(','));
      }
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="ota-report-${from}-to-${to}.csv"`);
      return res.send(lines.join('\n'));
    }

    res.json(payload);
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// GET /api/v1/reports/loyalty — repeat guest and loyalty usage for the date range.
router.get('/loyalty', authenticateToken, requireRoles(...REPORT_ROLES), async (req, res) => {
  try {
    const from = req.query.from ? String(req.query.from).slice(0, 10) : null;
    const to = req.query.to ? String(req.query.to).slice(0, 10) : null;
    const datePattern = /^\d{4}-\d{2}-\d{2}$/;
    if ((from && !datePattern.test(from)) || (to && !datePattern.test(to))) {
      return res.status(400).json({ success: false, error: 'Dates must use YYYY-MM-DD.' });
    }
    const report = await loyalty.loyaltyReport(req.user.property_id, { from, to });
    res.json({ success: true, ...report });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

module.exports = router;
