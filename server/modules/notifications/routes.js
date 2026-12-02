/**
 * Staff notification inbox API.
 *
 * Every signed-in staff member may read the property's booking alerts; the
 * inbox is always scoped by the authenticated user's property_id, so one
 * hotel can never read another hotel's notifications.
 */

const express = require('express');
const router = express.Router();
const { authenticateToken } = require('../../middleware/auth');
const notifications = require('../../services/notifications');

function propertyId(req) {
  return req.user && req.user.property_id ? req.user.property_id : null;
}

// GET /api/v1/notifications?limit=20&unread=1
router.get('/', authenticateToken, async (req, res) => {
  try {
    const id = propertyId(req);
    if (!id) return res.status(400).json({ success: false, error: 'No property is linked to this session' });
    const items = await notifications.list(id, {
      limit: req.query.limit,
      unreadOnly: req.query.unread === '1' || req.query.unread === 'true'
    });
    res.json({ success: true, notifications: items, unread: await notifications.unreadCount(id) });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// POST /api/v1/notifications/read-all
router.post('/read-all', authenticateToken, async (req, res) => {
  try {
    const id = propertyId(req);
    if (!id) return res.status(400).json({ success: false, error: 'No property is linked to this session' });
    const unread = await notifications.markAllRead(id);
    res.json({ success: true, unread });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// POST /api/v1/notifications/:id/read
router.post('/:id/read', authenticateToken, async (req, res) => {
  try {
    const id = propertyId(req);
    if (!id) return res.status(400).json({ success: false, error: 'No property is linked to this session' });
    const found = await notifications.markRead(id, req.params.id);
    if (!found) return res.status(404).json({ success: false, error: 'Notification not found' });
    res.json({ success: true, unread: await notifications.unreadCount(id) });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

module.exports = router;
