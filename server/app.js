const express = require('express');
const cors = require('cors');
const path = require('path');
const pkg = require('../package.json');
const db = require('./config/database');
const network = require('./modules/network/service');
const realtime = require('./realtime');
const perfCompression = require('./middleware/perf');
const rateLimits = require('./middleware/rate-limit');

const authRoutes = require('./modules/auth/routes');
const propertyRoutes = require('./modules/properties/routes');
const roomRoutes = require('./modules/rooms/routes');
const reservationRoutes = require('./modules/reservations/routes');
const groupRoutes = require('./modules/groups/routes');
const stayRoutes = require('./modules/stays/routes');
const folioRoutes = require('./modules/folios/routes');
const billRoutes = require('./modules/bills/routes');
const restaurantRoutes = require('./modules/restaurant/routes');
const housekeepingRoutes = require('./modules/housekeeping/routes');
const maintenanceRoutes = require('./modules/maintenance/routes');
const cashierRoutes = require('./modules/cashier/routes');
const inventoryRoutes = require('./modules/inventory/routes');
const nightAuditRoutes = require('./modules/night-audit/routes');
const reportRoutes = require('./modules/reports/routes');
const analyticsRoutes = require('./modules/reports/analytics-routes');
const setupRoutes = require('./modules/setup/routes');
const backupRoutes = require('./modules/backup/routes');
const settingsRoutes = require('./modules/settings/routes');
const networkRoutes = require('./modules/network/routes');
const dnsRoutes = require('./modules/dns/routes');
const systemRoutes = require('./modules/system/routes');
const expenseRoutes = require('./modules/expenses/routes');
const purchasingRoutes = require('./modules/purchasing/routes');
const roomQrRoutes = require('./modules/roomqr/routes');
const reviewQrRoutes = require('./modules/reviewqr/routes');
const allocationRoutes = require('./modules/allocation/routes');
const websiteRoutes = require('./modules/website/routes');
const accountingRoutes = require('./modules/accounting/routes');
const revenueRoutes = require('./modules/revenue/routes');
const gstRoutes = require('./modules/gst/routes');
const weatherRoutes = require('./modules/weather/routes');
const notificationRoutes = require('./modules/notifications/routes');
const cloudRoutes = require('./modules/cloud/routes');
const { guestRouter, staffRouter } = require('./modules/guest/routes');
const { authenticateToken, requireRoles } = require('./middleware/auth');

const app = express();
app.disable('x-powered-by');

// Rate limits are the first middleware, before body parsers and before every
// route (including the large restore upload and static pages). Each client
// address gets its own budget; a flood gets HTTP 429 before any real work.
app.use(rateLimits.pageLimiter);
app.use('/api/v1/auth/login', rateLimits.loginLimiter);
app.use('/api/v1/setup/initialize', rateLimits.setupLimiter);
app.use('/api/v1/backup/restore-nxp', rateLimits.setupLimiter);
app.use('/api/v1/guest-room', rateLimits.guestLimiter);
app.use('/api/v1', rateLimits.apiLimiter);

// The UI is served by this same server. Only enable CORS for an explicitly
// configured origin; a wildcard is not an access-control mechanism.
if (process.env.CORS_ORIGIN) {
  app.use(cors({ origin: process.env.CORS_ORIGIN.split(',').map(o => o.trim()), credentials: true }));
}

// Logos arrive as base64 data URLs, which add roughly 33% overhead. A 1.5 MB
// image therefore needs a little over 2 MB of JSON; 8 MB leaves room for the
// rest of the setup payload without rejecting a valid logo.
// A full .nxp restore can be much larger than a normal form post because it
// carries every table plus the uploaded images. Check the admin session before
// the large parser runs, so an anonymous client cannot make the server buffer
// 512 MB. The route checks the role again after parsing.
app.use('/api/v1/backup/restore-nxp', authenticateToken, requireRoles('admin'), express.json({ limit: '512mb' }));
app.use(express.json({ limit: '8mb' }));
app.use(express.urlencoded({ extended: true, limit: '8mb' }));

