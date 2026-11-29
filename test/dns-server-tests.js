// Nexuzy PMS — built-in DNS server tests.
// Uses an isolated database and non-privileged ports, with a local fake
// upstream so forwarding and caching are tested without internet access.

const path = require('path');
process.env.NODE_ENV = 'test';
process.env.DB_PATH = process.env.DB_PATH || path.join(__dirname, '..', 'data', 'test-dns.db');

const assert = require('assert');
const http = require('http');
const dgram = require('node:dgram');
const net = require('node:net');
const dns2 = require('dns2');

const app = require('../server/app');
const db = require('../server/config/database');
const runSeed = require('../server/db/seed');
const dnsServer = require('../server/modules/dns/server');
const store = require('../server/modules/dns/store');

const DNS_PORT = 15353;
const UPSTREAM_PORT = 15354;

let httpServer;
let upstream;
let upstreamQueries = 0;
let baseUrl;
let adminToken = '';

function request(method, urlPath, body = null) {
  return new Promise((resolve, reject) => {
    const url = new URL(urlPath, baseUrl);
    const headers = { 'Content-Type': 'application/json' };
    if (adminToken) headers.Authorization = `Bearer ${adminToken}`;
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

async function query(name, type = 'A', protocol = 'udp', port = DNS_PORT) {
  const Client = protocol === 'tcp' ? dns2.TCPClient : dns2.UDPClient;
  const client = Client({ dns: '127.0.0.1', port, timeout: 3000 });
  return client(name, type);
}

function startFakeUpstream() {
  upstream = dns2.createServer({
    udp: true,
    tcp: true,
    handle: (req, send) => {
      upstreamQueries += 1;
      const response = dns2.Packet.createResponseFromRequest(req);
      const question = req.questions[0];
      if (question && question.type === dns2.Packet.TYPE.A) {
        response.answers.push({
          name: question.name,
          type: dns2.Packet.TYPE.A,
          class: dns2.Packet.CLASS.IN,
          ttl: 120,
          address: '203.0.113.9'
        });
      } else {
        response.header.rcode = dns2.Packet.RCODE.NXDOMAIN;
      }
      send(response);
    }
  });
  return new Promise((resolve, reject) => {
    upstream.once('error', reject);
    upstream.listen({ udp: { port: UPSTREAM_PORT, address: '127.0.0.1' }, tcp: { port: UPSTREAM_PORT, address: '127.0.0.1' } })
      .then(resolve, reject);
  });
}

async function addRecord(body) {
  const res = await request('POST', '/api/v1/dns/records', body);
  assert.strictEqual(res.status, 200, `Add record: ${JSON.stringify(res.body)}`);
  return res.body.record;
}

async function main() {
  console.log('========================================================');
  console.log('  Nexuzy PMS — Built-in DNS Server Tests                ');
  console.log('========================================================\n');

  await runSeed({ force: true });
  httpServer = app.listen(0);
  await new Promise(resolve => httpServer.once('listening', resolve));
  baseUrl = `http://127.0.0.1:${httpServer.address().port}`;

  const login = await request('POST', '/api/v1/auth/login', { username: 'admin', password: 'admin123' });
  assert.strictEqual(login.status, 200, `Login: ${JSON.stringify(login.body)}`);
  adminToken = login.body.token;

  await startFakeUpstream();

  const baseConfig = {
    enabled: true,
    port: DNS_PORT,
    bind_address: '127.0.0.1',
    forwarders: ['127.0.0.1'],
    fallback_forwarders: [],
    upstream_port: UPSTREAM_PORT,
    upstream_protocol: 'udp',
    timeout_ms: 1000,
    retries: 0,
    cache_enabled: true,
    cache_max_entries: 100,
    filtering_enabled: true,
    log_queries: true,
    log_retention_days: 2
  };

  try {
    // Server lifecycle and default hotel records
    await dnsServer.applyConfig(baseConfig);
    const started = await dnsServer.start({ force: true });
    assert.strictEqual(started.running, true, 'DNS server should be running');
    await store.setDefaultARecords('192.168.50.10');

    const status = await request('GET', '/api/v1/dns/status');
    assert.strictEqual(status.status, 200);
    assert.strictEqual(status.body.running, true);
    assert.strictEqual(status.body.port, DNS_PORT);
    assert.ok(status.body.zones >= 1, 'Default zone should exist');
    assert.ok(status.body.totals, 'Database totals should be present');

    const pms = await query('pms.hotel.nexuzy', 'A');
    assert.strictEqual(pms.answers.length, 1);
    assert.strictEqual(pms.answers[0].address, '192.168.50.10');
    const guest = await query('guest.hotel.nexuzy', 'A', 'tcp');
    assert.strictEqual(guest.answers[0].address, '192.168.50.10');

    // A changed DHCP lease is reflected in the default records at startup.
    await store.ensureDefaults('192.168.50.11');
    assert.strictEqual((await query('pms.hotel.nexuzy', 'A')).answers[0].address, '192.168.50.11');
    assert.strictEqual((await query('guest.hotel.nexuzy', 'A')).answers[0].address, '192.168.50.11');
    await store.setDefaultARecords('192.168.50.10');

    const diagnostics = await dnsServer.diagnostics();
    const localCheck = diagnostics.checks.find(check => check.name === 'Authoritative lookup via UDP');
    assert.ok(localCheck && localCheck.ok, `Diagnostics local lookup: ${JSON.stringify(localCheck)}`);

    // Record types
    const zone = await store.getZoneByName('hotel.nexuzy');
    await addRecord({ zone_id: zone.id, name: 'ipv6.hotel.nexuzy', type: 'AAAA', content: '2001:db8::10' });
    await addRecord({ zone_id: zone.id, name: 'alias.hotel.nexuzy', type: 'CNAME', content: 'pms.hotel.nexuzy' });
    await addRecord({ zone_id: zone.id, name: 'mail.hotel.nexuzy', type: 'MX', content: 'pms.hotel.nexuzy', priority: 10 });
    await addRecord({ zone_id: zone.id, name: 'info.hotel.nexuzy', type: 'TXT', content: 'Nexuzy PMS hotel' });
    await addRecord({ zone_id: zone.id, name: 'ns1.hotel.nexuzy', type: 'A', content: '192.168.50.10' });
    await addRecord({ zone_id: zone.id, name: 'hotel.nexuzy', type: 'NS', content: 'ns1.hotel.nexuzy' });
    await addRecord({ zone_id: zone.id, name: '_pms._tcp.hotel.nexuzy', type: 'SRV', content: 'pms.hotel.nexuzy', port: 5056, priority: 0, weight: 10 });

    assert.strictEqual((await query('ipv6.hotel.nexuzy', 'AAAA')).answers[0].address, '2001:db8::10');
    const alias = await query('alias.hotel.nexuzy', 'A');
    assert.strictEqual(alias.answers[0].domain, 'pms.hotel.nexuzy');
    assert.ok(alias.answers.some(answer => answer.address === '192.168.50.10'), 'CNAME target should resolve locally');
    const mx = await query('mail.hotel.nexuzy', 'MX');
    assert.strictEqual(mx.answers[0].exchange, 'pms.hotel.nexuzy');
    assert.strictEqual(mx.answers[0].priority, 10);
    const txt = await query('info.hotel.nexuzy', 'TXT');
    assert.deepStrictEqual(txt.answers[0].data, ['Nexuzy PMS hotel']);
    const ns = await query('hotel.nexuzy', 'NS');
    assert.strictEqual(ns.answers[0].ns, 'ns1.hotel.nexuzy');
    const srv = await query('_pms._tcp.hotel.nexuzy', 'SRV');
    assert.strictEqual(srv.answers[0].port, 5056);
    assert.strictEqual(srv.answers[0].target, 'pms.hotel.nexuzy');
    const soa = await query('hotel.nexuzy', 'SOA');
    assert.ok(soa.authorities.some(record => record.type === dns2.Packet.TYPE.SOA), 'SOA should be authoritative');

    const reverseZone = await store.createZone({ name: '50.168.192.in-addr.arpa', ttl: 300 });
    await addRecord({ zone_id: reverseZone.id, name: '10.50.168.192.in-addr.arpa', type: 'PTR', content: 'pms.hotel.nexuzy' });
    const ptr = await query('10.50.168.192.in-addr.arpa', 'PTR');
    assert.strictEqual(ptr.answers[0].domain, 'pms.hotel.nexuzy');

    // A missing name inside a hotel zone is NXDOMAIN and never forwarded.
    const beforeLocal = upstreamQueries;
    const missing = await query('missing.hotel.nexuzy', 'A');
    assert.strictEqual(missing.header.rcode, dns2.Packet.RCODE.NXDOMAIN);
    assert.strictEqual(upstreamQueries, beforeLocal, 'Local zones must never be forwarded');

    // Forwarding and cache
    const first = await query('example.test', 'A');
    assert.strictEqual(first.answers[0].address, '203.0.113.9');
    assert.strictEqual(upstreamQueries, beforeLocal + 1);
    const second = await query('example.test', 'A');
    assert.strictEqual(second.answers[0].address, '203.0.113.9');
    assert.strictEqual(upstreamQueries, beforeLocal + 1, 'Second query should be served from cache');
    const statusAfterCache = await dnsServer.status();
    assert.ok(statusAfterCache.cache.entries >= 1, 'Cache should hold the forwarded answer');
    assert.ok(statusAfterCache.stats.cached >= 1, 'Cached counter should increase');

    await dnsServer.clearCache();
    const afterClear = await dnsServer.status();
    assert.strictEqual(afterClear.cache.entries, 0, 'Cache clear should empty the cache');
    await query('example.test', 'A');
    assert.strictEqual(upstreamQueries, beforeLocal + 2, 'Cleared entry is fetched again');

    // Filtering: block, allow override, bulk import
    await store.addFilter({ kind: 'block', pattern: 'blocked.test' });
    await store.addFilter({ kind: 'block', pattern: 'allowed.test' });
    await store.addFilter({ kind: 'allow', pattern: 'keep.allowed.test' });
    await dnsServer.refreshFilters();

    const blocked = await query('blocked.test', 'A');
    assert.strictEqual(blocked.answers[0].address, '0.0.0.0');
    const allowed = await query('keep.allowed.test', 'A');
    assert.strictEqual(allowed.answers[0].address, '203.0.113.9', 'Allowlist must override a block');

    const bulk = await request('POST', '/api/v1/dns/filters', { kind: 'block', text: '# comment\nbulk-one.test\n0.0.0.0 bulk-two.test\n' });
    assert.strictEqual(bulk.status, 200, JSON.stringify(bulk.body));
    assert.ok(bulk.body.added >= 2);
    await dnsServer.refreshFilters();
    assert.strictEqual((await query('bulk-one.test', 'A')).answers[0].address, '0.0.0.0');

    // API validation, logs and statistics
    const badRecord = await request('POST', '/api/v1/dns/records', { zone_id: zone.id, name: 'broken.hotel.nexuzy', type: 'A', content: 'not-an-ip' });
    assert.strictEqual(badRecord.status, 400);
    const badZone = await request('POST', '/api/v1/dns/zones', { name: 'not a domain' });
    assert.strictEqual(badZone.status, 400);

    const logs = await request('GET', '/api/v1/dns/logs?limit=20');
    assert.strictEqual(logs.status, 200);
    assert.ok(logs.body.logs.some(row => row.domain === 'pms.hotel.nexuzy'), 'Local query should be logged');
    assert.ok(logs.body.logs.some(row => row.action === 'blocked'), 'Blocked query should be logged');

    const stats = await request('GET', '/api/v1/dns/stats');
    assert.strictEqual(stats.status, 200);
    assert.ok(stats.body.totals.total > 0);
    assert.ok(stats.body.top_domains.length > 0);

    const validate = await request('POST', '/api/v1/dns/validate');
    assert.strictEqual(validate.status, 200);

    // Backup and restore
    const exported = await new Promise((resolve, reject) => {
      const url = new URL('/api/v1/dns/export', baseUrl);
      http.get(url, { headers: { Authorization: `Bearer ${adminToken}` } }, (res) => {
        let data = '';
        res.on('data', chunk => { data += chunk; });
        res.on('end', () => resolve(JSON.parse(data)));
      }).on('error', reject);
    });
    assert.ok(exported.zones.length >= 2, 'Export should contain zones');
    assert.ok(exported.records.some(record => record.type === 'TXT'));
    const imported = await request('POST', '/api/v1/dns/import', { payload: exported });
    assert.strictEqual(imported.status, 200, JSON.stringify(imported.body));

    // Port conflict detection and automatic fallback
    await dnsServer.stop();
    const blockPort = async () => {
      const udp = dgram.createSocket('udp4');
      const tcp = net.createServer();
      await new Promise(resolve => udp.bind(DNS_PORT, '127.0.0.1', resolve));
      await new Promise(resolve => tcp.listen(DNS_PORT, '127.0.0.1', resolve));
      return async () => {
        await new Promise(resolve => udp.close(resolve));
        await new Promise(resolve => tcp.close(resolve));
      };
    };
    const release = await blockPort();
    // 15354 is the fake upstream; use a clearly separate free port.
    const fallbackPort = DNS_PORT + 100;
    await dnsServer.applyConfig({ auto_port: true, port: DNS_PORT, port_candidates: [fallbackPort] });
    const fallback = await dnsServer.start({ force: true });
    assert.strictEqual(fallback.running, true, 'DNS must start even when port 53 is busy');
    assert.strictEqual(fallback.port, fallbackPort, 'The next free port is used');
    assert.ok(fallback.port_fallback, 'The fallback is reported, not hidden');
    assert.strictEqual(fallback.port_fallback.from, DNS_PORT);
    assert.strictEqual(fallback.port_conflict, true, 'The busy preferred port stays visible');
    const answered = await query('pms.hotel.nexuzy', 'A', 'udp', fallbackPort);
    assert.strictEqual(answered.answers.length, 1, 'The fallback port answers real queries');
    await dnsServer.stop();
    await release();

    // With auto_port off, a conflict is surfaced instead of silently moving.
    await dnsServer.applyConfig({ auto_port: false, port: DNS_PORT });
    const releaseAgain = await blockPort();
    let conflictMessage = '';
    try {
      await dnsServer.start({ force: true });
    } catch (err) {
      conflictMessage = err.message;
    }
    assert.match(conflictMessage, /already in use/i, `Expected a port conflict, got: ${conflictMessage}`);
    await dnsServer.applyConfig({ auto_port: true, port: DNS_PORT, port_candidates: [fallbackPort] });
    await releaseAgain();

    const recovered = await dnsServer.start({ force: true });
    assert.strictEqual(recovered.running, true, 'DNS should start after the conflict is removed');
    assert.strictEqual(recovered.port, DNS_PORT, 'The preferred port is used again once free');
    assert.strictEqual(recovered.port_conflict, false);

    // Port-owner inspection and the one-click retry endpoint.
    const portInfo = await request('GET', '/api/v1/dns/port');
    assert.strictEqual(portInfo.status, 200, JSON.stringify(portInfo.body));
    assert.strictEqual(Number(portInfo.body.port), DNS_PORT, 'Inspection reports the configured DNS port');
    assert.strictEqual(portInfo.body.running, true, 'A running server reports itself as the port owner');
    assert.ok(portInfo.body.hint, 'Inspection always explains the port state');
    const retry = await request('POST', '/api/v1/dns/retry', {});
    assert.strictEqual(retry.status, 200, JSON.stringify(retry.body));
    assert.strictEqual(retry.body.started, true, 'Retry succeeds while the server is already running');
    assert.strictEqual(retry.body.already_running, true, 'Retry reports an existing listener instead of rebinding');
    const busyOwner = await dnsServer.inspectPort(DNS_PORT);
    assert.strictEqual(busyOwner.free, false);
    assert.ok(busyOwner.owner && busyOwner.owner.pid, 'A busy port reports the owning process');

    // PMS keeps working when DNS is stopped.
    await dnsServer.stop();
    const health = await request('GET', '/api/v1/health');
    assert.ok([200, 404].includes(health.status), 'PMS HTTP API must remain reachable without DNS');
    const restarted = await dnsServer.start({ force: true });
    assert.strictEqual(restarted.running, true);

    console.log('✓ UDP and TCP authoritative answers');
    console.log('✓ A, AAAA, CNAME, MX, TXT, NS, PTR, SRV and SOA records');
    console.log('✓ Local zones never forwarded to upstream');
    console.log('✓ Forwarding, cache hits and cache clearing');
    console.log('✓ Blocklist, allowlist override and bulk import');
    console.log('✓ Query log, statistics and validation');
    console.log('✓ Export and import backup');
    console.log('✓ Port conflict detection and automatic fallback');
    console.log('✓ Port-owner inspection and one-click retry');
    console.log('✓ PMS stays operational with DNS stopped');
    console.log('\nAll DNS server tests passed.\n');
  } finally {
    try { await dnsServer.stop(); } catch (err) { /* ignore */ }
    try { await upstream.close(); } catch (err) { /* ignore */ }
    await new Promise(resolve => httpServer.close(resolve));
    await db.close();
  }
}

main().catch(async (err) => {
  console.error('DNS test failure:', err);
  try { await dnsServer.stop(); } catch (stopErr) { /* ignore */ }
  try { await upstream?.close(); } catch (stopErr) { /* ignore */ }
  try { httpServer?.close(); } catch (closeErr) { /* ignore */ }
  process.exit(1);
});
