// Storage for the built-in DNS server.
//
// Configuration is installation-wide (a DNS server answers for the hotel, not
// for one property row), so it lives in system_settings like the LAN config.
// Zones, records, filters and query logs have their own tables.

const { v4: uuidv4 } = require('uuid');
const db = require('../../config/database');

const CONFIG_KEY = 'dns_config';
const RECORD_TYPES = ['A', 'AAAA', 'CNAME', 'MX', 'TXT', 'NS', 'PTR', 'SRV', 'SOA'];

const DEFAULT_CONFIG = {
  // Off until an administrator switches the server on. Port 53 is privileged on
  // Windows/macOS and is already held by systemd-resolved on most Ubuntu
  // installs, so binding it unprompted at first start produced an admin
  // requirement and a port conflict that no hotel had asked for. The panel's
  // Start button enables it explicitly.
  enabled: false,
  port: 53,
  // When port 53 is taken (a second PMS copy, ICS, a VPN or another DNS
  // service) the server moves to the next free port instead of refusing to
  // start. 53 is always tried first: ordinary clients only ask port 53.
  auto_port: true,
  port_candidates: [54, 52, 51, 5053, 5354, 5355, 5356],
  bind_address: '0.0.0.0',
  forwarders: ['1.1.1.1', '8.8.8.8'],
  fallback_forwarders: ['9.9.9.9'],
  upstream_protocol: 'udp',
  upstream_port: 53,
  doh_url: 'https://cloudflare-dns.com/dns-query',
  dot_host: '1.1.1.1',
  dot_port: 853,
  timeout_ms: 2500,
  retries: 2,
  cache_enabled: true,
  cache_max_entries: 5000,
  cache_min_ttl: 5,
  cache_max_ttl: 86400,
  filtering_enabled: true,
  log_queries: true,
  log_retention_days: 7,
  default_zone: 'hotel.nexuzy'
};

function normalizeConfig(input) {
  const config = { ...DEFAULT_CONFIG, ...(input || {}) };
  config.port = Number(config.port) || 53;
  config.auto_port = !(config.auto_port === false || config.auto_port === 'false' || config.auto_port === 0);
  config.port_candidates = [].concat(config.port_candidates === undefined ? DEFAULT_CONFIG.port_candidates : (config.port_candidates || []))
    .map(value => Number(value))
    .filter(value => Number.isInteger(value) && value > 0 && value <= 65535 && value !== 53);
  if (!config.port_candidates.length) config.port_candidates = [...DEFAULT_CONFIG.port_candidates];
  config.dot_port = Number(config.dot_port) || 853;
  config.upstream_port = Math.min(65535, Math.max(1, Number(config.upstream_port) || 53));
  config.timeout_ms = Math.min(10000, Math.max(300, Number(config.timeout_ms) || 2500));
  config.retries = Math.min(5, Math.max(0, Number(config.retries) || 0));
  config.cache_max_entries = Math.min(100000, Math.max(100, Number(config.cache_max_entries) || 5000));
  config.cache_min_ttl = Math.max(0, Number(config.cache_min_ttl) || 5);
  config.cache_max_ttl = Math.max(config.cache_min_ttl, Number(config.cache_max_ttl) || 86400);
  config.log_retention_days = Math.min(365, Math.max(1, Number(config.log_retention_days) || 7));
  config.forwarders = [].concat(config.forwarders || []).map(s => String(s).trim()).filter(Boolean);
  config.fallback_forwarders = [].concat(config.fallback_forwarders || []).map(s => String(s).trim()).filter(Boolean);
  config.bind_address = String(config.bind_address || '0.0.0.0').trim();
  config.default_zone = normalizeName(config.default_zone || 'hotel.nexuzy');
  config.upstream_protocol = ['udp', 'tcp', 'doh', 'dot'].includes(config.upstream_protocol) ? config.upstream_protocol : 'udp';
  return config;
}

function normalizeName(value) {
  return String(value || '').trim().toLowerCase().replace(/\.$/, '');
}

