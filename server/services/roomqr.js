// Permanent room QR identities and printable A4 posters.
//
// The QR token identifies a room, never a guest. A guest session created after
// scanning is a separate, stay-bound credential.

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const QRCode = require('qrcode');
const PDFDocument = require('pdfkit');
const network = require('../modules/network/service');
const db = require('../config/database');
const cloudConfig = require('./cloud/config');

const DATA_DIR = process.env.DB_PATH
  ? path.dirname(process.env.DB_PATH)
  : path.join(__dirname, '..', '..', 'data');

function newQrToken() {
  return crypto.randomBytes(24).toString('hex');
}

// Remove trailing slashes without a regular expression. The input is a saved
// or detected URL, so a plain loop keeps the work linear and bounded.
function trimTrailingSlashes(value) {
  let text = String(value === null || value === undefined ? '' : value);
  while (text.endsWith('/')) text = text.slice(0, -1);
  return text;
}

function isLoopbackHost(value) {
  return /^(https?:\/\/)?(localhost|127\.|\[::1\])/i.test(String(value || ''));
}

async function localAddresses() {
  try {
    const status = await network.status();
    return (status.addresses || []).map(a => a.address);
  } catch (err) {
    return [];
  }
}

function parseGuestUrl(value) {
  try {
    return new URL(/^https?:\/\//i.test(value) ? value : `http://${value}`);
  } catch (err) {
    return null;
  }
}

function savedPortOf(parsed) {
  if (parsed.port) return Number(parsed.port);
  return parsed.protocol === 'https:' ? 443 : 80;
}

async function guestPortalInfo(property, options = {}) {
  const config = await network.getConfig(true);
  const status = await network.status();
  // Internet Room QR: when the hotel turns this switch on, printed room QR
  // codes point at the verified cloud guest address (custom domain or
  // guest.nexuzy.in). Local QR stays the default when the switch is off.
  const cloudGuestBase = await cloudConfig.getCloudGuestBase(property && property.id).catch(() => null);
  if (cloudGuestBase) {
    return {
      base_url: trimTrailingSlashes(cloudGuestBase),
      configured: cloudGuestBase,
      warning: null,
      cloud: true
    };
  }
  // Use the port the guest listener actually owns; a saved setting can differ
  // while a change is applied or when the listener fell back.
  const guestPort = Number(status.guest_port_live)
    || Number(status.guest_service && status.guest_service.running ? status.guest_service.port : 0)
    || Number(config.guest_port)
    || 3030;
  const guestRunning = Boolean(status.guest_running || (status.guest_service && status.guest_service.running));
  const hostnameUrl = `http://${config.guest_hostname}:${guestPort}`;
  const configured = String((property && property.lan_guest_url) || '').trim() || String(process.env.NEXUZY_GUEST_BASE_URL || '').trim();
  const allowLoopback = process.env.NODE_ENV === 'test' || Boolean(process.env.NEXUZY_ALLOW_LOOPBACK_GUEST_URL);
  let warning = null;

  // A hotel computer can sit on two private networks (for example 192.168.1.x
  // and 192.168.0.x). A QR code must point at the network the guest phones are
  // actually on, so an explicitly requested address always wins.
  const preferred = String((options && options.address) || '').trim();
  const lanCandidates = (status.guest_lan_urls || [])
    .filter(item => item && item.url && !isLoopbackHost(item.url));
  if (preferred) {
    const match = lanCandidates.find(item => item.address === preferred);
    if (match) {
      return {
        base_url: trimTrailingSlashes(match.url),
        configured: configured || null,
        warning: guestRunning
          ? null
          : `The guest portal listener is not running on port ${guestPort}. The room page still opens on the staff port.`,
        via_ip: true,
        address: preferred
      };
    }
  }

  if (configured) {
    const parsed = parseGuestUrl(configured);
    if (!parsed) {
      warning = 'The saved guest portal address is not a valid URL. The detected Wi-Fi address is used instead.';
    } else {
      const host = parsed.hostname;
      const isIp = /^\d{1,3}(\.\d{1,3}){3}$/.test(host);
      const isLocalName = !isIp && /\.(nexuzy|local|lan|internal)$/i.test(host);
      const savedPort = savedPortOf(parsed);
      if (isLoopbackHost(configured) && !allowLoopback) {
        warning = 'The saved guest address is localhost. Guests cannot scan it; the detected Wi-Fi address is used instead.';
      } else if (isLocalName && !allowLoopback) {
        warning = 'The saved guest address uses a local hostname. Phones with normal router DNS cannot open it, so the live hotel IP address is used instead.';
      } else if (isIp && !allowLoopback) {
        const locals = await localAddresses();
        if (locals.length && !locals.includes(host)) {
          warning = `The saved guest address ${host} is not an address of this computer. The current hotel network address is used instead. Update Settings to remove this warning.`;
        } else if (status.primary_address && host !== status.primary_address) {
          // Automatic workflow: the saved address belongs to another adapter
          // (for example old Ethernet while Wi-Fi is now live). Follow the live
          // hotel network so every printed QR uses one current address.
          warning = `The saved guest address ${host} is another adapter of this computer. The live hotel address ${status.primary_address} is used instead.`;
        }
      }
      if (!warning && savedPort !== guestPort) {
        // The usual breakage: the guest address was saved with the staff port,
        // so the printed QR opened a port that serves no room page at all.
        return {
          base_url: `http://${host}:${guestPort}`,
          configured,
          warning: `The saved guest address used port ${savedPort}, but the guest portal runs on port ${guestPort}. QR codes now use port ${guestPort}; update Settings to clear this notice.`,
          corrected_port: guestPort
        };
      }
      if (!warning) return { base_url: trimTrailingSlashes(configured), configured, warning: null };
    }
  }

  const portalWarning = guestRunning
    ? null
    : `The guest portal listener is not running on port ${guestPort}. Room links still open on the staff port, but fix the guest port for the poster URL to be exact.`;

  // Prefer the private LAN address: any router hands it out, while the hotel
  // hostname resolves only on devices that use the built-in DNS server.
  try {
    const candidates = [...new Set([
      status.guest_lan_url,
      ...lanCandidates.map(item => item.url)
    ].filter(Boolean))].filter(url => !isLoopbackHost(url));
    if (candidates.length) {
      const chosen = trimTrailingSlashes(candidates[0]);
      const address = (chosen.match(/\/\/(\d{1,3}(?:\.\d{1,3}){3}):/) || [])[1] || null;
      return {
        base_url: chosen,
        configured: configured || null,
        warning: [warning, portalWarning].filter(Boolean).join(' ') || null,
        via_ip: true,
        address
      };
    }
  } catch (err) {
    // Fall through to the hostname and the explicit error below.
  }

  if (guestRunning) {
    return {
      base_url: hostnameUrl,
      configured: hostnameUrl,
      warning: 'No private LAN address was detected. QR codes use the guest hostname, which only works on devices that use this server as their DNS server.',
      via_hostname: true
    };
  }

  return {
    base_url: null,
    configured: configured || null,
    warning: 'No private LAN address is available. Connect this computer to the hotel Wi-Fi/Ethernet and make sure the guest portal is running.'
  };
}

// Keeps the saved guest portal address aligned with the live network so a
// router change or a stale staff-port URL does not break printed posters.
async function autoConfigureGuestUrl() {
  const status = await network.status();
  const guestPort = Number(status.guest_port_live) || Number(status.guest_port) || 3030;
  const target = status.guest_lan_url;
  if (!target) return { updated: 0, target: null };
  const locals = (status.addresses || []).map(item => item.address);
  let rows = [];
  try {
    rows = await db.all('SELECT id, lan_guest_url FROM properties');
  } catch (err) {
    return { updated: 0, target };
  }
  let updated = 0;
  for (const row of rows) {
    const saved = String(row.lan_guest_url || '').trim();
    let next = null;
    if (!saved) {
      next = target;
    } else {
      const parsed = parseGuestUrl(saved);
      if (!parsed) {
        next = target;
      } else {
        const host = parsed.hostname;
        const isIp = /^\d{1,3}(\.\d{1,3}){3}$/.test(host);
        const isLocalName = !isIp && /\.(nexuzy|local|lan|internal)$/i.test(host);
        // Also replace a saved IP of another local adapter, so the hotel URL
        // follows the live network when the computer switches Wi-Fi/Ethernet.
        if (isLoopbackHost(saved)
          || isLocalName
          || (isIp && locals.length && !locals.includes(host))
          || (isIp && status.primary_address && host !== status.primary_address)
          || savedPortOf(parsed) !== guestPort) {
          next = target;
        }
      }
    }
    if (!next || next === saved) continue;
    await db.run('UPDATE properties SET lan_guest_url = ? WHERE id = ?', [next, row.id]);
    updated += 1;
  }
  return { updated, target };
}

async function guestBaseUrl(property, options = {}) {
  const info = await guestPortalInfo(property, options);
  return info.base_url;
}

function guestUrl(baseUrl, token, roomNumber) {
  if (roomNumber) {
    return `${baseUrl}/room/${encodeURIComponent(String(roomNumber))}?t=${encodeURIComponent(token)}`;
  }
  return `${baseUrl}/guest-room.html?qr=${encodeURIComponent(token)}`;
}

function resolveLogoPath(logoUrl) {
  const value = String(logoUrl || '').trim();
  // PDFKit accepts a Buffer, allowing data-URL property logos to be printed.
  const dataMatch = value.match(/^data:image\/(png|jpe?g|webp);base64,([a-z0-9+/=]+)$/i);
  if (dataMatch) {
    try { return Buffer.from(dataMatch[2], 'base64'); } catch (err) { return null; }
  }
  if (!value || /^https?:\/\//i.test(value)) return null;
  const relative = value.replace(/^[\\/]+/, '').replace(/\\/g, '/');
  if (relative.split('/').some(part => part === '..')) return null;
  const root = path.join(__dirname, '..', '..');
  const candidates = [
    path.join(DATA_DIR, relative),
    path.join(root, relative),
    path.join(root, 'public', relative),
    path.join(DATA_DIR, 'uploads', path.basename(relative)),
    path.join(root, 'public', 'uploads', path.basename(relative))
  ];
  for (const candidate of candidates) {
    try {
      if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) return candidate;
    } catch (err) { /* try the next supported location */ }
  }
  const fallback = path.join(root, 'public', 'logo.png');
  return fs.existsSync(fallback) ? fallback : null;
}

function logoDataUrl(logoUrl) {
  try {
    if (/^data:image\/(png|jpe?g);base64,/i.test(String(logoUrl || ''))) return String(logoUrl);
    const resolved = resolveLogoPath(logoUrl);
    if (!resolved) return null;
    const buffer = Buffer.isBuffer(resolved) ? resolved : fs.readFileSync(resolved);
    if (!buffer.length || buffer.length > 600 * 1024) return null;
    const ext = Buffer.isBuffer(resolved) ? '' : path.extname(resolved).toLowerCase();
    const mime = ext === '.png' ? 'image/png' : ext === '.webp' ? 'image/webp' : 'image/jpeg';
    return 'data:' + mime + ';base64,' + buffer.toString('base64');
  } catch (err) {
    return null;
  }
}

// A QR that a guest phone cannot open must never reach a poster. A guest URL
// is only usable when it carries http(s), a host other than this computer's
// loopback name, and a token.
async function printableGuestUrl(url, token) {
  if (!/^[a-f0-9]{32,128}$/i.test(String(token || ''))) {
    return { ok: false, error: 'The room QR token is missing or invalid.' };
  }
  let parsed = null;
  try { parsed = new URL(String(url || '')); } catch (err) { parsed = null; }
  if (!parsed || !['http:', 'https:'].includes(parsed.protocol)) {
    return { ok: false, error: 'The guest portal address is not a valid http(s) URL.' };
  }
  if (/^(localhost|127\.|\[::1\]|0\.0\.0\.0)/i.test(parsed.hostname)) {
    return { ok: false, error: 'The guest portal address points at this computer (localhost). A guest phone cannot open it.' };
  }
  if (parsed.pathname.length > 300 || String(url).length > 400) {
    return { ok: false, error: 'The guest portal URL is too long for a reliable QR code.' };
  }
  return { ok: true };
}

async function qrPngBuffer(url, width = 1024) {
  // High resolution, a wide quiet zone and high error correction keep a printed
  // poster readable under a phone camera and on a scuffed laminate card.
  return QRCode.toBuffer(String(url), {
    type: 'png',
    width: Math.max(600, Number(width) || 1024),
    margin: 4,
    errorCorrectionLevel: 'H',
    color: { dark: '#000000', light: '#FFFFFF' }
  });
}

function wrapText(doc, text, options) {
  doc.text(String(text || ''), options);
}

// A QR may only carry an address a phone can actually open: a private IPv4
// address on this computer, never loopback and never a self-assigned
// 169.254.x.x link (that address is not reachable from other devices).
function printableNetworkBase(row) {
  if (!row || !row.base) return false;
  const address = String(row.address || '').trim();
  if (!/^\d{1,3}(\.\d{1,3}){3}$/.test(address)) return false;
  if (!network.isPrivateIp(address) || network.isLoopback(address)) return false;
  if (address.startsWith('169.254.')) return false;
  return true;
}

// Every live network this computer is attached to, with the guest URL for the
// running guest port. Used for multi-network posters; the permanent room token
// is reused, so no second room_qr_codes row is created.
// Every live private network this computer is attached to, with the guest URL
// for the running guest port. A second router on another subnet gets its own
// labelled QR on a multi-network poster instead of a dead URL.
async function posterNetworkBases() {
  try {
    const status = await network.status();
    const guestPort = Number(status.guest_port_live) || Number(status.guest_port) || 3030;
    const rows = (status.connect_urls || []).map(row => ({
      ...row,
      base: row.guest_url || `http://${row.address}:${guestPort}`
    }));
    const seen = new Set();
    const bases = [];
    for (const row of rows) {
      if (!printableNetworkBase(row)) continue;
      const base = trimTrailingSlashes(row.base);
      if (seen.has(base)) continue;
      seen.add(base);
      bases.push({
        address: row.address,
        interface: row.interface || 'LAN',
        subnet: row.subnet || '',
        has_gateway: row.has_gateway !== false,
        peer_count: row.peer_count || 0,
        base
      });
    }
    // Put the advertised (primary) network first.
    return bases.sort((a, b) => Number(b.address === status.primary_address) - Number(a.address === status.primary_address));
  } catch (err) {
    return [];
  }
}

/**
 * Streams a print-ready A4 poster (one page per room) to an Express response.
 * One guest QR per room is the standard poster: it uses the auto-detected
 * network address and live guest port. options.networks = 'all' is an optional
 * extra for a hotel that explicitly wants small codes for other networks.
 */
async function streamPosterPdf(res, property, rooms, options = {}) {
  const doc = new PDFDocument({ size: 'A4', margin: 40, info: { Title: `Room QR Posters — ${property.name}` } });
  doc.pipe(res);

  const pageWidth = doc.page.width;
  const contentWidth = pageWidth - 80;
  let first = true;

  const mode = options.networks === 'all' ? 'all' : 'single';
  const networkBases = mode === 'all'
    ? (Array.isArray(options.bases) && options.bases.length ? options.bases : await posterNetworkBases())
    : [];

  for (const room of rooms) {
    if (!first) doc.addPage();
    first = false;

    const baseUrl = room.portal_base_url || await guestBaseUrl(property);
    const url = room.qr_url || (baseUrl ? guestUrl(baseUrl, room.qr_token, room.room_number) : '');
    const check = await printableGuestUrl(url, room.qr_token);
    if (!check.ok) {
      throw new Error(check.error || 'The guest portal URL cannot be printed.');
    }
    const qrBuffer = await qrPngBuffer(url, 1400);
    const usedBase = trimTrailingSlashes(baseUrl);
    const alternates = [];
    for (const item of networkBases) {
      if (trimTrailingSlashes(item.base) === usedBase) continue;
      const alternateUrl = guestUrl(item.base, room.qr_token, room.room_number);
      const checkAlt = await printableGuestUrl(alternateUrl, room.qr_token);
      if (!checkAlt.ok) continue;
      alternates.push({
        ...item,
        url: alternateUrl,
        qr: await qrPngBuffer(alternateUrl, 600)
      });
      // Cover every hotel network: main code plus up to seven more routers or
      // access points, so no area is left without a working room QR.
      if (alternates.length >= 7) break;
    }

    // Header band
    doc.rect(40, 40, contentWidth, 58).fill('#111111');
    doc.fillColor('#ffffff').font('Helvetica-Bold').fontSize(20)
      .text(String(property.name || 'HOTEL').toUpperCase(), 55, 51, { width: contentWidth - 30, align: 'center' });
    doc.font('Helvetica').fontSize(9).fillColor('#dddddd')
      .text('GUEST SERVICES', 55, 78, { width: contentWidth - 30, align: 'center' });

    const logo = resolveLogoPath(property.logo_url);
    if (logo) {
      try {
        doc.image(logo, 50, 108, { fit: [58, 58], align: 'center', valign: 'center' });
      } catch (err) { /* A missing or unreadable logo must not block printing. */ }
    }

    // Keep the room title inside the centre column so a long room number or
    // suite name can never run under the logo on the left.
    const roomTitle = `ROOM ${room.room_number}`;
    doc.fillColor('#000000').font('Helvetica-Bold').fontSize(30);
    let titleSize = 30;
    while (titleSize > 16 && doc.widthOfString(roomTitle) > contentWidth - 140) {
      titleSize -= 2;
      doc.fontSize(titleSize);
    }
    doc.text(roomTitle, 105, 108, { width: contentWidth - 130, align: 'center' });
    doc.font('Helvetica').fontSize(11).fillColor('#333333')
      .text('WELCOME TO OUR HOTEL', 40, 146, { width: contentWidth, align: 'center' });

    const qrTop = 172;
    const qrSize = 210;
    let y = qrTop + qrSize + 12;
    if (qrBuffer) {
      doc.image(qrBuffer, (pageWidth - qrSize) / 2, qrTop, { width: qrSize, height: qrSize });
      if (alternates.length) {
        // One small code per other hotel network, each with its own label so a
        // guest can pick the code for the floor or building they are in.
        doc.font('Helvetica-Bold').fontSize(7.5).fillColor('#333333')
          .text('OTHER HOTEL NETWORKS — SCAN THE CODE FOR YOUR AREA', 40, y, { width: contentWidth, align: 'center' });
        y = doc.y + 6;
        const columns = alternates.length;
        const cellWidth = Math.min(150, (contentWidth - 20) / columns);
        const totalWidth = cellWidth * columns;
        const startX = (pageWidth - totalWidth) / 2;
        alternates.forEach((item, index) => {
          const x = startX + index * cellWidth;
          doc.image(item.qr, x + (cellWidth - 62) / 2, y, { width: 62, height: 62 });
          let labelY = y + 66;
          doc.font('Helvetica-Bold').fontSize(5.8).fillColor('#000000');
          doc.text(`${item.interface} · ${item.address}`, x, labelY, { width: cellWidth, align: 'center' });
          labelY = doc.y + 1;
          doc.font('Helvetica').fontSize(5.4).fillColor('#555555');
          doc.text(item.subnet || item.url, x, labelY, { width: cellWidth, align: 'center' });
        });
        y += 66 + 22;
      }
    } else {
      doc.rect((pageWidth - 220) / 2, qrTop, 220, qrSize).strokeColor('#000000').lineWidth(2).stroke();
      doc.fontSize(10).fillColor('#000000')
        .text('QR unavailable: configure the hotel guest portal LAN address in Settings.', (pageWidth - 220) / 2 + 10, qrTop + 88, { width: 200, align: 'center' });
      y = qrTop + qrSize + 12;
    }

    const sectionTop = Math.max(y, 420);
    y = sectionTop;
    doc.font('Helvetica-Bold').fontSize(12).fillColor('#000000')
      .text('RESTAURANT ORDERING', 60, y, { width: contentWidth - 40, align: 'center' });
    y = doc.y + 2;
    doc.font('Helvetica').fontSize(9.5).fillColor('#222222')
      .text('Browse the restaurant menu and order food directly to your room.', 70, y, { width: contentWidth - 60, align: 'center' });
    y = doc.y + 12;
    doc.font('Helvetica-Bold').fontSize(12)
      .text('HELP & SUPPORT', 60, y, { width: contentWidth - 40, align: 'center' });
    y = doc.y + 2;
    doc.font('Helvetica').fontSize(9.5)
      .text('Request housekeeping, room service, reception assistance or maintenance.', 70, y, { width: contentWidth - 60, align: 'center' });
    y = doc.y + 14;

    // Wi-Fi box height follows the real wrapped text, so long network names or
    // instructions never spill outside the border.
    const wifiName = String(property.wifi_name || '').trim();
    const wifiPassword = String(property.wifi_password || '').trim();
    const wifiNote = property.wifi_instructions || (wifiName || wifiPassword
      ? 'Connect to this Wi-Fi, then scan the QR code above for room service and dining.'
      : 'Connect to the hotel Wi-Fi, then scan the QR code above for room service and dining.');
    const wifiInnerWidth = contentWidth - 60;
    let wifiContentHeight = 0;
    doc.font('Helvetica').fontSize(9);
    if (wifiName) wifiContentHeight += doc.heightOfString(`Network: ${wifiName}`, { width: wifiInnerWidth }) + 3;
    if (wifiPassword) wifiContentHeight += doc.heightOfString(`Password: ${wifiPassword}`, { width: wifiInnerWidth }) + 3;
    doc.fontSize(8);
    wifiContentHeight += doc.heightOfString(wifiNote, { width: wifiInnerWidth, lineGap: 1.5 });
    const wifiHeight = Math.max(70, 11 + 14 + wifiContentHeight + 10);
    const wifiBottomLimit = 728;
    if (y + wifiHeight <= wifiBottomLimit) {
      doc.rect(55, y, contentWidth - 30, wifiHeight).strokeColor('#000000').lineWidth(1).stroke();
      doc.font('Helvetica-Bold').fontSize(10.5).fillColor('#000000')
        .text('WI-FI ACCESS', 70, y + 11, { width: wifiInnerWidth });
      let wy = y + 27;
      doc.font('Helvetica').fontSize(9).fillColor('#222222');
      if (wifiName) { doc.text(`Network: ${wifiName}`, 70, wy, { width: wifiInnerWidth }); wy = doc.y + 3; }
      if (wifiPassword) { doc.text(`Password: ${wifiPassword}`, 70, wy, { width: wifiInnerWidth }); wy = doc.y + 3; }
      doc.fontSize(8).fillColor('#555555')
        .text(wifiNote, 70, wy, { width: wifiInnerWidth, lineGap: 1.5 });
      y += wifiHeight + 10;
    }

    // What the guest can do from this page, so the poster never promises a
    // service the hotel switched off.
    const services = [
      Number(property.guest_order_enabled) === 1 ? 'Restaurant ordering' : null,
      Number(property.guest_bill_enabled) === 1 ? 'Room bill' : null,
      Number(property.guest_service_enabled) === 1 ? 'Service requests' : null,
      Number(property.guest_help_enabled) === 1 ? 'Help and support' : null
    ].filter(Boolean);
    if (services.length && y + 34 <= wifiBottomLimit) {
      doc.font('Helvetica-Bold').fontSize(9).fillColor('#000000')
        .text('AVAILABLE ON THIS PORTAL', 55, y, { width: contentWidth - 30, align: 'center' });
      doc.font('Helvetica').fontSize(8.5).fillColor('#333333')
        .text(services.join('  ·  '), 55, doc.y + 3, { width: contentWidth - 30, align: 'center' });
    }

    doc.font('Helvetica').fontSize(7.5).fillColor('#555555')
      .text('Powered by Nexuzy PMS', 40, 752, { width: contentWidth, align: 'center' });

    const contactLine = [
      property.reception_contact ? `Reception: ${property.reception_contact}` : null,
      property.emergency_contact ? `Emergency: ${property.emergency_contact}` : null
    ].filter(Boolean).join('   ·   ');
    if (contactLine) {
      doc.fontSize(7.5).fillColor('#333333')
        .text(contactLine, 40, 766, { width: contentWidth, align: 'center' });
    }
  }

  doc.end();
}

// When Nexuzy PMS Cloud is configured with Internet Room QR, every room needs
// a permanent token so printed posters and the cloud link work at once. This
// creates only missing tokens; existing room QRs are never rotated here.
async function autoConfigureCloudRoomQr(propertyId, options = {}) {
  const cloudBase = await cloudConfig.getCloudGuestBase(propertyId).catch(() => null);
  if (!cloudBase) {
    return { created: 0, cloud: false, portal_base_url: null, rooms: [] };
  }
  if (options.forceFeature) {
    await db.run('UPDATE properties SET room_qr_enabled = 1, guest_portal_enabled = 1 WHERE id = ?', [propertyId]);
  }
  const property = await db.get('SELECT * FROM properties WHERE id = ?', [propertyId]);
  if (!property || Number(property.room_qr_enabled) !== 1 || Number(property.guest_portal_enabled) !== 1) {
    return { created: 0, cloud: true, portal_base_url: trimTrailingSlashes(cloudBase), rooms: [] };
  }
  const missing = await db.all(
    `SELECT r.id AS room_id, r.room_number
     FROM rooms r
     LEFT JOIN room_qr_codes q ON q.room_id = r.id AND q.property_id = r.property_id
     WHERE r.property_id = ? AND q.id IS NULL
     ORDER BY CAST(r.room_number AS INTEGER) ASC, r.room_number ASC`,
    [propertyId]
  );
  const created = [];
  const base = trimTrailingSlashes(cloudBase);
  if (missing.length) {
    await db.transaction(async (conn) => {
      for (const room of missing) {
        const token = newQrToken();
        await conn.run(
          `INSERT INTO room_qr_codes (id, property_id, room_id, qr_token, is_active, created_by)
           VALUES (?, ?, ?, ?, 1, ?)`,
          [crypto.randomUUID(), propertyId, room.room_id, token, options.userId || null]
        );
        created.push({ room_id: room.room_id, room_number: room.room_number, portal_url: guestUrl(base, token, room.room_number) });
      }
    });
    if (created.length) {
      try {
        await db.run(
          `INSERT INTO audit_logs (id, property_id, user_id, action, entity_type, entity_id, details)
           VALUES (?, ?, ?, 'AUTO_CONFIGURE_CLOUD_ROOM_QR', 'room_qr', ?, ?)`,
          [crypto.randomUUID(), propertyId, options.userId || null, propertyId,
            JSON.stringify({ created: created.map(row => row.room_number), portal_base_url: base, source: 'Nexuzy PMS Cloud' })]
        );
      } catch (err) { /* audit is best effort */ }
    }
  }
  return { created: created.length, cloud: true, portal_base_url: base, rooms: created };
}

module.exports = {
  autoConfigureCloudRoomQr,
  newQrToken,
  guestBaseUrl,
  guestPortalInfo,
  autoConfigureGuestUrl,
  guestUrl,
  printableGuestUrl,
  qrPngBuffer,
  streamPosterPdf,
  posterNetworkBases,
  resolveLogoPath,
  logoDataUrl
};
