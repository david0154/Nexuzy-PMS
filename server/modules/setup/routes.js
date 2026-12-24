const express = require('express');
const router = express.Router();
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');
const { v4: uuidv4 } = require('uuid');
const db = require('../../config/database');
const { JWT_SECRET, authenticateToken, requireRoles } = require('../../middleware/auth');
const { logAudit } = require('../../middleware/audit');
const { saveHotelLogoDataUrl, removeUploadedLogo } = require('../../services/branding');
const pkg = require('../../../package.json');

function isThisComputer(req) {
  // Inside a container every request arrives from the Docker bridge gateway, so
  // the address cannot identify the computer. The container itself is the
  // boundary there, and blocking it would break the documented Docker install.
  if (fs.existsSync('/.dockerenv')) return true;

  const ip = String(req.socket.remoteAddress || '').replace('::ffff:', '');
  if (ip === '127.0.0.1' || ip === '::1') return true;
  // The staff host name can resolve to this PC's own LAN address, so allow the
  // computer's own interfaces as well as loopback.
  return Object.values(os.networkInterfaces())
    .flat()
    .some(iface => iface && iface.address === ip);
}

// Before setup runs there is no account and no session, so the only thing
// standing between the LAN and an admin login is this guard.
function setupFromThisComputerOnly(req, res, next) {
  if (isThisComputer(req)) return next();
  return res.status(403).json({
    success: false,
    error: 'First-time setup must be done on the computer where Nexuzy PMS is installed.'
  });
}

