// Demand-based dynamic room pricing.
// Covers the demand engine, AC / Non-AC separation, price protection,
// restoration, low-demand offers, snapshots, property isolation and the
// safety rule that a confirmed booking keeps its own rate.

const path = require('path');
process.env.NODE_ENV = 'test';
process.env.DB_PATH = process.env.DB_PATH || path.join(__dirname, '..', 'data', 'test-demand-pricing.db');

const assert = require('assert');
const http = require('http');
const { v4: uuidv4 } = require('uuid');
const app = require('../server/app');
const db = require('../server/config/database');
const runSeed = require('../server/db/seed');
const pricing = require('../server/services/pricing');
const demandPricing = require('../server/services/demand-pricing');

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

async function createProperty(code) {
  const id = uuidv4();
  await db.run(
    `INSERT INTO properties (id, name, code, business_date, default_ac_preference)
     VALUES (?, ?, ?, ?, 'ac')`,
    [id, `Demand Test ${code}`, code, isoDay(0)]
  );
  return id;
}

async function createCategory(propId, name, opts = {}) {
  const id = uuidv4();
  await db.run(
    `INSERT INTO room_types
     (id, property_id, name, code, base_rate, ac_pricing_enabled, ac_sale_mode, ac_base_rate,
      non_ac_base_rate, max_occupancy, extra_adult_rate, tax_rate)
     VALUES (?, ?, ?, ?, ?, 1, ?, ?, ?, 2, 0, 12)`,
    [
      id, propId, name, String(opts.code || name.slice(0, 6)).toUpperCase(),
      opts.base_rate || 2500, opts.sale_mode || 'both',
      opts.ac_rate || opts.base_rate || 2500, opts.non_ac_rate || 1800
    ]
  );
  return id;
}

async function createRooms(propId, roomTypeId, count, acType, prefix) {
  const ids = [];
  for (let i = 1; i <= count; i += 1) {
    const id = uuidv4();
    await db.run(
      `INSERT INTO rooms (id, property_id, room_number, room_type_id, operational_status, ac_type, cooling_capability)
       VALUES (?, ?, ?, ?, 'available', ?, ?)`,
      [id, propId, `${prefix}${i}`, roomTypeId, acType, acType]
    );
    ids.push(id);
  }
  return ids;
}

async function bookRooms(propId, roomTypeId, roomIds, guestId, from, to, acPref) {
  for (const roomId of roomIds) {
    await db.run(
      `INSERT INTO reservations
       (id, booking_reference, property_id, guest_id, check_in_date, check_out_date, room_type_id,
        assigned_room_id, adult_count, rate_per_night, status, room_count, ac_preference)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, 2500, 'confirmed', 1, ?)`,
      [uuidv4(), `DP-${uuidv4().slice(0, 8)}`, propId, guestId, from, to, roomTypeId, roomId, acPref]
    );
  }
}

async function setSettings(propId, patch) {
  const current = await demandPricing.getSettings(propId);
  const clean = demandPricing.validateSettingsPatch(current, patch);
  return demandPricing.saveSettings(propId, clean);
}

