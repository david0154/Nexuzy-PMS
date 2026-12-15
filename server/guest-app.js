// Guest-only web application served on the separate guest port.
//
// The guest portal must never expose the staff application, staff APIs, admin
// screens or any file that is not needed to order food or request service. This
// app whitelists the guest portal page, its logo/uploads and the guest API.

const express = require('express');
const fs = require('fs');
const path = require('path');
const { guestRouter } = require('./modules/guest/routes');
const network = require('./modules/network/service');
const rateLimits = require('./middleware/rate-limit');

const PUBLIC_DIR = path.join(__dirname, '..', 'public');
const DATA_DIR = process.env.DB_PATH
  ? path.dirname(process.env.DB_PATH)
  : path.join(__dirname, '..', 'data');

function createGuestApp() {
  const app = express();
  app.disable('x-powered-by');
  // Rate limits cover every guest page, image and API route.
  app.use(rateLimits.guestPageLimiter);
  app.use('/api/v1/guest-room', rateLimits.guestLimiter);
  app.use(express.json({ limit: '2mb' }));
  app.use(express.urlencoded({ extended: true, limit: '2mb' }));
  // Guests must be on the hotel's private network. A public client is rejected
  // even if somebody forwards the port by mistake.
  app.use(async (req, res, next) => {
    const remote = String((req.socket && req.socket.remoteAddress) || '').replace(/^::ffff:/, '');
    if (!network.isPrivateIp(remote)) {
      return res.status(403).json({ success: false, error: 'The guest portal is available only on the hotel private network.' });
    }
    // The host computer may still open the portal for testing. Every other
    // device is refused while Local Network sharing is switched off.
    if (network.isLoopback(remote)) return next();
    try {
      const config = await network.getConfig();
      if (!config.enabled) {
        return res.status(403).json({
          success: false,
          error: 'Guest services are unavailable because local network access is disabled. Please contact reception.'
        });
      }
    } catch (err) {
      return res.status(503).json({ success: false, error: 'Guest services are temporarily unavailable.' });
    }
    next();
  });

  app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'same-origin');
    res.setHeader('X-Frame-Options', 'SAMEORIGIN');
    next();
  });

  // Only guest-safe paths exist on this listener. Anything else is a 404, even
  // when a guest guesses a staff URL.
  app.use((req, res, next) => {
    const requestPath = String(req.path || '/');
    const allowed =
      requestPath === '/' ||
      requestPath === '/guest-room.html' ||
      requestPath.startsWith('/room/') ||
      requestPath === '/logo.png' ||
      requestPath === '/favicon.ico' ||
      requestPath.startsWith('/uploads/') ||
      requestPath === '/api/v1/guest-room' ||
      requestPath.startsWith('/api/v1/guest-room/');
    if (!allowed) {
      return res.status(404).json({ success: false, error: 'Not found' });
    }
    next();
  });

  app.use('/api/v1/guest-room', guestRouter);
  app.use('/uploads', express.static(path.join(DATA_DIR, 'uploads'), { index: false, dotfiles: 'deny', maxAge: '1h' }));
  app.get('/logo.png', (req, res) => res.sendFile(path.join(PUBLIC_DIR, 'logo.png')));
  app.get('/favicon.ico', (req, res) => {
    const icon = path.join(PUBLIC_DIR, 'favicon.ico');
    if (fs.existsSync(icon)) return res.sendFile(icon);
    return res.status(204).end();
  });

  const portal = path.join(PUBLIC_DIR, 'guest-room.html');
  app.get('/guest-room.html', (req, res) => res.sendFile(portal));
  // Canonical room URL: /room/101?t=<token>. The token remains the only
  // authorization; the room number in the path is checked by the page.
  app.get('/room/:roomNumber', (req, res) => res.sendFile(portal));
  app.get('/', (req, res) => res.redirect('/guest-room.html'));

  return app;
}

module.exports = { createGuestApp };
