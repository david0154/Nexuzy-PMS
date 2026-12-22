// Built-in authoritative + forwarding DNS server for Nexuzy PMS.
//
// The server answers the hotel's own zones locally (no internet needed), then
// forwards everything else to the configured upstreams over UDP/TCP, DoH or
// DoT. It refuses queries from non-private addresses so a hotel installation
// can never become an open recursive resolver, and it never forwards a query
// for a local zone.

const dns2 = require('dns2');
const dgram = require('node:dgram');
const net = require('node:net');
const tls = require('node:tls');
const os = require('node:os');
const { execFile } = require('node:child_process');

const { Packet } = dns2;
const store = require('./store');
const network = require('../network/service');
const db = require('../../config/database');
const { safeFetch } = require('../../services/safe-fetch');
const MAX_DNS_MESSAGE = 65535;

let server = null;
let running = false;
let startedAt = null;
let lastError = null;
let listenAddresses = null;
let activeConfig = null;
let portConflict = false;
let conflictOwner = null;
let portFallback = null;
let skippedPorts = [];

// Finds the process holding a TCP/UDP port so the panel can name the exact
// program instead of only saying "already in use". Best effort on Windows and
// Linux; an unknown owner is never treated as an error.
function processPath(pid) {
  return new Promise((resolve) => {
    if (process.platform !== 'win32') return resolve(null);
    execFile(
      'powershell',
      ['-NoProfile', '-NonInteractive', '-Command', `(Get-CimInstance Win32_Process -Filter "ProcessId=${pid}").ExecutablePath`],
      { timeout: 4000, windowsHide: true },
      (err, stdout) => {
        if (err) return resolve(null);
        const value = String(stdout || '').trim().split(/\r?\n/).filter(Boolean).pop();
        resolve(value || null);
      }
    );
  });
}

function parseUnixListener(output, portNumber) {
  const needle = `:${portNumber} `;
  const rows = String(output || '').split(/\r?\n/);
  const line = rows.find(row => row.includes(needle));
  if (!line) return null;
  const usersAt = line.indexOf('users:((');
  if (usersAt === -1) return { pid: null, name: null };
  const segment = line.slice(usersAt + 8);
  const closeName = segment.indexOf('"', 1);
  const name = closeName > 1 ? segment.slice(1, closeName) : null;
  const pidAt = segment.indexOf('pid=');
  let pid = null;
  if (pidAt !== -1) {
    const digits = segment.slice(pidAt + 4).match(/^\d+/);
    if (digits) pid = Number(digits[0]);
  }
  return { pid, name };
}