async function main() {
  console.log('======================================================');
  console.log('  Nexuzy PMS — Demand Pricing Tests                  ');
  console.log('======================================================\n');

  await runSeed({ force: true });
  server = app.listen(0);
  await new Promise(resolve => server.once('listening', resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;

  try {
    const login = await request('POST', '/api/v1/auth/login', { username: 'admin', password: 'admin123' }, '');
    assert.strictEqual(login.status, 200, 'Admin login');
    token = login.body.token;
    propertyId = login.body.user.property_id;

    // 1. The feature is off by default and keeps every price unchanged.
    const initial = await request('GET', '/api/v1/revenue/settings');
    assert.strictEqual(initial.status, 200, JSON.stringify(initial.body));
    assert.strictEqual(Number(initial.body.settings.is_enabled), 0);
    pass('Dynamic pricing is off by default for an existing hotel');

    const legacyPreview = await demandPricing.pricePreview(propertyId, {
      roomTypeId: 'rt-std-deluxe', checkIn: isoDay(1), checkOut: isoDay(3)
    });
    assert.strictEqual(legacyPreview.demand_enabled, false);
    assert.strictEqual(legacyPreview.final_nightly_rate, legacyPreview.base_nightly_rate);
    pass('With the feature off, the nightly rate equals the base rate');

    // 2. A clean test hotel: one mixed category, 6 AC and 6 Non-AC rooms.
    const propA = await createProperty('DPA');
    const guest = await db.get('SELECT id FROM guests LIMIT 1');
    assert.ok(guest, 'A seeded guest exists');
    const mixedType = await createCategory(propA, 'Deluxe Dynamic', {
      base_rate: 2500, ac_rate: 2500, non_ac_rate: 1800, sale_mode: 'both'
    });
    const acRooms = await createRooms(propA, mixedType, 6, 'ac', 'DA');
    const nonAcRooms = await createRooms(propA, mixedType, 6, 'non_ac', 'DN');
    // 5 of 6 AC rooms are full, no Non-AC room is sold.
    await bookRooms(propA, mixedType, acRooms.slice(0, 5), guest.id, isoDay(0), isoDay(3), 'ac');

    let settings = await setSettings(propA, {
      is_enabled: 1,
      high_demand_enabled: 1,
      high_demand_threshold: 40,
      normal_demand_threshold: 30,
      high_adjustment_type: 'fixed',
      high_adjustment_value: 300,
      max_increase_percent: 30,
      low_demand_enabled: 1,
      low_demand_threshold: 20,
      max_discount_percent: 25,
      automatic_low_discount: 0
    });
    assert.strictEqual(Number(settings.is_enabled), 1);

    const acQuote = await pricing.quote(
      await db.get('SELECT * FROM room_types WHERE id = ?', [mixedType]),
      {
        acType: 'ac', checkIn: isoDay(1), checkOut: isoDay(2), rooms: 1, adults: 1,
        demand: await demandPricing.quoteContext(propA, await db.get('SELECT * FROM room_types WHERE id = ?', [mixedType]), 'ac', isoDay(1), isoDay(2))
      }
    );
    assert.strictEqual(acQuote.demand_level, 'high');
    assert.strictEqual(acQuote.occupancy_percent, 83.33);
    assert.strictEqual(acQuote.pre_demand_rate, 2500);
    assert.strictEqual(acQuote.final_nightly_rate, 2800);
    assert.strictEqual(acQuote.demand_adjustment, 300);
    pass('High demand adds a fixed ₹300 once, from the base rate (₹2,500 → ₹2,800)');

    // 2b. The high-demand limit is for total hotel bookings, not one category.
    // 5 of 6 AC rooms (83%) are full, but total hotel occupancy is 5/12 = 41.7%.
    await setSettings(propA, { high_demand_threshold: 60, normal_demand_threshold: 40 });
    const belowTotal = await demandPricing.pricePreview(propA, {
      roomTypeId: mixedType, acType: 'ac', checkIn: isoDay(1), checkOut: isoDay(2)
    });
    assert.notStrictEqual(belowTotal.demand_level, 'high', 'One category above the limit must not raise prices while total occupancy is below it');
    assert.strictEqual(belowTotal.final_nightly_rate, 2500);
    pass('High-demand increase waits for the total hotel booking limit, not one category');

    // Restore the total occupancy limit that the 12-room test hotel crosses.
    await setSettings(propA, { high_demand_threshold: 40, normal_demand_threshold: 30 });

    // 3. When total hotel bookings cross the set limit, every category gets the
    // increase, including Non-AC rooms whose own category is still empty.
    const nacQuote = await pricing.quote(
      await db.get('SELECT * FROM room_types WHERE id = ?', [mixedType]),
      {
        acType: 'non_ac', checkIn: isoDay(1), checkOut: isoDay(2), rooms: 1, adults: 1,
        demand: await demandPricing.quoteContext(propA, await db.get('SELECT * FROM room_types WHERE id = ?', [mixedType]), 'non_ac', isoDay(1), isoDay(2))
      }
    );
    assert.strictEqual(nacQuote.demand_level, 'high');
    assert.strictEqual(nacQuote.demand_adjustment, 300);
    assert.strictEqual(nacQuote.final_nightly_rate, 2100);
    pass('Total booking limit crossed: price increase applies to every room category');

    // 4. Percentage increase, capped by the maximum increase.
    await setSettings(propA, { high_adjustment_type: 'percent', high_adjustment_value: 15, max_increase_percent: 30 });
    let percentQuote = await demandPricing.pricePreview(propA, {
      roomTypeId: mixedType, acType: 'ac', checkIn: isoDay(1), checkOut: isoDay(2)
    });
    assert.strictEqual(percentQuote.final_nightly_rate, 2875);
    await setSettings(propA, { high_adjustment_value: 50, max_increase_percent: 10 });
    percentQuote = await demandPricing.pricePreview(propA, {
      roomTypeId: mixedType, acType: 'ac', checkIn: isoDay(1), checkOut: isoDay(2)
    });
    assert.strictEqual(percentQuote.final_nightly_rate, 2750);
    pass('Percent increase is applied once and capped at the maximum increase');

    // 5. Price protection wins over the demand adjustment.
    await setSettings(propA, { high_adjustment_value: 15, max_increase_percent: 30, max_room_price: 2600 });
    let guarded = await demandPricing.pricePreview(propA, {
      roomTypeId: mixedType, acType: 'ac', checkIn: isoDay(1), checkOut: isoDay(2)
    });
    assert.strictEqual(guarded.final_nightly_rate, 2600);
    await setSettings(propA, { max_room_price: 0, min_room_price: 2900 });
    guarded = await demandPricing.pricePreview(propA, {
      roomTypeId: mixedType, acType: 'ac', checkIn: isoDay(1), checkOut: isoDay(2)
    });
    assert.strictEqual(guarded.final_nightly_rate, 2900);
    await setSettings(propA, { min_room_price: 0 });
    pass('Maximum and minimum selling prices protect the final rate');

    // 6. Demand falls, the price returns to the base rate (hysteresis safe).
    await db.run("UPDATE reservations SET status = 'cancelled' WHERE property_id = ?", [propA]);
    await demandPricing.evaluateProperty(propA);
    let restored = await demandPricing.pricePreview(propA, {
      roomTypeId: mixedType, acType: 'ac', checkIn: isoDay(1), checkOut: isoDay(2)
    });
    assert.notStrictEqual(restored.demand_level, 'high');
    assert.strictEqual(restored.final_nightly_rate, 2500);
    pass('The rate returns to the base rate when demand drops');

    // 7. Low demand creates pending offers, and they wait for approval.
    settings = await setSettings(propA, { low_demand_enabled: 1, low_demand_threshold: 20 });
    const evaluation = await demandPricing.evaluateProperty(propA);
    assert.strictEqual(evaluation.enabled, true, JSON.stringify(evaluation));
    assert.ok(evaluation.snapshots > 0, JSON.stringify(evaluation));
    const offers = await demandPricing.listRecommendations(propA, { status: 'pending' });
    assert.ok(offers.length > 0, 'Low-demand offers exist');
    const offer = offers[0];
    assert.strictEqual(offer.status, 'pending');
    assert.ok(Number(offer.suggested_rate) < Number(offer.original_rate));
    const beforeApproval = await demandPricing.pricePreview(propA, {
      roomTypeId: mixedType, acType: 'ac', checkIn: isoDay(1), checkOut: isoDay(2)
    });
    assert.strictEqual(beforeApproval.final_nightly_rate, 2500);
    pass(`Low demand creates ${offers.length} offer(s) and changes no price until approval`);

    // 8. Approved offer + automatic policy lowers the new quotation.
    await setSettings(propA, { automatic_low_discount: 1 });
    const approved = await demandPricing.decideRecommendation(propA, offer.id, 'approved', null);
    assert.strictEqual(approved.status, 'approved');
    const discounted = await demandPricing.pricePreview(propA, {
      roomTypeId: mixedType, acType: 'ac', checkIn: isoDay(1), checkOut: isoDay(2)
    });
    assert.ok(discounted.final_nightly_rate < 2500, JSON.stringify(discounted));
    assert.strictEqual(discounted.demand_level, 'low');
    pass(`An approved offer applies only when automatic low pricing is on (₹${discounted.final_nightly_rate})`);

    // 9. A confirmed booking keeps its saved rate.
    const savedRate = await db.get(
      "SELECT rate_per_night FROM reservations WHERE property_id = ? AND status = 'confirmed' LIMIT 1",
      [propertyId]
    );
    const before = await db.all('SELECT id, rate_per_night FROM reservations WHERE property_id = ?', [propertyId]);
    await setSettings(propertyId, {
      is_enabled: 1, high_demand_threshold: 95, normal_demand_threshold: 90, high_adjustment_value: 25
    });
    await demandPricing.evaluateProperty(propertyId);
    const after = await db.all('SELECT id, rate_per_night FROM reservations WHERE property_id = ?', [propertyId]);
    assert.deepStrictEqual(after, before, 'Reservation rates must not change');
    if (savedRate) assert.ok(Number(savedRate.rate_per_night) > 0);
    pass('Confirmed bookings keep their own saved rate');

    // 10. Repeated evaluation never duplicates a snapshot or an offer.
    await setSettings(propA, { low_demand_enabled: 1 });
    const firstRun = await db.get(
      "SELECT COUNT(*) AS n FROM demand_pricing_snapshots WHERE property_id = ?", [propA]
    );
    const firstOffers = await db.get(
      "SELECT COUNT(*) AS n FROM demand_pricing_recommendations WHERE property_id = ?", [propA]
    );
    await demandPricing.evaluateProperty(propA);
    await demandPricing.evaluateProperty(propA);
    const secondRun = await db.get(
      "SELECT COUNT(*) AS n FROM demand_pricing_snapshots WHERE property_id = ?", [propA]
    );
    const secondOffers = await db.get(
      "SELECT COUNT(*) AS n FROM demand_pricing_recommendations WHERE property_id = ?", [propA]
    );
    assert.strictEqual(Number(secondRun.n), Number(firstRun.n));
    assert.strictEqual(Number(secondOffers.n), Number(firstOffers.n));
    pass('A restart or repeated run never duplicates snapshots or offers');

    // 11. A second property is isolated.
    const propB = await createProperty('DPB');
    const otherSettings = await demandPricing.getSettings(propB);
    assert.strictEqual(Number(otherSettings.is_enabled), 0);
    const otherAnalytics = await demandPricing.analytics(propB);
    assert.strictEqual(otherAnalytics.kpi.total_sellable_rooms, 0);
    pass('Another property keeps its own setting and sees no foreign rooms');

    // 12. Seasonal rules stay in place; demand applies on top of them.
    await bookRooms(propA, mixedType, acRooms.slice(0, 5), guest.id, isoDay(0), isoDay(3), 'ac');
    await setSettings(propA, {
      is_enabled: 1, automatic_low_discount: 0, low_demand_threshold: 10,
      high_demand_threshold: 40, high_adjustment_type: 'percent', high_adjustment_value: 10,
      max_increase_percent: 30
    });
    await db.run(
      `INSERT INTO rate_rules (id, property_id, room_type_id, name, rule_type, adjustment_type, adjustment_value, priority, ac_type, is_active)
       VALUES (?, ?, ?, 'Festival', 'seasonal', 'percent', 20, 10, 'any', 1)`,
      [uuidv4(), propA, mixedType]
    );
    const ruleQuote = await demandPricing.pricePreview(propA, {
      roomTypeId: mixedType, acType: 'ac', checkIn: isoDay(1), checkOut: isoDay(2)
    });
    assert.strictEqual(ruleQuote.pre_demand_rate, 3000, JSON.stringify(ruleQuote));
    // The demand adjustment is 10% of the original base rate (250), added once
    // to the seasonal rate (3000), so it never compounds.
    assert.strictEqual(ruleQuote.final_nightly_rate, 3250, JSON.stringify(ruleQuote));
    pass('Seasonal rate applies first, then the demand adjustment from the base rate');

    // 13. Only admin and general manager can change the policy.
    const noAuth = await request('PUT', '/api/v1/revenue/settings', { is_enabled: 1 }, '');
    assert.strictEqual(noAuth.status, 401, JSON.stringify(noAuth.body));
    const badValue = await request('PUT', '/api/v1/revenue/settings', { high_demand_threshold: 150 });
    assert.strictEqual(badValue.status, 400);
    pass('Settings require sign-in and reject an invalid percentage');

    // 14. The dashboard reads the stored demand figures.
    const dashboard = await request('GET', `/api/v1/revenue/analytics?from=${isoDay(0)}&to=${isoDay(2)}`);
    assert.strictEqual(dashboard.status, 200, JSON.stringify(dashboard.body));
    assert.ok(Array.isArray(dashboard.body.trend));
    const offersApi = await request('GET', '/api/v1/revenue/recommendations');
    assert.strictEqual(offersApi.status, 200);
    assert.ok(Array.isArray(offersApi.body.recommendations));
    pass('The demand dashboard and offer list load for an authorized user');

    // 15. Calendar room count: a Both room is one physical room. It must not
    // be counted in AC and Non-AC together (18 rooms must show as 18, not 25).
    const propC = await createProperty('DPC');
    const bothType = await createCategory(propC, 'Both Calendar', {
      base_rate: 2000, ac_rate: 2000, non_ac_rate: 1500, sale_mode: 'both'
    });
    await createRooms(propC, bothType, 4, 'ac', 'CA');
    await createRooms(propC, bothType, 2, 'non_ac', 'CN');
    const bothRooms = await createRooms(propC, bothType, 3, 'both', 'CB');
    // Two Both rooms are booked for the first night.
    await bookRooms(propC, bothType, bothRooms.slice(0, 2), guest.id, isoDay(0), isoDay(2), 'ac');
    const bothAnalytics = await demandPricing.analytics(propC, { from: isoDay(0), to: isoDay(1) });
    const firstDay = bothAnalytics.daily[0];
    assert.strictEqual(firstDay.total_sellable_rooms, 9,
      `9 physical rooms (4 AC + 2 Non-AC + 3 Both), found ${firstDay.total_sellable_rooms}`);
    assert.strictEqual(firstDay.booked_rooms, 2,
      `Two booked Both rooms count once, found ${firstDay.booked_rooms}`);
    assert.strictEqual(firstDay.available_rooms, 7);
    assert.strictEqual(firstDay.occupancy_percent, 22.22);
    assert.strictEqual(bothAnalytics.trend[0].total_sellable_rooms, 9);
    assert.strictEqual(bothAnalytics.trend[0].booked_rooms, 2);
    assert.strictEqual(bothAnalytics.kpi.total_sellable_rooms, 9);
    pass('Calendar counts each Both room once (9 physical rooms, not 12)');

    console.log(`\n  ALL ${passCount} DEMAND PRICING TESTS PASSED\n`);
  } finally {
    server.close();
  }
}

main().catch(err => {
  console.error('\n✖ Demand pricing test failed:', err.message);
  if (err.stack) console.error(err.stack.split('\n').slice(0, 6).join('\n'));
  process.exitCode = 1;
}).then(() => {
  setTimeout(() => process.exit(process.exitCode || 0), 200);
});
