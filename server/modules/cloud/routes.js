// Settings → Nexuzy PMS Cloud administration API (local staff network only).

const express = require('express');
const router = express.Router();
const { authenticateToken, requireRoles } = require('../../middleware/auth');
const { logAudit } = require('../../middleware/audit');
const configStore = require('../../services/cloud/config');
const agent = require('../../services/cloud/agent');

function validColor(value) {
  return /^#[0-9a-fA-F]{3,8}$/.test(String(value || '').trim());
}

router.get('/', authenticateToken, requireRoles('admin', 'general_manager'), async (req, res) => {
  try {
    const status = await agent.getStatus(req.user.property_id);
    res.json({ success: true, config: status, status });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

router.patch('/', authenticateToken, requireRoles('admin'), async (req, res) => {
  try {
    const body = req.body || {};
    const updates = {};
    if (body.cloud_url !== undefined) updates.cloud_url = configStore.normalizeUrl(body.cloud_url);
    if (body.connection_id !== undefined) updates.connection_id = String(body.connection_id || '').trim();
    if (body.enrollment_secret !== undefined && String(body.enrollment_secret).trim() !== '') {
      updates.enrollment_secret = String(body.enrollment_secret).trim();
    }
    if (body.enabled !== undefined) updates.enabled = Boolean(body.enabled);
    if (body.remote_staff_enabled !== undefined) updates.remote_staff_enabled = Boolean(body.remote_staff_enabled);
    if (body.internet_room_qr_enabled !== undefined) updates.internet_room_qr_enabled = Boolean(body.internet_room_qr_enabled);
    const before = await configStore.getConfig(req.user.property_id);
    const enablingCloud = updates.enabled === true && !before.enabled;
    // Each switch belongs to the hotel owner. Enabling cloud never turns on
    // remote staff access or Internet Room QR by itself.
    await configStore.saveConfig(req.user.property_id, updates);
    const after = await configStore.getConfig(req.user.property_id);
    if (updates.enabled === false) {
      await agent.disconnect(req.user.property_id);
    } else {
      // Turning Internet Room QR on explicitly is the only time its dependent
      // Room QR/Guest Portal features and missing room tokens are prepared.
      if (after.enabled && after.internet_room_qr_enabled && (updates.internet_room_qr_enabled === true || enablingCloud)) {
        await agent.autoConfigureCloudFeatures(req.user.property_id, { force: true, userId: req.user.id });
      }
      // Fresh switches must apply at once to an already connected hotel.
      if (after.enabled && after.device_id && after._device_secret) {
        agent.startRuntime(req.user.property_id);
        agent.heartbeatOnce(req.user.property_id).catch(() => {});
      }
    }
    await logAudit({
      propertyId: req.user.property_id,
      userId: req.user.id,
      action: 'UPDATE_CLOUD_SETTINGS',
      entityType: 'cloud_connection',
      entityId: req.user.property_id,
      details: {
        enabled: updates.enabled,
        remote_staff_enabled: updates.remote_staff_enabled,
        internet_room_qr_enabled: updates.internet_room_qr_enabled,
        auto_configured: Boolean(after.enabled && after.internet_room_qr_enabled && updates.internet_room_qr_enabled === true),
        cloud_url: updates.cloud_url,
        enrollment_secret_changed: Boolean(updates.enrollment_secret)
      },
      req
    });
    const status = await agent.getStatus(req.user.property_id);
    res.json({ success: true, config: status, status });
  } catch (err) {
    res.status(400).json({ success: false, error: err.message });
  }
});

router.post('/connect', authenticateToken, requireRoles('admin'), async (req, res) => {
  try {
    const config = await agent.connect(req.user.property_id);
    await logAudit({
      propertyId: req.user.property_id,
      userId: req.user.id,
      action: 'CLOUD_CONNECT',
      entityType: 'cloud_connection',
      entityId: req.user.property_id,
      details: {
        connection_id: config.connection_id,
        device_id: config.device_id || null,
        remote_staff_enabled: config.remote_staff_enabled,
        internet_room_qr_enabled: config.internet_room_qr_enabled,
        auto_configured: Boolean(config.internet_room_qr_enabled)
      },
      req
    });
    res.json({ success: true, message: 'Connected to Nexuzy PMS Cloud.', config, status: await agent.getStatus(req.user.property_id) });
  } catch (err) {
    res.status(400).json({ success: false, error: err.message });
  }
});

router.post('/disconnect', authenticateToken, requireRoles('admin'), async (req, res) => {
  try {
    const config = await agent.disconnect(req.user.property_id);
    await logAudit({
      propertyId: req.user.property_id,
      userId: req.user.id,
      action: 'CLOUD_DISCONNECT',
      entityType: 'cloud_connection',
      entityId: req.user.property_id,
      req
    });
    res.json({ success: true, message: 'Disconnected from Nexuzy PMS Cloud.', config, status: await agent.getStatus(req.user.property_id) });
  } catch (err) {
    res.status(400).json({ success: false, error: err.message });
  }
});

router.post('/reconnect', authenticateToken, requireRoles('admin'), async (req, res) => {
  try {
    const config = await agent.reconnect(req.user.property_id);
    res.json({ success: true, message: 'Reconnected to Nexuzy PMS Cloud.', config, status: await agent.getStatus(req.user.property_id) });
  } catch (err) {
    res.status(400).json({ success: false, error: err.message });
  }
});

router.post('/test', authenticateToken, requireRoles('admin', 'general_manager'), async (req, res) => {
  try {
    const result = await agent.testConnection(req.user.property_id);
    res.json({ success: true, result, status: await agent.getStatus(req.user.property_id) });
  } catch (err) {
    res.status(400).json({ success: false, error: err.message });
  }
});

router.get('/clients', authenticateToken, requireRoles('admin', 'general_manager'), async (req, res) => {
  try {
    const status = await agent.getStatus(req.user.property_id);
    res.json({ success: true, clients: status.active_clients || [] });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

module.exports = router;
module.exports.validColor = validColor;
