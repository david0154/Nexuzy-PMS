// Guest review QR for the hotel front desk.
//
// When Nexuzy PMS is connected to the hotel's Nexuzy Booking website, one
// permanent review QR is generated automatically and synced to that website.
// The QR opens the connected website's review form. Reviews are stored on the
// website and synced back here for staff to read. The review QR is a separate
// front-desk poster and is never printed on a bill or invoice.

const crypto = require('crypto');
const QRCode = require('qrcode');
const PDFDocument = require('pdfkit');
const { v4: uuidv4 } = require('uuid');
const db = require('../config/database');
const sync = require('./website-sync');
const roomqr = require('./roomqr');

function newReviewToken() {
  return crypto.randomBytes(24).toString('hex');
}

function trimUrl(value) {
  let text = String(value || '');
  while (text.endsWith('/')) text = text.slice(0, -1);
  return text;
}

function reviewUrl(row) {
  if (!row || !row.base_url || !row.review_token) return null;
  return `${trimUrl(row.base_url)}/reviews?qr=${encodeURIComponent(row.review_token)}`;
}

async function ensureColumn(table, column, definition) {
  const columns = await db.all(`PRAGMA table_info(${table})`);
  if (columns.length && !columns.some((item) => item.name === column)) {
    await db.run(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
  }
}

let schemaReady = null;
function ensureSchema() {
  if (!schemaReady) {
    schemaReady = (async () => {
      await sync.ensureSchema();
      await db.exec(`CREATE TABLE IF NOT EXISTS website_reviews (
        id TEXT PRIMARY KEY,
        property_id TEXT NOT NULL,
        website_review_id TEXT NOT NULL,
        source TEXT,
        guest_name TEXT,
        guest_email TEXT,
        guest_location TEXT,
        rating INTEGER,
        title TEXT,
        message TEXT,
        photo_url TEXT,
        status TEXT DEFAULT 'pending',
        review_created_at DATETIME,
        synced_at DATETIME DEFAULT CURRENT_TIMESTAMP
      )`);
      await db.run('CREATE UNIQUE INDEX IF NOT EXISTS idx_website_reviews_website ON website_reviews(property_id, website_review_id)');
      await db.run('CREATE INDEX IF NOT EXISTS idx_website_reviews_property ON website_reviews(property_id, review_created_at)');
      // Room QR reviews are stored here too, linked to the guest stay and room.
      await ensureColumn('website_reviews', 'room_number', 'TEXT');
      await ensureColumn('website_reviews', 'stay_id', 'TEXT');
      await ensureColumn('website_integration', 'review_token', 'TEXT');
      await ensureColumn('website_integration', 'review_token_generated_at', 'DATETIME');
      await ensureColumn('website_integration', 'review_synced_at', 'DATETIME');
      await ensureColumn('website_integration', 'review_qr_enabled', 'INTEGER DEFAULT 1');
    })().catch((err) => {
      schemaReady = null;
      throw err;
    });
  }
  return schemaReady;
}

async function ensureToken(propertyId) {
  await ensureSchema();
  let row = await sync.getConfig(propertyId);
  if (!row) {
    await sync.ensureConfig(propertyId);
    row = await sync.getConfig(propertyId);
  }
  if (!row || !row.review_token) {
    const token = newReviewToken();
    await db.run(
      `UPDATE website_integration
       SET review_token = ?, review_token_generated_at = CURRENT_TIMESTAMP,
           review_synced_at = NULL, updated_at = CURRENT_TIMESTAMP
       WHERE property_id = ?`,
      [token, propertyId]
    );
    row = await sync.getConfig(propertyId);
  }
  return row;
}

async function listStoredReviews(propertyId, limit = 50) {
  await ensureSchema();
  return db.all(
    `SELECT website_review_id, source, guest_name, guest_email, guest_location,
            rating, title, message, photo_url, room_number, stay_id, status, review_created_at, synced_at
     FROM website_reviews
     WHERE property_id = ?
     ORDER BY COALESCE(review_created_at, synced_at) DESC
     LIMIT ?`,
    [propertyId, Math.max(1, Math.min(200, Number(limit) || 50))]
  );
}

async function status(propertyId) {
  await ensureSchema();
  const row = await sync.getConfig(propertyId);
  const property = await db.get('SELECT * FROM properties WHERE id = ?', [propertyId]);
  const hasCredentials = Boolean(row && row.key_id && row.secret_enc);
  const connected = Boolean(hasCredentials && row.base_url && Number(row.is_enabled) === 1);
  let active = row;
  if (connected) {
    active = await ensureToken(propertyId);
  }
  const url = connected ? reviewUrl(active) : null;
  const reviews = await listStoredReviews(propertyId);
  return {
    configured: hasCredentials,
    connected,
    enabled: Boolean(row && Number(row.is_enabled) === 1),
    review_enabled: !(row && row.review_qr_enabled !== undefined && row.review_qr_enabled !== null && Number(row.review_qr_enabled) === 0),
    auto_generated: Boolean(active && active.review_token),
    token: active && active.review_token ? active.review_token : null,
    review_url: url,
    base_url: row && row.base_url ? row.base_url : null,
    generated_at: active ? active.review_token_generated_at || null : null,
    synced_at: active ? active.review_synced_at || null : null,
    hotel_name: property ? property.name : null,
    hotel_email: property ? property.email || null : null,
    reviews
  };
}

async function pushReviewQr(propertyId) {
  await ensureSchema();
  const config = await sync.getConfig(propertyId);
  if (config && config.review_qr_enabled !== undefined && config.review_qr_enabled !== null && Number(config.review_qr_enabled) === 0) {
    return { ok: false, error: 'Guest Review QR is disabled in Settings.' };
  }
  const row = await ensureToken(propertyId);
  if (!row || !row.base_url || !row.key_id || !row.secret_enc) {
    return { ok: false, error: 'Connect Nexuzy Booking before syncing the review QR.' };
  }
  if (Number(row.is_enabled) !== 1) {
    return { ok: false, error: 'The Nexuzy Booking integration is disabled.' };
  }
  const property = await db.get('SELECT * FROM properties WHERE id = ?', [propertyId]);
  if (!property) return { ok: false, error: 'Property not found.' };

  const url = reviewUrl(row);
  const payload = {
    token: row.review_token,
    review_url: url,
    hotel_name: property.name || '',
    hotel_email: property.email || '',
    hotel_phone: property.phone || null,
    hotel_website: property.website_url || trimUrl(row.base_url),
    pms_property_id: property.id,
    generated_at: row.review_token_generated_at || null
  };
  const result = await sync.callWebsite(row, 'push', [{
    event_id: uuidv4(),
    type: 'review.qr.sync',
    payload
  }]);
  if (result.ok) {
    await db.run(
      'UPDATE website_integration SET review_synced_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP WHERE property_id = ?',
      [propertyId]
    );
    await sync.markSuccess(propertyId);
    await sync.logSync(propertyId, 'outbound', 'review.qr.sync', 'ok', `Review QR synced · ${payload.hotel_name}`);
    return { ok: true, token: row.review_token, review_url: url };
  }
  await sync.markError(propertyId, result.error || 'Review QR sync failed');
  await sync.logSync(propertyId, 'outbound', 'review.qr.sync', 'failed', result.error || 'Review QR sync failed');
  return { ok: false, error: result.error || 'Review QR sync failed', token: row.review_token, review_url: url };
}

async function regenerateToken(propertyId) {
  await ensureSchema();
  const row = await sync.getConfig(propertyId);
  if (!row || !row.key_id || !row.secret_enc || !row.base_url) {
    throw new Error('Connect Nexuzy Booking before generating a review QR.');
  }
  if (row.review_qr_enabled !== undefined && row.review_qr_enabled !== null && Number(row.review_qr_enabled) === 0) {
    throw new Error('Guest Review QR is disabled in Settings.');
  }
  const token = newReviewToken();
  await db.run(
    `UPDATE website_integration
     SET review_token = ?, review_token_generated_at = CURRENT_TIMESTAMP,
         review_synced_at = NULL, updated_at = CURRENT_TIMESTAMP
     WHERE property_id = ?`,
    [token, propertyId]
  );
  const pushed = await pushReviewQr(propertyId);
  return { ...pushed, token };
}

async function qrPngBuffer(url, width = 1200) {
  return QRCode.toBuffer(String(url), {
    type: 'png',
    width,
    margin: 2,
    errorCorrectionLevel: 'H'
  });
}

async function streamPosterPdf(res, property, url) {
  const doc = new PDFDocument({ size: 'A4', margin: 40, info: { Title: `Guest Review QR — ${property.name || 'Hotel'}` } });
  doc.pipe(res);
  const pageWidth = doc.page.width;
  const contentWidth = pageWidth - 80;
  const hotelName = String(property.name || 'HOTEL').toUpperCase();
  const qrBuffer = await qrPngBuffer(url, 1400);

  doc.rect(40, 40, contentWidth, 64).fill('#111111');
  doc.fillColor('#ffffff').font('Helvetica-Bold').fontSize(19)
    .text(hotelName, 55, 54, { width: contentWidth - 30, align: 'center' });
  doc.font('Helvetica').fontSize(9).fillColor('#dddddd')
    .text('GUEST REVIEWS', 55, 82, { width: contentWidth - 30, align: 'center' });

  const logo = roomqr.resolveLogoPath(property.logo_url);
  if (logo) {
    try {
      doc.image(logo, 50, 126, { fit: [58, 58], align: 'center', valign: 'center' });
    } catch (err) { /* A missing or unreadable logo must not block printing. */ }
  }

  doc.fillColor('#000000').font('Helvetica-Bold').fontSize(34)
    .text('HOW WAS YOUR STAY?', 40, 136, { width: contentWidth, align: 'center' });
  doc.font('Helvetica').fontSize(14).fillColor('#333333')
    .text('Your feedback helps other guests and our team.', 70, 186, { width: contentWidth - 60, align: 'center' });

  const qrSize = 300;
  const qrTop = 250;
  doc.image(qrBuffer, (pageWidth - qrSize) / 2, qrTop, { width: qrSize, height: qrSize });
  doc.rect((pageWidth - qrSize) / 2, qrTop, qrSize, qrSize).strokeColor('#111111').lineWidth(2).stroke();

  doc.font('Helvetica-Bold').fontSize(20).fillColor('#000000')
    .text('SCAN TO LEAVE A REVIEW', 40, qrTop + qrSize + 28, { width: contentWidth, align: 'center' });
  doc.font('Helvetica').fontSize(11).fillColor('#333333')
    .text('Open the camera on your phone and scan this code.', 60, doc.y + 6, { width: contentWidth - 40, align: 'center' });
  doc.font('Helvetica-Bold').fontSize(15).fillColor('#111111')
    .text('RATE YOUR STAY', 60, doc.y + 12, { width: contentWidth - 40, align: 'center' });
  doc.font('Helvetica').fontSize(9).fillColor('#555555')
    .text('Choose your star rating and share your experience.', 60, doc.y + 8, { width: contentWidth - 40, align: 'center' });

  const urlY = Math.max(doc.y + 28, 655);
  doc.rect(55, urlY, contentWidth - 30, 58).strokeColor('#cccccc').lineWidth(1).stroke();
  doc.font('Helvetica-Bold').fontSize(8).fillColor('#555555')
    .text('OR OPEN THIS LINK', 70, urlY + 10, { width: contentWidth - 60, align: 'center' });
  doc.font('Helvetica').fontSize(8.5).fillColor('#111111')
    .text(url, 70, urlY + 24, { width: contentWidth - 60, align: 'center' });

  doc.font('Helvetica').fontSize(8).fillColor('#555555')
    .text('Guest review poster. This QR is separate and is not printed on any bill or invoice.', 40, 748, { width: contentWidth, align: 'center' });
  doc.fontSize(7.5).fillColor('#777777')
    .text('Powered by Nexuzy PMS', 40, 768, { width: contentWidth, align: 'center' });
  doc.end();
}

// Keeps the connected website in step when the hotel enables or disables the
// Guest Review QR in Settings. Disabling deactivates the printed token there;
// enabling inside pushReviewQr() syncs the active token again.
async function syncEnabledState(propertyId, enabled) {
  await ensureSchema();
  const row = await sync.getConfig(propertyId);
  if (!row || !row.base_url || !row.key_id || !row.secret_enc) {
    return { ok: false, error: 'Connect Nexuzy Booking before syncing the review QR.' };
  }
  const property = await db.get('SELECT * FROM properties WHERE id = ?', [propertyId]);
  if (!property) return { ok: false, error: 'Property not found.' };
  if (enabled) return pushReviewQr(propertyId);
  const result = await sync.callWebsite(row, 'push', [{
    event_id: uuidv4(),
    type: 'review.qr.sync',
    payload: {
      enabled: false,
      pms_property_id: property.id,
      hotel_name: property.name || '',
      hotel_email: property.email || ''
    }
  }]);
  if (result.ok) {
    await sync.logSync(propertyId, 'outbound', 'review.qr.sync', 'ok', 'Guest Review QR disabled on website');
    return { ok: true, disabled: true };
  }
  await sync.logSync(propertyId, 'outbound', 'review.qr.sync', 'failed', result.error || 'Review QR disable sync failed');
  return { ok: false, error: result.error || 'Review QR disable sync failed' };
}

async function getRoomQrReview(propertyId, stayId) {
  await ensureSchema();
  if (!stayId) return null;
  return db.get(
    `SELECT website_review_id, source, guest_name, rating, title, message, room_number, stay_id, status, review_created_at, synced_at
     FROM website_reviews
     WHERE property_id = ? AND stay_id = ? AND source = 'room_qr'
     ORDER BY synced_at DESC LIMIT 1`,
    [propertyId, stayId]
  );
}

async function pushRoomQrReview(propertyId, review) {
  await ensureSchema();
  const row = await sync.getConfig(propertyId);
  if (!row || !row.base_url || !row.key_id || !row.secret_enc || Number(row.is_enabled) !== 1) {
    return { ok: false, error: 'The Nexuzy Booking integration is not connected.' };
  }
  if (row.review_qr_enabled !== undefined && row.review_qr_enabled !== null && Number(row.review_qr_enabled) === 0) {
    return { ok: false, error: 'Guest Review QR is disabled in Settings.' };
  }
  const property = await db.get('SELECT * FROM properties WHERE id = ?', [propertyId]);
  if (!property || !review) return { ok: false, error: 'Review not found.' };
  const reviewKey = String(review.website_review_id || (review.stay_id ? `roomqr:${review.stay_id}` : '')).trim();
  if (!reviewKey) return { ok: false, error: 'Review key is missing.' };
  const payload = {
    review_key: reviewKey,
    source: 'room_qr',
    guest_name: review.guest_name || 'Guest',
    rating: Number(review.rating)
      || 5,
    title: review.title || null,
    message: review.message || '',
    status: 'approved',
    created_at: review.review_created_at || review.synced_at || null,
    room_number: review.room_number || null,
    hotel_name: property.name || '',
    hotel_email: property.email || '',
    pms_property_id: property.id
  };
  const result = await sync.callWebsite(row, 'push', [{
    event_id: uuidv4(),
    type: 'review.push',
    payload
  }]);
  if (result.ok) {
    await sync.logSync(propertyId, 'outbound', 'review.push', 'ok', `${payload.guest_name} · ${payload.rating}/5 · Room QR`);
    return { ok: true };
  }
  await sync.logSync(propertyId, 'outbound', 'review.push', 'failed', result.error || 'Review push failed');
  return { ok: false, error: result.error || 'Review push failed' };
}

async function pushRoomQrReviews(propertyId) {
  await ensureSchema();
  const reviews = await db.all(
    "SELECT website_review_id, source, guest_name, rating, title, message, room_number, stay_id, status, review_created_at, synced_at FROM website_reviews WHERE property_id = ? AND source = 'room_qr' ORDER BY COALESCE(review_created_at, synced_at) ASC LIMIT 200",
    [propertyId]
  );
  let pushed = 0;
  let failed = 0;
  let lastError = null;
  for (const review of reviews) {
    const result = await pushRoomQrReview(propertyId, review);
    if (result.ok) pushed += 1;
    else { failed += 1; lastError = result.error || 'Review push failed'; }
  }
  return { ok: failed === 0, pushed, failed, total: reviews.length, error: lastError };
}

async function saveRoomQrReview(propertyId, payload) {
  await ensureSchema();
  const stayId = String((payload && payload.stay_id) || '').trim();
  if (!stayId) throw new Error('A checked-in stay is needed to leave a review.');
  const rating = Number(payload.rating);
  if (!Number.isInteger(rating) || rating < 1 || rating > 5) {
    throw new Error('Choose a rating from 1 to 5 stars.');
  }
  const guestName = String(payload.guest_name || '').trim().slice(0, 120) || 'Guest';
  const message = String(payload.message || '').trim().slice(0, 2000);
  const title = payload.title ? String(payload.title).trim().slice(0, 160) || null : null;
  const websiteId = `roomqr:${stayId}`;
  const now = new Date().toISOString().slice(0, 19).replace('T', ' ');
  const existing = await db.get(
    "SELECT id FROM website_reviews WHERE property_id = ? AND (stay_id = ? OR website_review_id = ?) AND source = 'room_qr' LIMIT 1",
    [propertyId, stayId, websiteId]
  );
  if (existing) {
    await db.run(
      `UPDATE website_reviews
       SET guest_name = ?, rating = ?, title = ?, message = ?, room_number = ?, status = 'approved',
           review_created_at = ?, synced_at = ?
       WHERE id = ?`,
      [guestName, rating, title, message, payload.room_number || null, now, now, existing.id]
    );
  } else {
    await db.run(
      `INSERT INTO website_reviews
       (id, property_id, website_review_id, source, guest_name, rating, title, message, room_number, stay_id, status, review_created_at, synced_at)
       VALUES (?, ?, ?, 'room_qr', ?, ?, ?, ?, ?, ?, 'approved', ?, ?)`,
      [uuidv4(), propertyId, websiteId, guestName, rating, title, message, payload.room_number || null, stayId, now, now]
    );
  }
  const saved = await getRoomQrReview(propertyId, stayId);
  try {
    const pushed = await pushRoomQrReview(propertyId, saved);
    if (saved && pushed.ok) saved.website_synced = true;
  } catch (err) {
    await sync.logSync(propertyId, 'outbound', 'review.push', 'failed', err.message || 'Review push failed');
  }
  return saved;
}

async function saveIncomingReview(propertyId, payload) {
  await ensureSchema();
  const websiteId = String(payload.website_review_id || '').trim();
  if (!websiteId) return false;
  const existing = await db.get(
    'SELECT id FROM website_reviews WHERE property_id = ? AND website_review_id = ?',
    [propertyId, websiteId]
  );
  const status = String(payload.status || 'pending').toLowerCase();
  if (status === 'deleted') {
    if (existing) await db.run('DELETE FROM website_reviews WHERE id = ?', [existing.id]);
    return true;
  }
  const rating = payload.rating === null || payload.rating === undefined || payload.rating === '' ? null : Number(payload.rating);
  const data = {
    source: String(payload.source || 'website').slice(0, 30),
    guest_name: String(payload.guest_name || '').slice(0, 120),
    guest_email: payload.guest_email ? String(payload.guest_email).slice(0, 190) : null,
    guest_location: payload.guest_location ? String(payload.guest_location).slice(0, 120) : null,
    rating: Number.isFinite(rating) ? Math.max(1, Math.min(5, Math.round(rating))) : null,
    title: payload.title ? String(payload.title).slice(0, 160) : null,
    message: String(payload.message || '').slice(0, 4000),
    photo_url: payload.photo_url ? String(payload.photo_url).slice(0, 500) : null,
    status: ['pending', 'approved', 'rejected'].includes(status) ? status : 'pending',
    review_created_at: payload.created_at ? String(payload.created_at).slice(0, 19).replace('T', ' ') : null,
    synced_at: new Date().toISOString().slice(0, 19).replace('T', ' ')
  };
  if (existing) {
    const fields = Object.keys(data).map((key) => `${key} = ?`).join(', ');
    await db.run(`UPDATE website_reviews SET ${fields} WHERE id = ?`, [...Object.values(data), existing.id]);
  } else {
    await db.run(
      `INSERT INTO website_reviews
       (id, property_id, website_review_id, source, guest_name, guest_email, guest_location,
        rating, title, message, photo_url, status, review_created_at, synced_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        uuidv4(), propertyId, websiteId, data.source, data.guest_name, data.guest_email,
        data.guest_location, data.rating, data.title, data.message, data.photo_url,
        data.status, data.review_created_at, data.synced_at
      ]
    );
  }
  return true;
}

module.exports = {
  ensureSchema,
  ensureToken,
  reviewUrl,
  status,
  pushReviewQr,
  regenerateToken,
  qrPngBuffer,
  streamPosterPdf,
  listStoredReviews,
  saveIncomingReview,
  syncEnabledState,
  getRoomQrReview,
  saveRoomQrReview,
  pushRoomQrReview,
  pushRoomQrReviews
};