// A successful data change asks the Google Drive backup service for a full
// package. The service groups changes into one file a minute, so a busy front
// desk does not build a backup on every click. Backup and sign-in routes are
// excluded to prevent a loop.
app.use((req, res, next) => {
  if (!['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) return next();
  if (!req.path.startsWith('/api/v1/') || req.path.startsWith('/api/v1/backup') || req.path.startsWith('/api/v1/auth')) return next();
  res.on('finish', () => {
    if (res.statusCode >= 200 && res.statusCode < 400) {
      backupRoutes.scheduleAutoSyncAfterChange();
    }
  });
  next();
});

app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'same-origin');
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  next();
});

// Compress text and JSON bodies. A screen opens faster on a LAN device and a
// phone uses less of the hotel Wi-Fi for the same data.
app.use(perfCompression);

// Reject public/non-private clients and remote clients while LAN mode is off.
app.use(network.lanGuard);


// Health Check
app.get('/api/health', async (req, res) => {
  let database = 'ok';
  try {
    await db.get('SELECT 1 AS ok');
  } catch (err) {
    database = 'failed';
  }
  res.status(database === 'ok' ? 200 : 503).json({
    status: database === 'ok' ? 'healthy' : 'degraded',
    product: 'Nexuzy PMS',
    version: pkg.version,
    developer: 'Nexuzy Lab',
    database,
    timestamp: new Date().toISOString()
  });
});

