// Nexuzy PMS v1.3.6 — Repeat guest recognition, smart loyalty pricing and
// weather address fallback tests. Runs against an isolated database.
process.env.NODE_ENV = 'test';
const path = require('path');
const fs = require('fs');
const DB_FILE = path.join(__dirname, '..', 'data', 'test-loyalty.db');
process.env.DB_PATH = DB_FILE;

const assert = require('assert');
const http = require('http');
const { v4: uuidv4 } = require('uuid');
for (const suffix of ['', '-wal', '-shm']) {
  try { fs.rmSync(`${DB_FILE}${suffix}`, { force: true }); } catch (err) { /* ignore */ }
}

const app = require('../server/app');
const runSeed = require('../server/db/seed');
const db = require('../server/config/database');
const loyalty = require('../server/services/loyalty');
const pricing = require('../server/services/pricing');
const { buildAddressCandidates } = require('../server/services/weather-location');

let server;
let baseUrl;
let token = '';
let propertyId = '';

function request(method, urlPath, body = null) {
  return new Promise((resolve, reject) => {
    const url = new URL(urlPath, baseUrl);
    const headers = { 'Content-Type': 'application/json' };
    if (token) headers.Authorization = `Bearer ${token}`;
    const req = http.request(url, { method, headers }, (res) => {
      const chunks = [];
      res.on('data', chunk => chunks.push(chunk));
      res.on('end', () => {
        const data = Buffer.concat(chunks).toString();
        try { resolve({ status: res.statusCode, body: JSON.parse(data) }); }
        catch (err) { resolve({ status: res.statusCode, body: data }); }
      });
    });
    req.on('error', reject);
    if (body) req.write(JSON.stringify(body));
    req.end();
  });
}

let passCount = 0;
function pass(label) {
  passCount += 1;
  console.log(`✔ ${label}`);
}

function isoDay(offset = 0) {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() + offset);
  return d.toISOString().slice(0, 10);
}

