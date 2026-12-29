// Guest review QR acceptance tests.
//
// Covers automatic token creation after the booking website is connected,
// signed review.qr.sync payload with matching hotel name/email, PNG/PDF poster
// output, front-desk role access, review fetch from the website and token
// rotation.

const path = require('path');
process.env.DB_PATH = process.env.DB_PATH || path.join(__dirname, '..', 'data', 'test-review-qr.db');

const assert = require('assert');
const fs = require('fs');
const http = require('http');
const app = require('../server/app');
const runSeed = require('../server/db/seed');
const db = require('../server/config/database');
const sync = require('../server/services/website-sync');
const reviewQr = require('../server/services/review-qr');

let server;
let baseUrl;
let token = '';
let propertyId = '';

function request(method, urlPath, body = null, bearer = token) {
  return new Promise((resolve, reject) => {
    const url = new URL(urlPath, baseUrl);
    const headers = { 'Content-Type': 'application/json' };
    if (bearer) headers.Authorization = `Bearer ${bearer}`;
    const req = http.request(url, { method, headers }, (res) => {
      let data = '';
      res.on('data', (chunk) => data += chunk);
      res.on('end', () => {
        try { resolve({ status: res.statusCode, body: JSON.parse(data), headers: res.headers }); }
        catch (err) { resolve({ status: res.statusCode, body: data, headers: res.headers }); }
      });
    });
    req.on('error', reject);
    if (body) req.write(JSON.stringify(body));
    req.end();
  });
}

function binaryRequest(urlPath, bearer = token) {
  return new Promise((resolve, reject) => {
    const url = new URL(urlPath, baseUrl);
    const headers = {};
    if (bearer) headers.Authorization = `Bearer ${bearer}`;
    const req = http.request(url, { method: 'GET', headers }, (res) => {
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, buffer: Buffer.concat(chunks) }));
    });
    req.on('error', reject);
    req.end();
  });
}

async function login(username) {
  const res = await request('POST', '/api/v1/auth/login', { username, password: 'admin123' }, '');
  assert.strictEqual(res.status, 200, JSON.stringify(res.body));
  return res.body;
}

