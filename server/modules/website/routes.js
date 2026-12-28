/**
 * Nexuzy Booking website integration — administrator API.
 *
 * Mounted at /api/v1/website. Every endpoint requires a signed-in administrator
 * of the property; the generated secret is returned exactly once and never
 * exposed again by any read endpoint.
 */

const express = require('express');
const router = express.Router();
const { authenticateToken, requireRoles } = require('../../middleware/auth');
const { logAudit } = require('../../middleware/audit');
const sync = require('../../services/website-sync');

function propertyId(req) {
  return req.user && req.user.property_id ? req.user.property_id : null;
}

// GET /api/v1/website — connection status and settings
router.get('/', authenticateToken, requireRoles('admin', 'general_manager'), async (req, res) => {
  const id = propertyId(req);
  const warnings = [];

  // Reading the panel must never fail as a whole: when one part of the data
  // cannot be read the saved URL and key are still returned, with a warning,
  // instead of an empty panel that looks like the settings were deleted.
  let config = null;
  try {
    config = await sync.publicConfig(id);
  } catch (err) {
    warnings.push(`Settings could not be read: ${err.message}`);
  }
  let counts = { connected: false, pending_bookings: 0, failed_events: 0 };
  try {
    counts = await sync.counts(id);
  } catch (err) {
    warnings.push(`Counters could not be read: ${err.message}`);
  }
  let logs = [];
  try {
    logs = await sync.listLog(id, 40);
  } catch (err) {
    warnings.push(`Sync log could not be read: ${err.message}`);
  }
  let database = null;
  try {
    database = sync.databasePath();
  } catch (err) {
    warnings.push(`Database path could not be read: ${err.message}`);
  }
  // Every key ever issued, so old integrations can be seen, revoked or removed.
  let keys = [];
  try {
    keys = await sync.listKeys(id);
  } catch (err) {
    warnings.push(`API keys could not be read: ${err.message}`);
  }

  const fallback = {
    enabled: false,
    connected: false,
    integration_name: '',
    base_url: '',
    key_id: '',
    secret_hint: '',
    permissions: sync.PERMISSIONS,
    sync_interval: 10,
    availability_days: 90,
    availability_enabled: true,
    reservation_enabled: true,
    payment_enabled: true,
    last_success_at: null,
    last_error: null,
    saved_at: null,
    created_at: null
  };

  res.json({
    success: true,
    integration: { ...fallback, ...(config || {}), ...counts },
    keys,
    permissions: sync.PERMISSIONS,
    // Where these settings live on disk. If this path changes between
    // restarts the app is pointing at a different database.
    database,
    logs,
    // Live scheduler state: whether the automatic background sync is running in
    // this process, when it last tried, and which properties passed the
    // automatic connection check since the app opened.
    auto_sync: sync.status(),
    warnings
  });
});

// POST /api/v1/website/generate — create or rotate credentials
router.post('/generate', authenticateToken, requireRoles('admin'), async (req, res) => {
  try {
    const id = propertyId(req);
    const rotate = req.body && (req.body.rotate === true || req.body.rotate === 'true' || req.body.rotate === 1);
    const credentials = await sync.generateCredentials(id, { rotate });
    await logAudit({
      propertyId: id,
      userId: req.user.id,
      action: rotate ? 'website.credentials_rotated' : 'website.credentials_created',
      entityType: 'website_integration',
      entityId: credentials.key_id,
      req
    });
    res.json({
      success: true,
      message: 'Credentials generated. Copy the secret now — it is shown only once.',
      credentials
    });
  } catch (err) {
    res.status(400).json({ success: false, error: err.message });
  }
});