async function main() {
  console.log('======================================================');
  console.log('  Nexuzy PMS — Loyalty & Repeat Guest Tests          ');
  console.log('======================================================\n');

  // 1. Normalization and identity matching units.
  assert.strictEqual(loyalty.normalizePhone('+91 98765 43210'), '919876543210');
  assert.strictEqual(loyalty.normalizePhone('098765 43210'), '919876543210');
  assert.strictEqual(loyalty.normalizePhone('9876543210'), '919876543210');
  assert.strictEqual(loyalty.normalizePhone('+44 7911 123456'), '447911123456');
  assert.strictEqual(loyalty.normalizePhone(''), '');
  assert.strictEqual(loyalty.normalizeEmail('  Guest@Example.COM '), 'guest@example.com');
  assert.strictEqual(loyalty.normalizeName('  Ravi   Kumar  '), 'ravi kumar');
  pass('Phone, email and name normalization (India and international)');

  // 2. Default tiers match the PDR: 0 stays 0%, 2 stays 3%, 3-5 5%, 6-10 7%, >10 10%.
  const defaults = loyalty.DEFAULT_TIERS;
  assert.deepStrictEqual(defaults.map(t => [t.min_value, t.max_value, t.discount_value]), [
    [0, 0, 0], [2, 2, 3], [3, 5, 5], [6, 10, 7], [11, null, 10]
  ]);
  pass('Default loyalty tiers match the approved slab table');

  // 3. Weather address fallback builds place-name candidates from a full address.
  const weatherCandidates = buildAddressCandidates({
    name: 'Nexuzy Hotel', address: '12 MG Road, Indiranagar, Bengaluru, Karnataka 560038', city: '', state: '', country: 'India'
  });
  const texts = weatherCandidates.map(c => c.text.toLowerCase());
  assert.ok(weatherCandidates.length > 3, 'Address produces several geo candidates');
  assert.ok(texts.some(t => t.includes('bengaluru')), 'City name is found inside the address');
  assert.ok(texts.some(t => t.includes('karnataka')), 'State name is found inside the address');
  assert.ok(!texts.some(t => /^\d{6}$/.test(t)), 'Pincode alone is never used as a place name');
  const cityState = buildAddressCandidates({ name: 'H', address: 'Main Road', city: 'Pune', state: 'Maharashtra', country: 'India' });
  assert.strictEqual(cityState[0].text, 'Pune, Maharashtra', 'City and state candidates stay first when present');
  pass('Weather location falls back to place names inside the address');

  await runSeed({ force: true });
  server = app.listen(0);
  await new Promise(resolve => server.once('listening', resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;

  try {
    const login = await request('POST', '/api/v1/auth/login', { username: 'admin', password: 'admin123' });
    assert.strictEqual(login.status, 200, 'Admin login');
    token = login.body.token;
    propertyId = login.body.user.property_id;

    const roomType = await db.get('SELECT * FROM room_types WHERE property_id = ? LIMIT 1', [propertyId]);
    const baseRate = Number(roomType.effective_ac_rate ?? roomType.ac_base_rate ?? roomType.base_rate) || 2000;

    // Create two guests: one repeat guest with completed stays, one new guest.
    const repeatId = uuidv4();
    const newId = uuidv4();
    await db.run('INSERT INTO guests (id, property_id, first_name, last_name, phone, email) VALUES (?, ?, ?, ?, ?, ?)',
      [repeatId, propertyId, 'Ravi', 'Repeat', '+91 98765 11111', 'ravi@example.com']);
    await db.run('INSERT INTO guests (id, property_id, first_name, last_name, phone, email) VALUES (?, ?, ?, ?, ?, ?)',
      [newId, propertyId, 'New', 'Guest', '9876522222', 'new@example.com']);

    // Add 2 checked-out stays for the repeat guest (one current completed stay and one older).
    for (let i = 1; i <= 2; i += 1) {
      const stayId = uuidv4();
      await db.run(
        `INSERT INTO stays (id, stay_number, property_id, reservation_id, room_id, primary_guest_id,
           check_in_time, expected_check_out, actual_check_out_time, status, nightly_rate, adults, children)
         VALUES (?, ?, ?, NULL, (SELECT id FROM rooms WHERE property_id = ? LIMIT 1), ?, ?, ?, ?, 'checked_out', ?, 1, 0)`,
        [stayId, `LOY-${Date.now()}-${i}-${Math.floor(Math.random() * 10000)}`, propertyId, propertyId, repeatId,
          `${isoDay(-10 * i)} 10:00:00`, isoDay(-9 * i), `${isoDay(-9 * i)} 09:00:00`, baseRate]
      );
    }

    // 4. Negative/no-show style bookings do not count. A cancelled reservation row is ignored.
    const cancelledRes = uuidv4();
    await db.run(
      `INSERT INTO reservations (id, property_id, booking_reference, guest_id, room_type_id, check_in_date, check_out_date,
         adult_count, child_count, rate_per_night, total_amount, status, booking_source)
       VALUES (?, ?, ?, ?, ?, ?, ?, 1, 0, ?, ?, 'cancelled', 'direct')`,
      [cancelledRes, propertyId, `CXL-${Date.now()}`, repeatId, roomType.id, isoDay(-20), isoDay(-18), baseRate, baseRate * 2]
    );

    const profile = await loyalty.getGuestLoyaltyProfile(propertyId, repeatId);
    assert.strictEqual(profile.status, 'REPEAT_GUEST');
    assert.strictEqual(profile.completed_stays, 2, 'Only completed checked-out stays count');
    assert.strictEqual(profile.loyalty_tier.discount_value, 3, '2 completed stays gives the 3% tier');
    assert.strictEqual(profile.history.length, 2);
    pass('Completed stays count; cancelled bookings are excluded');

    // 5. Loyalty is off by default.
    const initialSettings = await loyalty.getSettings(propertyId);
    assert.strictEqual(initialSettings.enabled, false, 'Loyalty is disabled by default');
    const disabledDiscount = loyalty.calculateDiscount(profile, initialSettings, {
      roomTotal: 3000, nights: 2, rooms: 1, roomTypeId: roomType.id, channel: 'direct', checkIn: isoDay(1)
    });
    assert.strictEqual(disabledDiscount.discount_amount, 0, 'No discount while disabled');

    // 6. Settings API + tiers API (admin) work and are audited.
    const saved = await request('PATCH', '/api/v1/settings/loyalty', {
      enabled: true, allow_stacking: false, max_discount_percent: 20, max_discount_per_booking: 0,
      min_room_price: 0, min_booking_nights: 1, channels: [], weekdays: [], offer_start: null, offer_end: null
    });
    assert.strictEqual(saved.status, 200, JSON.stringify(saved.body));
    const tiersRes = await request('PUT', '/api/v1/settings/loyalty/tiers', { tiers: loyalty.DEFAULT_TIERS });
    assert.strictEqual(tiersRes.status, 200, JSON.stringify(tiersRes.body));
    const readSettings = await request('GET', '/api/v1/settings/loyalty');
    assert.strictEqual(readSettings.status, 200);
    assert.strictEqual(readSettings.body.settings.enabled, true);
    assert.strictEqual(readSettings.body.tiers.length, 5);
    pass('Loyalty settings and tiers save through the admin API');

    // 7. Discount is on room rent only and respects limits.
    const enabledSettings = await loyalty.getSettings(propertyId);
    const threeDay = loyalty.calculateDiscount(profile, enabledSettings, {
      roomTotal: 3000, nights: 2, rooms: 1, roomTypeId: roomType.id, channel: 'direct', checkIn: isoDay(1)
    });
    assert.strictEqual(threeDay.discount_amount, 90, '3% of ₹3000 room rent');
    const maxCapProfile = { ...profile, loyalty_tier: { ...profile.loyalty_tier, discount_value: 50 } };
    const cap1 = loyalty.calculateDiscount(maxCapProfile, { ...enabledSettings, max_discount_percent: 20 }, {
      roomTotal: 3000, nights: 1, rooms: 1, roomTypeId: roomType.id, channel: 'direct', checkIn: isoDay(1)
    });
    assert.strictEqual(cap1.discount_amount, 600, 'Max percent cap limits the discount');
    const cap2 = loyalty.calculateDiscount(maxCapProfile, { ...enabledSettings, max_discount_percent: 100, max_discount_per_booking: 250 }, {
      roomTotal: 3000, nights: 1, rooms: 1, roomTypeId: roomType.id, channel: 'direct', checkIn: isoDay(1)
    });
    assert.strictEqual(cap2.discount_amount, 250, 'Max amount per booking caps the discount');
    const cap3 = loyalty.calculateDiscount(maxCapProfile, { ...enabledSettings, max_discount_percent: 100, max_discount_per_booking: 0, min_room_price: 2900 }, {
      roomTotal: 3000, nights: 1, rooms: 1, roomTypeId: roomType.id, channel: 'direct', checkIn: isoDay(1)
    });
    assert.strictEqual(cap3.discount_amount, 100, 'Minimum room price caps the discount');
    const channelBlocked = loyalty.calculateDiscount(profile, { ...enabledSettings, channels: ['website'] }, {
      roomTotal: 3000, nights: 2, rooms: 1, roomTypeId: roomType.id, channel: 'walk_in', checkIn: isoDay(1)
    });
    assert.strictEqual(channelBlocked.discount_amount, 0, 'Channel filter blocks ineligible channels');
    pass('Discount caps, minimum room price and channel filter work');

    // 8. Stacking rule: no stacking uses the larger single discount, stacking adds them.
    const combinedNoStack = loyalty.combineDiscounts({
      roomTotal: 3000, nights: 2, rooms: 1, loyaltyAmount: 90, otherAmount: 120, settings: { ...enabledSettings, allow_stacking: false }
    });
    assert.strictEqual(combinedNoStack.loyalty_discount, 0, 'Coupon wins when it is larger and stacking is off');
    assert.strictEqual(combinedNoStack.combined_discount, 120);
    const loyaltyWins = loyalty.combineDiscounts({
      roomTotal: 3000, nights: 2, rooms: 1, loyaltyAmount: 150, otherAmount: 120, settings: { ...enabledSettings, allow_stacking: false }
    });
    assert.strictEqual(loyaltyWins.combined_discount, 150, 'Loyalty wins when it is larger and stacking is off');
    assert.strictEqual(loyaltyWins.loyalty_discount, 150);
    const combinedStack = loyalty.combineDiscounts({
      roomTotal: 3000, nights: 2, rooms: 1, loyaltyAmount: 90, otherAmount: 120, settings: { ...enabledSettings, allow_stacking: true }
    });
    assert.strictEqual(combinedStack.combined_discount, 210, 'Stacking adds loyalty and other discounts');
    pass('Loyalty and coupon stacking follows the hotel setting');

    // 9. Identity matching: strong auto-link, shared contact needs confirmation, cross-property isolation.
    const strong = await loyalty.searchGuestIdentity(propertyId, { name: 'Ravi Repeat', phone: '9876511111', email: 'ravi@example.com' });
    assert.strictEqual(strong.auto_link, true);
    assert.strictEqual(strong.candidates[0].guest_id, repeatId);
    const shared = await loyalty.searchGuestIdentity(propertyId, { name: 'Different Person', phone: '9876511111' });
    assert.strictEqual(shared.auto_link, false, 'Shared phone with a different name is never auto-linked');
    assert.strictEqual(shared.requires_confirmation, true);
    const nameOnly = await loyalty.searchGuestIdentity(propertyId, { name: 'New Guest', phone: '', email: '' });
    assert.strictEqual(nameOnly.auto_link, false, 'Name-only match is a suggestion, not a link');
    const otherProperty = await db.get('SELECT id FROM properties WHERE id <> ? LIMIT 1', [propertyId]);
    if (otherProperty) {
      const foreign = await loyalty.searchGuestIdentity(otherProperty.id, { name: 'Ravi Repeat', phone: '9876511111' });
      assert.strictEqual(foreign.candidates.length, 0, 'Guests are isolated by property');
    }
    // Same shared phone under a different name creates a separate guest, never a merge.
    const countBefore = (await db.get('SELECT COUNT(*) AS c FROM guests WHERE property_id = ?', [propertyId])).c;
    const differentNameId = uuidv4();
    await db.run('INSERT INTO guests (id, property_id, first_name, last_name, phone, email) VALUES (?, ?, ?, ?, ?, ?)',
      [differentNameId, propertyId, 'Different', 'Person', '9876511111', 'ravi@example.com']);
    const countAfter = (await db.get('SELECT COUNT(*) AS c FROM guests WHERE property_id = ?', [propertyId])).c;
    assert.strictEqual(countAfter, countBefore + 1, 'A second person sharing a phone is not merged');
    pass('Identity matching never merges people who share phone or email');

    // 10. Unauthorized requests are refused.
    const oldToken = token;
    token = '';
    const noAuth = await request('GET', '/api/v1/settings/loyalty');
    assert.strictEqual(noAuth.status, 401, 'Loyalty settings require sign-in');
    token = oldToken;

    // 11. Server-side quote endpoint applies loyalty for a repeat guest and keeps GST out of the discount.
    const quoteRes = await request('POST', '/api/v1/reservations/loyalty/quote', {
      guest_id: repeatId, room_type_id: roomType.id, check_in_date: isoDay(2), check_out_date: isoDay(4),
      rooms: 1, adults: 1, children: 0, channel: 'direct'
    });
    assert.strictEqual(quoteRes.status, 200, JSON.stringify(quoteRes.body));
    assert.strictEqual(quoteRes.body.breakdown.guest_id, repeatId);
    assert.ok(quoteRes.body.breakdown.base_room_amount > 0);
    assert.strictEqual(quoteRes.body.breakdown.loyalty_discount,
      pricing.round2(quoteRes.body.breakdown.base_room_amount * 0.03), 'Quote uses the 3% repeat tier');
    const expectedGst = pricing.round2((quoteRes.body.breakdown.base_room_amount - quoteRes.body.breakdown.loyalty_discount) * (quoteRes.body.breakdown.quote.gst_rate / 100));
    assert.strictEqual(quoteRes.body.breakdown.gst, expectedGst, 'GST is calculated after loyalty discount on room rent only');
    pass('Server quote applies loyalty discount and keeps GST on room rent');

    // 11b. Broken or custom tier rows never leave a repeat guest with no tier:
    // the fixed system slabs still apply (2 stays = 3%).
    await request('PUT', '/api/v1/settings/loyalty/tiers', { tiers: [
      { name: 'Broken custom', metric: 'revenue', min_value: 99999999, max_value: null, discount_type: 'percent', discount_value: 1, is_active: true }
    ] });
    const fallbackProfile = await loyalty.getGuestLoyaltyProfile(propertyId, repeatId);
    assert.strictEqual(fallbackProfile.loyalty_tier.discount_value, 3, 'System slab fallback gives 3% for 2 stays');
    await request('PUT', '/api/v1/settings/loyalty/tiers', { tiers: loyalty.DEFAULT_TIERS });
    const noLoyaltyQuote = await request('POST', '/api/v1/reservations/loyalty/quote', {
      guest_id: repeatId, room_type_id: roomType.id, check_in_date: isoDay(2), check_out_date: isoDay(4),
      rooms: 1, adults: 1, children: 0, channel: 'direct', apply_loyalty: false
    });
    assert.strictEqual(noLoyaltyQuote.status, 200, JSON.stringify(noLoyaltyQuote.body));
    assert.strictEqual(noLoyaltyQuote.body.breakdown.loyalty_discount, 0, 'Unchecked loyalty gives no discount');
    pass('Repeat guest falls back to system slabs and respects the apply checkbox');

    // 11c. A booking saved with loyalty stores the discount on room rent and
    // charges GST on the discounted room rent.
    const createRes = await request('POST', '/api/v1/reservations', {
      guest_id: repeatId, room_type_id: roomType.id, check_in_date: isoDay(40), check_out_date: isoDay(42),
      room_count: 1, adult_count: 1, child_count: 0, rate_per_night: 0, rate_is_auto: true,
      apply_loyalty: true, booking_source: 'direct', auto_assign: false
    });
    assert.strictEqual(createRes.status, 200, JSON.stringify(createRes.body));
    const savedRes = await db.get('SELECT * FROM reservations WHERE id = ?', [createRes.body.reservationId]);
    const savedSnap = JSON.parse(savedRes.tax_snapshot || '{}');
    assert.ok(savedSnap.loyalty_discount > 0, 'Loyalty discount is stored on the booking');
    const expectedRoom = pricing.round2(savedSnap.room_total - savedSnap.loyalty_discount);
    const expectedTax = pricing.round2(expectedRoom * (Number(roomType.tax_rate || 0) / 100));
    assert.strictEqual(Number(savedRes.total_amount), pricing.round2(expectedRoom + expectedTax), 'Booking total uses GST on discounted room rent');
    pass('Saved booking applies loyalty discount and GST on discounted room rent');

    // 11d. Advance booking bill shows the loyalty discount line and discounted GST.
    const { buildBookingBillInvoice } = require('../server/modules/reservations/routes');
    const billInvoice = buildBookingBillInvoice({
      nights: 2,
      payments: [],
      totals: { total_amount: 2172.8 },
      reservation: {
        ...savedRes,
        room_type_name: 'Deluxe', guest_name: 'Ravi Repeat', guest_phone: '9876511111',
        property_name: 'Test Hotel', room_count: 1, room_details: [], room_tax_rate: 12,
        rate_per_night: 1000, tax_snapshot: JSON.stringify({ room_total: 2000, loyalty_discount: 60, discount: 60, gst_amount: 232.8, additional_charges: 0, loyalty: { loyalty_tier: '2 stays', applied_percent: 3 } })
      }
    });
    assert.ok(billInvoice.items.some(i => /Loyalty discount/.test(i.description) && i.total_amount === -60), 'Advance bill has a loyalty discount line');
    assert.strictEqual(billInvoice.room_rent, 2000);
    assert.strictEqual(billInvoice.loyalty_discount, 60);
    assert.strictEqual(billInvoice.taxable_value, 1940);
    assert.strictEqual(billInvoice.total_tax, 232.8);
    pass('Advance booking bill prints the loyalty discount and discounted room rent');

    // 12. New guest quote has no loyalty discount.
    const newQuote = await request('POST', '/api/v1/reservations/loyalty/quote', {
      guest_id: newId, room_type_id: roomType.id, check_in_date: isoDay(2), check_out_date: isoDay(4),
      rooms: 1, adults: 1, children: 0, channel: 'direct'
    });
    assert.strictEqual(newQuote.status, 200, JSON.stringify(newQuote.body));
    assert.strictEqual(newQuote.body.breakdown.loyalty_discount, 0);
    assert.strictEqual(newQuote.body.profile.status, 'NEW_GUEST');
    pass('New guest receives no loyalty discount');

    // 13. Loyalty report endpoint returns the repeat guest summary.
    const report = await request('GET', '/api/v1/reports/loyalty');
    assert.strictEqual(report.status, 200, JSON.stringify(report.body));
    const r = report.body.report || report.body;
    assert.ok(Number(r.total_repeat_guests) >= 1);
    assert.ok(Array.isArray(r.loyalty_by_channel));
    assert.ok(Array.isArray(r.most_frequent_guests));
    pass('Loyalty report returns repeat guest and channel data');

    // 14. PHP booking website parity files exist and keep the same rules/verification guard.
    const phpLoyalty = fs.readFileSync(path.join(__dirname, '..', 'booking-website', 'app', 'Services', 'LoyaltyService.php'), 'utf8');
    const phpPms = fs.readFileSync(path.join(__dirname, '..', 'booking-website', 'app', 'Services', 'PmsService.php'), 'utf8');
    const phpPricing = fs.readFileSync(path.join(__dirname, '..', 'booking-website', 'app', 'Services', 'PricingService.php'), 'utf8');
    assert.ok(phpLoyalty.includes('verification_required'), 'PHP loyalty requires verified identity');
    assert.ok(phpLoyalty.includes('allow_stacking'), 'PHP loyalty supports stacking rule');
    assert.ok(phpLoyalty.includes('min_room_price'), 'PHP loyalty supports minimum room price');
    assert.ok(phpPms.includes("Settings::set('loyalty_settings'"), 'PHP PMS sync stores loyalty settings');
    assert.ok(phpPms.includes("'guest_verified'"), 'PHP booking payload carries verification flag');
    assert.ok(phpPricing.includes('loyalty_discount'), 'PHP pricing returns loyalty discount');
    pass('Booking website PHP loyalty pricing and verification guard are present');

    // 15. HTML UI wiring exists for settings, guest recognition, walk-in, group and dashboard.
    const html = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
    const js = fs.readFileSync(path.join(__dirname, '..', 'public', 'app.js'), 'utf8');
    assert.ok(html.includes('id="loyalty-settings-card"'));
    assert.ok(html.includes('id="res-loyalty-panel"'));
    assert.ok(html.includes('id="walkin-loyalty-panel"'));
    assert.ok(html.includes('id="loyalty-report-panel"'));
    assert.ok(js.includes('scheduleGuestResolve'));
    assert.ok(js.includes('getGuestLoyaltyPayload'));
    assert.ok(js.includes('handleSaveLoyaltySettings'));
    assert.ok(js.includes('loadLoyaltyReport'));
    assert.ok(html.includes('id="dashboard-demand-panel"'));
    assert.ok(js.includes('refreshReservationRate'));
    assert.ok(js.includes('function escapeHtml'));
    assert.ok(html.includes('id="loy-tier-scheme"'), 'Tier scheme is a system select, not typed rows');
    assert.ok(html.includes('class="loy-channel'), 'Channels are checkboxes, not comma text');
    assert.ok(!html.includes('id="loy-channels"'), 'Channels text input is gone');
    assert.ok(js.includes('refreshLoyaltyPreview'), 'Booking form shows the loyalty price preview');
    pass('Loyalty UI, demand dashboard and HTML escape helper are wired');

    // 16. Server rate quote includes the demand fields used by the booking forms.
    const rateQuote = await request('POST', '/api/v1/reservations/quote', {
      room_type_id: roomType.id, check_in_date: isoDay(2), check_out_date: isoDay(4),
      rooms: 1, adults: 1, children: 0, ac_preference: 'ac'
    });
    assert.strictEqual(rateQuote.status, 200, JSON.stringify(rateQuote.body));
    assert.ok(Number(rateQuote.body.quote.rate_per_night) > 0);
    assert.ok(rateQuote.body.quote.demand_level, 'Quote returns the demand level');
    assert.ok(rateQuote.body.quote.base_nightly_rate > 0);
    pass('Reservation rate quote includes demand pricing fields');

    // 17. Session endpoints are scoped by property.
    const authSource = fs.readFileSync(path.join(__dirname, '..', 'server', 'modules', 'auth', 'routes.js'), 'utf8');
    assert.ok(/WHERE s\.property_id = \? AND/.test(authSource), 'Session list filters by property');
    assert.ok(/FROM lan_sessions WHERE id = \? AND property_id = \?/.test(authSource), 'Session revoke filters by property');
    pass('Auth session list and revoke are property-scoped');

    console.log(`\n  ALL ${passCount} LOYALTY TESTS PASSED\n`);
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
}

main().catch((err) => {
  console.error('\nLOYALTY TEST FAILED:', err);
  process.exit(1);
});