function portOwner(port) {
  const portNumber = Number(port);
  if (!Number.isInteger(portNumber) || portNumber < 1 || portNumber > 65535) return Promise.resolve(null);
  return new Promise((resolve) => {
    const finish = (value) => resolve(value || null);
    if (process.platform === 'win32') {
      execFile('netstat', ['-ano'], { timeout: 4000, windowsHide: true }, (err, stdout) => {
        if (err) return finish(null);
        const matchesPort = (value) => {
          const text = String(value || '');
          return text.endsWith(`:${portNumber}`) || text.endsWith(`.${portNumber}`);
        };
        const lines = String(stdout || '').split(/\r?\n/).map(line => line.trim().split(/\s+/));
        const hit = lines.find(parts => parts.length >= 5 && matchesPort(parts[1]) && /LISTENING/i.test(parts[3]))
          || lines.find(parts => parts.length >= 5 && matchesPort(parts[1]));
        if (!hit) return finish(null);
        const pid = Number(hit[4]);
        if (!pid || !Number.isInteger(pid) || pid < 1) return finish(null);
        execFile('tasklist', ['/FI', `PID eq ${pid}`, '/FO', 'CSV', '/NH'], { timeout: 4000, windowsHide: true }, async (taskErr, taskOut) => {
          if (taskErr) return finish({ pid, name: null, path: null });
          const name = String(taskOut || '').split('","')[0].replace(/^"/, '').trim() || null;
          // The executable path is what tells "another Nexuzy PMS copy" apart
          // from an unrelated DNS service that happens to be Node.js.
          const exePath = await processPath(pid);
          finish({ pid, name, path: exePath });
        });
      });
      return;
    }
    // No shell is used here. The port is a checked integer and the command and
    // arguments are fixed, so nothing from the request reaches a command line.
    execFile('ss', ['-lntup'], { timeout: 4000 }, (err, stdout) => {
      if (!err) return finish(parseUnixListener(stdout, portNumber));
      execFile('lsof', ['-nP', `-iTCP:${portNumber}`, '-sTCP:LISTEN'], { timeout: 4000 }, (lsofErr, lsofOut) => {
        if (lsofErr) return finish(null);
        const row = String(lsofOut || '').split(/\r?\n/).slice(1).find(line => line.trim());
        if (!row) return finish(null);
        const parts = row.trim().split(/\s+/);
        const pid = Number(parts[1]);
        finish(pid ? { pid, name: parts[0] || null } : null);
      });
    });
  });
}

const counters = {
  total: 0,
  local: 0,
  forwarded: 0,
  cached: 0,
  blocked: 0,
  failed: 0,
  refused: 0,
  recent: []
};

const cache = new Map();
const cacheStats = { hits: 0, misses: 0, evictions: 0, last_cleared: null };

let filterCache = { at: 0, block: new Set(), allow: new Set() };

function noteRequest() {
  counters.total += 1;
  const now = Date.now();
  counters.recent.push(now);
  if (counters.recent.length > 600) counters.recent.splice(0, counters.recent.length - 600);
}

function queryRate() {
  const cutoff = Date.now() - 60000;
  while (counters.recent.length && counters.recent[0] < cutoff) counters.recent.shift();
  return counters.recent.length;
}

// UDP handlers receive a dgram rinfo ({ address }), TCP handlers receive the
// net.Socket ({ remoteAddress }).
function clientIp(value) {
  if (!value) return '';
  if (typeof value === 'string') return value.replace(/^::ffff:/, '');
  // On a net.Socket, `.address` is a method; only string properties count.
  const raw = [value.address, value.remoteAddress].find(item => typeof item === 'string');
  return String(raw || '').replace(/^::ffff:/, '');
}

function safeLog(entry) {
  return store.logQuery(entry).catch(() => {});
}

function responseFor(request, rcode) {
  const response = Packet.createResponseFromRequest(request);
  response.header.rcode = rcode;
  return response;
}

async function loadFilters(force = false) {
  if (!force && Date.now() - filterCache.at < 5000) return filterCache;
  const rows = await store.activeFilters();
  const block = new Set();
  const allow = new Set();
  for (const row of rows) {
    const pattern = store.normalizeName(row.pattern);
    if (!pattern) continue;
    if (row.kind === 'allow') allow.add(pattern);
    else block.add(pattern);
  }
  filterCache = { at: Date.now(), block, allow };
  return filterCache;
}

function matchesPattern(name, set) {
  if (set.has(name)) return true;
  for (const pattern of set) {
    if (pattern.startsWith('*.')) {
      const base = pattern.slice(2);
      if (name === base || name.endsWith(`.${base}`)) return true;
    }
  }
  return false;
}

async function isBlocked(name) {
  const filters = await loadFilters();
  if (matchesPattern(name, filters.allow)) return false;
  if (!activeConfig || activeConfig.filtering_enabled === false) return false;
  return matchesPattern(name, filters.block);
}

function findZone(name, zones) {
  let best = null;
  for (const zone of zones) {
    const zoneName = store.normalizeName(zone.name);
    if (name === zoneName || name.endsWith(`.${zoneName}`)) {
      if (!best || zoneName.length > best.name.length) best = { ...zone, name: zoneName };
    }
  }
  return best;
}

function synthesisedSoa(zone) {
  const today = new Date();
  const serial = Number(
    `${today.getUTCFullYear()}${String(today.getUTCMonth() + 1).padStart(2, '0')}${String(today.getUTCDate()).padStart(2, '0')}01`
  );
  return {
    name: zone.name,
    type: Packet.TYPE.SOA,
    class: Packet.CLASS.IN,
    ttl: Number(zone.ttl) || 300,
    primary: `ns1.${zone.name}`,
    admin: `hostmaster.${zone.name}`,
    serial,
    refresh: 3600,
    retry: 600,
    expiration: 604800,
    minimum: 300
  };
}

function resourceFromRecord(record, defaultTtl) {
  const ttl = record.ttl === null || record.ttl === undefined ? defaultTtl : Number(record.ttl);
  const resource = {
    name: record.name,
    type: Packet.TYPE[record.type] || Packet.TYPE.A,
    class: Packet.CLASS.IN,
    ttl
  };
  switch (record.type) {
    case 'A':
    case 'AAAA':
      resource.address = record.content;
      break;
    case 'CNAME':
    case 'PTR':
      resource.domain = record.content;
      break;
    case 'NS':
      // dns2 encodes/decodes NS RDATA as `ns` (not `domain`).
      resource.ns = record.content;
      break;
    case 'MX':
      resource.exchange = record.content;
      resource.priority = Number(record.priority) || 10;
      break;
    case 'TXT':
      resource.data = [record.content];
      break;
    case 'SRV':
      resource.target = record.content;
      resource.priority = Number(record.priority) || 0;
      resource.weight = Number(record.weight) || 0;
      resource.port = Number(record.port) || 0;
      break;
    case 'SOA':
      resource.primary = record.content;
      resource.admin = `hostmaster.${record.name}`;
      resource.serial = 1;
      resource.refresh = 3600;
      resource.retry = 600;
      resource.expiration = 604800;
      resource.minimum = 300;
      break;
    default:
      return null;
  }
  return resource;
}

async function resolveLocal(question) {
  const name = store.normalizeName(question.name);
  const { zones, records } = await store.lookupSnapshot();
  const zone = findZone(name, zones);
  if (!zone) return null;

  // Hotel zones are authoritative: a missing name is NXDOMAIN and is never
  // sent to a public resolver, even when the internet is available.
  const typeName = Object.keys(Packet.TYPE).find(key => Packet.TYPE[key] === question.type);
  const recordsHere = records.filter(record => record.zone_id === zone.id && store.normalizeName(record.name) === name);
  const answers = [];
  const authorities = [];

  if (question.type === Packet.TYPE.SOA || question.type === Packet.TYPE.ANY) {
    if (name === zone.name) authorities.push(synthesisedSoa(zone));
  }
  if (name === zone.name && (question.type === Packet.TYPE.NS || question.type === Packet.TYPE.ANY)) {
    const nsRecords = records.filter(record => record.zone_id === zone.id && record.type === 'NS');
    if (nsRecords.length) {
      for (const record of nsRecords) answers.push(resourceFromRecord(record, zone.ttl));
    } else {
      answers.push({
        name: zone.name, type: Packet.TYPE.NS, class: Packet.CLASS.IN, ttl: zone.ttl || 300,
        ns: `ns1.${zone.name}`
      });
      const glue = records.find(record => record.zone_id === zone.id && record.type === 'A' && record.name === `ns1.${zone.name}`);
      if (glue) answers.push(resourceFromRecord(glue, zone.ttl));
    }
  }

  const matching = typeName === 'ANY'
    ? recordsHere
    : recordsHere.filter(record => record.type === typeName);
  for (const record of matching) {
    const resource = resourceFromRecord(record, zone.ttl);
    if (resource) answers.push(resource);
  }

  // Follow a local CNAME for the requested type (bounded to avoid loops).
  if (!answers.length && typeName !== 'CNAME' && typeName !== 'ANY') {
    let target = recordsHere.find(record => record.type === 'CNAME');
    let depth = 0;
    while (target && depth < 4) {
      const resource = resourceFromRecord(target, zone.ttl);
      if (resource) answers.push(resource);
      const targetName = store.normalizeName(target.content);
      if (!findZone(targetName, zones)) break;
      const next = records.filter(record => record.zone_id === zone.id &&
        store.normalizeName(record.name) === targetName &&
        (typeName === 'ANY' || record.type === typeName));
      if (!next.length) {
        target = records.find(record => record.zone_id === zone.id &&
          store.normalizeName(record.name) === targetName && record.type === 'CNAME');
      } else {
        for (const item of next) {
          const answer = resourceFromRecord(item, zone.ttl);
          if (answer) answers.push(answer);
        }
        break;
      }
      depth += 1;
    }
  }

  if (!answers.length) {
    authorities.push(synthesisedSoa(zone));
    return { zone, answers, authorities, rcode: Packet.RCODE.NXDOMAIN, typeName };
  }
  return { zone, answers, authorities, rcode: Packet.RCODE.NOERROR, typeName };
}

// DNS timeouts are mapped to a small set of fixed steps so a bad stored
// setting cannot create a very long-lived timer for every lookup. Each branch
// returns a literal constant, so the configured value never reaches the timer
// delay directly (Math.min/Math.max still let taint flow in CodeQL's
// js/resource-exhaustion check).
function safeTimeoutMs(value) {
  const ms = Number(value);
  if (!Number.isFinite(ms) || ms <= 100) return 100;
  if (ms <= 250) return 250;
  if (ms <= 500) return 500;
  if (ms <= 1000) return 1000;
  if (ms <= 2000) return 2000;
  if (ms <= 3000) return 3000;
  if (ms <= 5000) return 5000;
  return 10000;
}

function udpQuery(buffer, host, port, timeoutMs) {
  const waitMs = safeTimeoutMs(timeoutMs);
  return new Promise((resolve, reject) => {
    const socket = dgram.createSocket(net.isIPv6(host) ? 'udp6' : 'udp4');
    const timer = setTimeout(() => {
      try { socket.close(); } catch (err) { /* already closed */ }
      reject(new Error(`Timed out talking to ${host}:${port}`));
    }, waitMs);
    const finish = (err, result) => {
      clearTimeout(timer);
      try { socket.close(); } catch (closeErr) { /* already closed */ }
      if (err) reject(err); else resolve(result);
    };
    socket.once('error', err => finish(err));
    socket.once('message', message => {
      if (!message || message.length > MAX_DNS_MESSAGE) return finish(new Error('DNS response is too large'));
      finish(null, message);
    });
    socket.send(buffer, port, host, err => {
      if (err) finish(err);
    });
  });
}

function tcpQuery(buffer, host, port, timeoutMs, secure = false) {
  const waitMs = safeTimeoutMs(timeoutMs);
  return new Promise((resolve, reject) => {
    const socket = secure
      ? tls.connect({ host, port, servername: net.isIP(host) ? undefined : host })
      : net.connect({ host, port });
    const chunks = [];
    let expected = null;
    let total = 0;
    const timer = setTimeout(() => {
      socket.destroy();
      reject(new Error(`Timed out talking to ${host}:${port}`));
    }, waitMs);
    const finish = (err, result) => {
      clearTimeout(timer);
      socket.destroy();
      if (err) reject(err); else resolve(result);
    };
    socket.once('error', err => finish(err));
    socket.once('connect', () => {
      const length = Buffer.alloc(2);
      length.writeUInt16BE(buffer.length, 0);
      socket.write(Buffer.concat([length, buffer]));
    });
    socket.on('data', chunk => {
      total += chunk.length;
      // A DNS message over TCP is at most 65,535 bytes plus the 2-byte length.
      if (total > MAX_DNS_MESSAGE + 2) {
        finish(new Error('DNS response is too large'));
        return;
      }
      chunks.push(chunk);
      if (expected === null && total >= 2) {
        const head = chunks[0].length >= 2 ? chunks[0] : Buffer.concat(chunks, total).subarray(0, 2);
        expected = head.readUInt16BE(0);
        if (expected > MAX_DNS_MESSAGE) {
          finish(new Error('DNS response length is invalid'));
          return;
        }
      }
      if (expected !== null && total >= expected + 2) {
        finish(null, Buffer.concat(chunks, total).subarray(2, expected + 2));
      }
    });
  });
}

function buildQuery(question) {
  const query = new Packet();
  query.header.id = Packet.uuid();
  query.header.rd = 1;
  query.questions = [{
    name: question.name,
    type: question.type,
    class: question.class
  }];
  return query.toBuffer();
}

async function forwardOverDoH(buffer) {
  // The DoH endpoint is an administrator setting. It is checked by safeFetch:
  // only https (or http) to a public address, no redirects, a time limit and a
  // 65 KB response limit, so this path can never be an SSRF or memory drain.
  const result = await safeFetch(activeConfig.doh_url, {
    method: 'POST',
    headers: { 'content-type': 'application/dns-message', accept: 'application/dns-message' },
    body: buffer,
    timeoutMs: activeConfig.timeout_ms || 5000,
    maxBytes: MAX_DNS_MESSAGE,
    maxRedirects: 0,
    allowPrivate: false
  });
  if (result.status < 200 || result.status >= 300) {
    throw new Error(`DoH upstream returned HTTP ${result.status}`);
  }
  return result.buffer;
}

async function forwardRaw(buffer, upstream) {
  if (activeConfig.upstream_protocol === 'doh') return forwardOverDoH(buffer);
  if (activeConfig.upstream_protocol === 'dot') {
    return tcpQuery(buffer, activeConfig.dot_host, activeConfig.dot_port || 853, activeConfig.timeout_ms, true);
  }
  const upstreamPort = activeConfig.upstream_port || 53;
  if (activeConfig.upstream_protocol === 'tcp') {
    return tcpQuery(buffer, upstream, upstreamPort, activeConfig.timeout_ms, false);
  }
  const first = await udpQuery(buffer, upstream, upstreamPort, activeConfig.timeout_ms);
  const parsed = Packet.parse(first);
  if (parsed.header.tc) {
    return tcpQuery(buffer, upstream, upstreamPort, activeConfig.timeout_ms, false);
  }
  return first;
}

async function forward(question) {
  const upstreams = [...(activeConfig.forwarders || []), ...(activeConfig.fallback_forwarders || [])]
    .filter(Boolean);
  if (!upstreams.length && activeConfig.upstream_protocol !== 'doh' && activeConfig.upstream_protocol !== 'dot') {
    throw new Error('No upstream DNS servers are configured');
  }
  const targets = upstreams.length ? upstreams : ['doh'];
  const attempts = Math.max(1, Number(activeConfig.retries) + 1);
  let lastFailure = null;
  for (let round = 0; round < attempts; round += 1) {
    for (const upstream of targets) {
      try {
        const buffer = buildQuery(question);
        const raw = await forwardRaw(buffer, upstream);
        const parsed = Packet.parse(raw);
        if (parsed.header.id !== buffer.readUInt16BE(0)) {
          throw new Error(`Mismatched response id from ${upstream}`);
        }
        return { packet: parsed, upstream: activeConfig.upstream_protocol === 'doh' ? activeConfig.doh_url : upstream };
      } catch (err) {
        lastFailure = err;
      }
    }
  }
  throw lastFailure || new Error('All upstream DNS servers failed');
}

function cacheKey(name, type) {
  return `${name}|${type}`;
}

function cacheResponse(name, type, packet) {
  if (!activeConfig.cache_enabled) return;
  const ttls = (packet.answers || []).map(answer => Number(answer.ttl)).filter(ttl => Number.isFinite(ttl) && ttl > 0);
  let ttl = ttls.length ? Math.min(...ttls) : 60;
  ttl = Math.max(activeConfig.cache_min_ttl, Math.min(activeConfig.cache_max_ttl, ttl));
  if (ttl <= 0) return;
  const key = cacheKey(name, type);
  cache.delete(key);
  cache.set(key, { packet, expires: Date.now() + ttl * 1000, ttl });
  while (cache.size > activeConfig.cache_max_entries) {
    const oldest = cache.keys().next().value;
    cache.delete(oldest);
    cacheStats.evictions += 1;
  }
}

function getCached(name, type) {
  if (!activeConfig.cache_enabled) return null;
  const key = cacheKey(name, type);
  const entry = cache.get(key);
  if (!entry) { cacheStats.misses += 1; return null; }
  if (entry.expires <= Date.now()) {
    cache.delete(key);
    cacheStats.misses += 1;
    return null;
  }
  cache.delete(key);
  cache.set(key, entry);
  cacheStats.hits += 1;
  return entry.packet;
}

async function handle(request, send, rinfo) {
  const question = request.questions && request.questions[0];
  const from = clientIp(rinfo);
  const started = Date.now();
  noteRequest();

  if (!question) {
    send(responseFor(request, Packet.RCODE.FORMERR));
    counters.failed += 1;
    return;
  }

  const name = store.normalizeName(question.name);
  const typeName = Object.keys(Packet.TYPE).find(key => Packet.TYPE[key] === question.type) || String(question.type);

  if (!network.isPrivateIp(from)) {
    counters.refused += 1;
    send(responseFor(request, Packet.RCODE.REFUSED));
    return;
  }

  try {
    if (await isBlocked(name)) {
      counters.blocked += 1;
      const response = Packet.createResponseFromRequest(request);
      // Answer A queries with 0.0.0.0 so clients fail fast and visibly; other
      // query types get NXDOMAIN.
      if (question.type === Packet.TYPE.A) {
        response.answers.push({
          name: question.name, type: Packet.TYPE.A, class: Packet.CLASS.IN, ttl: 60, address: '0.0.0.0'
        });
      } else if (question.type === Packet.TYPE.AAAA) {
        response.answers.push({
          name: question.name, type: Packet.TYPE.AAAA, class: Packet.CLASS.IN, ttl: 60, address: '::'
        });
      } else {
        response.header.rcode = Packet.RCODE.NXDOMAIN;
      }
      send(response);
      await safeLog({ client_ip: from, domain: name, qtype: typeName, action: 'blocked', rcode: response.header.rcode, latency_ms: Date.now() - started });
      return;
    }

    const local = await resolveLocal(question);
    if (local) {
      const response = Packet.createResponseFromRequest(request);
      response.header.rcode = local.rcode;
      response.header.aa = 1;
      response.answers = local.answers;
      response.authorities = local.authorities;
      send(response);
      counters.local += 1;
      await safeLog({ client_ip: from, domain: name, qtype: typeName, action: 'local', rcode: local.rcode, latency_ms: Date.now() - started });
      return;
    }

    const cached = getCached(name, question.type);
    if (cached) {
      const response = Packet.createResponseFromRequest(request);
      response.header.rcode = cached.header.rcode;
      response.answers = cached.answers;
      response.authorities = cached.authorities;
      send(response);
      counters.cached += 1;
      await safeLog({ client_ip: from, domain: name, qtype: typeName, action: 'cached', rcode: response.header.rcode, latency_ms: Date.now() - started });
      return;
    }

    const result = await forward({ name: question.name, type: question.type, class: question.class });
    const response = Packet.createResponseFromRequest(request);
    response.header.rcode = result.packet.header.rcode;
    response.header.ra = 1;
    response.answers = result.packet.answers;
    response.authorities = result.packet.authorities;
    response.additionals = (result.packet.additionals || []).filter(record => record.type !== Packet.TYPE.EDNS);
    send(response);
    counters.forwarded += 1;
    if (result.packet.header.rcode === Packet.RCODE.NOERROR) {
      cacheResponse(name, question.type, result.packet);
    }
    await safeLog({
      client_ip: from, domain: name, qtype: typeName, action: 'forwarded',
      rcode: response.header.rcode, latency_ms: Date.now() - started, upstream: result.upstream
    });
  } catch (err) {
    counters.failed += 1;
    lastError = err.message;
    send(responseFor(request, Packet.RCODE.SERVFAIL));
    try {
      await store.logQuery({
        client_ip: from, domain: name, qtype: typeName, action: 'failed',
        rcode: Packet.RCODE.SERVFAIL, latency_ms: Date.now() - started
      });
    } catch (logError) { /* logging must never break resolution */ }
  }
}

// Creates one UDP+TCP listener attempt. Every attempt gets its own instance so
// a busy port cannot poison the next candidate.
async function bindDnsInstance(address, port) {
  const instance = dns2.createServer({
    udp: net.isIPv6(address) ? { type: 'udp6' } : true,
    tcp: true,
    maxConcurrent: 200,
    handle
  });
  try {
    await new Promise((resolve, reject) => {
      let settled = false;
      const done = (err) => {
        if (settled) return;
        settled = true;
        if (err) reject(err); else resolve();
      };
      // Keep a permanent listener: dns2 re-emits one error per transport, so a
      // once() listener would leave the second error unhandled and crash the PMS.
      instance.on('error', err => {
        if (settled) lastError = err.message;
        done(err);
      });
      instance.listen({ udp: { port, address }, tcp: { port, address } })
        .then(() => done())
        .catch(done);
      setTimeout(() => done(new Error(`DNS did not start on ${address}:${port}`)), 5000).unref();
    });
  } catch (err) {
    try { instance.close(); } catch (closeErr) { /* never bound */ }
    throw err;
  }
  instance.on('error', err => { lastError = err.message; });
  instance.on('requestError', () => { counters.failed += 1; });
  return instance;
}

async function start(options = {}) {
  if (running) return status();
  activeConfig = await store.getConfig();
  if (activeConfig.enabled === false && !options.force) {
    return status();
  }
  const lan = await network.status();
  const detectedIp = options.lanIp || lan.server_ip || lan.addresses?.[0]?.address;
  const defaults = await store.ensureDefaults(detectedIp);
  // Point the LAN Manager's DNS check at this server automatically, so room QR
  // generation and hostname checks work without manual IP entry.
  try {
    const lanConfig = await network.getConfig(true);
    if (detectedIp && !lanConfig.dns_server_ip) {
      await network.saveConfig({ dns_server_ip: detectedIp });
    }
  } catch (err) { /* LAN config is optional for DNS */ }
  if (defaults.updated) {
    console.log(`DNS: ${defaults.updated} default record(s) now point to ${defaults.ip}`);
  }
  await loadFilters(true);

  const address = activeConfig.bind_address || '0.0.0.0';
  const desiredPort = Number(activeConfig.port) || 53;
  const autoPort = activeConfig.auto_port !== false;
  // 53 first (the only port ordinary clients query), then the configured
  // fallbacks so a second PMS copy or another DNS service cannot stop the app.
  const attempts = [desiredPort];
  if (autoPort) {
    for (const candidate of activeConfig.port_candidates || []) {
      if (!attempts.includes(candidate)) attempts.push(candidate);
    }
  }

  const failures = [];
  let instance = null;
  let chosenPort = null;
  for (const candidate of attempts) {
    try {
      instance = await bindDnsInstance(address, candidate);
      chosenPort = candidate;
      break;
    } catch (err) {
      const conflict = err.code === 'EADDRINUSE' || /EADDRINUSE/.test(err.message || '');
      failures.push({
        port: candidate,
        conflict,
        owner: conflict ? await portOwner(candidate) : null,
        message: err.message
      });
      if (!autoPort) break;
    }
  }

  if (!instance) {
    const first = failures[0] || { port: desiredPort, conflict: false, owner: null, message: 'DNS did not start' };
    portConflict = Boolean(first.conflict);
    conflictOwner = first.owner || null;
    skippedPorts = failures.map(item => item.port);
    portFallback = null;
    const ownerText = conflictOwner
      ? ` by ${conflictOwner.name || 'another program'}${conflictOwner.pid ? ` (PID ${conflictOwner.pid})` : ''}`
      : ' by another program';
    const sameApp = conflictOwner && /node(\.exe)?$/i.test(String(conflictOwner.name || ''));
    const triedText = autoPort && failures.length > 1
      ? ` No alternate DNS port was free either (tried ${failures.map(item => item.port).join(', ')}).`
      : '';
    lastError = first.conflict
      ? `Port ${first.port} is already in use${ownerText}. ${sameApp
        ? 'Another Nexuzy PMS instance (or a Node.js program) is already running a DNS server. Close the second copy, or change the DNS port below.'
        : 'Stop that DNS service (for example a VPN, Internet Connection Sharing or another DNS server) and start again, or change the DNS port below.'}${triedText}`
      : first.message;
    throw new Error(lastError);
  }

  server = instance;
  running = true;
  startedAt = new Date().toISOString();
  lastError = null;
  listenAddresses = { address, port: chosenPort };
  portFallback = chosenPort !== desiredPort
    ? { from: desiredPort, to: chosenPort, tried: failures.map(item => item.port), at: new Date().toISOString() }
    : null;
  portConflict = Boolean(portFallback);
  conflictOwner = portFallback && failures[0] ? failures[0].owner : null;
  skippedPorts = failures.map(item => item.port);
  if (portFallback) {
    console.warn(`DNS: port ${portFallback.from} is busy; the DNS server is running on port ${portFallback.to}.`);
  }
  return status();
}

// Read-only inspection used by the DNS panel's "find the port owner" action.
// Never kills anything: it reports who holds the port and what to do next.
async function inspectPort(portOverride) {
  const config = activeConfig || (await store.getConfig());
  const requested = Number(portOverride);
  const port = Number.isInteger(requested) && requested > 0 && requested <= 65535
    ? requested
    : Number((config && config.port) || 53);
  if (running && listenAddresses && Number(listenAddresses.port) === port) {
    return {
      port,
      free: false,
      running: true,
      owner: { pid: process.pid, name: 'node.exe', path: process.execPath, self: true },
      same_app: true,
      hint: `The built-in DNS server is already running on port ${port}.`,
      commands: null
    };
  }
  const free = await new Promise((resolve) => {
    const probe = dgram.createSocket('udp4');
    let settled = false;
    const done = (value) => {
      if (settled) return;
      settled = true;
      try { probe.close(); } catch (err) { /* never bound */ }
      resolve(value);
    };
    probe.once('error', () => done(false));
    probe.bind(port, '0.0.0.0', () => done(true));
    setTimeout(() => done(false), 1500).unref();
  });
  if (free) {
    return { port, free: true, running: false, owner: null, same_app: false, hint: `Port ${port} is free. DNS can start now.`, commands: null };
  }
  const owner = await portOwner(port);
  const isNode = Boolean(owner && /node(\.exe)?$/i.test(String(owner.name || '')));
  const isNexuzy = Boolean(owner && owner.path && /nexuzy/i.test(String(owner.path)));
  let hint;
  if (owner && owner.pid === process.pid) {
    hint = `Port ${port} is held by this Nexuzy PMS process itself. Restart the PMS if DNS will not start.`;
  } else if (isNexuzy) {
    hint = `Port ${port} is held by another Nexuzy PMS installation (${owner.path}). Close that PMS window completely, then press Retry. Only one installation can run the DNS server.`;
  } else if (isNode) {
    hint = `Port ${port} is held by another Node.js program (${owner.path || owner.name}, PID ${owner.pid}). Stop it, then press Retry.`;
  } else if (owner) {
    hint = `Port ${port} is held by ${owner.name || 'another program'} (PID ${owner.pid}${owner.path ? `, ${owner.path}` : ''}). Stop that service, then press Retry. It is often a VPN, Internet Connection Sharing or another DNS server.`;
  } else {
    hint = `Port ${port} is in use but the owning process could not be identified. Run "netstat -ano | findstr :${port}" as Administrator, then stop that PID.`;
  }
  return {
    port,
    free: false,
    running: false,
    owner,
    same_app: isNexuzy || isNode,
    hint,
    commands: owner && owner.pid
      ? {
        find: `netstat -ano | findstr :${port}`,
        identify: `tasklist /FI "PID eq ${owner.pid}"`,
        stop: `taskkill /PID ${owner.pid} /F`
      }
      : { find: `netstat -ano | findstr :${port}` }
  };
}

async function stop() {
  if (!server) {
    running = false;
    return status();
  }
  try {
    await Promise.race([
      server.close(),
      new Promise(resolve => setTimeout(resolve, 2000))
    ]);
  } catch (err) {
    lastError = err.message;
  }
  server = null;
  running = false;
  startedAt = null;
  listenAddresses = null;
  portFallback = null;
  portConflict = false;
  conflictOwner = null;
  skippedPorts = [];
  return status();
}

async function restart(options = {}) {
  await stop();
  return start(options);
}

async function applyConfig(updates) {
  const saved = await store.saveConfig(updates);
  store.invalidateLookup();
  filterCache = { at: 0, block: new Set(), allow: new Set() };
  activeConfig = saved;
  if (saved.enabled === false) {
    if (running) await stop();
    return status();
  }
  // Rebind only when running or explicitly enabled; otherwise the next start
  // picks the new configuration up.
  if (running) await restart();
  return status();
}

async function clearCache() {
  const entries = cache.size;
  cache.clear();
  cacheStats.hits = 0;
  cacheStats.misses = 0;
  cacheStats.evictions = 0;
  cacheStats.last_cleared = new Date().toISOString();
  return { cleared: entries };
}

async function status() {
  const lan = await network.status();
  return {
    running,
    started_at: startedAt,
    uptime_seconds: startedAt ? Math.floor((Date.now() - new Date(startedAt).getTime()) / 1000) : 0,
    listen: listenAddresses,
    // `port` is the port actually serving; `configured_port` is what the
    // administrator asked for (normally 53). Keeping them separate lets a
    // fallback be visible without silently rewriting the saved preference.
    port: running && listenAddresses ? listenAddresses.port : (activeConfig ? activeConfig.port : 53),
    configured_port: activeConfig ? activeConfig.port : 53,
    auto_port: activeConfig ? activeConfig.auto_port !== false : true,
    port_candidates: activeConfig ? (activeConfig.port_candidates || []) : [],
    port_fallback: portFallback,
    skipped_ports: skippedPorts,
    bind_address: activeConfig ? activeConfig.bind_address : '0.0.0.0',
    lan_ip: lan.server_ip || lan.addresses?.[0]?.address || null,
    addresses: lan.addresses || [],
    interfaces: Object.entries(os.networkInterfaces()).flatMap(([name, entries]) =>
      (entries || []).filter(entry => !entry.internal).map(entry => ({ name, address: entry.address, family: entry.family, mac: entry.mac }))
    ),
    enabled: activeConfig ? activeConfig.enabled : null,
    upstream_protocol: activeConfig ? activeConfig.upstream_protocol : 'udp',
    forwarders: activeConfig ? activeConfig.forwarders : [],
    fallback_forwarders: activeConfig ? activeConfig.fallback_forwarders : [],
    last_error: lastError,
    port_conflict: portConflict,
    conflict_owner: conflictOwner,
    stats: {
      total: counters.total,
      local: counters.local,
      forwarded: counters.forwarded,
      cached: counters.cached,
      blocked: counters.blocked,
      failed: counters.failed,
      refused: counters.refused,
      query_rate_per_minute: queryRate()
    },
    cache: {
      enabled: activeConfig ? activeConfig.cache_enabled : true,
      entries: cache.size,
      max_entries: activeConfig ? activeConfig.cache_max_entries : 5000,
      ...cacheStats
    },
    filtering: {
      enabled: activeConfig ? activeConfig.filtering_enabled : true,
      block_rules: filterCache.block.size,
      allow_rules: filterCache.allow.size
    }
  };
}

async function diagnostics() {
  const config = await store.getConfig();
  const port = config.port;
  const results = {
    generated_at: new Date().toISOString(),
    server: { running, port, bind_address: config.bind_address, last_error: lastError },
    checks: []
  };

  const add = (name, ok, detail) => results.checks.push({ name, ok, detail });

  // Port state: when running the port is ours; otherwise try binding to see who
  // would conflict.
  if (running) {
    add('DNS port/UDP and TCP available', true, `Listening on ${listenAddresses?.address || config.bind_address}:${listenAddresses?.port || port}`);
    if (listenAddresses && listenAddresses.port !== 53) {
      add('Port 53 (clients default to it)', false,
        `Port 53 is busy, so DNS is answering on port ${listenAddresses.port}. Router/DHCP DNS settings must use this port, or close the program holding 53.`);
    }
  } else {
    const free = await new Promise(resolve => {
      const socket = dgram.createSocket('udp4');
      socket.once('error', err => resolve({ ok: false, detail: err.code === 'EADDRINUSE' ? `Port ${port} is already in use by another program` : err.message }));
      socket.bind(port, config.bind_address || '0.0.0.0', () => socket.close(() => resolve({ ok: true, detail: `Port ${port} is free` })));
    });
    add('Port availability', free.ok, free.detail);
  }

  const { zones, records } = await store.lookupSnapshot(true);
  add('Local zones loaded', zones.length > 0, `${zones.length} active zone(s), ${records.length} record(s)`);

  for (const host of ['pms.hotel.nexuzy', 'guest.hotel.nexuzy']) {
    const match = records.find(record => record.type === 'A' && store.normalizeName(record.name) === host);
    add(`Record ${host}`, Boolean(match), match ? `A ${match.content}` : 'No A record configured');
  }

  if (running && listenAddresses) {
    const querySelf = async (name, type) => {
      const client = dns2.UDPClient({ dns: '127.0.0.1', port: listenAddresses.port, timeout: 2000 });
      const result = await client(name, type);
      return result;
    };
    try {
      const local = await querySelf('pms.hotel.nexuzy', 'A');
      add('Authoritative lookup via UDP', local.answers.length > 0,
        local.answers.map(answer => `${answer.type}:${answer.address || answer.domain || ''}`).join(', ') || 'no answer');
    } catch (err) {
      add('Authoritative lookup via UDP', false, err.message);
    }
    if (config.forwarders.length) {
      try {
        const external = await querySelf('example.com', 'A');
        add('Upstream forwarding', external.answers.length > 0, `${external.answers.length} answer(s)`);
      } catch (err) {
        add('Upstream forwarding', false, err.message);
      }
    }
  }

  for (const upstream of [...config.forwarders, ...config.fallback_forwarders]) {
    const started = Date.now();
    try {
      const probe = new Packet();
      probe.header.id = Packet.uuid();
      probe.header.rd = 1;
      probe.questions = [{ name: 'example.com', type: Packet.TYPE.A, class: Packet.CLASS.IN }];
      const raw = await udpQuery(probe.toBuffer(), upstream, config.upstream_port || 53, 2000);
      const parsed = Packet.parse(raw);
      add(`Upstream ${upstream}`, parsed.answers.length > 0, `${Date.now() - started} ms`);
    } catch (err) {
      add(`Upstream ${upstream}`, false, err.message);
    }
  }

  return results;
}

module.exports = {
  start,
  stop,
  restart,
  applyConfig,
  status,
  diagnostics,
  clearCache,
  refreshFilters: () => loadFilters(true),
  resolveLocal,
  handle,
  portOwner,
  inspectPort,
  counters,
  cacheStats
};