async function getConfig() {
  const row = await db.get('SELECT setting_value FROM system_settings WHERE setting_key = ?', [CONFIG_KEY]);
  if (!row) return { ...DEFAULT_CONFIG };
  try {
    return normalizeConfig(JSON.parse(row.setting_value));
  } catch (err) {
    return { ...DEFAULT_CONFIG };
  }
}

async function saveConfig(updates) {
  const config = normalizeConfig({ ...(await getConfig()), ...(updates || {}) });
  await db.run(
    `INSERT OR REPLACE INTO system_settings (setting_key, setting_value, updated_at)
     VALUES (?, ?, CURRENT_TIMESTAMP)`,
    [CONFIG_KEY, JSON.stringify(config)]
  );
  return config;
}

function isValidName(name) {
  const value = String(name || '').trim();
  if (!value || value.length > 253) return false;
  if (value === '.') return true;
  return /^(?:\*\.)?[a-z0-9_]([a-z0-9_-]{0,62})(\.[a-z0-9_]([a-z0-9_-]{0,62}))*\.?$/i.test(value);
}

function validateRecordInput(body, zoneName) {
  const zone = normalizeName(body.zone_name || zoneName);
  const name = normalizeName(body.name);
  const type = String(body.type || '').toUpperCase();
  const content = String(body.content || '').trim();
  if (!RECORD_TYPES.includes(type)) throw new Error(`Record type must be one of: ${RECORD_TYPES.join(', ')}`);
  if (!name) throw new Error('Record name is required');
  if (!content) throw new Error('Record content is required');
  const fqdn = name === '@' || name === zone ? zone : (name.endsWith(zone) ? name : `${name}.${zone}`);
  if (!isValidName(fqdn) && type !== 'PTR') throw new Error('Record name is not a valid DNS name');
  if (!isValidName(content) && ['CNAME', 'NS', 'PTR', 'MX', 'SRV'].includes(type)) {
    throw new Error(`${type} content must be a valid DNS name`);
  }
  if (type === 'A' && !/^\d{1,3}(\.\d{1,3}){3}$/.test(content)) throw new Error('A record content must be an IPv4 address');
  if (type === 'AAAA' && !/^[0-9a-f:]+$/i.test(content)) throw new Error('AAAA record content must be an IPv6 address');
  if (type === 'MX' && body.priority !== undefined && !(Number(body.priority) >= 0)) throw new Error('MX priority must be zero or greater');
  if (type === 'SRV') {
    const port = Number(body.port);
    if (!(port > 0 && port <= 65535)) throw new Error('SRV port must be between 1 and 65535');
  }
  const ttl = body.ttl === undefined || body.ttl === null || body.ttl === '' ? null : Number(body.ttl);
  if (ttl !== null && (!(ttl >= 0) || ttl > 2147483647)) throw new Error('TTL must be between 0 and 2147483647');
  return {
    zone_id: body.zone_id || null,
    name: fqdn,
    type,
    content,
    ttl,
    priority: body.priority === undefined || body.priority === '' ? null : Number(body.priority),
    weight: body.weight === undefined || body.weight === '' ? null : Number(body.weight),
    port: body.port === undefined || body.port === '' ? null : Number(body.port),
    is_active: body.is_active === undefined ? 1 : (body.is_active ? 1 : 0)
  };
}

async function getZoneByName(name) {
  return db.get('SELECT * FROM dns_zones WHERE name = ?', [normalizeName(name)]);
}

async function getZone(id) {
  return db.get('SELECT * FROM dns_zones WHERE id = ?', [id]);
}

async function listZones() {
  return db.all('SELECT * FROM dns_zones ORDER BY name ASC');
}

async function createZone(body) {
  const name = normalizeName(body.name);
  if (!isValidName(name) || name.split('.').length < 2) throw new Error('Zone name must be a valid domain such as hotel.nexuzy');
  const existing = await getZoneByName(name);
  if (existing) throw new Error('That zone already exists');
  const id = uuidv4();
  invalidateLookup();
  await db.run(
    'INSERT INTO dns_zones (id, name, ttl, is_active) VALUES (?, ?, ?, ?)',
    [id, name, Number(body.ttl) || 300, body.is_active === undefined ? 1 : (body.is_active ? 1 : 0)]
  );
  return getZone(id);
}

