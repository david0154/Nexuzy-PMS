// Nexuzy PMS — Room QR, Guest Portal and LAN feature-toggle tests.
//
// Every switch is tested at the API, not only in the screen: turning a feature
// off must refuse the protected work and keep existing records.

const fs = require('fs');
const path = require('path');
process.env.NODE_ENV = 'test';
process.env.DB_PATH = process.env.DB_PATH || path.join(__dirname, '..', 'data', 'test-roomqr.db');
process.env.NEXUZY_ALLOW_LOOPBACK_GUEST_URL = '1';

const assert = require('assert');
const http = require('http');

const app = require('../server/app');
const db = require('../server/config/database');
const runSeed = require('../server/db/seed');

let server;
let baseUrl;
let adminToken = '';

function request(method, urlPath, body = null, token = adminToken, extraHeaders = {}) {
  return new Promise((resolve, reject) => {
    const url = new URL(urlPath, baseUrl);
    const headers = { 'Content-Type': 'application/json', ...extraHeaders };
    if (token) headers.Authorization = `Bearer ${token}`;
    const req = http.request(url, { method, headers }, (res) => {
      let data = '';
      res.on('data', chunk => { data += chunk; });
      res.on('end', () => {
        try { resolve({ status: res.statusCode, body: JSON.parse(data) }); }
        catch (err) { resolve({ status: res.statusCode, body: data }); }
      });
    });
    req.on('error', reject);
    if (body) req.write(JSON.stringify(body));
    req.end();
  });
}

async function login(username, password) {
  const res = await request('POST', '/api/v1/auth/login', { username, password }, '');
  assert.strictEqual(res.status, 200, `Login for ${username}: ${JSON.stringify(res.body)}`);
  return res.body.token;
}

async function setProperty(patch) {
  const res = await request('PATCH', '/api/v1/settings/property', patch);
  assert.strictEqual(res.status, 200, `Property update failed: ${JSON.stringify(res.body)}`);
  return res.body.property;
}

function requestBuffer(method, urlPath, body = null, token = adminToken) {
  return new Promise((resolve, reject) => {
    const url = new URL(urlPath, baseUrl);
    const headers = { 'Content-Type': 'application/json' };
    if (token) headers.Authorization = `Bearer ${token}`;
    const req = http.request(url, { method, headers }, (res) => {
      const chunks = [];
      res.on('data', chunk => chunks.push(chunk));
      res.on('end', () => {
        const buffer = Buffer.concat(chunks);
        resolve({ status: res.statusCode, buffer, text: buffer.toString('utf8').slice(0, 300) });
      });
    });
    req.on('error', reject);
    if (body) req.write(JSON.stringify(body));
    req.end();
  });
}

function pass(label) {
  console.log(`✔ ${label}`);
}

