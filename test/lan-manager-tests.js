// Nexuzy PMS — LAN Manager, guest portal isolation, hostname QR and devices.
// Runs against an isolated database so it never touches hotel data.

const path = require('path');
process.env.NODE_ENV = 'test';
process.env.DB_PATH = process.env.DB_PATH || path.join(__dirname, '..', 'data', 'test-lan.db');

const assert = require('assert');
const http = require('http');

const app = require('../server/app');
const { createGuestApp } = require('../server/guest-app');
const db = require('../server/config/database');
const runSeed = require('../server/db/seed');
const network = require('../server/modules/network/service');

let server;
let guestServer;
let baseUrl;
let guestBaseUrl;
let adminToken = '';

function request(method, urlPath, body = null, bearer = adminToken) {
  return new Promise((resolve, reject) => {
    const url = new URL(urlPath, baseUrl);
    const headers = { 'Content-Type': 'application/json' };
    if (bearer) headers.Authorization = `Bearer ${bearer}`;
    const req = http.request(url, { method, headers }, (res) => {
      let data = '';
      res.on('data', chunk => { data += chunk; });
      res.on('end', () => {
        try { resolve({ status: res.statusCode, body: JSON.parse(data) }); } catch (err) { resolve({ status: res.statusCode, body: data }); }
      });
    });
    req.on('error', reject);
    if (body) req.write(JSON.stringify(body));
    req.end();
  });
}

function guestRequest(urlPath) {
  return new Promise((resolve, reject) => {
    const url = new URL(urlPath, guestBaseUrl);
    http.get(url, (res) => {
      let data = '';
      res.on('data', chunk => { data += chunk; });
      res.on('end', () => resolve({ status: res.statusCode, body: data, headers: res.headers }));
    }).on('error', reject);
  });
}

async function login(username) {
  const res = await request('POST', '/api/v1/auth/login', { username, password: 'admin123' }, '');
  assert.strictEqual(res.status, 200, `Login for ${username}: ${JSON.stringify(res.body)}`);
  return res.body.token;
}

