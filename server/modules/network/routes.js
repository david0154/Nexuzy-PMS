const express = require('express');
const router = express.Router();
const { v4: uuidv4 } = require('uuid');
const QRCode = require('qrcode');
const db = require('../../config/database');
const { authenticateToken, requireRoles } = require('../../middleware/auth');
const { logAudit } = require('../../middleware/audit');
const network = require('./service');
const dnsStatus = require('./dns');
const tlsCert = require('../../services/tls');
const guestService = require('./guest-service');

const DEVICE_TYPES = ['staff', 'kds', 'reception', 'service', 'housekeeping', 'manager', 'guest'];
const HOSTNAME_PATTERN = /^[a-z0-9]([a-z0-9.-]{0,251}[a-z0-9])?$/;

function cleanHostname(value) {
  let text = String(value || '').trim().toLowerCase();
  if (text.startsWith('https://')) text = text.slice(8);
  else if (text.startsWith('http://')) text = text.slice(7);
  const slash = text.indexOf('/');
  return slash === -1 ? text : text.slice(0, slash);
}

// The browser that opens the QR panel already knows which of this computer's
// private addresses reaches it. Prefer that one over a guessed adapter.
function privateRequestAddress(req) {
  const host = String((req && req.hostname) || '').trim();
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(host) && network.isPrivateIp(host) && !network.isLoopback(host)) return host;
  return null;
}

