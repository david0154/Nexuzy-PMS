const express = require('express');
const router = express.Router();
const { authenticateToken, requireRoles } = require('../../middleware/auth');
const { logAudit } = require('../../middleware/audit');
const db = require('../../config/database');
const reviewQr = require('../../services/review-qr');

const VIEW_ROLES = ['admin', 'general_manager', 'front_desk', 'reception'];
const MANAGE_ROLES = ['admin', 'general_manager'];

function propertyId(req) {
  return req.user && req.user.property_id ? req.user.property_id : null;
}

// GET /api/v1/review-qr — status, review link, QR poster data and recent reviews.
router.get('/', authenticateToken, requireRoles(...VIEW_ROLES), async (req, res) => {
  try {
    const status = await reviewQr.status(propertyId(req));
    res.json({ success: true, ...status });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// POST /api/v1/review-qr/sync — generate if needed and send to the website.
router.post('/sync', authenticateToken, requireRoles(...MANAGE_ROLES), async (req, res) => {
  try {
    const current = await reviewQr.status(propertyId(req));
    if (!current.review_enabled) {
      return res.status(409).json({ success: false, error: 'Guest Review QR is disabled in Settings. Enable it first.' });
    }
    const result = await reviewQr.pushReviewQr(propertyId(req));
    if (!result.ok) {
      return res.status(409).json({ success: false, error: result.error, result });
    }
    await logAudit({
      propertyId: propertyId(req),
      userId: req.user.id,
      action: 'SYNC_REVIEW_QR',
      entityType: 'review_qr',
      details: { review_url: result.review_url },
      req
    });
    res.json({ success: true, result, ...(await reviewQr.status(propertyId(req))) });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// POST /api/v1/review-qr/regenerate — replace the printed front desk QR.
router.post('/regenerate', authenticateToken, requireRoles(...MANAGE_ROLES), async (req, res) => {
  try {
    const current = await reviewQr.status(propertyId(req));
    if (!current.review_enabled) {
      return res.status(409).json({ success: false, error: 'Guest Review QR is disabled in Settings. Enable it first.' });
    }
    const result = await reviewQr.regenerateToken(propertyId(req));
    await logAudit({
      propertyId: propertyId(req),
      userId: req.user.id,
      action: 'REGENERATE_REVIEW_QR',
      entityType: 'review_qr',
      details: { synced: Boolean(result.ok) },
      req
    });
    const status = await reviewQr.status(propertyId(req));
    res.status(result.ok ? 200 : 409).json({
      success: Boolean(result.ok),
      error: result.ok ? null : result.error,
      ...status
    });
  } catch (err) {
    res.status(400).json({ success: false, error: err.message });
  }
});

// GET /api/v1/review-qr/poster?format=png|pdf — print-ready front desk poster.
router.get('/poster', authenticateToken, requireRoles(...VIEW_ROLES), async (req, res) => {
  try {
    const id = propertyId(req);
    const status = await reviewQr.status(id);
    if (!status.review_enabled) {
      return res.status(409).json({ success: false, error: 'Guest Review QR is disabled in Settings. Enable it first.' });
    }
    if (!status.review_url) {
      return res.status(409).json({ success: false, error: 'Connect Nexuzy Booking first. The review QR is generated automatically after the connection is active.' });
    }
    const property = await db.get('SELECT * FROM properties WHERE id = ?', [id]);
    if (!property) return res.status(404).json({ success: false, error: 'Property not found.' });
    const format = String(req.query.format || 'pdf').toLowerCase();
    if (format === 'png') {
      const buffer = await reviewQr.qrPngBuffer(status.review_url, 1400);
      res.setHeader('Content-Type', 'image/png');
      const disposition = req.query.download === '1' ? 'attachment' : 'inline';
      res.setHeader('Content-Disposition', `${disposition}; filename="guest-review-qr.png"`);
      return res.send(buffer);
    }
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', 'inline; filename="guest-review-qr-poster.pdf"');
    await reviewQr.streamPosterPdf(res, property, status.review_url);
  } catch (err) {
    if (!res.headersSent) res.status(500).json({ success: false, error: err.message });
  }
});

module.exports = router;
