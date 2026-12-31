const express = require('express');
const router = express.Router();
const { v4: uuidv4 } = require('uuid');
const db = require('../../config/database');
const { authenticateToken, requireRoles } = require('../../middleware/auth');
const { logAudit } = require('../../middleware/audit');
const network = require('../network/service');
const cloudConfig = require('../../services/cloud/config');
const http = require('http');
const QRCode = require('qrcode');
const {
  newQrToken,
  guestBaseUrl,
  guestPortalInfo,
  guestUrl,
  printableGuestUrl,
  qrPngBuffer,
  streamPosterPdf,
  posterNetworkBases,
  logoDataUrl
} = require('../../services/roomqr');

const VIEW_ROLES = ['admin', 'general_manager', 'front_desk', 'reception'];
const MANAGE_ROLES = ['admin', 'general_manager'];

const QR_DISABLED_MESSAGE = 'Room QR is disabled in hotel settings. Ask an administrator to enable it.';
const LAN_DISABLED_MESSAGE = 'Local Network access is disabled and no Nexuzy PMS Cloud Internet Room QR is active. Enable it in Settings → Local Network or connect Internet Room QR in Nexuzy PMS Cloud before using guest QR codes.';

async function loadProperty(propertyId) {
  return db.get('SELECT * FROM properties WHERE id = ?', [propertyId]);
}

// Every write, poster download and preview goes through this guard, so the
// room_qr_enabled switch cannot be bypassed by calling the API directly.
async function requireRoomQr(req, res, next) {
  try {
    const property = await loadProperty(req.user.property_id);
    if (!property) return res.status(404).json({ success: false, error: 'Property not found' });
    if (Number(property.room_qr_enabled) !== 1) {
      return res.status(403).json({ success: false, error: QR_DISABLED_MESSAGE, room_qr_enabled: false });
    }
    req.qrProperty = property;
    next();
  } catch (err) {
    res.status(503).json({ success: false, error: 'Room QR settings are unavailable. Please try again.' });
  }
}

// A guest QR works on the hotel LAN or through Nexuzy PMS Cloud Internet Room
// QR. When both are off, no new guest address is published and no new poster
// is generated.
async function lanEnabled() {
  try {
    const config = await network.getConfig(true);
    return Boolean(config && config.enabled);
  } catch (err) {
    return false;
  }
}

async function cloudGuestAvailable(propertyId) {
  try {
    return Boolean(await cloudConfig.getCloudGuestBase(propertyId));
  } catch (err) {
    return false;
  }
}

async function guestAccessAvailable(propertyId) {
  return (await lanEnabled()) || (await cloudGuestAvailable(propertyId));
}

// The probe only touches the guest portal address of this computer. It never
// follows a redirect, it never talks to a public address, it closes the
// response as soon as the status line arrives, and it has a short time limit.
function probe(url, timeoutMs = 1500, allowedHosts = null) {
  return new Promise((resolve) => {
    let parsed;
    try { parsed = new URL(String(url || '')); } catch (err) {
      return resolve({ ok: false, error: 'invalid-url' });
    }
    if (!['http:', 'https:'].includes(parsed.protocol)) {
      return resolve({ ok: false, error: 'invalid-scheme' });
    }
    const host = parsed.hostname.replace(/^\[|\]$/g, '');
    const allowLoopback = process.env.NODE_ENV === 'test' || process.env.NEXUZY_ALLOW_LOOPBACK_GUEST_URL;
    const isLoopback = host === 'localhost' || host === '::1' || /^127\./.test(host);
    if (isLoopback && !allowLoopback) return resolve({ ok: false, error: 'loopback' });
    if (!isLoopback) {
      const isLocal = Array.isArray(allowedHosts) && allowedHosts.includes(host);
      if (!isLocal && !(network.isPrivateIp(host) && !network.isLoopback(host))) {
        return resolve({ ok: false, error: 'not-a-local-address' });
      }
    }
    const request = http.get(parsed, { timeout: timeoutMs }, (response) => {
      const status = response.statusCode;
      response.destroy();
      resolve({ ok: status >= 200 && status < 500, status });
    });
    request.on('timeout', () => { request.destroy(); resolve({ ok: false, error: 'timeout' }); });
    request.on('error', (err) => resolve({ ok: false, error: err.code || err.message }));
  });
}