async function main() {
  console.log('========================================================');
  console.log('  Nexuzy PMS — Room QR, Guest Portal & LAN Tests');
  console.log('========================================================\n');

  // ---- Static modal check ------------------------------------------------
  const indexHtml = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
  const styles = fs.readFileSync(path.join(__dirname, '..', 'public', 'styles.css'), 'utf8');
  const backdrops = indexHtml.match(/class="[^"]*modal-backdrop[^"]*"/g) || [];
  const hiddenBackdrops = backdrops.filter(value => /\bhidden\b/.test(value));
  assert.ok(backdrops.length >= 23, `expected at least 23 modal backdrops, found ${backdrops.length}`);
  assert.strictEqual(hiddenBackdrops.length, backdrops.length, 'every modal backdrop must start hidden');
  assert.ok(/\.modal-backdrop\.hidden\s*\{[^}]*display:\s*none\s*!important/.test(styles), 'CSS must force a hidden modal closed');
  assert.ok(/\.modal-backdrop:not\(\.hidden\)\s*\{[^}]*display:\s*flex/.test(styles), 'CSS must show only open modals');
  const roomQrUi = fs.readFileSync(path.join(__dirname, '..', 'public', 'roomqr-ui.js'), 'utf8');
  assert.ok(!indexHtml.includes('Download PDF (all networks)') && !indexHtml.includes('Print Posters (all networks)'), 'room poster buttons print the standard single QR');
  assert.ok(roomQrUi.includes("fetchPosterPdf(ids, 'single')"), 'download and print use one QR for the auto-detected network');
  const roomQrService = fs.readFileSync(path.join(__dirname, '..', 'server', 'services', 'roomqr.js'), 'utf8');
  assert.ok(/options\.networks === 'all' \? 'all' : 'single'/.test(roomQrService), 'poster defaults to one QR, multi-network is explicit only');
  pass('all modal backdrops start hidden and room posters default to one QR');

  await runSeed({ force: true });
  server = app.listen(0);
  await new Promise(resolve => server.once('listening', resolve));
  baseUrl = `http://localhost:${server.address().port}`;
  adminToken = await login('admin', 'admin123');

  try {
    // Use a loopback guest address so the test does not need a real adapter.
    await setProperty({
      room_qr_enabled: true,
      guest_portal_enabled: true,
      guest_order_enabled: true,
      guest_bill_enabled: true,
      guest_service_enabled: true,
      guest_help_enabled: true,
      lan_guest_url: 'http://127.0.0.1:3030'
    });

    // ---- Feature state and diagnostics ----------------------------------
    const list = await request('GET', '/api/v1/room-qr');
    assert.strictEqual(list.status, 200, `room QR list: ${JSON.stringify(list.body)}`);
    assert.strictEqual(list.body.room_qr_enabled, true, 'room QR starts enabled');
    assert.ok(Array.isArray(list.body.rooms) && list.body.rooms.length > 0, 'rooms are listed');
    pass('room QR list reports the feature and its rooms');

    const diag = await request('GET', '/api/v1/room-qr/diagnostics');
    assert.strictEqual(diag.status, 200, `diagnostics: ${JSON.stringify(diag.body)}`);
    assert.ok(Array.isArray(diag.body.checks) && diag.body.checks.length >= 10, 'diagnostics return the full check list');
    pass('diagnostics return actionable checks');

    // Network diagnostics must not mark the optional .nexuzy hostnames as red
    // failures while the auto-detected LAN IP URLs are available.
    const netDiag = await request('GET', '/api/v1/network/diagnostics');
    assert.strictEqual(netDiag.status, 200, JSON.stringify(netDiag.body));
    const staffUrlCheck = (netDiag.body.checks || []).find(check => check.key === 'staff_url');
    const guestQrCheck = (netDiag.body.checks || []).find(check => check.key === 'guest_qr_url');
    const staffHostCheck = (netDiag.body.checks || []).find(check => check.key === 'staff_hostname');
    const guestHostCheck = (netDiag.body.checks || []).find(check => check.key === 'guest_hostname');
    assert.ok(staffUrlCheck && guestQrCheck && staffHostCheck && guestHostCheck, 'network diagnostics include IP URL and optional hostname checks');
    if (staffUrlCheck.ok) assert.notStrictEqual(staffHostCheck.ok, false, 'staff hostname is informational when the LAN IP URL works');
    if (guestQrCheck.ok) assert.notStrictEqual(guestHostCheck.ok, false, 'guest hostname is informational when the room QR IP URL works');
    pass('optional .nexuzy hostnames never show a red failure while IP URLs are ready');

    // ---- Generate and de-duplicate --------------------------------------
    const roomId = 'room-101';
    const first = await request('POST', '/api/v1/room-qr/generate', { room_ids: [roomId] });
    assert.strictEqual(first.status, 200, `generate: ${JSON.stringify(first.body)}`);
    assert.strictEqual(first.body.created.length, 1, 'one QR created');
    const countRow = await db.get('SELECT COUNT(*) AS count FROM room_qr_codes WHERE property_id = ? AND room_id = ?', ['prop-nexuzy-01', roomId]);
    assert.strictEqual(Number(countRow.count), 1, 'exactly one QR row exists');

    const again = await request('POST', '/api/v1/room-qr/generate', { room_ids: [roomId] });
    assert.strictEqual(again.status, 200);
    assert.strictEqual(again.body.created.length, 0, 'repeated generation creates nothing');
    const countAgain = await db.get('SELECT COUNT(*) AS count FROM room_qr_codes WHERE property_id = ? AND room_id = ?', ['prop-nexuzy-01', roomId]);
    assert.strictEqual(Number(countAgain.count), 1, 'no duplicate QR record');
    pass('generation is permanent and never duplicates a room record');

    const qrRow = await db.get('SELECT * FROM room_qr_codes WHERE property_id = ? AND room_id = ?', ['prop-nexuzy-01', roomId]);
    const token = qrRow.qr_token;

    // ---- Guest resolve with a checked-in stay ---------------------------
    const resolved = await request('POST', '/api/v1/guest-room/resolve', { qr_token: token }, '');
    assert.strictEqual(resolved.status, 200, `resolve: ${JSON.stringify(resolved.body)}`);
    assert.ok(resolved.body.session_token, 'a guest session was created');
    const guestToken = resolved.body.session_token;
    pass('a valid room token opens a session for the occupied stay');

    const menu = await request('GET', '/api/v1/guest-room/menu', null, '', { 'x-guest-session': guestToken });
    assert.strictEqual(menu.status, 200, `menu: ${JSON.stringify(menu.body)}`);
    const bill = await request('GET', '/api/v1/guest-room/bill', null, '', { 'x-guest-session': guestToken });
    assert.strictEqual(bill.status, 200, `bill: ${JSON.stringify(bill.body)}`);
    pass('guest menu and bill work while every service is enabled');

    // ---- Room QR guest rating and review (no login needed) ---------------
    const reviewInitial = await request('GET', '/api/v1/guest-room/review', null, '', { 'x-guest-session': guestToken });
    assert.strictEqual(reviewInitial.status, 200, `guest review GET: ${JSON.stringify(reviewInitial.body)}`);
    assert.strictEqual(reviewInitial.body.review, null, 'no review exists before the guest submits one');
    const badRating = await request('POST', '/api/v1/guest-room/review', { rating: 0, message: 'Test' }, '', { 'x-guest-session': guestToken });
    assert.strictEqual(badRating.status, 400, 'a rating outside 1-5 is refused');
    const reviewPosted = await request('POST', '/api/v1/guest-room/review', {
      rating: 5,
      title: 'Great room',
      message: 'Very clean room and friendly staff.'
    }, '', { 'x-guest-session': guestToken });
    assert.strictEqual(reviewPosted.status, 200, `guest review POST: ${JSON.stringify(reviewPosted.body)}`);
    assert.strictEqual(reviewPosted.body.review.rating, 5, 'the room QR review keeps the star rating');
    const reviewAgain = await request('GET', '/api/v1/guest-room/review', null, '', { 'x-guest-session': guestToken });
    assert.strictEqual(reviewAgain.body.review.rating, 5, 'the saved rating is returned to the guest');
    const staffReviews = await request('GET', '/api/v1/review-qr');
    assert.strictEqual(staffReviews.status, 200, `review QR list: ${JSON.stringify(staffReviews.body)}`);
    const roomReview = (staffReviews.body.reviews || []).find(row => row.source === 'room_qr');
    assert.ok(roomReview, 'the Room QR review appears in the Review QR list');
    assert.strictEqual(roomReview.rating, 5, 'staff see the guest star rating');
    assert.ok(roomReview.room_number, 'staff see the room number on the review');
    pass('Room QR guest review and 1-5 star rating work without guest login');

    // ---- Review QR switch in Settings ------------------------------------
    await setProperty({ review_qr_enabled: false });
    const featureOff = await request('POST', '/api/v1/guest-room/resolve', { qr_token: token }, '');
    assert.strictEqual(featureOff.status, 200, `resolve while review off: ${JSON.stringify(featureOff.body)}`);
    assert.strictEqual(featureOff.body.hotel.features.guest_reviews, false, 'the guest portal reports reviews off');
    const reviewGetOff = await request('GET', '/api/v1/guest-room/review', null, '', { 'x-guest-session': guestToken });
    assert.strictEqual(reviewGetOff.status, 403, 'reviews off blocks the guest review API');
    const reviewPostOff = await request('POST', '/api/v1/guest-room/review', { rating: 4, message: 'Nice' }, '', { 'x-guest-session': guestToken });
    assert.strictEqual(reviewPostOff.status, 403, 'reviews off blocks new guest ratings');
    await setProperty({ review_qr_enabled: true });
    const reviewBack = await request('GET', '/api/v1/guest-room/review', null, '', { 'x-guest-session': guestToken });
    assert.strictEqual(reviewBack.status, 200, 're-enabling Review QR restores the guest review form');
    pass('Review QR enable/disable in Settings is enforced on the Room QR guest portal');

    // ---- Individual guest service switches ------------------------------
    await setProperty({ guest_order_enabled: false });
    const menuOff = await request('GET', '/api/v1/guest-room/menu', null, '', { 'x-guest-session': guestToken });
    assert.strictEqual(menuOff.status, 403, 'ordering off blocks the menu API');
    const ordersOff = await request('GET', '/api/v1/guest-room/orders', null, '', { 'x-guest-session': guestToken });
    assert.strictEqual(ordersOff.status, 403, 'ordering off blocks the orders API');
    await setProperty({ guest_order_enabled: true });

    await setProperty({ guest_service_enabled: false, guest_help_enabled: true });
    const requestsOff = await request('POST', '/api/v1/guest-room/requests', { category: 'housekeeping' }, '', { 'x-guest-session': guestToken });
    assert.strictEqual(requestsOff.status, 403, 'service off blocks a housekeeping request');
    const helpStill = await request('POST', '/api/v1/guest-room/requests', { category: 'general', description: 'Need help with the TV.' }, '', { 'x-guest-session': guestToken });
    assert.strictEqual(helpStill.status, 201, `help request still allowed: ${JSON.stringify(helpStill.body)}`);
    await setProperty({ guest_service_enabled: true });

    await setProperty({ guest_service_enabled: false, guest_help_enabled: false });
    const allOff = await request('GET', '/api/v1/guest-room/requests', null, '', { 'x-guest-session': guestToken });
    assert.strictEqual(allOff.status, 403, 'both switches off block service requests');
    await setProperty({ guest_service_enabled: true, guest_help_enabled: true });
    pass('each guest service switch is enforced on its own API');

    // ---- QR disable revokes the session ---------------------------------
    const disable = await request('PATCH', `/api/v1/room-qr/${roomId}`, { is_active: false });
    assert.strictEqual(disable.status, 200, `disable: ${JSON.stringify(disable.body)}`);
    const closed = await request('GET', '/api/v1/guest-room/bill', null, '', { 'x-guest-session': guestToken });
    assert.strictEqual(closed.status, 401, 'disabling a QR revokes its guest sessions');
    const scanDisabled = await request('POST', '/api/v1/guest-room/resolve', { qr_token: token }, '');
    assert.strictEqual(scanDisabled.status, 403, 'a disabled QR cannot open a new session');
    await request('PATCH', `/api/v1/room-qr/${roomId}`, { is_active: true });
    pass('disabling one QR revokes its guest sessions and blocks rescans');

    // ---- Regeneration invalidates the old token -------------------------
    const rotated = await request('POST', `/api/v1/room-qr/${roomId}/regenerate`, {});
    assert.strictEqual(rotated.status, 200, `regenerate: ${JSON.stringify(rotated.body)}`);
    const afterRotate = await db.get('SELECT qr_token FROM room_qr_codes WHERE property_id = ? AND room_id = ?', ['prop-nexuzy-01', roomId]);
    assert.notStrictEqual(afterRotate.qr_token, token, 'regeneration replaces the permanent token');
    const oldScan = await request('POST', '/api/v1/guest-room/resolve', { qr_token: token }, '');
    assert.strictEqual(oldScan.status, 404, 'the old printed token no longer resolves');
    pass('regeneration invalidates the old printed QR');

    // ---- Room QR switch --------------------------------------------------
    const before = Number((await db.get('SELECT COUNT(*) AS count FROM room_qr_codes WHERE property_id = ?', ['prop-nexuzy-01'])).count);
    await setProperty({ room_qr_enabled: false });
    const listOff = await request('GET', '/api/v1/room-qr');
    assert.strictEqual(listOff.body.room_qr_enabled, false, 'list reports the switch is off');
    const generateOff = await request('POST', '/api/v1/room-qr/generate', { room_ids: [roomId] });
    assert.strictEqual(generateOff.status, 403, 'generation is refused when Room QR is off');
    const posterOff = await request('GET', `/api/v1/room-qr/${roomId}/poster?format=png`);
    assert.strictEqual(posterOff.status, 403, 'poster download is refused when Room QR is off');
    const resolveOff = await request('POST', '/api/v1/guest-room/resolve', { qr_token: afterRotate.qr_token }, '');
    assert.strictEqual(resolveOff.status, 403, 'a disabled Room QR cannot create a guest session');
    assert.match(String(resolveOff.body.error), /Room QR is disabled/i, 'the reason names the switch');
    const after = Number((await db.get('SELECT COUNT(*) AS count FROM room_qr_codes WHERE property_id = ?', ['prop-nexuzy-01'])).count);
    assert.strictEqual(after, before, 'turning the switch off keeps every QR record');
    await setProperty({ room_qr_enabled: true });
    pass('Room QR OFF blocks generation, posters and guest sessions, and keeps records');

    // ---- Guest Portal switch --------------------------------------------
    await setProperty({ guest_portal_enabled: false });
    const portalScan = await request('POST', '/api/v1/guest-room/resolve', { qr_token: afterRotate.qr_token }, '');
    assert.strictEqual(portalScan.status, 403, 'Guest Portal off blocks new sessions');
    assert.match(String(portalScan.body.error), /disabled/i);
    await setProperty({ guest_portal_enabled: true });
    const portalBack = await request('POST', '/api/v1/guest-room/resolve', { qr_token: afterRotate.qr_token }, '');
    assert.strictEqual(portalBack.status, 200, 're-enabling the portal restores access');
    pass('Guest Portal OFF blocks sessions and re-enabling restores them');

    // ---- LAN switch ------------------------------------------------------
    const lanOff = await request('PATCH', '/api/v1/network/config', { enabled: false });
    assert.strictEqual(lanOff.status, 200, `LAN off: ${JSON.stringify(lanOff.body)}`);
    assert.strictEqual(lanOff.body.enabled, false, 'LAN status reports off');
    const lanScan = await request('POST', '/api/v1/guest-room/resolve', { qr_token: afterRotate.qr_token }, '');
    assert.strictEqual(lanScan.status, 403, 'guest access is blocked when LAN is off');
    await request('PATCH', '/api/v1/network/config', { enabled: true });
    pass('LAN OFF blocks guest access and can be switched back on');

    // ---- Multi-network poster options ------------------------------------
    // 'single' is the standard poster for the chosen network; 'all' adds every
    // other detected network. Both reuse the same permanent room token.
    const tokenBeforePosters = await db.get('SELECT qr_token FROM room_qr_codes WHERE property_id = ? AND room_id = ?', ['prop-nexuzy-01', roomId]);
    const netStatus = (await request('GET', '/api/v1/network/status')).body;
    const lanAddress = (netStatus.addresses || [])[0];
    if (!lanAddress) {
      // No private adapter in this environment: the poster must refuse the
      // loopback URL instead of printing an unscannable code.
      const loopbackPoster = await requestBuffer('GET', `/api/v1/room-qr/${roomId}/poster?format=pdf&networks=single`);
      assert.strictEqual(loopbackPoster.status, 409, 'a loopback guest URL is never printed');
      pass('posters refuse a loopback address (no private LAN adapter in this test host)');
    } else {
      await setProperty({ lan_guest_url: `http://${lanAddress.address}:${netStatus.guest_port_live || 3030}` });
      const defaultPoster = await requestBuffer('GET', `/api/v1/room-qr/${roomId}/poster?format=pdf`);
      assert.strictEqual(defaultPoster.status, 200, `default poster: ${JSON.stringify(defaultPoster.text)}`);
      assert.ok(defaultPoster.buffer.slice(0, 5).toString() === '%PDF-', 'default poster is one single-QR PDF');
      const singlePoster = await requestBuffer('GET', `/api/v1/room-qr/${roomId}/poster?format=pdf&networks=single`);
      assert.strictEqual(singlePoster.status, 200, `single-network poster: ${JSON.stringify(singlePoster.text)}`);
      assert.ok(singlePoster.buffer.slice(0, 5).toString() === '%PDF-', 'single poster is a PDF');
      const multiPoster = await requestBuffer('POST', '/api/v1/room-qr/posters/pdf', { room_ids: [roomId], networks: 'all' });
      assert.strictEqual(multiPoster.status, 200, `multi-network poster: ${JSON.stringify(multiPoster.text)}`);
      assert.ok(multiPoster.buffer.slice(0, 5).toString() === '%PDF-', 'multi-network poster is a PDF');
      const tokenAfterPosters = await db.get('SELECT qr_token FROM room_qr_codes WHERE property_id = ? AND room_id = ?', ['prop-nexuzy-01', roomId]);
      assert.strictEqual(tokenAfterPosters.qr_token, tokenBeforePosters.qr_token, 'poster options never change the room token');
      pass('single and multi-network posters print with one permanent room token');
    }

    // ---- Google Drive must not fake a sync -------------------------------
    await db.run("DELETE FROM system_settings WHERE setting_key = 'gdrive_config'");
    const fakeSync = await request('POST', '/api/v1/backup/gdrive-sync', {});
    assert.strictEqual(fakeSync.status, 400, 'an unconfigured Drive sync is refused');
    assert.match(String(fakeSync.body.error), /service account|folder/i);
    assert.ok(!/synchronized successfully/i.test(String(fakeSync.body.message || '')), 'no fake success message is returned');
    pass('Google Drive sync reports a real configuration error, not a fake success');

    // ---- Backward compatibility -----------------------------------------
    const preserved = await db.get('SELECT * FROM room_qr_codes WHERE property_id = ? AND room_id = ?', ['prop-nexuzy-01', roomId]);
    assert.ok(preserved && preserved.qr_token, 'the room keeps one permanent QR identity');
    pass('room QR records and tokens survive every switch');

    console.log('\nAll Room QR, Guest Portal and LAN tests passed.');
  } finally {
    await new Promise(resolve => server.close(resolve));
    await db.close();
  }
}

main().catch((err) => {
  console.error('\n✖ Test failed:', err.message);
  console.error(err.stack);
  process.exit(1);
});