// GET /api/v1/setup/status
// Checks if the PMS is initialized or needs first-time setup
router.get('/status', async (req, res) => {
  try {
    // A real database round trip: the screen must not treat the app as ready
    // when the database cannot answer.
    await db.get('SELECT 1 AS ok');
    const propCount = await db.get('SELECT COUNT(*) as count FROM properties');
    const initialized = propCount && propCount.count > 0;

    let property = null;
    if (initialized) {
      property = await db.get('SELECT id, name, code, gstin, address, phone, email, currency, currency_symbol, business_date, logo_url, bank_name, upi_id FROM properties LIMIT 1');
    }

    // The Windows installer already creates a desktop icon and ships its own
    // Node runtime, so the wizard must not offer to create another one there.
    const bundledRuntime = fs.existsSync(path.join(__dirname, '..', '..', '..', 'node', 'node.exe'));

    res.json({
      success: true,
      ready: true,
      database: 'ok',
      version: pkg.version,
      initialized,
      property,
      shortcut_supported: ['win32', 'linux', 'darwin'].includes(process.platform) && !bundledRuntime,
      platform: process.platform
    });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// POST /api/v1/setup/initialize
// First-time production setup (No demo data)
router.post('/initialize', setupFromThisComputerOnly, async (req, res) => {
  let savedLogoUrl = null;
  let committed = false;
  try {
    const existing = await db.get('SELECT COUNT(*) as count FROM properties');
    if (existing && existing.count > 0) {
      return res.status(400).json({
        success: false,
        error: 'System is already initialized. Please log in or use the Settings module.'
      });
    }

    const {
      hotel_name,
      hotel_code,
      gstin,
      address,
      city,
      state,
      country = 'India',
      phone,
      email,
      currency = 'INR',
      currency_symbol = '₹',
      timezone = 'Asia/Kolkata',
      bank_name,
      bank_account_number,
      bank_ifsc,
      bank_branch,
      upi_id,
      upi_name,
      default_room_tax_rate = 12.0,
      default_restaurant_tax_rate = 5.0,
      admin_full_name,
      admin_username,
      admin_email,
      admin_password,
      logo_data_url
    } = req.body;

    if (!hotel_name || !phone || !admin_username || !admin_password || !admin_full_name) {
      return res.status(400).json({
        success: false,
        error: 'Hotel name, contact phone, admin full name, username and password are required.'
      });
    }

    const propId = `prop-${uuidv4().slice(0, 8)}`;
    const propCode = hotel_code ? hotel_code.toUpperCase().trim() : hotel_name.slice(0, 3).toUpperCase() + '-01';
    const today = new Date().toISOString().slice(0, 10);

    const adminId = uuidv4();
    const passwordHash = await bcrypt.hash(admin_password, 10);

    let logoUrl = '/logo.png';
    if (logo_data_url) {
      try {
        const savedLogo = saveHotelLogoDataUrl(logo_data_url);
        logoUrl = savedLogo.logoUrl;
        savedLogoUrl = savedLogo.logoUrl;
      } catch (logoErr) {
        return res.status(logoErr.status || 400).json({ success: false, error: logoErr.message });
      }
    }

    await db.transaction(async () => {
      // Checked again inside the transaction. Two fast submits both passed the
      // check at the top, and the loser used to receive a raw
      // "UNIQUE constraint failed: properties.code" error instead of a
      // readable message.
      const again = await db.get('SELECT COUNT(*) AS count FROM properties');
      if (again && Number(again.count) > 0) {
        const conflict = new Error('System is already initialized. Please log in.');
        conflict.status = 400;
        throw conflict;
      }

      // 1. Insert Property
      await db.run(
        `INSERT INTO properties 
         (id, name, code, gstin, address, city, state, country, phone, email, currency, currency_symbol, timezone, business_date, bank_name, bank_account_number, bank_ifsc, bank_branch, upi_id, upi_name, default_room_tax_rate, default_restaurant_tax_rate, logo_url)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          propId,
          hotel_name,
          propCode,
          gstin || null,
          address || null,
          city || null,
          state || null,
          country,
          phone,
          email || null,
          currency,
          currency_symbol,
          timezone,
          today,
          bank_name || null,
          bank_account_number || null,
          bank_ifsc || null,
          bank_branch || null,
          upi_id || null,
          upi_name || null,
          Number(default_room_tax_rate) || 12.0,
          Number(default_restaurant_tax_rate) || 5.0,
          logoUrl
        ]
      );

      // 2. Insert Super Admin User
      await db.run(
        `INSERT INTO users (id, property_id, username, password_hash, full_name, email, role, is_active)
         VALUES (?, ?, ?, ?, ?, ?, 'admin', 1)`,
        [adminId, propId, admin_username, passwordHash, admin_full_name, admin_email || email || null]
      );

      // 3. Insert baseline starter room types
      const rt1 = uuidv4();
      const rt2 = uuidv4();
      await db.run(
        `INSERT INTO room_types (id, property_id, name, code, base_rate, max_occupancy, extra_adult_rate, tax_rate, hsn_sac)
         VALUES 
         (?, ?, 'Standard Room', 'STD', 2000, 2, 500, ?, '996311'),
         (?, ?, 'Deluxe Suite', 'DLX', 3500, 3, 750, ?, '996311')`,
        [rt1, propId, Number(default_room_tax_rate) || 12.0, rt2, propId, Number(default_room_tax_rate) || 12.0]
      );

      // 4. Insert baseline starter restaurant categories
      const cat1 = uuidv4();
      const cat2 = uuidv4();
      await db.run(
        `INSERT INTO menu_categories (id, property_id, name, display_order)
         VALUES (?, ?, 'Food & Dining', 1), (?, ?, 'Beverages', 2)`,
        [cat1, propId, cat2, propId]
      );

      // 5. Insert starter tables
      await db.run(
        `INSERT INTO restaurant_tables (id, property_id, table_number, capacity, section, status)
         VALUES 
         (?, ?, 'T-01', 4, 'Main Hall', 'available'),
         (?, ?, 'T-02', 4, 'Main Hall', 'available'),
         (?, ?, 'T-03', 2, 'Main Hall', 'available')`,
        [uuidv4(), propId, uuidv4(), propId, uuidv4(), propId]
      );
    });
    committed = true;

    const token = jwt.sign(
      { id: adminId, username: admin_username, full_name: admin_full_name, role: 'admin', property_id: propId },
      JWT_SECRET,
      { expiresIn: '24h' }
    );

    await logAudit({
      propertyId: propId,
      userId: adminId,
      action: 'FIRST_TIME_SETUP_INITIALIZED',
      entityType: 'property',
      entityId: propId,
      details: { hotel_name, admin_username, logo_url: logoUrl }
    });

    // Automatic diagnostic registration during the normal first-time setup.
    // It uses an authorised one-time enrollment token if the deployment supplied
    // one, and fails silently when the computer is offline.
    try {
      require('../../services/diagnostics/agent').onHotelSetup({
        hotelName: hotel_name,
        hotelCode: propCode,
        hotelEmail: email || admin_email || null,
        hotelPhone: phone || null,
        hotelCity: city || null,
        hotelCountry: country || null
      });
    } catch (agentErr) { /* diagnostics are optional */ }

    res.json({
      success: true,
      message: 'Nexuzy PMS initialized successfully! Welcome to your property.',
      token,
      user: {
        id: adminId,
        username: admin_username,
        full_name: admin_full_name,
        role: 'admin',
        property_id: propId
      },
      property: {
        id: propId,
        name: hotel_name,
        code: propCode,
        business_date: today,
        currency,
        currency_symbol,
        logo_url: logoUrl
      }
    });
  } catch (err) {
    // Setup did not complete: drop the logo this request saved so a retry does
    // not leave orphaned files in data/uploads.
    if (savedLogoUrl && !committed) removeUploadedLogo(savedLogoUrl);
    res.status(err.status || 500).json({ success: false, error: err.message });
  }
});

// POST /api/v1/setup/shortcut
// Creates a desktop launcher for the computer running the PMS. Administrators
// can (re)create it during first setup or later from Settings.
router.post('/shortcut', authenticateToken, requireRoles('admin'), (req, res) => {
  const script = path.join(__dirname, '..', '..', '..', 'scripts', 'create-shortcut.js');
  // Run the launcher script in a child process with a timeout. Running it in
  // this process used to block Node's event loop, freezing the API, the DNS
  // server and the guest portal until PowerShell finished.
  execFile(process.execPath, [script], { timeout: 20000, windowsHide: true }, async (err) => {
    if (err) {
      const reason = err.killed ? 'it took longer than 20 seconds' : err.message;
      return res.status(500).json({ success: false, error: `Shortcut could not be created: ${reason}` });
    }
    try {
      await logAudit({
        propertyId: req.user.property_id,
        userId: req.user.id,
        action: 'CREATE_DESKTOP_SHORTCUT',
        entityType: 'system',
        entityId: null,
        details: { platform: process.platform },
        req
      });
    } catch (auditErr) {
      // The shortcut exists; never fail the response because of audit.
    }
    res.json({ success: true, message: 'Desktop shortcut created' });
  });
});

module.exports = router;
