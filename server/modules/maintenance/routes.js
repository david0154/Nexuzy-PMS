const express = require('express');
const router = express.Router();
const { v4: uuidv4 } = require('uuid');
const db = require('../../config/database');
const { authenticateToken, requireRoles } = require('../../middleware/auth');
const { logAudit } = require('../../middleware/audit');

// Reception, housekeeping and maintenance staff raise faults; managers and
// maintenance staff resolve them. Kitchen, waiter and store roles do not own
// this screen.
const VIEW_ROLES = ['admin', 'general_manager', 'front_desk', 'cashier', 'housekeeping', 'maintenance', 'reception'];
const RAISE_ROLES = ['admin', 'general_manager', 'front_desk', 'cashier', 'housekeeping', 'maintenance', 'reception'];
const RESOLVE_ROLES = ['admin', 'general_manager', 'front_desk', 'maintenance'];
const STATUSES = ['open', 'in_progress', 'waiting_parts', 'completed'];
const PRIORITIES = ['low', 'medium', 'high', 'urgent'];
const CATEGORIES = ['electrical', 'plumbing', 'hvac', 'furniture', 'appliance', 'general'];

// GET /api/v1/maintenance/tickets
router.get('/tickets', authenticateToken, requireRoles(...VIEW_ROLES), async (req, res) => {
  try {
    // Completed work is not active work. The queue shows open, in-progress and
    // waiting-parts tickets only. A report can ask for history explicitly.
    const includeCompleted = req.query.include_completed === '1';
    const tickets = await db.all(
      `SELECT mt.*, r.room_number, r.floor, r.building,
              u.full_name as assigned_to_name
       FROM maintenance_tickets mt
       LEFT JOIN rooms r ON mt.room_id = r.id
       LEFT JOIN users u ON mt.assigned_to = u.id
       WHERE mt.property_id = ?
         AND (? = 1 OR mt.status != 'completed')
       ORDER BY CASE mt.priority WHEN 'urgent' THEN 1 WHEN 'high' THEN 2 WHEN 'medium' THEN 3 ELSE 4 END, mt.created_at DESC`,
      [req.user.property_id, includeCompleted ? 1 : 0]
    );
    res.json({ success: true, tickets });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// POST /api/v1/maintenance/tickets
router.post('/tickets', authenticateToken, requireRoles(...RAISE_ROLES), async (req, res) => {
  try {
    const { room_id, description, blocks_room = 0, assigned_to } = req.body;
    const title = String(req.body.title || '').trim();
    const category = CATEGORIES.includes(String(req.body.category)) ? String(req.body.category) : 'general';
    const priority = PRIORITIES.includes(String(req.body.priority)) ? String(req.body.priority) : 'medium';
    if (!title) return res.status(400).json({ success: false, error: 'Ticket title is required' });
    if (title.length > 120) return res.status(400).json({ success: false, error: 'Ticket title must be 120 characters or fewer' });

    if (room_id) {
      const room = await db.get('SELECT id FROM rooms WHERE id = ? AND property_id = ?', [room_id, req.user.property_id]);
      if (!room) return res.status(404).json({ success: false, error: 'Room not found for this property' });
    }

    const id = uuidv4();

    await db.transaction(async () => {
      await db.run(
        `INSERT INTO maintenance_tickets (id, property_id, room_id, title, description, category, priority, status, blocks_room, reported_by, assigned_to)
         VALUES (?, ?, ?, ?, ?, ?, ?, 'open', ?, ?, ?)`,
        [id, req.user.property_id, room_id || null, title, description || null, category || 'general', priority, blocks_room ? 1 : 0, req.user.id, assigned_to || null]
      );

      // If blocks_room is set, mark room out_of_order
      if (room_id && blocks_room) {
        await db.run("UPDATE rooms SET operational_status = 'out_of_order', maintenance_status = 'under_repair' WHERE id = ? AND property_id = ?", [room_id, req.user.property_id]);
      }
    });

    await logAudit({
      propertyId: req.user.property_id,
      userId: req.user.id,
      action: 'CREATE_MAINTENANCE_TICKET',
      entityType: 'maintenance_ticket',
      entityId: id,
      details: { title, room_id, blocks_room },
      req
    });

    try { require('../../services/website-sync').notifyRoomInventory(req.user.property_id); } catch (syncErr) { /* website sync is optional */ }
    res.json({ success: true, message: 'Maintenance ticket created', id });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// PATCH /api/v1/maintenance/tickets/:id
router.patch('/tickets/:id', authenticateToken, requireRoles(...RESOLVE_ROLES), async (req, res) => {
  try {
    const { id } = req.params;
    const { status, resolution_notes } = req.body;
    if (!STATUSES.includes(String(status))) {
      return res.status(400).json({ success: false, error: 'Invalid maintenance status' });
    }

    const ticket = await db.get(
      'SELECT * FROM maintenance_tickets WHERE id = ? AND property_id = ?',
      [id, req.user.property_id]
    );
    if (!ticket) return res.status(404).json({ success: false, error: 'Ticket not found' });

    await db.transaction(async () => {
      await db.run(
        `UPDATE maintenance_tickets 
         SET status = ?,
             description = COALESCE(description, description),
             resolved_at = CASE WHEN ? = 'completed' THEN CURRENT_TIMESTAMP ELSE resolved_at END
         WHERE id = ? AND property_id = ?`,
        [status, status, id, req.user.property_id]
      );
      if (resolution_notes) {
        await db.run(
          "UPDATE maintenance_tickets SET description = COALESCE(description, '') || CASE WHEN COALESCE(description, '') = '' THEN '' ELSE char(10) END || ? WHERE id = ?",
          [`Resolution: ${resolution_notes}`, id]
        );
      }

      // A completed blocking ticket returns the room to sale. Housekeeping
      // still has to clean it, so the commercial status becomes available.
      if (ticket.room_id && status === 'completed' && Number(ticket.blocks_room) === 1) {
        await db.run(
          "UPDATE rooms SET operational_status = 'available', maintenance_status = 'ok' WHERE id = ? AND property_id = ?",
          [ticket.room_id, req.user.property_id]
        );
      } else if (status !== 'completed' && ticket.room_id && Number(ticket.blocks_room) === 1) {
        await db.run(
          "UPDATE rooms SET maintenance_status = 'under_repair', operational_status = CASE WHEN operational_status = 'occupied' THEN operational_status ELSE 'out_of_order' END WHERE id = ? AND property_id = ?",
          [ticket.room_id, req.user.property_id]
        );
      }
    });

    await logAudit({
      propertyId: req.user.property_id,
      userId: req.user.id,
      action: 'UPDATE_MAINTENANCE_TICKET',
      entityType: 'maintenance_ticket',
      entityId: id,
      details: { status, resolution_notes },
      req
    });

    try { require('../../services/website-sync').notifyRoomInventory(req.user.property_id); } catch (syncErr) { /* website sync is optional */ }
    res.json({ success: true, message: `Maintenance ticket updated to ${status}` });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

module.exports = router;