// GET /api/v1/network/status
router.get('/status', authenticateToken, async (req, res) => {
  try {
    const status = await network.status();
    res.json({ success: true, ...status });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// GET /api/v1/network/dns — local hostname resolution and Technitium guidance
router.get('/dns', authenticateToken, requireRoles('admin', 'general_manager'), async (req, res) => {
  try {
    const dns = await dnsStatus.dnsStatus();
    const ports = await dnsStatus.servicePorts();
    res.json({ success: true, ...dns, services: ports });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// GET /api/v1/network/devices — registered devices plus observed active sessions
router.get('/devices', authenticateToken, requireRoles('admin', 'general_manager', 'front_desk'), async (req, res) => {
  try {
    const devices = await db.all(
      'SELECT * FROM lan_devices WHERE property_id = ? ORDER BY last_seen DESC, created_at DESC',
      [req.user.property_id]
    );
    const sessions = await db.all(
      `SELECT s.id, s.username, s.device_label, s.ip_address, s.last_seen_at, s.is_active,
              u.full_name, u.role
       FROM lan_sessions s LEFT JOIN users u ON s.user_id = u.id
       WHERE s.property_id = ? AND s.is_active = 1
       ORDER BY s.last_seen_at DESC`,
      [req.user.property_id]
    );
    res.json({ success: true, devices, active_sessions: sessions });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// POST /api/v1/network/devices/register
router.post('/devices/register', authenticateToken, requireRoles('admin', 'general_manager'), async (req, res) => {
  try {
    const name = String(req.body.device_name || '').trim();
    if (!name) return res.status(400).json({ success: false, error: 'Device name is required' });
    const deviceType = DEVICE_TYPES.includes(String(req.body.device_type)) ? String(req.body.device_type) : 'staff';
    const ip = String(req.body.ip_address || '').trim() || null;
    const mac = String(req.body.mac_address || '').trim().slice(0, 32) || null;
    const role = req.body.assigned_role ? String(req.body.assigned_role).trim() : null;
    const id = uuidv4();
    await db.run(
      `INSERT INTO lan_devices
       (id, property_id, device_name, device_type, ip_address, mac_address, assigned_role, authorization_status, last_seen)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'authorized', CURRENT_TIMESTAMP)`,
      [id, req.user.property_id, name.slice(0, 120), deviceType, ip, mac, role]
    );
    await logAudit({
      propertyId: req.user.property_id, userId: req.user.id,
      action: 'REGISTER_LAN_DEVICE', entityType: 'lan_device', entityId: id,
      details: { name, deviceType, ip }, req
    });
    res.json({ success: true, message: 'Device registered', id });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// PATCH /api/v1/network/devices/:id — rename, retype or reassign a role
router.patch('/devices/:id', authenticateToken, requireRoles('admin', 'general_manager'), async (req, res) => {
  try {
    const device = await db.get('SELECT * FROM lan_devices WHERE id = ? AND property_id = ?', [req.params.id, req.user.property_id]);
    if (!device) return res.status(404).json({ success: false, error: 'Device not found' });
    const updates = [];
    const params = [];
    if (req.body.device_name !== undefined) {
      const name = String(req.body.device_name).trim();
      if (!name) return res.status(400).json({ success: false, error: 'Device name cannot be empty' });
      updates.push('device_name = ?');
      params.push(name.slice(0, 120));
    }
    if (req.body.device_type !== undefined) {
      if (!DEVICE_TYPES.includes(String(req.body.device_type))) {
        return res.status(400).json({ success: false, error: `Device type must be one of: ${DEVICE_TYPES.join(', ')}` });
      }
      updates.push('device_type = ?');
      params.push(String(req.body.device_type));
    }
    if (req.body.assigned_role !== undefined) {
      updates.push('assigned_role = ?');
      params.push(req.body.assigned_role ? String(req.body.assigned_role).trim() : null);
    }
    if (req.body.ip_address !== undefined) {
      updates.push('ip_address = ?');
      params.push(String(req.body.ip_address || '').trim() || null);
    }
    if (!updates.length) return res.status(400).json({ success: false, error: 'Nothing to update' });
    params.push(req.params.id, req.user.property_id);
    await db.run(`UPDATE lan_devices SET ${updates.join(', ')}, updated_at = CURRENT_TIMESTAMP WHERE id = ? AND property_id = ?`, params);
    res.json({ success: true, message: 'Device updated' });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// POST /api/v1/network/devices/:id/revoke — revoke authorization and sign out its sessions
router.post('/devices/:id/revoke', authenticateToken, requireRoles('admin', 'general_manager'), async (req, res) => {
  try {
    const device = await db.get('SELECT * FROM lan_devices WHERE id = ? AND property_id = ?', [req.params.id, req.user.property_id]);
    if (!device) return res.status(404).json({ success: false, error: 'Device not found' });
    await db.run("UPDATE lan_devices SET authorization_status = 'revoked', updated_at = CURRENT_TIMESTAMP WHERE id = ?", [device.id]);
    let revoked = 0;
    if (device.ip_address) {
      const rows = await db.all(
        'SELECT id FROM lan_sessions WHERE property_id = ? AND ip_address = ? AND is_active = 1',
        [req.user.property_id, device.ip_address]
      );
      for (const row of rows) {
        await db.run('UPDATE lan_sessions SET is_active = 0, revoked_at = CURRENT_TIMESTAMP, revoked_by = ? WHERE id = ?', [req.user.id, row.id]);
      }
      revoked = rows.length;
    }
    await logAudit({
      propertyId: req.user.property_id, userId: req.user.id,
      action: 'REVOKE_LAN_DEVICE', entityType: 'lan_device', entityId: device.id,
      details: { ip: device.ip_address, revoked_sessions: revoked }, req
    });
    res.json({ success: true, message: `Device revoked${revoked ? ` and ${revoked} session(s) signed out` : ''}.` });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// POST /api/v1/network/devices/:id/disable — keep the record but stop use
router.post('/devices/:id/disable', authenticateToken, requireRoles('admin', 'general_manager'), async (req, res) => {
  try {
    const device = await db.get('SELECT * FROM lan_devices WHERE id = ? AND property_id = ?', [req.params.id, req.user.property_id]);
    if (!device) return res.status(404).json({ success: false, error: 'Device not found' });
    await db.run("UPDATE lan_devices SET authorization_status = 'disabled', updated_at = CURRENT_TIMESTAMP WHERE id = ?", [device.id]);
    if (device.ip_address) {
      await db.run(
        'UPDATE lan_sessions SET is_active = 0, revoked_at = CURRENT_TIMESTAMP, revoked_by = ? WHERE property_id = ? AND ip_address = ? AND is_active = 1',
        [req.user.id, req.user.property_id, device.ip_address]
      );
    }
    res.json({ success: true, message: 'Device disabled' });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// GET /api/v1/network/devices/:id/history — connection history observed for this IP
router.get('/devices/:id/history', authenticateToken, requireRoles('admin', 'general_manager'), async (req, res) => {
  try {
    const device = await db.get('SELECT * FROM lan_devices WHERE id = ? AND property_id = ?', [req.params.id, req.user.property_id]);
    if (!device) return res.status(404).json({ success: false, error: 'Device not found' });
    const history = device.ip_address
      ? await db.all(
        `SELECT s.id, s.username, s.ip_address, s.created_at, s.last_seen_at, s.is_active,
                s.revoked_at, u.full_name
         FROM lan_sessions s LEFT JOIN users u ON s.user_id = u.id
         WHERE s.property_id = ? AND s.ip_address = ?
         ORDER BY s.created_at DESC LIMIT 100`,
        [req.user.property_id, device.ip_address]
      )
      : [];
    res.json({ success: true, device, history });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// GET /api/v1/network/diagnostics — actionable LAN troubleshooting
router.get('/diagnostics', authenticateToken, requireRoles('admin', 'general_manager'), async (req, res) => {
  try {
    const result = await network.diagnostics();
    res.json({ success: true, ...result });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// GET /api/v1/network/firewall — is the Windows rule open for THIS node.exe?
router.get('/firewall', authenticateToken, requireRoles('admin', 'general_manager'), async (req, res) => {
  try {
    const status = await network.status();
    const firewall = await network.firewallStatus([status.staff_port || status.port, status.guest_port_live || status.guest_port]);
    res.json({ success: true, ...firewall });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// POST /api/v1/network/firewall/repair — rebuild the rule for the running node.exe
router.post('/firewall/repair', authenticateToken, requireRoles('admin'), async (req, res) => {
  try {
    // Pass the live ports so the repair also creates path-independent port
    // rules: a program rule aimed at the wrong node.exe blocks every phone.
    const live = await network.status();
    const result = await network.repairFirewall([live.staff_port || live.port, live.guest_port_live || live.guest_port]);
    res.json({ success: true, ...result });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// PATCH /api/v1/network/config — explicit LAN enable/disable and port
router.patch('/config', authenticateToken, requireRoles('admin'), async (req, res) => {
  try {
    const updates = {};
    if (req.body.enabled !== undefined) updates.enabled = Boolean(req.body.enabled);

    const staffPortInput = req.body.staff_port !== undefined ? req.body.staff_port : req.body.port;
    if (staffPortInput !== undefined) {
      const port = Number(staffPortInput);
      if (!Number.isInteger(port) || port < 1024 || port > 65535) {
        return res.status(400).json({ success: false, error: 'Staff port must be an integer between 1024 and 65535' });
      }
      updates.staff_port = port;
      updates.port = port;
    }

    if (req.body.guest_port !== undefined) {
      const guestPort = Number(req.body.guest_port);
      if (!Number.isInteger(guestPort) || guestPort < 1024 || guestPort > 65535) {
        return res.status(400).json({ success: false, error: 'Guest port must be an integer between 1024 and 65535' });
      }
      updates.guest_port = guestPort;
    }

    for (const [key, label] of [['staff_hostname', 'Staff hostname'], ['guest_hostname', 'Guest hostname'], ['local_domain', 'Local DNS zone']]) {
      if (req.body[key] === undefined) continue;
      const value = cleanHostname(req.body[key]);
      if (!value || !HOSTNAME_PATTERN.test(value)) {
        return res.status(400).json({ success: false, error: `${label} must be a valid hostname such as pms.hotel.nexuzy` });
      }
      updates[key] = value;
    }

    const localAddresses = network.lanAddresses().map(item => item.address);
    for (const key of ['server_ip', 'dns_server_ip']) {
      if (req.body[key] !== undefined) {
        const value = String(req.body[key] || '').trim();
        if (value && !/^\d{1,3}(\.\d{1,3}){3}$/.test(value)) {
          return res.status(400).json({ success: false, error: `${key === 'server_ip' ? 'Server' : 'DNS server'} IP must be a valid IPv4 address` });
        }
        if (value && localAddresses.length && !localAddresses.includes(value)) {
          return res.status(400).json({
            success: false,
            error: `${value} is not an address of this computer. Detected: ${localAddresses.join(', ')}`
          });
        }
        updates[key] = value;
      }
    }

    // Selecting Wi-Fi or Ethernet makes the chosen adapter the single source of
    // truth for staff URLs, guest URLs, DNS records and room QR codes.
    let interfaceWarning = null;
    if (req.body.preferred_interface !== undefined) {
      const adapter = String(req.body.preferred_interface || '').trim();
      updates.preferred_interface = adapter;
      if (adapter) {
        const live = await network.status();
        const found = (live.addresses || []).find(item => item.interface === adapter);
        if (!found) {
          return res.status(400).json({
            success: false,
            error: `Adapter "${adapter}" has no private IPv4 address right now. Connect it, then refresh.`
          });
        }
        if (found.has_gateway === false) {
          // A gateway-less adapter is a second router or switch cabled to this
          // computer. Its devices reach this address directly over that cable,
          // so the choice is honoured with an explanation instead of refused.
          interfaceWarning = `${found.interface} (${found.address}) has no default gateway. Nexuzy PMS now uses it because devices connected to that router or switch reach it directly. Devices on another network must scan the QR card for their own address.`;
        }
        if (updates.server_ip === undefined) updates.server_ip = found.address;
        if (updates.dns_server_ip === undefined) updates.dns_server_ip = found.address;
      }
    }

    if (req.body.automatic_health_check !== undefined) updates.automatic_health_check = Boolean(req.body.automatic_health_check);
    if (req.body.monitoring_interval_seconds !== undefined) {
      const seconds = Number(req.body.monitoring_interval_seconds);
      if (!Number.isFinite(seconds) || seconds < 5 || seconds > 600) {
        return res.status(400).json({ success: false, error: 'Monitoring interval must be between 5 and 600 seconds' });
      }
      updates.monitoring_interval_seconds = seconds;
    }

    if (req.body.https_enabled !== undefined && req.body.https_enabled) {
      return res.status(400).json({
        success: false,
        error: 'HTTPS mode is not available in this build. Keep LAN sharing on a trusted private network or place a reviewed reverse proxy with a trusted certificate in front of the host.'
      });
    }
    updates.https_enabled = false;

    const before = await network.getConfig(true);
    const config = await network.saveConfig(updates);

    let rebind = null;
    if (updates.staff_port && updates.staff_port !== network.getPort()) {
      try {
        rebind = await network.restartOnPort(req.app, updates.staff_port);
      } catch (err) {
        await network.saveConfig({ staff_port: before.staff_port, port: before.staff_port });
        return res.status(err.code === 'PORT_IN_USE' ? 409 : 500).json({
          success: false,
          error: err.message,
          port: network.getPort()
        });
      }
    }

    // The guest portal is a separate listener; restart it when its port changes.
    // Automated tests start their own guest listener, so they are not bound here.
    let guestRebind = null;
    const desiredGuestPort = updates.guest_port || before.guest_port;
    const autoManageGuest = process.env.NODE_ENV !== 'test';
    // LAN off closes the guest listener; LAN on opens it again on the saved
    // port. Neither action touches the staff listener or the hotel database.
    if (autoManageGuest && config.enabled === false && guestService.isRunning()) {
      await guestService.stop();
      network.setGuestRuntime({ running: false, port: null, error: 'Local Network access is disabled.' });
    } else if (autoManageGuest && config.enabled
      && (!guestService.isRunning() || desiredGuestPort !== guestService.getPort())) {
      try {
        if (guestService.isRunning()) await guestService.stop();
        const { createGuestApp } = require('../../guest-app');
        guestRebind = await guestService.start(createGuestApp(), desiredGuestPort);
        network.setGuestRuntime({ running: true, port: guestRebind.port, error: null });
      } catch (err) {
        network.setGuestRuntime({ running: false, port: null, error: err.message });
        return res.status(409).json({ success: false, error: `Could not start the guest portal on port ${desiredGuestPort}: ${err.message}` });
      }
    } else if (autoManageGuest && config.enabled === false) {
      network.setGuestRuntime({ running: false, port: null, error: 'Local Network access is disabled.' });
    }
    // Keep the DNS records and the saved guest URL in step with the address the
    // hotel just selected. Without this, hostnames and printed QR codes would
    // keep pointing at the previous network.
    const chosenIp = updates.server_ip || updates.dns_server_ip;
    if (chosenIp) {
      try {
        await require('../dns/store').setDefaultARecords(chosenIp);
      } catch (dnsError) { /* DNS may not be configured yet */ }
      try {
        await require('../../services/roomqr').autoConfigureGuestUrl();
      } catch (qrError) { /* no property row yet */ }
    }

    // The guest listener is started once by the server bootstrap. A settings
    // change never creates an untracked listener (especially inside tests); it
    // only restarts an already running one.

    await logAudit({
      propertyId: req.user.property_id,
      userId: req.user.id,
      action: updates.enabled === false ? 'DISABLE_LAN_ACCESS' : 'UPDATE_LAN_CONFIG',
      entityType: 'network',
      beforeValue: { enabled: before.enabled, port: before.port, staff_hostname: before.staff_hostname, guest_hostname: before.guest_hostname },
      afterValue: { enabled: config.enabled, port: network.getPort(), staff_hostname: config.staff_hostname, guest_hostname: config.guest_hostname },
      req
    });

    const status = await network.status();
    const staffTarget = status.staff_lan_url || `http://${config.staff_hostname}:${network.getPort()}`;
    const guestTarget = status.guest_lan_url || `http://${config.guest_hostname}:${config.guest_port}`;
    res.json({
      success: true,
      message: config.enabled
        ? `Staff: ${staffTarget} · Guest: ${guestTarget}${status.preferred_interface ? ` · using ${status.preferred_interface} (${status.server_ip})` : ''}`
        : 'Local network access disabled. Only this computer can connect.',
      ...status,
      interface_warning: interfaceWarning,
      rebound: Boolean(rebind),
      guest_rebound: Boolean(guestRebind)
    });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// GET /api/v1/network/qr — QR for the selected/advertised LAN URL
//
// A phone that scans a poster uses the router's DNS, not this server's, so a
// QR code must carry the reachable private address (works on any router). The
// hostname is still returned as an alternate for networks that use the
// built-in DNS server.
// POST /api/v1/network/https — switch the staff listener between HTTP and HTTPS.
// The certificate is generated here (no OpenSSL needed) and covers this
// computer's current addresses, so a new DHCP lease does not break every phone.
router.post('/https', authenticateToken, requireRoles('admin'), async (req, res) => {
  try {
    const enabled = req.body.enabled === true || req.body.enabled === 'true';
    const config = await network.getConfig(true);

    if (enabled) {
      tlsCert.ensureCertificate({
        commonName: config.staff_hostname || 'Nexuzy PMS',
        extraNames: [config.staff_hostname, config.server_ip, config.dns_server_ip].filter(Boolean)
      });
    }

    await network.saveConfig({ https_enabled: enabled });
    try {
      await network.restartOnPort(req.app, config.staff_port || config.port);
    } catch (bindErr) {
      // Keep the saved setting honest with what is actually listening.
      await network.saveConfig({ https_enabled: !enabled });
      await network.restartOnPort(req.app, config.staff_port || config.port);
      return res.status(409).json({ success: false, error: bindErr.message });
    }

    const status = await network.status();
    const url = status.staff_lan_url || status.local_url;

    await logAudit({
      propertyId: req.user.property_id,
      userId: req.user.id,
      action: enabled ? 'ENABLE_LAN_HTTPS' : 'DISABLE_LAN_HTTPS',
      entityType: 'network',
      entityId: null,
      details: { port: status.staff_port, active: status.https_active },
      req
    });

    res.json({
      success: true,
      message: enabled
        ? `HTTPS is on. Open ${url} and accept the certificate warning once on each staff device.`
        : `HTTPS is off. Staff devices use ${url} again.`,
      status
    });
  } catch (err) {
    res.status(500).json({ success: false, error: `Could not switch HTTPS: ${err.message}` });
  }
});

router.get('/qr', authenticateToken, async (req, res) => {
  try {
    const status = await network.status();
    const staffPort = status.staff_port || status.port;
    // Staff links must follow the live listener. With HTTPS on, an http:// staff
    // QR or URL lands on the TLS port and fails on every device, while the guest
    // portal (always http) keeps working.
    const staffScheme = (status.https_active === true || status.security_mode === 'https') ? 'https' : 'http';
    const guestPort = status.guest_port_live || status.guest_port || 3030;
    const requestedAddress = req.query.address ? String(req.query.address) : privateRequestAddress(req);
    const advertised = requestedAddress
      ? status.addresses.find(a => a.address === requestedAddress)
      : null;
    if (req.query.address && !advertised) {
      return res.status(400).json({ success: false, error: 'That address is not an advertised private LAN address' });
    }
    const addressOptions = (status.addresses || []).map(item => ({
      interface: item.interface,
      address: item.address,
      staff_url: `${staffScheme}://${item.address}:${staffPort}`,
      guest_url: `http://${item.address}:${guestPort}`
    }));

    let target;
    let alternate = null;
    let warning = null;
    if (req.query.kind) {
      const kind = String(req.query.kind);
      if (kind === 'guest') {
        target = advertised
          ? `http://${advertised.address}:${guestPort}`
          : (status.guest_lan_url || `http://${status.guest_hostname}:${guestPort}`);
        alternate = `http://${status.guest_hostname}:${guestPort}`;
        if (!status.guest_running) {
          warning = `The guest portal listener is not running on port ${guestPort}. Opening the room link on the staff port also works.`;
        }
      } else if (kind === 'staff') {
        target = advertised
          ? `${staffScheme}://${advertised.address}:${staffPort}`
          : (status.staff_lan_url || status.staff_url || `${staffScheme}://${status.staff_hostname}:${staffPort}`);
        alternate = `${staffScheme}://${status.staff_hostname}:${staffPort}`;
        if (!status.enabled) {
          warning = 'LAN sharing is off, so other devices will be refused even if the QR opens the sign-in page.';
        }
      } else {
        return res.status(400).json({ success: false, error: 'kind must be staff or guest' });
      }
    } else {
      target = advertised ? `${staffScheme}://${advertised.address}:${staffPort}` : (status.lan_url || status.staff_url);
    }

    const dataUrl = await QRCode.toDataURL(target, {
      margin: 1,
      width: 260,
      color: { dark: '#0f172a', light: '#ffffff' }
    });
    res.json({
      success: true,
      url: target,
      alternate_url: alternate,
      warning,
      data_url: dataUrl,
      address: advertised ? advertised.address : status.primary_address || null,
      addresses: addressOptions
    });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

module.exports = router;