async function updateZone(id, body) {
  const zone = await getZone(id);
  if (!zone) throw new Error('Zone not found');
  invalidateLookup();
  await db.run(
    'UPDATE dns_zones SET ttl = COALESCE(?, ttl), is_active = COALESCE(?, is_active), updated_at = CURRENT_TIMESTAMP WHERE id = ?',
    [body.ttl === undefined ? null : Number(body.ttl), body.is_active === undefined ? null : (body.is_active ? 1 : 0), id]
  );
  return getZone(id);
}

async function deleteZone(id) {
  const zone = await getZone(id);
  if (!zone) throw new Error('Zone not found');
  if (zone.name === 'hotel.nexuzy') throw new Error('The hotel.nexuzy zone cannot be deleted');
  invalidateLookup();
  await db.run('DELETE FROM dns_records WHERE zone_id = ?', [id]);
  await db.run('DELETE FROM dns_zones WHERE id = ?', [id]);
  return { deleted: true };
}

async function listRecords(zoneId) {
  if (zoneId) return db.all('SELECT * FROM dns_records WHERE zone_id = ? ORDER BY name, type', [zoneId]);
  return db.all('SELECT * FROM dns_records ORDER BY name, type');
}

async function createRecord(body, zoneName) {
  const zone = body.zone_id ? await getZone(body.zone_id) : await getZoneByName(zoneName || body.zone_name);
  if (!zone) throw new Error('Zone not found');
  const record = validateRecordInput(body, zone.name);
  const id = uuidv4();
  invalidateLookup();
  await db.run(
    `INSERT INTO dns_records (id, zone_id, name, type, content, ttl, priority, weight, port, is_active)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [id, zone.id, record.name, record.type, record.content, record.ttl, record.priority, record.weight, record.port, record.is_active]
  );
  return db.get('SELECT * FROM dns_records WHERE id = ?', [id]);
}

async function updateRecord(id, body) {
  const existing = await db.get('SELECT r.*, z.name AS zone_name FROM dns_records r JOIN dns_zones z ON r.zone_id = z.id WHERE r.id = ?', [id]);
  if (!existing) throw new Error('Record not found');
  const merged = {
    zone_id: existing.zone_id,
    zone_name: existing.zone_name,
    name: body.name !== undefined ? body.name : existing.name,
    type: body.type !== undefined ? body.type : existing.type,
    content: body.content !== undefined ? body.content : existing.content,
    ttl: body.ttl !== undefined ? body.ttl : existing.ttl,
    priority: body.priority !== undefined ? body.priority : existing.priority,
    weight: body.weight !== undefined ? body.weight : existing.weight,
    port: body.port !== undefined ? body.port : existing.port,
    is_active: body.is_active !== undefined ? body.is_active : existing.is_active
  };
  const record = validateRecordInput(merged, existing.zone_name);
  invalidateLookup();
  await db.run(
    `UPDATE dns_records SET name = ?, type = ?, content = ?, ttl = ?, priority = ?, weight = ?, port = ?, is_active = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?`,
    [record.name, record.type, record.content, record.ttl, record.priority, record.weight, record.port, record.is_active, id]
  );
  return db.get('SELECT * FROM dns_records WHERE id = ?', [id]);
}

async function deleteRecord(id) {
  const existing = await db.get('SELECT * FROM dns_records WHERE id = ?', [id]);
  if (!existing) throw new Error('Record not found');
  invalidateLookup();
  await db.run('DELETE FROM dns_records WHERE id = ?', [id]);
  return { deleted: true };
}

// Active zone set is small; loading it on every query keeps admin edits live
// without a restart while the in-memory copy avoids a query per record.
let zoneCache = { at: 0, zones: [] };
let recordCache = { at: 0, records: [] };

async function lookupSnapshot(force = false) {
  const now = Date.now();
  if (!force && now - zoneCache.at < 3000 && now - recordCache.at < 3000) {
    return { zones: zoneCache.zones, records: recordCache.records };
  }
  zoneCache = { at: now, zones: await db.all('SELECT * FROM dns_zones WHERE is_active = 1') };
  recordCache = { at: now, records: await db.all('SELECT * FROM dns_records WHERE is_active = 1') };
  return { zones: zoneCache.zones, records: recordCache.records };
}

function invalidateLookup() {
  zoneCache = { at: 0, zones: [] };
  recordCache = { at: 0, records: [] };
}

function isPrivateIPv4(value) {
  const ip = String(value || '').trim();
  if (!/^\d{1,3}(\.\d{1,3}){3}$/.test(ip)) return false;
  return /^10\./.test(ip) || /^192\.168\./.test(ip) || /^172\.(1[6-9]|2\d|3[0-1])\./.test(ip) ||
    /^169\.254\./.test(ip) || /^127\./.test(ip) || /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(ip);
}

async function ensureDefaults(lanIp) {
  let zone = await getZoneByName('hotel.nexuzy');
  if (!zone) {
    zone = await createZone({ name: 'hotel.nexuzy', ttl: 300 });
  }
  const config = await getConfig();
  const ip = lanIp || '127.0.0.1';
  let updated = 0;
  for (const host of ['pms.hotel.nexuzy', 'guest.hotel.nexuzy']) {
    const existing = await db.get('SELECT * FROM dns_records WHERE zone_id = ? AND name = ? AND type = ?', [zone.id, host, 'A']);
    if (!existing) {
      await createRecord({ zone_id: zone.id, name: host, type: 'A', content: ip, ttl: 300 }, zone.name);
      updated += 1;
    } else if (existing.content !== ip && (isPrivateIPv4(existing.content) || existing.content === '0.0.0.0')) {
      // The server's LAN address is detected at every start, so a new DHCP
      // lease must not leave the hotel hostnames pointing at the old address.
      await db.run('UPDATE dns_records SET content = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?', [ip, existing.id]);
      updated += 1;
    }
  }
  invalidateLookup();
  return { zone, config, ip, updated };
}

async function setDefaultARecords(ip) {
  const zone = await getZoneByName('hotel.nexuzy');
  if (!zone) return ensureDefaults(ip);
  for (const host of ['pms.hotel.nexuzy', 'guest.hotel.nexuzy']) {
    const existing = await db.get('SELECT * FROM dns_records WHERE zone_id = ? AND name = ? AND type = ?', [zone.id, host, 'A']);
    if (existing) {
      await db.run('UPDATE dns_records SET content = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?', [ip, existing.id]);
    } else {
      await createRecord({ zone_id: zone.id, name: host, type: 'A', content: ip, ttl: 300 }, zone.name);
    }
  }
  invalidateLookup();
  return { zone, ip };
}

async function listFilters() {
  return db.all('SELECT * FROM dns_filters ORDER BY kind ASC, pattern ASC');
}

async function addFilter(body) {
  const kind = String(body.kind || 'block');
  if (!['block', 'allow'].includes(kind)) throw new Error('Filter kind must be block or allow');
  const pattern = normalizeName(body.pattern);
  if (!pattern || !/^(\*\.)?[a-z0-9_-]+(\.[a-z0-9_-]+)+$/i.test(pattern)) {
    throw new Error('Filter pattern must be a domain such as ads.example.com or *.example.com');
  }
  const source = body.source ? String(body.source).slice(0, 120) : 'manual';
  const existing = await db.get('SELECT id FROM dns_filters WHERE kind = ? AND pattern = ? AND source = ?', [kind, pattern, source]);
  if (existing) return existing;
  const id = uuidv4();
  await db.run(
    'INSERT INTO dns_filters (id, kind, pattern, source, is_active) VALUES (?, ?, ?, ?, 1)',
    [id, kind, pattern, source]
  );
  return db.get('SELECT * FROM dns_filters WHERE id = ?', [id]);
}

async function deleteFilter(id) {
  await db.run('DELETE FROM dns_filters WHERE id = ?', [id]);
  return { deleted: true };
}

async function setFilterActive(id, active) {
  await db.run('UPDATE dns_filters SET is_active = ? WHERE id = ?', [active ? 1 : 0, id]);
  return db.get('SELECT * FROM dns_filters WHERE id = ?', [id]);
}

async function activeFilters() {
  return db.all('SELECT kind, pattern FROM dns_filters WHERE is_active = 1');
}

async function listBlocklistSources() {
  return db.all('SELECT * FROM dns_blocklist_sources ORDER BY name ASC');
}

async function addBlocklistSource(body) {
  const url = String(body.url || '').trim();
  if (!/^https?:\/\//i.test(url)) throw new Error('Blocklist source must be an http(s) URL');
  const name = String(body.name || url).slice(0, 160);
  const id = uuidv4();
  await db.run('INSERT INTO dns_blocklist_sources (id, name, url, is_active) VALUES (?, ?, ?, 1)', [id, name, url]);
  return db.get('SELECT * FROM dns_blocklist_sources WHERE id = ?', [id]);
}

async function deleteBlocklistSource(id) {
  const source = await db.get('SELECT * FROM dns_blocklist_sources WHERE id = ?', [id]);
  if (source) {
    await db.run('DELETE FROM dns_filters WHERE source = ?', [`list:${source.id}`]);
    await db.run('DELETE FROM dns_blocklist_sources WHERE id = ?', [id]);
  }
  return { deleted: true };
}

function parseDomainList(text) {
  const patterns = new Set();
  for (const raw of String(text || '').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#') || line.startsWith('!') || line.startsWith('//')) continue;
    let domain = line.split(/\s+/)[0];
    // hosts format: "0.0.0.0 example.com" or "127.0.0.1 example.com"
    if (/^\d{1,3}(\.\d{1,3}){3}$/.test(domain)) domain = line.split(/\s+/)[1] || '';
    domain = domain.replace(/^\.+/, '').replace(/\.$/, '').toLowerCase();
    if (!domain || domain === 'localhost' || !/^[a-z0-9_*-]+(\.[a-z0-9_-]+)+$/.test(domain)) continue;
    patterns.add(domain);
    if (patterns.size >= 200000) break;
  }
  return [...patterns];
}

async function updateBlocklistSource(source, text) {
  const patterns = parseDomainList(text);
  if (!patterns.length) throw new Error('The source returned no usable domains');
  const label = `list:${source.id}`;
  await db.transaction(async () => {
    await db.run('DELETE FROM dns_filters WHERE source = ?', [label]);
    for (const pattern of patterns) {
      await db.run(
        'INSERT INTO dns_filters (id, kind, pattern, source, is_active) VALUES (?, ?, ?, ?, 1)',
        [uuidv4(), 'block', pattern, label]
      );
    }
    await db.run(
      "UPDATE dns_blocklist_sources SET last_updated = CURRENT_TIMESTAMP, entry_count = ?, last_error = NULL WHERE id = ?",
      [patterns.length, source.id]
    );
  });
  return { patterns: patterns.length };
}

async function recordSourceError(id, message) {
  await db.run('UPDATE dns_blocklist_sources SET last_error = ? WHERE id = ?', [String(message || '').slice(0, 500), id]);
}

async function logQuery(entry) {
  const row = await db.get('SELECT setting_value FROM system_settings WHERE setting_key = ?', [CONFIG_KEY]);
  let retention = 7;
  try { retention = JSON.parse(row.setting_value).log_retention_days || 7; } catch (err) { /* default */ }
  await db.run(
    `INSERT INTO dns_query_logs (client_ip, domain, qtype, action, rcode, latency_ms, upstream, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)`,
    [entry.client_ip || null, entry.domain, entry.qtype, entry.action, entry.rcode, entry.latency_ms, entry.upstream || null]
  );
  await db.run("DELETE FROM dns_query_logs WHERE created_at < datetime('now', ?)", [`-${Math.max(1, retention)} days`]);
}

async function listLogs({ limit = 100, q = '' } = {}) {
  const capped = Math.min(500, Math.max(1, Number(limit) || 100));
  if (q) {
    return db.all(
      'SELECT * FROM dns_query_logs WHERE domain LIKE ? ORDER BY id DESC LIMIT ?',
      [`%${String(q).slice(0, 120)}%`, capped]
    );
  }
  return db.all('SELECT * FROM dns_query_logs ORDER BY id DESC LIMIT ?', [capped]);
}

async function statsFromDb() {
  return db.get(
    `SELECT COUNT(*) AS total,
            COALESCE(SUM(CASE WHEN action = 'blocked' THEN 1 ELSE 0 END), 0) AS blocked,
            COALESCE(SUM(CASE WHEN action = 'forwarded' THEN 1 ELSE 0 END), 0) AS forwarded,
            COALESCE(SUM(CASE WHEN action = 'local' THEN 1 ELSE 0 END), 0) AS local,
            COALESCE(SUM(CASE WHEN action = 'cached' THEN 1 ELSE 0 END), 0) AS cached,
            COALESCE(SUM(CASE WHEN rcode <> 0 AND rcode <> 3 THEN 1 ELSE 0 END), 0) AS failed,
            MIN(created_at) AS first_at
     FROM dns_query_logs`
  );
}

async function topDomains(limit = 10) {
  return db.all(
    'SELECT domain, COUNT(*) AS count FROM dns_query_logs GROUP BY domain ORDER BY count DESC LIMIT ?',
    [Math.min(50, Math.max(1, Number(limit) || 10))]
  );
}

async function clearLogs() {
  await db.run('DELETE FROM dns_query_logs');
  return { cleared: true };
}

async function exportConfig() {
  const config = await getConfig();
  const zones = await listZones();
  const records = await listRecords();
  const filters = await listFilters();
  const sources = await listBlocklistSources();
  return {
    product: 'Nexuzy PMS DNS',
    exported_at: new Date().toISOString(),
    config,
    zones: zones.map(({ created_at, updated_at, ...zone }) => zone),
    records: records.map(({ created_at, updated_at, ...record }) => record),
    filters: filters.filter(f => !String(f.source).startsWith('list:')).map(({ created_at, ...f }) => f),
    blocklist_sources: sources.map(({ last_updated, last_error, entry_count, ...s }) => s)
  };
}

async function importConfig(payload) {
  if (!payload || typeof payload !== 'object') throw new Error('Import file is not a valid DNS backup');
  if (payload.config) await saveConfig(payload.config);
  let zones = 0;
  let records = 0;
  const zoneMap = new Map();
  for (const zone of payload.zones || []) {
    if (!zone.name) continue;
    const existing = await getZoneByName(zone.name);
    const saved = existing || await createZone(zone);
    zoneMap.set(zone.id, saved.id);
    zones += 1;
  }
  for (const record of payload.records || []) {
    if (!record.zone_id || !zoneMap.has(record.zone_id)) continue;
    const existing = await db.get('SELECT id FROM dns_records WHERE zone_id = ? AND name = ? AND type = ? AND content = ?', [
      zoneMap.get(record.zone_id), normalizeName(record.name), String(record.type).toUpperCase(), record.content
    ]);
    if (existing) continue;
    await createRecord({
      zone_id: zoneMap.get(record.zone_id),
      name: record.name, type: record.type, content: record.content,
      ttl: record.ttl, priority: record.priority, weight: record.weight, port: record.port, is_active: record.is_active
    });
    records += 1;
  }
  for (const filter of payload.filters || []) {
    try { await addFilter(filter); } catch (err) { /* skip invalid entry */ }
  }
  for (const source of payload.blocklist_sources || []) {
    if (!source.url) continue;
    try { await addBlocklistSource(source); } catch (err) { /* skip duplicate/invalid */ }
  }
  invalidateLookup();
  return { zones, records };
}

module.exports = {
  CONFIG_KEY,
  RECORD_TYPES,
  DEFAULT_CONFIG,
  getConfig,
  saveConfig,
  normalizeName,
  isValidName,
  validateRecordInput,
  listZones,
  getZone,
  getZoneByName,
  createZone,
  updateZone,
  deleteZone,
  listRecords,
  createRecord,
  updateRecord,
  deleteRecord,
  lookupSnapshot,
  invalidateLookup,
  ensureDefaults,
  isPrivateIPv4,
  setDefaultARecords,
  listFilters,
  addFilter,
  deleteFilter,
  setFilterActive,
  activeFilters,
  listBlocklistSources,
  addBlocklistSource,
  deleteBlocklistSource,
  updateBlocklistSource,
  recordSourceError,
  parseDomainList,
  logQuery,
  listLogs,
  statsFromDb,
  topDomains,
  clearLogs,
  exportConfig,
  importConfig
};