// The address the QR should encode: an explicit choice (the hotel computer may
// be on two private networks), otherwise the address the admin is already
// using to reach this PMS. Both are private LAN addresses, never localhost.
function requestAddress(req) {
  if (!req) return null;
  const explicit = String((req.query && req.query.address) || (req.body && req.body.address) || '').trim();
  const candidates = [explicit, String(req.hostname || '').trim()];
  for (const value of candidates) {
    if (/^\d{1,3}(\.\d{1,3}){3}$/.test(value) && network.isPrivateIp(value) && !network.isLoopback(value)) return value;
  }
  return null;
}

// Standard poster has one QR for the auto-detected network. 'all' is kept as
// an explicit opt-in only; a normal print never puts several codes on a poster.
function posterNetworkMode(req) {
  const raw = (req.body && req.body.networks) || (req.query && req.query.networks);
  const value = String(raw == null || raw === '' ? 'single' : raw).toLowerCase();
  return value === 'all' ? 'all' : 'single';
}

async function posterOptions(req) {
  const networks = posterNetworkMode(req);
  return {
    networks,
    bases: networks === 'all' ? await posterNetworkBases() : []
  };
}

async function portalAddresses() {
  try {
    const status = await network.status();
    return {
      addresses: (status.addresses || []).map(item => ({
        interface: item.interface,
        address: item.address,
        subnet: item.subnet,
        has_gateway: item.has_gateway !== false,
        guest_url: `http://${item.address}:${status.guest_port_live}`,
        staff_url: `${status.https_active ? 'https' : 'http'}://${item.address}:${status.port}`
      })),
      primary_address: status.primary_address || null
    };
  } catch (err) {
    return { addresses: [], primary_address: null };
  }
}

async function roomsWithQr(propertyId, roomIds = null) {
  const params = [propertyId];
  let filter = '';
  if (roomIds && roomIds.length) {
    filter = ` AND r.id IN (${roomIds.map(() => '?').join(',')})`;
    params.push(...roomIds);
  }
  return db.all(
    `SELECT r.id AS room_id, r.room_number, r.floor, r.building, r.operational_status,
            r.housekeeping_status,
            q.id AS qr_id, q.qr_token, q.is_active, q.generated_at, q.rotated_at
     FROM rooms r
     LEFT JOIN room_qr_codes q ON q.room_id = r.id AND q.property_id = r.property_id
     WHERE r.property_id = ?${filter}
     ORDER BY CAST(r.room_number AS INTEGER) ASC, r.room_number ASC`,
    params
  );
}

async function decorate(property, rooms, baseUrl = null) {
  const base = baseUrl !== null ? baseUrl : await guestBaseUrl(property);
  return rooms.map(room => ({
    ...room,
    qr_status: room.qr_token ? (room.is_active ? 'active' : 'disabled') : 'not_generated',
    portal_url: room.qr_token && base ? guestUrl(base, room.qr_token, room.room_number) : null,
    portal_base_url: base
  }));
}

