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

const DATA_DIR = process.env.DB_PATH
  ? path.dirname(process.env.DB_PATH)
  : path.join(__dirname, '..', '..', 'data');

function newQrToken() {
  return crypto.randomBytes(24).toString('hex');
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
        base_url: String(match.url).replace(/\/+$/, ''),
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
      const savedPort = savedPortOf(parsed);
      if (isLoopbackHost(configured) && !allowLoopback) {
        warning = 'The saved guest address is localhost. Guests cannot scan it; the detected Wi-Fi address is used instead.';
      } else if (isIp && !allowLoopback) {
        const locals = await localAddresses();
        if (locals.length && !locals.includes(host)) {
          warning = `The saved guest address ${host} is not an address of this computer. The current Wi-Fi/LAN address is used instead. Update Settings to remove this warning.`;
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
      if (!warning) return { base_url: configured.replace(/\/+$/, ''), configured, warning: null };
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
      const chosen = String(candidates[0]).replace(/\/+$/, '');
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
        if (isLoopbackHost(saved) || (isIp && locals.length && !locals.includes(host)) || savedPortOf(parsed) !== guestPort) {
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
  const value = String(logoUrl || '');
  if (value.startsWith('/uploads/')) {
    const candidate = path.join(DATA_DIR, value.replace(/^\/+/, ''));
    return fs.existsSync(candidate) ? candidate : null;
  }
  const pub = path.join(__dirname, '..', '..', 'public', value.replace(/^\/+/, '') || 'logo.png');
  return fs.existsSync(pub) ? pub : null;
}

async function qrPngBuffer(url, width = 1024) {
  return QRCode.toBuffer(url, {
    type: 'png',
    width,
    margin: 2,
    errorCorrectionLevel: 'M',
    color: { dark: '#000000', light: '#FFFFFF' }
  });
}

function wrapText(doc, text, options) {
  doc.text(String(text || ''), options);
}

/**
 * Streams a print-ready A4 poster (one page per room) to an Express response.
 */
async function streamPosterPdf(res, property, rooms) {
  const doc = new PDFDocument({ size: 'A4', margin: 40, info: { Title: `Room QR Posters — ${property.name}` } });
  doc.pipe(res);

  const pageWidth = doc.page.width;
  const contentWidth = pageWidth - 80;
  let first = true;

  // A hotel computer can answer on more than one network (Wi-Fi plus a second
  // router on another subnet). A poster carrying only one address is dead in
  // the other wing, so every other network gets its own small QR too.
  let networkBases = [];
  try {
    const status = await network.status();
    networkBases = (status.connect_urls || [])
      .map(row => ({ address: row.address, interface: row.interface, base: row.guest_url }))
      .filter(row => row.base);
  } catch (err) { networkBases = []; }

  for (const room of rooms) {
    if (!first) doc.addPage();
    first = false;

    const baseUrl = room.portal_base_url || await guestBaseUrl(property);
    const url = room.qr_url || (baseUrl ? guestUrl(baseUrl, room.qr_token, room.room_number) : '');
    const qrBuffer = url ? await qrPngBuffer(url, 1200) : null;
    const usedBase = baseUrl ? String(baseUrl).replace(/\/+$/, '') : '';
    const alternate = networkBases.find(item => String(item.base).replace(/\/+$/, '') !== usedBase);
    const alternateUrl = alternate ? guestUrl(alternate.base, room.qr_token, room.room_number) : '';
    const alternateQr = alternateUrl ? await qrPngBuffer(alternateUrl, 600) : null;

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

    doc.fillColor('#000000').font('Helvetica-Bold').fontSize(30)
      .text(`ROOM ${room.room_number}`, 40, 108, { width: contentWidth, align: 'center' });
    doc.font('Helvetica').fontSize(11).fillColor('#333333')
      .text('WELCOME TO OUR HOTEL', 40, 146, { width: contentWidth, align: 'center' });

    if (qrBuffer) {
      doc.image(qrBuffer, (pageWidth - 220) / 2, 172, { width: 220, height: 220 });
      if (alternateQr) {
        doc.image(alternateQr, pageWidth - 145, 176, { width: 100, height: 100 });
        doc.font('Helvetica').fontSize(6.5).fillColor('#333333')
          .text('If the large code does not open, scan this one', pageWidth - 163, 280, { width: 136, align: 'center' });
        doc.fontSize(6).fillColor('#555555')
          .text(alternate.address, pageWidth - 163, 296, { width: 136, align: 'center' });
      }
    } else {
      doc.rect((pageWidth - 220) / 2, 172, 220, 220).strokeColor('#000000').lineWidth(2).stroke();
      doc.fontSize(10).fillColor('#000000')
        .text('QR unavailable: configure the hotel guest portal LAN address in Settings.', (pageWidth - 220) / 2 + 10, 265, { width: 200, align: 'center' });
    }

    let y = 408;
    doc.font('Helvetica-Bold').fontSize(12).fillColor('#000000')
      .text('RESTAURANT ORDERING', 60, y, { width: contentWidth - 40, align: 'center' });
    doc.font('Helvetica').fontSize(9.5).fillColor('#222222')
      .text('Scan here to browse the restaurant menu and order food directly to your room.', 70, y + 17, { width: contentWidth - 60, align: 'center' });

    y += 48;
    doc.font('Helvetica-Bold').fontSize(12)
      .text('HELP & SUPPORT', 60, y, { width: contentWidth - 40, align: 'center' });
    doc.font('Helvetica').fontSize(9.5)
      .text('Scan here to request housekeeping, room service, reception assistance or maintenance.', 70, y + 17, { width: contentWidth - 60, align: 'center' });

    y += 48;
    doc.rect(55, y, contentWidth - 30, 112).strokeColor('#000000').lineWidth(1).stroke();
    doc.font('Helvetica-Bold').fontSize(10.5)
      .text('WI-FI ACCESS', 70, y + 11, { width: contentWidth - 60 });
    const wifiName = String(property.wifi_name || '').trim();
    const wifiPassword = String(property.wifi_password || '').trim();
    if (wifiName || wifiPassword) {
      doc.font('Helvetica').fontSize(9).fillColor('#222222');
      if (wifiName) doc.text(`Network: ${wifiName}`, 70, y + 29, { width: contentWidth - 60 });
      if (wifiPassword) doc.text(`Password: ${wifiPassword}`, 70, y + 43, { width: contentWidth - 60 });
      doc.fontSize(8).fillColor('#555555')
        .text(property.wifi_instructions || 'Connect to this Wi-Fi, then scan the QR code above for room service and dining.', 70, y + 60, { width: contentWidth - 60, lineGap: 1.5 });
    } else {
      doc.font('Helvetica').fontSize(9).fillColor('#222222')
        .text(property.wifi_instructions || 'Connect to the hotel Wi-Fi, then scan the QR code above for room service and dining.', 70, y + 29, { width: contentWidth - 60, lineGap: 2 });
    }

    doc.font('Helvetica').fontSize(7.5).fillColor('#555555')
      .text('Powered by Nexuzy PMS', 40, 758, { width: contentWidth, align: 'center' });

    if (property.reception_contact) {
      doc.fontSize(7.5).fillColor('#333333')
        .text(`Reception: ${property.reception_contact}`, 40, 772, { width: contentWidth, align: 'center' });
    }
  }

  doc.end();
}

module.exports = {
  newQrToken,
  guestBaseUrl,
  guestPortalInfo,
  autoConfigureGuestUrl,
  guestUrl,
  qrPngBuffer,
  streamPosterPdf,
  resolveLogoPath
};
