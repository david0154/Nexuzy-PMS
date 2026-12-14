// Revenue management: demand-based pricing settings, analytics, low-demand
// recommendations and a server-side price preview.
//
// Every query is property-scoped. Only Admin and General Manager can change a
// pricing policy; other authorized staff can read the reports.

const express = require('express');
const router = express.Router();
const db = require('../../config/database');
const { authenticateToken, requireRoles } = require('../../middleware/auth');
const { logAudit } = require('../../middleware/audit');
const demandPricing = require('../../services/demand-pricing');

const CONFIG_ROLES = ['admin', 'general_manager'];
const VIEW_ROLES = ['admin', 'general_manager', 'front_desk', 'cashier', 'accountant'];

router.get('/settings', authenticateToken, requireRoles(...VIEW_ROLES), async (req, res) => {
  try {
    const settings = await demandPricing.getSettings(req.user.property_id);
    res.json({ success: true, settings: demandPricing.settingsForClient(settings) });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

router.put('/settings', authenticateToken, requireRoles(...CONFIG_ROLES), async (req, res) => {
  try {
    const current = await demandPricing.getSettings(req.user.property_id);
    const patch = demandPricing.validateSettingsPatch(current, req.body || {});
    const saved = await demandPricing.saveSettings(req.user.property_id, patch);
    await logAudit({
      propertyId: req.user.property_id,
      userId: req.user.id,
      action: 'UPDATE_DEMAND_PRICING_SETTINGS',
      entityType: 'demand_pricing_settings',
      entityId: saved.id || null,
      details: { before: demandPricing.settingsForClient(current), after: demandPricing.settingsForClient(saved) },
      req
    });
    res.json({
      success: true,
      message: Number(saved.is_enabled)
        ? 'Dynamic pricing is on. New quotations use the demand adjustment.'
        : 'Dynamic pricing settings saved. Automatic pricing is off.',
      settings: demandPricing.settingsForClient(saved)
    });
  } catch (err) {
    res.status(400).json({ success: false, error: err.message });
  }
});

router.get('/analytics', authenticateToken, requireRoles(...VIEW_ROLES), async (req, res) => {
  try {
    const data = await demandPricing.analytics(req.user.property_id, {
      from: req.query.from,
      to: req.query.to,
      roomTypeId: req.query.room_type_id || null
    });
    res.json({ success: true, ...data });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// Latest stored demand rows, for the "Demand by category" table and history.
router.get('/history', authenticateToken, requireRoles(...VIEW_ROLES), async (req, res) => {
  try {
    const limit = Math.max(1, Math.min(500, Number(req.query.limit) || 100));
    const rows = await db.all(
      `SELECT s.*, rt.name AS room_type_name
       FROM demand_pricing_snapshots s
       JOIN room_types rt ON rt.id = s.room_type_id
       WHERE s.property_id = ?
       ORDER BY s.stay_date ASC, rt.name ASC
       LIMIT ?`,
      [req.user.property_id, limit]
    );
    res.json({ success: true, snapshots: rows });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

router.get('/recommendations', authenticateToken, requireRoles(...VIEW_ROLES), async (req, res) => {
  try {
    const rows = await demandPricing.listRecommendations(req.user.property_id, {
      status: req.query.status || null,
      limit: req.query.limit
    });
    res.json({ success: true, recommendations: rows });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

router.post('/recommendations/:id/approve', authenticateToken, requireRoles(...CONFIG_ROLES), async (req, res) => {
  try {
    const row = await demandPricing.decideRecommendation(
      req.user.property_id, req.params.id, 'approved', req.user.id,
      req.body && req.body.suggested_rate !== undefined ? req.body.suggested_rate : null
    );
    await logAudit({
      propertyId: req.user.property_id,
      userId: req.user.id,
      action: 'APPROVE_DEMAND_RECOMMENDATION',
      entityType: 'demand_pricing_recommendation',
      entityId: row.id,
      details: { suggested_rate: row.suggested_rate, discount_percent: row.discount_percent },
      req
    });
    const settings = await demandPricing.getSettings(req.user.property_id);
    res.json({
      success: true,
      message: Number(settings.automatic_low_discount)
        ? 'Offer approved. The low-demand rate now applies to new quotations for that date.'
        : 'Offer approved. Automatic low-demand pricing is off, so use the suggested rate when you quote.',
      recommendation: row
    });
  } catch (err) {
    res.status(400).json({ success: false, error: err.message });
  }
});

router.post('/recommendations/:id/reject', authenticateToken, requireRoles(...CONFIG_ROLES), async (req, res) => {
  try {
    const row = await demandPricing.decideRecommendation(
      req.user.property_id, req.params.id, 'rejected', req.user.id
    );
    await logAudit({
      propertyId: req.user.property_id,
      userId: req.user.id,
      action: 'REJECT_DEMAND_RECOMMENDATION',
      entityType: 'demand_pricing_recommendation',
      entityId: row.id,
      details: { reason: (req.body && req.body.reason) || null },
      req
    });
    res.json({ success: true, message: 'Offer rejected.', recommendation: row });
  } catch (err) {
    res.status(400).json({ success: false, error: err.message });
  }
});

// Read-only price preview. The browser never sets the price of a real booking.
router.post('/preview', authenticateToken, requireRoles(...VIEW_ROLES, 'captain', 'waiter'), async (req, res) => {
  try {
    const preview = await demandPricing.pricePreview(req.user.property_id, req.body || {});
    res.json({ success: true, preview });
  } catch (err) {
    res.status(400).json({ success: false, error: err.message });
  }
});

router.post('/evaluate', authenticateToken, requireRoles(...CONFIG_ROLES), async (req, res) => {
  try {
    const result = await demandPricing.evaluateProperty(req.user.property_id, {
      days: Math.max(1, Math.min(90, Number(req.body && req.body.days) || 30))
    });
    res.json({
      success: true,
      message: result.enabled
        ? `Demand recalculated for ${result.snapshots} category-days. ${result.recommendations} new offer(s).`
        : 'Dynamic pricing is off for this property.',
      ...result
    });
  } catch (err) {
    res.status(400).json({ success: false, error: err.message });
  }
});

module.exports = router;