// GET /api/v1/room-qr
router.get('/', authenticateToken, requireRoles(...VIEW_ROLES), async (req, res) => {
  try {
    const property = await loadProperty(req.user.property_id);
    if (!property) return res.status(404).json({ success: false, error: 'Property not found' });
    const rooms = await roomsWithQr(req.user.property_id);
    const portal = await guestPortalInfo(property, { address: requestAddress(req) });
    const decorated = await decorate(property, rooms, portal.base_url);
    const networkInfo = await portalAddresses();
    res.json({
      success: true,
      hotel: { name: property.name || 'Hotel', logo_data_url: logoDataUrl(property.logo_url) },
      room_qr_enabled: Number(property.room_qr_enabled) === 1,
      guest_portal_enabled: Number(property.guest_portal_enabled) === 1,
      lan_enabled: await lanEnabled(),
      portal_cloud: Boolean(portal.cloud),
      cloud_guest_available: await cloudGuestAvailable(req.user.property_id),
      portal_base_url: portal.base_url,
      portal_address: portal.address || networkInfo.primary_address,
      configured_portal_base_url: portal.configured,
      portal_warning: portal.warning,
      addresses: networkInfo.addresses,
      primary_address: networkInfo.primary_address,
      rooms: decorated.map(({ qr_token, ...rest }) => rest),
      summary: {
        total: decorated.length,
        generated: decorated.filter(r => r.qr_token).length,
        active: decorated.filter(r => r.qr_status === 'active').length,
        disabled: decorated.filter(r => r.qr_status === 'disabled').length,
        not_generated: decorated.filter(r => r.qr_status === 'not_generated').length
      }
    });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// GET /api/v1/room-qr/diagnostics — one table that explains why a guest QR
// will or will not work, with actionable text instead of a generic failure.
router.get('/diagnostics', authenticateToken, requireRoles(...MANAGE_ROLES), async (req, res) => {
  try {
    const property = await loadProperty(req.user.property_id);
    if (!property) return res.status(404).json({ success: false, error: 'Property not found' });
    const status = await network.status();
    const portal = await guestPortalInfo(property, { address: requestAddress(req) });
    const base = portal.base_url;
    const lanOn = await lanEnabled();
    const cloudBase = await cloudGuestAvailable(req.user.property_id) ? await cloudConfig.getCloudGuestBase(req.user.property_id) : null;
    const cloudOn = Boolean(cloudBase);
    const [testRoom] = await roomsWithQr(req.user.property_id);
    let qrToken = { ok: false, detail: 'No room has a QR code yet. Generate one first.' };
    let qrImage = { ok: false, detail: 'Nothing to test.' };
    if (testRoom && testRoom.qr_token) {
      qrToken = {
        ok: Number(testRoom.is_active) === 1,
        detail: Number(testRoom.is_active) === 1
          ? `Room ${testRoom.room_number} has an active permanent token.`
          : `Room ${testRoom.room_number} has a QR code, but it is disabled.`
      };
      if (!base) {
        qrImage = { ok: false, detail: 'No private guest portal address is available.' };
      } else {
        const url = guestUrl(base, testRoom.qr_token, testRoom.room_number);
        const check = await printableGuestUrl(url, testRoom.qr_token);
        if (!check.ok) {
          qrImage = { ok: false, detail: check.error };
        } else {
          try {
            const buffer = await QRCode.toBuffer(url, { type: 'png', width: 350, margin: 4, errorCorrectionLevel: 'H' });
            qrImage = { ok: buffer.length > 500, detail: `QR image created for Room ${testRoom.room_number} (${buffer.length} bytes).` };
          } catch (err) {
            qrImage = { ok: false, detail: `QR image could not be created: ${err.message}` };
          }
        }
      }
    }
    let localHosts = [];
    try { localHosts = (await network.status()).addresses.map(row => row.address); } catch (err) { localHosts = []; }
    let guestProbe;
    if (base && portal.cloud) {
      // The cloud guest address is public, so a local probe would refuse it by
      // design. Verify the link format and token detection instead and report
      // the cloud route as available.
      const probeUrl = guestUrl(base, (testRoom && testRoom.qr_token) || 'a'.repeat(48), (testRoom && testRoom.room_number) || '1');
      const check = await printableGuestUrl(probeUrl, (testRoom && testRoom.qr_token) || 'a'.repeat(48));
      guestProbe = check.ok
        ? { ok: true, status: 200, cloud: true, detail: 'Nexuzy PMS Cloud guest URL verified; guest scans open through cloud relay.' }
        : { ok: false, error: check.error };
    } else if (base) {
      guestProbe = await probe(`${base}/guest-room.html`, 1500, localHosts);
    } else {
      guestProbe = { ok: false, error: 'no-url' };
    }
    const firewall = await network.firewallStatus([status.staff_port || status.port, status.guest_port_live || status.guest_port]);
    const firewallOk = !firewall.supported ? null : Boolean(firewall.enabled);
    const networkReady = lanOn || cloudOn;
    const checks = [
      { key: 'room_qr', ok: Number(property.room_qr_enabled) === 1, label: 'Room QR feature', detail: Number(property.room_qr_enabled) === 1 ? 'Enabled' : 'Disabled in hotel settings.' },
      { key: 'guest_portal', ok: Number(property.guest_portal_enabled) === 1, label: 'Guest Portal feature', detail: Number(property.guest_portal_enabled) === 1 ? 'Enabled' : 'Disabled. Guest sessions and QR scans are refused.' },
      { key: 'lan', ok: networkReady, label: 'Local Network access', detail: lanOn ? 'Enabled' : (cloudOn ? 'Local Network is off; guest QR runs through Nexuzy PMS Cloud Internet Room QR.' : 'Disabled. Guest devices cannot reach this computer.') },
      { key: 'internet_room_qr', ok: cloudOn, label: 'Nexuzy PMS Cloud Internet Room QR', detail: cloudOn ? `Active · ${cloudBase}` : 'Off. Connect cloud Internet Room QR or enable Local Network.' },
      { key: 'listener', ok: Boolean(status.guest_running) || cloudOn, label: 'Guest listener', detail: status.guest_running ? `Running on port ${status.guest_port_live}` : (cloudOn ? 'Local listener is off; guest requests arrive through Nexuzy PMS Cloud.' : 'Stopped. Check the guest port and Local Network settings.') },
      { key: 'port', ok: Boolean(status.guest_port_live) || cloudOn, label: 'Guest port', detail: cloudOn && !status.guest_port_live ? 'Cloud relay active' : `Port ${status.guest_port_live || 'unknown'}` },
      { key: 'adapter', ok: Boolean(status.primary_address) || cloudOn, label: 'Selected adapter', detail: status.primary_address ? `${status.preferred_interface || 'automatic'} · ${status.primary_address}` : (cloudOn ? 'Not needed for cloud Room QR.' : 'No private Wi-Fi/Ethernet address detected.') },
      { key: 'address', ok: Boolean(status.primary_address && network.isPrivateIp(status.primary_address)) || cloudOn, label: 'Private IP', detail: status.primary_address || (cloudOn ? 'Cloud guest URL is used.' : 'Not detected') },
      { key: 'url', ok: Boolean(base), label: 'Guest URL', detail: base || (portal.warning || 'No URL available') },
      { key: 'token', ok: qrToken.ok, label: 'QR token', detail: qrToken.detail },
      { key: 'image', ok: qrImage.ok, label: 'QR image', detail: qrImage.detail },
      { key: 'link_detection', ok: Boolean(base) && (guestProbe.ok || !portal.cloud), label: 'QR link detection', detail: base ? `Detected ${portal.cloud ? 'cloud' : 'local'} guest link: ${base}` : 'No guest link detected' },
      { key: 'route', ok: Boolean(guestProbe.ok), label: 'Guest route', detail: guestProbe.ok ? (guestProbe.cloud ? guestProbe.detail : `HTTP ${guestProbe.status}`) : `No answer (${guestProbe.error || 'unknown'})` },
      { key: 'firewall', ok: firewallOk, label: 'Firewall', detail: firewall.note },
      { key: 'session', ok: Boolean(testRoom && testRoom.qr_token && Number(testRoom.is_active) === 1), label: 'Guest session', detail: 'A guest session opens only for an occupied stay; scanning before check-in or after checkout is refused.' }
    ];
    res.json({
      success: true,
      checks,
      room_qr_enabled: Number(property.room_qr_enabled) === 1,
      guest_portal_enabled: Number(property.guest_portal_enabled) === 1,
      lan_enabled: lanOn,
      portal_cloud: Boolean(portal.cloud),
      cloud_guest_available: cloudOn,
      cloud_guest_url: cloudBase,
      guest_url: base,
      guest_port: status.guest_port_live,
      portal_warning: portal.warning,
      selected_network: {
        address: status.primary_address,
        interface: status.preferred_interface || null,
        subnets: status.subnets || []
      },
      firewall,
      generated_at: new Date().toISOString()
    });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// GET /api/v1/room-qr/:roomId
router.get('/:roomId', authenticateToken, requireRoles(...VIEW_ROLES), async (req, res) => {
  try {
    const property = await loadProperty(req.user.property_id);
    const [room] = await roomsWithQr(req.user.property_id, [req.params.roomId]);
    if (!room) return res.status(404).json({ success: false, error: 'Room not found' });
    const [decorated] = await decorate(property, [room], await guestBaseUrl(property, { address: requestAddress(req) }));
    const { qr_token, ...safe } = decorated;
    res.json({ success: true, qr: safe });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

async function generateForRooms(req, res, roomIds) {
  const property = await loadProperty(req.user.property_id);
  if (!property) return res.status(404).json({ success: false, error: 'Property not found' });
  if (Number(property.room_qr_enabled) !== 1) {
    return res.status(403).json({ success: false, error: QR_DISABLED_MESSAGE });
  }
  if (Number(property.guest_portal_enabled) !== 1) {
    return res.status(403).json({ success: false, error: 'Guest Portal is disabled. A printed QR could not open anything, so no code was generated.' });
  }
  if (!(await guestAccessAvailable(req.user.property_id))) {
    return res.status(409).json({ success: false, error: LAN_DISABLED_MESSAGE });
  }

  const base = await guestBaseUrl(property, { address: requestAddress(req) });
  if (!base) {
    return res.status(409).json({
      success: false,
      error: 'No guest portal address is available. Enable Local Network, set the guest portal LAN address, or connect Nexuzy PMS Cloud Internet Room QR before generating QR codes.'
    });
  }

  const rooms = await roomsWithQr(req.user.property_id, roomIds);
  if (!rooms.length) return res.status(404).json({ success: false, error: 'No matching rooms found' });

  const created = [];
  const skipped = [];
  await db.transaction(async (conn) => {
    for (const room of rooms) {
      if (room.qr_token) { skipped.push(room.room_number); continue; }
      const token = newQrToken();
      const id = uuidv4();
      await conn.run(
        `INSERT INTO room_qr_codes (id, property_id, room_id, qr_token, is_active, created_by)
         VALUES (?, ?, ?, ?, 1, ?)`,
        [id, req.user.property_id, room.room_id, token, req.user.id]
      );
      created.push({ room_id: room.room_id, room_number: room.room_number, portal_url: guestUrl(base, token, room.room_number) });
    }
  });

  await logAudit({
    propertyId: req.user.property_id,
    userId: req.user.id,
    action: 'GENERATE_ROOM_QR',
    entityType: 'room_qr',
    details: { created: created.map(r => r.room_number), skipped, portal_base_url: base },
    req
  });

  res.json({
    success: true,
    message: `${created.length} room QR code(s) generated${skipped.length ? `; ${skipped.length} already existed` : ''}.`,
    created,
    skipped
  });
}

// POST /api/v1/room-qr/generate
router.post('/generate', authenticateToken, requireRoles(...MANAGE_ROLES), requireRoomQr, async (req, res) => {
  try {
    const raw = req.body.room_ids || (req.body.room_id ? [req.body.room_id] : []);
    const roomIds = (Array.isArray(raw) ? raw : []).map(String).filter(Boolean);
    if (!roomIds.length) return res.status(400).json({ success: false, error: 'Select at least one room' });
    await generateForRooms(req, res, roomIds);
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// POST /api/v1/room-qr/generate-all
router.post('/generate-all', authenticateToken, requireRoles(...MANAGE_ROLES), requireRoomQr, async (req, res) => {
  try {
    const missing = await roomsWithQr(req.user.property_id);
    await generateForRooms(req, res, missing.map(r => r.room_id));
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// PATCH /api/v1/room-qr/:roomId — enable or disable guest access
router.patch('/:roomId', authenticateToken, requireRoles(...MANAGE_ROLES), requireRoomQr, async (req, res) => {
  try {
    const qr = await db.get(
      'SELECT * FROM room_qr_codes WHERE room_id = ? AND property_id = ?',
      [req.params.roomId, req.user.property_id]
    );
    if (!qr) return res.status(404).json({ success: false, error: 'This room has no QR code yet' });
    const isActive = req.body.is_active ? 1 : 0;
    await db.transaction(async (conn) => {
      await conn.run('UPDATE room_qr_codes SET is_active = ? WHERE id = ?', [isActive, qr.id]);
      if (!isActive) {
        // Disabling a QR also ends any guest sessions opened from it.
        await conn.run(
          "UPDATE guest_sessions SET status = 'revoked', revoked_at = CURRENT_TIMESTAMP, revoked_by = ? WHERE property_id = ? AND room_id = ? AND status = 'active'",
          [req.user.id, req.user.property_id, qr.room_id]
        );
      }
    });
    await logAudit({
      propertyId: req.user.property_id,
      userId: req.user.id,
      action: isActive ? 'ENABLE_ROOM_QR' : 'DISABLE_ROOM_QR',
      entityType: 'room_qr',
      entityId: qr.id,
      beforeValue: { is_active: qr.is_active },
      afterValue: { is_active: isActive },
      req
    });
    res.json({ success: true, message: isActive ? 'Guest QR access enabled' : 'Guest QR access disabled', is_active: isActive });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// POST /api/v1/room-qr/:roomId/regenerate — replaces the printed QR permanently
router.post('/:roomId/regenerate', authenticateToken, requireRoles(...MANAGE_ROLES), requireRoomQr, async (req, res) => {
  try {
    const property = await loadProperty(req.user.property_id);
    if (!(await guestAccessAvailable(req.user.property_id))) {
      return res.status(409).json({ success: false, error: LAN_DISABLED_MESSAGE });
    }
    const qr = await db.get(
      `SELECT q.*, r.room_number FROM room_qr_codes q
       JOIN rooms r ON q.room_id = r.id
       WHERE q.room_id = ? AND q.property_id = ?`,
      [req.params.roomId, req.user.property_id]
    );
    if (!qr) return res.status(404).json({ success: false, error: 'Generate a QR for this room first' });

    const base = await guestBaseUrl(property, { address: requestAddress(req) });
    if (!base) return res.status(409).json({ success: false, error: 'No guest portal address is configured. Enable Local Network or connect Nexuzy PMS Cloud Internet Room QR.' });

    const token = newQrToken();
    await db.transaction(async (conn) => {
      await conn.run(
        `UPDATE room_qr_codes
         SET qr_token = ?, is_active = 1, generated_at = CURRENT_TIMESTAMP, rotated_at = CURRENT_TIMESTAMP
         WHERE id = ?`,
        [token, qr.id]
      );
      // Printed old posters must stop working immediately.
      await conn.run(
        "UPDATE guest_sessions SET status = 'revoked', revoked_at = CURRENT_TIMESTAMP WHERE property_id = ? AND room_id = ? AND status = 'active'",
        [req.user.property_id, qr.room_id]
      );
    });

    await logAudit({
      propertyId: req.user.property_id,
      userId: req.user.id,
      action: 'REGENERATE_ROOM_QR',
      entityType: 'room_qr',
      entityId: qr.id,
      details: { room_number: qr.room_number },
      req
    });

    res.json({
      success: true,
      message: `QR regenerated for Room ${qr.room_number}. Replace the printed poster.`,
      portal_url: guestUrl(base, token, qr.room_number),
      is_active: 1
    });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

async function posterRows(propertyId, roomIds) {
  const rooms = await roomsWithQr(propertyId, roomIds);
  return rooms.filter(r => r.qr_token);
}

// GET /api/v1/room-qr/:roomId/poster?format=png|pdf
router.get('/:roomId/poster', authenticateToken, requireRoles(...VIEW_ROLES), requireRoomQr, async (req, res) => {
  try {
    const property = await loadProperty(req.user.property_id);
    if (!(await guestAccessAvailable(req.user.property_id))) {
      return res.status(409).json({ success: false, error: LAN_DISABLED_MESSAGE });
    }
    if (Number(property.guest_portal_enabled) !== 1) {
      return res.status(403).json({ success: false, error: 'Guest Portal is disabled. Printed QR codes are not available.' });
    }
    const [room] = await posterRows(req.user.property_id, [req.params.roomId]);
    if (!room) return res.status(404).json({ success: false, error: 'This room has no QR code yet' });

    const base = await guestBaseUrl(property, { address: requestAddress(req) });
    if (!base) return res.status(409).json({ success: false, error: 'No guest portal address is configured. Enable Local Network or connect Nexuzy PMS Cloud Internet Room QR.' });
    const url = guestUrl(base, room.qr_token, room.room_number);
    const check = await printableGuestUrl(url, room.qr_token);
    if (!check.ok) return res.status(409).json({ success: false, error: check.error });

    const format = String(req.query.format || 'pdf').toLowerCase();
    if (format === 'png') {
      const buffer = await qrPngBuffer(url, 1400);
      res.setHeader('Content-Type', 'image/png');
      res.setHeader('Content-Disposition', `attachment; filename="room-${room.room_number}-qr.png"`);
      return res.send(buffer);
    }

    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `inline; filename="room-${room.room_number}-qr-poster.pdf"`);
    await streamPosterPdf(res, property, [{ ...room, portal_base_url: base }], await posterOptions(req));
  } catch (err) {
    if (!res.headersSent) res.status(500).json({ success: false, error: err.message });
  }
});

// POST /api/v1/room-qr/posters/pdf — printable batch of A4 posters
router.post('/posters/pdf', authenticateToken, requireRoles(...VIEW_ROLES), requireRoomQr, async (req, res) => {
  try {
    const property = await loadProperty(req.user.property_id);
    if (!(await guestAccessAvailable(req.user.property_id))) {
      return res.status(409).json({ success: false, error: LAN_DISABLED_MESSAGE });
    }
    if (Number(property.guest_portal_enabled) !== 1) {
      return res.status(403).json({ success: false, error: 'Guest Portal is disabled. Printed QR codes are not available.' });
    }
    const requested = Array.isArray(req.body.room_ids) ? req.body.room_ids.map(String) : null;
    const rooms = await posterRows(req.user.property_id, requested && requested.length ? requested : null);
    if (!rooms.length) return res.status(404).json({ success: false, error: 'No generated room QR codes to print' });

    const base = await guestBaseUrl(property, { address: requestAddress(req) });
    if (!base) return res.status(409).json({ success: false, error: 'No guest portal address is configured. Enable Local Network or connect Nexuzy PMS Cloud Internet Room QR.' });
    const options = await posterOptions(req);
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', 'inline; filename="nexuzy-room-qr-posters.pdf"');
    await streamPosterPdf(res, property, rooms.map(room => ({ ...room, portal_base_url: base })), options);

    await logAudit({
      propertyId: req.user.property_id,
      userId: req.user.id,
      action: 'DOWNLOAD_ROOM_QR_POSTERS',
      entityType: 'room_qr',
      details: {
        rooms: rooms.map(r => r.room_number),
        networks: options.networks,
        network_codes: options.bases.map(row => row.address)
      },
      req
    });
  } catch (err) {
    if (!res.headersSent) res.status(500).json({ success: false, error: err.message });
  }
});

module.exports = router;