async function run() {
  console.log('========================================================');
  console.log('  Nexuzy PMS Guest Review QR tests                     ');
  console.log('========================================================\n');

  await runSeed({ force: true });
  server = app.listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;

  try {
    const admin = await login('admin');
    token = admin.token;
    propertyId = admin.user.property_id;

    // 1. No QR or link before the booking website is connected.
    const before = await request('GET', '/api/v1/review-qr');
    assert.strictEqual(before.status, 200, JSON.stringify(before.body));
    assert.strictEqual(before.body.connected, false);
    assert.strictEqual(before.body.review_url, null);
    assert.strictEqual(before.body.token, null);
    console.log('✔ Test 1: no review QR is issued before the booking website is connected');

    // 2. Connected integration auto-generates one permanent token and link.
    const credentials = await sync.generateCredentials(propertyId);
    assert.ok(credentials.key_id && credentials.secret);
    await sync.saveConfig(propertyId, {
      base_url: 'https://booking.example.com',
      is_enabled: 1,
      integration_name: 'Test Booking'
    });
    const status = await reviewQr.status(propertyId);
    assert.strictEqual(status.connected, true);
    assert.strictEqual(status.auto_generated, true);
    assert.ok(/^[a-f0-9]{48}$/.test(status.token), `unexpected token ${status.token}`);
    assert.ok(status.review_url.startsWith('https://booking.example.com/reviews?qr='), status.review_url);
    assert.ok(status.review_url.includes(status.token));
    console.log('✔ Test 2: connected website auto-generates the review QR link');

    // 3. Sync event carries the hotel name and email for website matching.
    const property = await db.get('SELECT * FROM properties WHERE id = ?', [propertyId]);
    let captured = null;
    sync.callWebsite = async (row, endpoint, events) => {
      captured = { row, endpoint, events };
      return { ok: true, status: 200, data: { success: true } };
    };
    const pushed = await reviewQr.pushReviewQr(propertyId);
    assert.strictEqual(pushed.ok, true, JSON.stringify(pushed));
    assert.strictEqual(captured.endpoint, 'push');
    assert.strictEqual(captured.events[0].type, 'review.qr.sync');
    assert.strictEqual(captured.events[0].payload.token, status.token);
    assert.strictEqual(captured.events[0].payload.hotel_name, property.name);
    assert.strictEqual(captured.events[0].payload.hotel_email, property.email);
    assert.strictEqual(captured.events[0].payload.review_url, status.review_url);
    const synced = await db.get('SELECT review_synced_at FROM website_integration WHERE property_id = ?', [propertyId]);
    assert.ok(synced.review_synced_at, 'sync time must be saved');
    console.log('✔ Test 3: review.qr.sync sends name, email and the website review link');

    // 4. Front desk can open the review QR panel and print the poster; only
    //    admin/general manager can rotate the token.
    const fd = await login('reception');
    const fdStatus = await request('GET', '/api/v1/review-qr', null, fd.token);
    assert.strictEqual(fdStatus.status, 200, JSON.stringify(fdStatus.body));
    assert.ok(fdStatus.body.review_url);
    const fdRotate = await request('POST', '/api/v1/review-qr/regenerate', {}, fd.token);
    assert.strictEqual(fdRotate.status, 403);
    const png = await binaryRequest('/api/v1/review-qr/poster?format=png', fd.token);
    assert.strictEqual(png.status, 200);
    assert.ok(String(png.headers['content-type']).startsWith('image/png'));
    assert.ok(png.buffer.length > 500);
    const pdf = await binaryRequest('/api/v1/review-qr/poster?format=pdf', fd.token);
    assert.strictEqual(pdf.status, 200);
    assert.ok(String(pdf.headers['content-type']).startsWith('application/pdf'));
    assert.strictEqual(pdf.buffer.slice(0, 4).toString(), '%PDF');
    console.log('✔ Test 4: front desk can view and print the review QR poster');

    // 5. Reviews from the website are stored locally for staff, including the
    //    front-desk QR source and website booking source.
    const handled = await sync.handleEvent(propertyId, {
      event_id: 'rev-test-0001',
      type: 'review.submitted',
      payload: {
        website_review_id: 501,
        source: 'pms_qr',
        guest_name: 'Asha Rao',
        guest_email: 'asha@example.com',
        guest_location: 'Bengaluru',
        rating: 5,
        title: 'Great stay',
        message: 'Clean room and friendly staff.',
        photo_url: 'https://booking.example.com/uploads/reviews/photo.jpg',
        status: 'approved',
        created_at: '2026-12-28 10:00:00'
      }
    });
    assert.strictEqual(handled.accepted, true);
    await sync.handleEvent(propertyId, {
      event_id: 'rev-test-0002',
      type: 'review.submitted',
      payload: {
        website_review_id: 502,
        source: 'website_booking',
        guest_name: 'Ravi Kumar',
        guest_email: null,
        rating: null,
        message: 'Good service.',
        status: 'approved',
        created_at: '2026-12-28 11:00:00'
      }
    });
    const list = await request('GET', '/api/v1/review-qr');
    assert.strictEqual(list.body.reviews.length, 2);
    assert.ok(list.body.reviews.some((row) => row.source === 'pms_qr' && row.guest_name === 'Asha Rao'));
    assert.ok(list.body.reviews.some((row) => row.source === 'website_booking' && row.rating === null));
    await sync.handleEvent(propertyId, {
      event_id: 'rev-test-0003',
      type: 'review.updated',
      payload: { website_review_id: 501, guest_name: 'Asha Rao', message: 'Clean room and friendly staff.', status: 'rejected' }
    });
    const afterUpdate = await reviewQr.listStoredReviews(propertyId);
    assert.strictEqual(afterUpdate.find((row) => row.website_review_id === '501').status, 'rejected');
    console.log('✔ Test 5: website reviews and moderation status are fetched into the PMS');

    // 5b. A Room QR review is pushed to the connected website too.
    const roomReviewSaved = await reviewQr.saveRoomQrReview(propertyId, {
      stay_id: 'stay-room-review-1',
      room_number: '204',
      guest_name: 'Meera Nair',
      rating: 4,
      title: 'Comfortable stay',
      message: 'Good room and helpful team.'
    });
    assert.ok(roomReviewSaved && roomReviewSaved.website_synced, 'the Room QR review is sent to the website');
    assert.strictEqual(captured.events[0].type, 'review.push');
    assert.strictEqual(captured.events[0].payload.review_key, 'roomqr:stay-room-review-1');
    assert.strictEqual(captured.events[0].payload.rating, 4);
    assert.strictEqual(captured.events[0].payload.hotel_name, property.name);
    assert.strictEqual(captured.events[0].payload.hotel_email, property.email);
    assert.strictEqual(captured.events[0].payload.source, 'room_qr');
    const syncedRoomReviews = await reviewQr.listStoredReviews(propertyId);
    assert.ok(syncedRoomReviews.some((row) => row.source === 'room_qr' && row.guest_name === 'Meera Nair'), 'the Room QR review stays in the staff list');
    console.log('✔ Test 5b: Room QR guest review is pushed to the connected website');

    // 6. A new QR replaces the old token and is synced immediately.
    const oldToken = status.token;
    const rotated = await request('POST', '/api/v1/review-qr/regenerate', {});
    assert.strictEqual(rotated.status, 200, JSON.stringify(rotated.body));
    assert.ok(rotated.body.token && rotated.body.token !== oldToken);
    assert.strictEqual(captured.events[0].payload.token, rotated.body.token);
    console.log('✔ Test 6: regenerating the review QR syncs the new token to the website');

    // 7. The review QR is a separate poster, never part of bill PDF code.
    const billSources = [
      'server/services/pdf.js',
      'server/services/generate-bill.js',
      'server/services/billing.js',
      'server/services/group-billing.js'
    ].map((file) => fs.readFileSync(path.join(__dirname, '..', file), 'utf8')).join('\n');
    assert.ok(!/review\.qr\.sync|review-qr|review-qr\.js/.test(billSources));
    console.log('✔ Test 7: the review QR is not added to bill or invoice output');

    // 8. Settings toggle: disabling Review QR hides the poster, blocks sync
    //    and deactivates the printed token on the connected website.
    const offRes = await request('PATCH', '/api/v1/settings/property', { review_qr_enabled: false });
    assert.strictEqual(offRes.status, 200, JSON.stringify(offRes.body));
    assert.strictEqual(offRes.body.property.review_qr_enabled, false);
    const offStatus = await request('GET', '/api/v1/review-qr');
    assert.strictEqual(offStatus.body.review_enabled, false, 'status reports the Review QR switch is off');
    const offPoster = await request('GET', '/api/v1/review-qr/poster?format=png');
    assert.strictEqual(offPoster.status, 409, 'poster download is blocked while Review QR is disabled');
    const offSync = await request('POST', '/api/v1/review-qr/sync', {});
    assert.strictEqual(offSync.status, 409, 'sync is blocked while Review QR is disabled');
    const offRegen = await request('POST', '/api/v1/review-qr/regenerate', {});
    assert.strictEqual(offRegen.status, 409, 'regenerate is blocked while Review QR is disabled');
    assert.strictEqual(captured.events[0].payload.enabled, false, 'the website is told to deactivate the review QR token');
    const onRes = await request('PATCH', '/api/v1/settings/property', { review_qr_enabled: true });
    assert.strictEqual(onRes.status, 200, JSON.stringify(onRes.body));
    assert.strictEqual(onRes.body.property.review_qr_enabled, true);
    const onStatus = await request('GET', '/api/v1/review-qr');
    assert.strictEqual(onStatus.body.review_enabled, true, 'status reports the Review QR switch is on');
    assert.ok(captured.events[0].payload.token, 're-enabling syncs the active review QR token to the website');
    const posterSource = fs.readFileSync(path.join(__dirname, '..', 'server', 'services', 'review-qr.js'), 'utf8');
    assert.ok(!/NO LOGIN NEEDED/i.test(posterSource) && !/No account, OTP or password/i.test(posterSource), 'the printed review poster does not mention login');
    assert.ok(/RATE YOUR STAY/.test(posterSource), 'the printed review poster invites a star rating');
    console.log('✔ Test 8: Review QR enable/disable in Settings is saved, enforced and the poster has no login wording');

    console.log('\nALL 9 REVIEW QR TESTS PASSED');
  } catch (err) {
    console.error('\n✗ Review QR test failed:', err.message);
    if (err.stack) console.error(err.stack);
    process.exitCode = 1;
  } finally {
    if (server) server.close();
  }
}

run();