// PATCH /api/v1/website — update URL, enable flag and sync preferences
router.patch('/', authenticateToken, requireRoles('admin'), async (req, res) => {
  try {
    const id = propertyId(req);
    const body = req.body || {};
    const patch = {};

    if (body.base_url !== undefined) {
      let raw = String(body.base_url || '').trim();
      while (raw.endsWith('/')) raw = raw.slice(0, -1);
      if (raw) {
        let parsed;
        try {
          parsed = new URL(raw);
        } catch (err) {
          return res.status(400).json({ success: false, error: 'Enter the full website URL, including https://' });
        }
        if (parsed.protocol !== 'https:' && !['localhost', '127.0.0.1', '::1'].includes(parsed.hostname)) {
          return res.status(400).json({ success: false, error: 'The website URL must use HTTPS.' });
        }
        patch.base_url = raw;
      } else {
        patch.base_url = null;
      }
    }
    if (body.integration_name !== undefined) {
      patch.integration_name = String(body.integration_name || '').trim().slice(0, 100) || null;
    }
    if (body.is_enabled !== undefined) patch.is_enabled = body.is_enabled ? 1 : 0;
    if (body.availability_enabled !== undefined) patch.availability_enabled = body.availability_enabled ? 1 : 0;
    if (body.reservation_enabled !== undefined) patch.reservation_enabled = body.reservation_enabled ? 1 : 0;
    if (body.payment_enabled !== undefined) patch.payment_enabled = body.payment_enabled ? 1 : 0;
    if (body.review_qr_enabled !== undefined) patch.review_qr_enabled = body.review_qr_enabled ? 1 : 0;
    if (body.sync_interval !== undefined) {
      patch.sync_interval = Math.max(5, Math.min(60, Number(body.sync_interval) || 10));
    }
    if (body.availability_days !== undefined) {
      patch.availability_days = Math.max(14, Math.min(365, Number(body.availability_days) || 90));
    }

    await sync.saveConfig(id, patch);
    await logAudit({
      propertyId: id,
      userId: req.user.id,
      action: 'website.settings_updated',
      entityType: 'website_integration',
      entityId: id,
      details: Object.keys(patch),
      req
    });
    res.json({ success: true, integration: { ...(await sync.publicConfig(id)), ...(await sync.counts(id)) } });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// POST /api/v1/website/connect — save credentials generated by Nexuzy Booking
router.post('/connect', authenticateToken, requireRoles('admin'), async (req, res) => {
  try {
    const id = propertyId(req);
    const body = req.body || {};
    const result = await sync.connectWithCredentials(id, {
      base_url: body.base_url,
      key_id: body.key_id,
      secret: body.secret
    });
    await logAudit({
      propertyId: id,
      userId: req.user.id,
      action: 'website.credentials_connected',
      entityType: 'website_integration',
      entityId: String(body.key_id || ''),
      req
    });
    res.status(result.ok ? 200 : 502).json({
      success: Boolean(result.ok),
      error: result.error || null,
      website: result.website || null,
      result: result.result || null
    });
  } catch (err) {
    res.status(400).json({ success: false, error: err.message });
  }
});

// POST /api/v1/website/revoke — disable and forget the secret
router.post('/revoke', authenticateToken, requireRoles('admin'), async (req, res) => {
  try {
    const id = propertyId(req);
    await sync.revokeCredentials(id);
    await logAudit({
      propertyId: id,
      userId: req.user.id,
      action: 'website.credentials_revoked',
      entityType: 'website_integration',
      entityId: id,
      req
    });
    res.json({ success: true, message: 'The website connection has been revoked.' });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// POST /api/v1/website/keys/:keyId/revoke — deactivate one key
router.post('/keys/:keyId/revoke', authenticateToken, requireRoles('admin'), async (req, res) => {
  try {
    const id = propertyId(req);
    await sync.revokeKey(id, req.params.keyId);
    await logAudit({
      propertyId: id,
      userId: req.user.id,
      action: 'website.key_revoked',
      entityType: 'website_api_key',
      entityId: req.params.keyId,
      req
    });
    res.json({ success: true, message: 'API key revoked.', keys: await sync.listKeys(id) });
  } catch (err) {
    res.status(400).json({ success: false, error: err.message });
  }
});

// DELETE /api/v1/website/keys/:keyId — remove a key from the history
router.delete('/keys/:keyId', authenticateToken, requireRoles('admin'), async (req, res) => {
  try {
    const id = propertyId(req);
    await sync.deleteKey(id, req.params.keyId);
    await logAudit({
      propertyId: id,
      userId: req.user.id,
      action: 'website.key_deleted',
      entityType: 'website_api_key',
      entityId: req.params.keyId,
      req
    });
    res.json({ success: true, message: 'API key deleted.', keys: await sync.listKeys(id) });
  } catch (err) {
    res.status(400).json({ success: false, error: err.message });
  }
});

// POST /api/v1/website/test — signed handshake with the website
router.post('/test', authenticateToken, requireRoles('admin', 'general_manager'), async (req, res) => {
  try {
    const id = propertyId(req);
    const result = await sync.testConnection(id);
    res.status(result.ok ? 200 : 502).json({
      success: Boolean(result.ok),
      error: result.error || null,
      website: result.data || null
    });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// POST /api/v1/website/sync — push catalogue/availability now
router.post('/sync', authenticateToken, requireRoles('admin', 'general_manager'), async (req, res) => {
  try {
    const id = propertyId(req);
    const scope = String((req.body && req.body.scope) || 'all');
    const result = await sync.syncNow(id, ['all', 'profile', 'room_types', 'availability'].includes(scope) ? scope : 'all');
    res.status(result.ok ? 200 : 502).json({ success: Boolean(result.ok), result });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// GET /api/v1/website/logs — recent synchronisation activity
router.get('/logs', authenticateToken, requireRoles('admin', 'general_manager'), async (req, res) => {
  try {
    const id = propertyId(req);
    res.json({ success: true, logs: await sync.listLog(id, Number(req.query.limit) || 100) });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

module.exports = router;