// Live screen updates. Every successful write is published to the other
// browsers of the same hotel, so a room rack, folio or KOT list does not wait
// for the next navigation to show what a colleague has just done. The caller's
// own browser is told which client made the change so it can skip its event.
app.use('/api/v1', (req, res, next) => {
  if (req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS') return next();
  res.on('finish', () => {
    if (res.statusCode < 200 || res.statusCode >= 300) return;
    if (!req.user || !req.user.property_id) return;
    const entity = req.originalUrl.split('?')[0].replace(/^\/api\/v1\//, '').split('/')[0] || null;
    realtime.publish({
      propertyId: req.user.property_id,
      entity,
      action: req.method,
      userId: req.user.id,
      origin: req.get('x-client-id') || null
    });
  });
  next();
});

// Mount API v1 Routes
app.use('/api/v1/auth', authRoutes);
app.use('/api/v1/properties', propertyRoutes);
app.use('/api/v1/rooms', roomRoutes);
app.use('/api/v1/reservations', reservationRoutes);
app.use('/api/v1/groups', groupRoutes);
app.use('/api/v1/stays', stayRoutes);
app.use('/api/v1/folios', folioRoutes);
app.use('/api/v1/bills', billRoutes);
app.use('/api/v1/restaurant', restaurantRoutes);
app.use('/api/v1/housekeeping', housekeepingRoutes);
app.use('/api/v1/maintenance', maintenanceRoutes);
app.use('/api/v1/cashier', cashierRoutes);
app.use('/api/v1/inventory', inventoryRoutes);
app.use('/api/v1/night-audit', nightAuditRoutes);
app.use('/api/v1/reports', analyticsRoutes);
app.use('/api/v1/reports', reportRoutes);
app.use('/api/v1/setup', setupRoutes);
app.use('/api/v1/backup', backupRoutes);
app.use('/api/v1/settings', settingsRoutes);
app.use('/api/v1/network', networkRoutes);
app.use('/api/v1/dns', dnsRoutes);
app.use('/api/v1/system', systemRoutes);
app.use('/api/v1/expenses', expenseRoutes);
app.use('/api/v1/purchasing', purchasingRoutes);
app.use('/api/v1/room-qr', roomQrRoutes);
app.use('/api/v1/review-qr', reviewQrRoutes);
app.use('/api/v1/allocation', allocationRoutes);
// Nexuzy Booking website integration (optional, administrator-configured).
app.use('/api/v1/website', websiteRoutes);
app.use('/api/v1/accounting', accountingRoutes);
app.use('/api/v1/revenue', revenueRoutes);
app.use('/api/v1/gst', gstRoutes);
app.use('/api/v1/weather', weatherRoutes);
app.use('/api/v1/notifications', notificationRoutes);
// Optional Nexuzy PMS Cloud connection settings (admin, local network only).
app.use('/api/v1/cloud', cloudRoutes);
app.use('/api/v1/guest-room', guestRouter);
app.use('/api/v1', staffRouter);

// Hotel logo uploads live beside the database so .nxp backups and data moves
// keep the branding with the property.
const dataPath = process.env.DB_PATH
  ? path.dirname(process.env.DB_PATH)
  : path.join(__dirname, '..', 'data');
app.use('/uploads', express.static(path.join(dataPath, 'uploads'), { index: false, dotfiles: 'deny', maxAge: '1h' }));

// A printed room poster must always open the guest portal, even when the
// isolated guest listener (port 3030) could not start on this computer.
app.get('/room/:roomNumber', (req, res) => res.sendFile(path.join(__dirname, '..', 'public', 'guest-room.html')));

// Serve static frontend in production / build
const staticPath = path.join(__dirname, '..', 'public');
app.use(express.static(staticPath, {
  setHeaders(res, filePath) {
    // HTML must always be fresh after an update; static assets can be reused
    // briefly instead of re-downloaded on every screen.
    if (String(filePath).endsWith('.html')) res.setHeader('Cache-Control', 'no-cache');
    else res.setHeader('Cache-Control', 'public, max-age=3600');
  }
}));

// Stable staff entry URLs. Every department uses the same staff hostname; these
// paths only open the right screen.
const STAFF_ENTRY = {
  '/kitchen': '/index.html?tab=restaurant&sub=kds',
  '/reception': '/index.html?tab=dashboard',
  '/service': '/index.html?tab=roomqr'
};
for (const [entry, target] of Object.entries(STAFF_ENTRY)) {
  app.get(entry, (req, res) => res.redirect(target));
}

// The field guide lived at /docs.html in older links. Send it to the real
// guide instead of showing the application shell.
app.get('/docs.html', (req, res) => res.redirect('/website/docs.html'));

// Fallback to index.html for SPA client navigation
app.use((req, res, next) => {
  if (req.path.startsWith('/api/')) {
    return res.status(404).json({ success: false, error: 'Endpoint not found' });
  }
  const indexPath = path.join(staticPath, 'index.html');
  res.sendFile(indexPath, (err) => {
    if (err) next();
  });
});

// Central error handler. Body-parser errors must return JSON too, otherwise the
// browser reports a confusing "Unexpected token '<'" instead of the real cause.
app.use((err, req, res, next) => {
  if (err && err.type === 'entity.too.large') {
    return res.status(413).json({
      success: false,
      error: 'The uploaded image is too large. Use a PNG, JPG or WebP under 1.5 MB.'
    });
  }
  if (err && err.type === 'entity.parse.failed') {
    return res.status(400).json({ success: false, error: 'Invalid request body.' });
  }
  console.error('Unhandled Server Error:', err);
  try {
    require('./services/diagnostics/agent').captureEvent({
      eventType: 'application',
      category: 'server',
      severity: 'high',
      title: `Unhandled server error: ${err && (err.name || 'Error')}`,
      message: err && err.message ? err.message : String(err),
      errorCode: err && err.code ? String(err.code) : null,
      module: 'server',
      stackTrace: err && err.stack ? err.stack : null,
      metadata: { method: String(req.method || ''), route: String(req.path || '').slice(0, 120) }
    });
  } catch (diagErr) { /* diagnostics are optional */ }
  res.status(500).json({
    success: false,
    error: err.message || 'Internal Server Error'
  });
});

// The daily Google Drive backup runs in the server process. It checks every six
// hours and uploads only when the last upload is more than a day old.
if (process.env.NODE_ENV !== 'test' && !global.__nexuzyGdriveScheduler) {
  global.__nexuzyGdriveScheduler = true;
  const runAutoSync = () => {
    backupRoutes.autoSyncIfDue().catch((err) => {
      console.warn('Automatic Google Drive backup failed:', err.message);
    });
  };
  const first = setTimeout(runAutoSync, 60 * 1000);
  if (first.unref) first.unref();
  const timer = setInterval(runAutoSync, 6 * 60 * 60 * 1000);
  if (timer.unref) timer.unref();
}

module.exports = app;