async function main() {
  console.log('========================================================');
  console.log('  Nexuzy PMS — LAN Manager & Guest Portal Tests         ');
  console.log('========================================================\n');

  await runSeed({ force: true });
  server = app.listen(0);
  await new Promise(resolve => server.once('listening', resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;

  guestServer = http.createServer(createGuestApp());
  await new Promise(resolve => guestServer.listen(0, '127.0.0.1', resolve));
  guestBaseUrl = `http://127.0.0.1:${guestServer.address().port}`;

  try {
    adminToken = await login('admin');

    // ---------------------------------------------------------
    // Canonical hostnames, ports and configuration validation
    // ---------------------------------------------------------
    const status = await request('GET', '/api/v1/network/status');
    assert.strictEqual(status.status, 200);
    assert.strictEqual(status.body.staff_hostname, 'pms.hotel.nexuzy');
    assert.strictEqual(status.body.guest_hostname, 'guest.hotel.nexuzy');
    assert.strictEqual(status.body.local_domain, 'hotel.nexuzy');
    assert.strictEqual(Number(status.body.staff_port), 5056);
    assert.strictEqual(Number(status.body.guest_port), 3030);
    assert.strictEqual(status.body.staff_url, `http://pms.hotel.nexuzy:${status.body.staff_port}`);
    assert.ok(status.body.dns_server_ip !== undefined);

    const badHost = await request('PATCH', '/api/v1/network/config', { staff_hostname: 'not a host!' });
    assert.strictEqual(badHost.status, 400, 'Invalid hostnames are rejected');
    const goodHost = await request('PATCH', '/api/v1/network/config', {
      staff_hostname: 'pms.hotel.nexuzy',
      guest_hostname: 'guest.hotel.nexuzy',
      local_domain: 'hotel.nexuzy',
      guest_port: 3030
    });
    assert.strictEqual(goodHost.status, 200, JSON.stringify(goodHost.body));
    assert.strictEqual(goodHost.body.staff_hostname, 'pms.hotel.nexuzy');
    console.log('✔ Canonical hostnames and 5056/3030 defaults are stored and validated');

    // ---------------------------------------------------------
    // Guest listener isolation
    // ---------------------------------------------------------
    const guestHome = await guestRequest('/guest-room.html');
    assert.strictEqual(guestHome.status, 200, 'Guest portal page is served');
    assert.ok(String(guestHome.body).includes('Guest Services'));
    for (const blocked of ['/app.js', '/index.html', '/admin-ui.js', '/api/v1/reservations', '/api/v1/settings']) {
      const res = await guestRequest(blocked);
      assert.strictEqual(res.status, 404, `Guest port must not expose ${blocked}`);
    }
    const roomPage = await guestRequest('/room/101?t=testtoken');
    assert.strictEqual(roomPage.status, 200, 'Canonical /room/<number> URL serves the portal page');
    const noSession = await guestRequest('/api/v1/guest-room/bill');
    assert.ok([400, 401, 403].includes(noSession.status), 'Guest APIs still require a guest session');
    console.log('✔ Guest port serves only the guest portal and guest APIs');

    // ---------------------------------------------------------
    // Room QR uses the guest hostname and /room/<number>?t=
    // ---------------------------------------------------------
    await db.run("UPDATE properties SET lan_guest_url = 'http://guest.hotel.nexuzy:3030' WHERE id = 'prop-nexuzy-01'");
    const generated = await request('POST', '/api/v1/room-qr/generate', { room_id: 'room-101' });
    assert.strictEqual(generated.status, 200, JSON.stringify(generated.body));
    const portalUrl = generated.body.created[0].portal_url;
    assert.ok(portalUrl.startsWith('http://guest.hotel.nexuzy:3030/room/101?t='), `Unexpected QR URL: ${portalUrl}`);
    assert.ok(!portalUrl.includes(String(status.body.staff_port)), 'Room QR must never use the staff port');
    console.log('✔ Room QR uses guest.hotel.nexuzy:3030/room/<room>?t=<token>');

    // ---------------------------------------------------------
    // A saved guest address with the staff port must be repaired
    // ---------------------------------------------------------
    await db.run("UPDATE properties SET lan_guest_url = 'http://127.0.0.1:9999' WHERE id = 'prop-nexuzy-01'");
    const repaired = await request('GET', '/api/v1/room-qr/room-101');
    assert.strictEqual(repaired.status, 200, JSON.stringify(repaired.body));
    assert.ok(
      String(repaired.body.qr.portal_url).startsWith('http://127.0.0.1:3030/room/101?t='),
      `Saved staff-port guest address must be corrected: ${repaired.body.qr.portal_url}`
    );
    console.log('✔ Stale guest address using the staff port is corrected to the guest port');

    // ---------------------------------------------------------
    // Guest LAN URL advertises the guest port, never the staff port
    // ---------------------------------------------------------
    const lanStatus = await request('GET', '/api/v1/network/status');
    if (lanStatus.body.guest_lan_url) {
      assert.ok(lanStatus.body.guest_lan_url.endsWith(':3030'), `guest_lan_url must use the guest port: ${lanStatus.body.guest_lan_url}`);
    }
    assert.strictEqual(Number(lanStatus.body.guest_port_live), 3030);
    console.log('✔ Guest LAN URL uses the guest portal port');

    // ---------------------------------------------------------
    // QR codes prefer the private address (works on any router)
    // ---------------------------------------------------------
    const staffQr = await request('GET', '/api/v1/network/qr?kind=staff');
    assert.strictEqual(staffQr.status, 200, JSON.stringify(staffQr.body));
    assert.ok(staffQr.body.url.endsWith(`:${lanStatus.body.staff_port}`), `Staff QR must use the staff port: ${staffQr.body.url}`);
    assert.ok(staffQr.body.alternate_url && staffQr.body.alternate_url.includes('pms.hotel.nexuzy'), 'The hostname remains available as an alternate');
    if (lanStatus.body.staff_lan_url) {
      assert.ok(!/^https?:\/\/pms\.hotel\.nexuzy/i.test(staffQr.body.url), `Staff QR must encode the LAN address: ${staffQr.body.url}`);
    }
    const guestQr = await request('GET', '/api/v1/network/qr?kind=guest');
    assert.strictEqual(guestQr.status, 200, JSON.stringify(guestQr.body));
    assert.ok(guestQr.body.url.endsWith(':3030'), `Guest QR must use the guest port: ${guestQr.body.url}`);
    if (lanStatus.body.guest_lan_url) {
      assert.ok(!/^https?:\/\/guest\.hotel\.nexuzy/i.test(guestQr.body.url), `Guest QR must encode the LAN address: ${guestQr.body.url}`);
    }
    console.log('✔ Staff and guest QR codes encode the private LAN address');

    // ---------------------------------------------------------
    // A computer on two private networks offers one URL per network
    // ---------------------------------------------------------
    const connect = await request('GET', '/api/v1/network/status');
    assert.ok(Array.isArray(connect.body.connect_urls), 'connect_urls must list every adapter');
    assert.ok(String(connect.body.hostname_note || '').includes('router'), 'The hostname caveat must be explicit');
    assert.ok(Array.isArray(connect.body.subnet_groups), 'Each network/subnet is reported separately');
    assert.ok(connect.body.multi_router && Array.isArray(connect.body.multi_router.guidance), 'Multi-router guidance is provided');
    for (const group of connect.body.subnet_groups) {
      assert.strictEqual(typeof group.peer_count, 'number', 'Each network reports how many devices were seen on it');
    }
    for (const row of connect.body.connect_urls) {
      assert.ok(Array.isArray(row.peers), 'Each adapter lists the devices seen on its network');
      assert.strictEqual(typeof row.peer_count, 'number', 'Each adapter counts the devices seen on its network');
    }
    for (const row of connect.body.connect_urls) {
      assert.strictEqual(row.staff_url, `http://${row.address}:${connect.body.staff_port}`);
      assert.strictEqual(row.guest_url, `http://${row.address}:${connect.body.guest_port_live}`);
      assert.ok(/\.\*$/.test(String(row.subnet || '')), `Every adapter carries its subnet: ${row.subnet}`);
      assert.ok(String(row.note || '').length > 0, 'Every adapter explains who can reach it');
      if (row.has_gateway === false) {
        assert.ok(/second router|no gateway/i.test(row.note), `A gateway-less adapter is described as a second router: ${row.note}`);
      }
    }
    const qrOptions = await request('GET', '/api/v1/network/qr?kind=guest');
    assert.ok(Array.isArray(qrOptions.body.addresses), 'The QR response must list selectable networks');
    for (const row of qrOptions.body.addresses) {
      assert.strictEqual(row.guest_url, `http://${row.address}:${connect.body.guest_port_live}`);
      assert.ok(!row.staff_url.endsWith(`:${connect.body.guest_port_live}`), 'A staff URL must keep the staff port');
    }
    console.log('✔ Every private network gets its own truthful staff and guest URL');

    // ---------------------------------------------------------
    // Room QR can target the network the guest phones use
    // ---------------------------------------------------------
    const roomQrList = await request('GET', '/api/v1/room-qr');
    assert.strictEqual(roomQrList.status, 200, JSON.stringify(roomQrList.body));
    assert.ok(Array.isArray(roomQrList.body.addresses), 'Room QR list must expose the network choices');
    assert.ok('portal_address' in roomQrList.body, 'The chosen address is reported back');
    const firstAddress = (connect.body.addresses[0] || {}).address;
    if (firstAddress) {
      await db.run("UPDATE properties SET lan_guest_url = 'http://guest.hotel.nexuzy:3030' WHERE id = 'prop-nexuzy-01'");
      const scoped = await request('GET', `/api/v1/room-qr/room-101?address=${encodeURIComponent(firstAddress)}`);
      assert.strictEqual(scoped.status, 200, JSON.stringify(scoped.body));
      assert.ok(
        String(scoped.body.qr.portal_url).startsWith(`http://${firstAddress}:3030/room/101?t=`),
        `A requested network must win over the saved hostname: ${scoped.body.qr.portal_url}`
      );
    }
    console.log('✔ Room QR uses the network selected for the guest phones');

    // ---------------------------------------------------------
    // Choosing Wi-Fi or Ethernet drives every URL, DNS record and QR
    // ---------------------------------------------------------
    if (connect.body.connect_urls.length) {
      // A live adapter (one with a default route) must be selectable; an
      // "Unidentified network" with no gateway is rejected because phones on
      // the hotel Wi-Fi can never reach it.
      const adapter = connect.body.connect_urls.find(row => row.has_gateway !== false) || connect.body.connect_urls[0];
      const deadAdapter = connect.body.connect_urls.find(row => row.has_gateway === false);
      if (deadAdapter) {
        // A gateway-less adapter is a second router or switch cabled to this
        // computer. Its devices reach it directly, so choosing it is honoured
        // (with an explanation) instead of refused.
        const secondRouter = await request('PATCH', '/api/v1/network/config', { preferred_interface: deadAdapter.interface });
        assert.strictEqual(secondRouter.status, 200, JSON.stringify(secondRouter.body));
        assert.strictEqual(secondRouter.body.preferred_interface, deadAdapter.interface);
        assert.strictEqual(secondRouter.body.staff_lan_url, deadAdapter.staff_url);
        assert.strictEqual(secondRouter.body.guest_lan_url, deadAdapter.guest_url);
        assert.ok(/gateway/i.test(String(secondRouter.body.interface_warning || '')), 'The second-router choice is explained');
      }
      const applied = await request('PATCH', '/api/v1/network/config', { preferred_interface: adapter.interface });
      assert.strictEqual(applied.status, 200, `Adapter selection: ${JSON.stringify(applied.body)}`);
      assert.strictEqual(applied.body.preferred_interface, adapter.interface);
      assert.strictEqual(applied.body.server_ip, adapter.address);
      assert.strictEqual(applied.body.dns_server_ip, adapter.address);
      assert.strictEqual(applied.body.staff_lan_url, adapter.staff_url);
      assert.strictEqual(applied.body.guest_lan_url, adapter.guest_url);
      const adapterQr = await request('GET', '/api/v1/network/qr?kind=guest');
      assert.strictEqual(adapterQr.body.url, adapter.guest_url, 'The selected network drives the QR');

      const firewall = await request('GET', '/api/v1/network/firewall');
      assert.strictEqual(firewall.status, 200, JSON.stringify(firewall.body));
      assert.strictEqual(typeof firewall.body.supported, 'boolean', 'The firewall check reports whether it applies');
      if (firewall.body.supported) {
        assert.strictEqual(typeof firewall.body.exec_path, 'string', 'The running runtime path is reported');
        assert.strictEqual(typeof firewall.body.covers_app, 'boolean', 'The rule is matched against this runtime');
        assert.strictEqual(typeof firewall.body.matches_runtime, 'boolean', 'Whether a rule targets this exact node.exe is reported');
        assert.ok(Array.isArray(firewall.body.ports_covered), 'Covered ports are reported');
        assert.ok(Array.isArray(firewall.body.wrong_program_rules), 'Rules for another node.exe are reported');
      }

      // Terms of use, license and developer details are public and stored here.
      const terms = await request('GET', '/api/v1/system/terms');
      assert.strictEqual(terms.status, 200, JSON.stringify(terms.body));
      assert.ok(/MIT/i.test(terms.body.body), 'The license is stated in the terms');
      assert.ok(terms.body.developer && terms.body.developer.email, 'Developer contact is included');
      const accepted = await request('POST', '/api/v1/system/terms/accept', { version: terms.body.version });
      assert.strictEqual(accepted.status, 200, JSON.stringify(accepted.body));
      const reread = await request('GET', '/api/v1/system/terms');
      assert.strictEqual(reread.body.accepted, true, 'The acceptance is remembered on this computer');
      console.log('✔ Terms, license and developer details are available and recorded');
      const unknownAdapter = await request('PATCH', '/api/v1/network/config', { preferred_interface: 'No Such Adapter 42' });
      assert.strictEqual(unknownAdapter.status, 400, 'An adapter without a private address is rejected');
      const foreignIp = await request('PATCH', '/api/v1/network/config', { server_ip: '203.0.113.9' });
      assert.strictEqual(foreignIp.status, 400, 'An address this computer does not own is rejected');
    }
    console.log('✔ Wi-Fi/Ethernet selection updates staff and guest URLs, DNS IP and QR');

    // ---------------------------------------------------------
    // Room links also open on the staff listener (guest port down)
    // ---------------------------------------------------------
    const staffRoomPage = await request('GET', '/room/101?t=testtoken');
    assert.strictEqual(staffRoomPage.status, 200, 'Staff listener must serve the room portal page');
    assert.ok(String(staffRoomPage.body).includes('Guest Services'), 'Staff listener returns the guest portal page, not the staff app');
    console.log('✔ /room/<number> opens the guest portal on the staff port too');

    // ---------------------------------------------------------
    // DNS diagnostics shape (does not claim success without DNS)
    // ---------------------------------------------------------
    const dns = await request('GET', '/api/v1/network/dns');
    assert.strictEqual(dns.status, 200, JSON.stringify(dns.body));
    assert.strictEqual(dns.body.zone, 'hotel.nexuzy');
    assert.ok(dns.body.hostnames.staff.hostname === 'pms.hotel.nexuzy');
    assert.ok(dns.body.hostnames.guest.hostname === 'guest.hotel.nexuzy');
    assert.ok(Array.isArray(dns.body.guidance));
    assert.ok(['online', 'unavailable'].includes(dns.body.status));
    assert.ok(dns.body.services.staff, 'Staff port probe is reported');
    console.log('✔ DNS diagnostics report resolution, ports and setup guidance truthfully');

    // ---------------------------------------------------------
    // Device registry: register, rename, list, revoke
    // ---------------------------------------------------------
    const registered = await request('POST', '/api/v1/network/devices/register', {
      device_name: 'Reception desk', device_type: 'reception', ip_address: '192.168.50.31'
    });
    assert.strictEqual(registered.status, 200, JSON.stringify(registered.body));
    const listed = await request('GET', '/api/v1/network/devices');
    assert.strictEqual(listed.status, 200);
    assert.ok(listed.body.devices.some(d => d.device_name === 'Reception desk'));

    const renamed = await request('PATCH', `/api/v1/network/devices/${registered.body.id}`, { device_name: 'Front office PC' });
    assert.strictEqual(renamed.status, 200, JSON.stringify(renamed.body));
    const afterRename = await request('GET', '/api/v1/network/devices');
    assert.ok(afterRename.body.devices.some(d => d.device_name === 'Front office PC'));

    const revoked = await request('POST', `/api/v1/network/devices/${registered.body.id}/revoke`, {});
    assert.strictEqual(revoked.status, 200, JSON.stringify(revoked.body));
    const afterRevoke = await request('GET', '/api/v1/network/devices');
    assert.strictEqual(afterRevoke.body.devices.find(d => d.id === registered.body.id).authorization_status, 'revoked');

    const history = await request('GET', `/api/v1/network/devices/${registered.body.id}/history`);
    assert.strictEqual(history.status, 200);
    assert.ok(Array.isArray(history.body.history));
    console.log('✔ Device registry stores, renames, revokes and reports history');

    // ---------------------------------------------------------
    // Config module keeps old `port` keys working
    // ---------------------------------------------------------
    const legacy = network.normalizeConfig({ port: 6060 });
    assert.strictEqual(legacy.staff_port, 6060);
    assert.strictEqual(legacy.port, 6060);
    console.log('✔ Legacy port configuration migrates to staff_port');

    console.log('\n========================================================');
    console.log('  ALL LAN MANAGER & GUEST PORTAL TESTS PASSED          ');
    console.log('========================================================');
  } finally {
    await new Promise(resolve => guestServer.close(resolve));
    await new Promise(resolve => server.close(resolve));
  }
}

main()
  .then(async () => {
    await db.close();
    process.exit(0);
  })
  .catch(async (err) => {
    console.error('\n✘ TEST FAILURE:', err.message);
    console.error(err.stack);
    try { await db.close(); } catch (closeErr) { /* ignore */ }
    process.exit(1);
  });
