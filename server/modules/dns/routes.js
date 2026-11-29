// Administrator API for the built-in DNS server.

const express = require('express');
const router = express.Router();
const { authenticateToken, requireRoles } = require('../../middleware/auth');
const { logAudit } = require('../../middleware/audit');
const db = require('../../config/database');
const dnsServer = require('./server');
const store = require('./store');

// The DNS service controls name resolution for the whole hotel network, so only
// hotel administrators (owner/admin and general manager) may use it.
router.use(authenticateToken, requireRoles('admin', 'general_manager'));

function fail(res, err) {
  const message = err && err.message ? err.message : 'DNS request failed';
  const status = /not found/i.test(message) ? 404 : 400;
  res.status(status).json({ success: false, error: message });
}

async function audit(req, action, details = {}) {
  await logAudit({
    propertyId: req.user.property_id,
    userId: req.user.id,
    action,
    entityType: 'dns',
    details,
    req
  });
}

router.get('/status', async (req, res) => {
  try {
    const status = await dnsServer.status();
    const zones = await store.listZones();
    const records = await store.listRecords();
    const dbStats = await store.statsFromDb();
    const top = await store.topDomains(8);
    res.json({
      success: true,
      ...status,
      zones: zones.length,
      records: records.length,
      totals: dbStats,
      top_domains: top
    });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

router.get('/config', async (req, res) => {
  try {
    res.json({ success: true, config: await store.getConfig() });
  } catch (err) {
    fail(res, err);
  }
});

router.patch('/config', async (req, res) => {
  try {
    if (req.body.port !== undefined) {
      const port = Number(req.body.port);
      if (!Number.isInteger(port) || port < 1 || port > 65535) {
        return res.status(400).json({ success: false, error: 'DNS port must be an integer between 1 and 65535' });
      }
      if (port !== 53) {
        // Ports other than 53 are allowed for testing, but clients will not use
        // them automatically.
      }
    }
    for (const key of ['forwarders', 'fallback_forwarders']) {
      if (req.body[key] === undefined) continue;
      const values = [].concat(req.body[key]).map(value => String(value).trim()).filter(Boolean);
      const invalid = values.find(value => !/^\d{1,3}(\.\d{1,3}){3}$/.test(value) && !/^[0-9a-f:]+$/i.test(value));
      if (invalid) return res.status(400).json({ success: false, error: `${key.replace('_', ' ')} must contain IP addresses` });
    }
    if (req.body.upstream_port !== undefined) {
      const upstreamPort = Number(req.body.upstream_port);
      if (!Number.isInteger(upstreamPort) || upstreamPort < 1 || upstreamPort > 65535) {
        return res.status(400).json({ success: false, error: 'Upstream port must be an integer between 1 and 65535' });
      }
    }
    if (req.body.upstream_protocol && !['udp', 'tcp', 'doh', 'dot'].includes(req.body.upstream_protocol)) {
      return res.status(400).json({ success: false, error: 'Upstream protocol must be udp, tcp, doh or dot' });
    }
    if (req.body.doh_url && !/^https:\/\//i.test(String(req.body.doh_url))) {
      return res.status(400).json({ success: false, error: 'DoH URL must start with https://' });
    }
    if (req.body.bind_address && !/^(0\.0\.0\.0|::|\d{1,3}(\.\d{1,3}){3}|[0-9a-f:]+)$/i.test(String(req.body.bind_address))) {
      return res.status(400).json({ success: false, error: 'Bind address must be an IP address' });
    }
    const status = await dnsServer.applyConfig(req.body);
    await audit(req, 'UPDATE_DNS_CONFIG', { keys: Object.keys(req.body) });
    res.json({ success: true, message: 'DNS configuration saved', status });
  } catch (err) {
    fail(res, err);
  }
});

router.post('/start', async (req, res) => {
  try {
    await store.saveConfig({ enabled: true });
    const status = await dnsServer.start({ force: true });
    await audit(req, 'START_DNS_SERVER', { port: status.port, fallback: status.port_fallback });
    res.json({
      success: true,
      message: status.port_fallback
        ? `Port ${status.port_fallback.from} is busy, so the DNS server started on port ${status.port_fallback.to}. Point the router DHCP DNS at ${status.lan_ip || 'this computer'} port ${status.port_fallback.to}, or close the program using port ${status.port_fallback.from}.`
        : `DNS server started on port ${status.port}.`,
      status
    });
  } catch (err) {
    res.status(409).json({ success: false, error: err.message });
  }
});

// GET /api/v1/dns/port — who holds the DNS port? Read-only.
router.get('/port', async (req, res) => {
  try {
    res.json({ success: true, ...(await dnsServer.inspectPort(req.query.port)) });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// POST /api/v1/dns/retry — start DNS, automatically moving to the next free
// port when 53 is taken. Nothing is ever killed automatically.
router.post('/retry', async (req, res) => {
  try {
    const status = await dnsServer.status();
    if (status.running) {
      const inspection = await dnsServer.inspectPort();
      return res.json({
        success: true,
        started: true,
        already_running: true,
        message: inspection.hint,
        inspection,
        status
      });
    }

    await store.saveConfig({ enabled: true });
    try {
      const started = await dnsServer.start({ force: true });
      const inspection = await dnsServer.inspectPort();
      await audit(req, 'START_DNS_SERVER', {
        trigger: 'retry_after_port_check', port: started.port, fallback: started.port_fallback
      });
      return res.json({
        success: true,
        started: started.running,
        message: started.port_fallback
          ? `Port ${started.port_fallback.from} was busy, so the DNS server is running on port ${started.port_fallback.to}. Point the router DHCP DNS at ${started.lan_ip || 'this computer'} port ${started.port_fallback.to}, or close the program using port ${started.port_fallback.from}.`
          : `Port ${started.port} was free; the DNS server is now running.`,
        inspection,
        status: started
      });
    } catch (err) {
      const inspection = await dnsServer.inspectPort();
      await audit(req, 'DNS_PORT_CHECK', { port: inspection.port, owner: inspection.owner, same_app: inspection.same_app });
      return res.status(409).json({
        success: false,
        started: false,
        error: err.message,
        inspection
      });
    }
  } catch (err) {
    res.status(409).json({ success: false, error: err.message });
  }
});

router.post('/stop', async (req, res) => {
  try {
    const status = await dnsServer.stop();
    await audit(req, 'STOP_DNS_SERVER');
    res.json({ success: true, message: 'DNS server stopped', status });
  } catch (err) {
    fail(res, err);
  }
});

router.post('/restart', async (req, res) => {
  try {
    const status = await dnsServer.restart({ force: true });
    await audit(req, 'RESTART_DNS_SERVER');
    res.json({ success: true, message: 'DNS server restarted', status });
  } catch (err) {
    res.status(409).json({ success: false, error: err.message });
  }
});

router.get('/zones', async (req, res) => {
  try {
    res.json({ success: true, zones: await store.listZones() });
  } catch (err) {
    fail(res, err);
  }
});

router.post('/zones', async (req, res) => {
  try {
    const zone = await store.createZone(req.body);
    await audit(req, 'CREATE_DNS_ZONE', { name: zone.name });
    res.json({ success: true, message: `Zone ${zone.name} created`, zone });
  } catch (err) {
    fail(res, err);
  }
});

router.patch('/zones/:id', async (req, res) => {
  try {
    const zone = await store.updateZone(req.params.id, req.body);
    await audit(req, 'UPDATE_DNS_ZONE', { name: zone.name });
    res.json({ success: true, message: 'Zone updated', zone });
  } catch (err) {
    fail(res, err);
  }
});

router.delete('/zones/:id', async (req, res) => {
  try {
    const zone = await store.getZone(req.params.id);
    const result = await store.deleteZone(req.params.id);
    await audit(req, 'DELETE_DNS_ZONE', { name: zone && zone.name });
    res.json({ success: true, message: 'Zone deleted', ...result });
  } catch (err) {
    fail(res, err);
  }
});

router.get('/records', async (req, res) => {
  try {
    const rows = await db.all(
      `SELECT r.*, z.name AS zone_name FROM dns_records r
       JOIN dns_zones z ON z.id = r.zone_id
       ${req.query.zone_id ? 'WHERE r.zone_id = ?' : ''}
       ORDER BY r.name ASC, r.type ASC`,
      req.query.zone_id ? [req.query.zone_id] : []
    );
    res.json({ success: true, records: rows });
  } catch (err) {
    fail(res, err);
  }
});

router.post('/records', async (req, res) => {
  try {
    const record = await store.createRecord(req.body);
    await audit(req, 'CREATE_DNS_RECORD', { name: record.name, type: record.type });
    res.json({ success: true, message: `${record.type} record saved`, record });
  } catch (err) {
    fail(res, err);
  }
});

router.patch('/records/:id', async (req, res) => {
  try {
    const record = await store.updateRecord(req.params.id, req.body);
    await audit(req, 'UPDATE_DNS_RECORD', { name: record.name, type: record.type });
    res.json({ success: true, message: 'Record updated', record });
  } catch (err) {
    fail(res, err);
  }
});

router.delete('/records/:id', async (req, res) => {
  try {
    const record = await db.get('SELECT * FROM dns_records WHERE id = ?', [req.params.id]);
    const result = await store.deleteRecord(req.params.id);
    await audit(req, 'DELETE_DNS_RECORD', { name: record && record.name, type: record && record.type });
    res.json({ success: true, message: 'Record deleted', ...result });
  } catch (err) {
    fail(res, err);
  }
});

router.post('/apply-defaults', async (req, res) => {
  try {
    const network = require('../network/service');
    const lan = await network.status();
    const ip = String(req.body.ip || lan.server_ip || '').trim();
    if (!/^\d{1,3}(\.\d{1,3}){3}$/.test(ip)) {
      return res.status(400).json({ success: false, error: 'A valid server LAN IPv4 address is required' });
    }
    const result = await store.setDefaultARecords(ip);
    await dnsServer.refreshFilters();
    await audit(req, 'APPLY_DNS_DEFAULTS', { ip });
    res.json({ success: true, message: `pms.hotel.nexuzy and guest.hotel.nexuzy now point to ${ip}`, ...result });
  } catch (err) {
    fail(res, err);
  }
});

router.get('/filters', async (req, res) => {
  try {
    const [filters, sources] = await Promise.all([store.listFilters(), store.listBlocklistSources()]);
    res.json({ success: true, filters, sources });
  } catch (err) {
    fail(res, err);
  }
});

router.post('/filters', async (req, res) => {
  try {
    if (req.body.text) {
      // Bulk paste: one domain per line, comments allowed.
      const kind = req.body.kind === 'allow' ? 'allow' : 'block';
      const text = String(req.body.text).slice(0, 200000);
      const patterns = store.parseDomainList(text);
      let added = 0;
      for (const pattern of patterns) {
        try {
          await store.addFilter({ kind, pattern, source: 'manual' });
          added += 1;
        } catch (err) { /* skip invalid line */ }
      }
      await dnsServer.refreshFilters();
      await audit(req, 'IMPORT_DNS_FILTERS', { kind, added });
      return res.json({ success: true, message: `${added} ${kind === 'allow' ? 'allowed' : 'blocked'} domain(s) saved`, added });
    }
    const filter = await store.addFilter(req.body);
    await dnsServer.refreshFilters();
    await audit(req, 'CREATE_DNS_FILTER', { kind: filter.kind, pattern: filter.pattern });
    res.json({ success: true, message: 'Filter saved', filter });
  } catch (err) {
    fail(res, err);
  }
});

router.patch('/filters/:id', async (req, res) => {
  try {
    const filter = await store.setFilterActive(req.params.id, req.body.is_active !== false);
    await dnsServer.refreshFilters();
    res.json({ success: true, message: 'Filter updated', filter });
  } catch (err) {
    fail(res, err);
  }
});

router.delete('/filters/:id', async (req, res) => {
  try {
    const result = await store.deleteFilter(req.params.id);
    await dnsServer.refreshFilters();
    await audit(req, 'DELETE_DNS_FILTER', { id: req.params.id });
    res.json({ success: true, message: 'Filter deleted', ...result });
  } catch (err) {
    fail(res, err);
  }
});

router.get('/blocklist-sources', async (req, res) => {
  try {
    res.json({ success: true, sources: await store.listBlocklistSources() });
  } catch (err) {
    fail(res, err);
  }
});

router.post('/blocklist-sources', async (req, res) => {
  try {
    const source = await store.addBlocklistSource(req.body);
    await audit(req, 'ADD_DNS_BLOCKLIST_SOURCE', { url: source.url });
    res.json({ success: true, message: 'Blocklist source added. Use Update to download it.', source });
  } catch (err) {
    fail(res, err);
  }
});

router.delete('/blocklist-sources/:id', async (req, res) => {
  try {
    const result = await store.deleteBlocklistSource(req.params.id);
    await dnsServer.refreshFilters();
    await audit(req, 'DELETE_DNS_BLOCKLIST_SOURCE', { id: req.params.id });
    res.json({ success: true, message: 'Blocklist source removed', ...result });
  } catch (err) {
    fail(res, err);
  }
});

// Administrator-controlled update: nothing is downloaded automatically.
router.post('/blocklist-sources/:id/update', async (req, res) => {
  const source = await db.get('SELECT * FROM dns_blocklist_sources WHERE id = ?', [req.params.id]);
  if (!source) return res.status(404).json({ success: false, error: 'Blocklist source not found' });
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 20000);
  try {
    const response = await fetch(source.url, { signal: controller.signal, redirect: 'follow' });
    if (!response.ok) throw new Error(`Source returned HTTP ${response.status}`);
    const text = await response.text();
    if (text.length > 15 * 1024 * 1024) throw new Error('Source is larger than 15 MB');
    const result = await store.updateBlocklistSource(source, text);
    await dnsServer.refreshFilters();
    await audit(req, 'UPDATE_DNS_BLOCKLIST', { source: source.url, entries: result.patterns });
    res.json({ success: true, message: `Blocklist updated with ${result.patterns} domain(s)`, ...result });
  } catch (err) {
    await store.recordSourceError(source.id, err.name === 'AbortError' ? 'Update timed out' : err.message);
    res.status(400).json({ success: false, error: err.name === 'AbortError' ? 'Blocklist update timed out' : err.message });
  } finally {
    clearTimeout(timer);
  }
});

router.get('/logs', async (req, res) => {
  try {
    const logs = await store.listLogs({ limit: req.query.limit, q: req.query.q });
    res.json({ success: true, logs });
  } catch (err) {
    fail(res, err);
  }
});

router.delete('/logs', async (req, res) => {
  try {
    await store.clearLogs();
    await audit(req, 'CLEAR_DNS_LOGS');
    res.json({ success: true, message: 'Query log cleared' });
  } catch (err) {
    fail(res, err);
  }
});

router.get('/stats', async (req, res) => {
  try {
    const [status, totals, top] = await Promise.all([
      dnsServer.status(), store.statsFromDb(), store.topDomains(20)
    ]);
    res.json({ success: true, status, totals, top_domains: top });
  } catch (err) {
    fail(res, err);
  }
});

router.post('/cache/clear', async (req, res) => {
  try {
    const result = await dnsServer.clearCache();
    await audit(req, 'CLEAR_DNS_CACHE', result);
    res.json({ success: true, message: `${result.cleared} cached answer(s) cleared`, ...result });
  } catch (err) {
    fail(res, err);
  }
});

router.get('/export', async (req, res) => {
  try {
    const payload = await store.exportConfig();
    res.setHeader('Content-Disposition', `attachment; filename="nexuzy-dns-backup-${new Date().toISOString().slice(0, 10)}.json"`);
    res.setHeader('Content-Type', 'application/json');
    res.send(JSON.stringify(payload, null, 2));
    await audit(req, 'EXPORT_DNS_CONFIG');
  } catch (err) {
    fail(res, err);
  }
});

router.post('/import', async (req, res) => {
  try {
    const payload = req.body && req.body.payload ? req.body.payload : req.body;
    const result = await store.importConfig(payload);
    await dnsServer.applyConfig({});
    await audit(req, 'IMPORT_DNS_CONFIG', result);
    res.json({ success: true, message: `Imported ${result.zones} zone(s) and ${result.records} record(s)`, ...result });
  } catch (err) {
    fail(res, err);
  }
});

router.post('/validate', async (req, res) => {
  try {
    const config = await store.getConfig();
    const issues = [];
    if (!config.forwarders.length && !['doh', 'dot'].includes(config.upstream_protocol)) {
      issues.push('No upstream DNS servers are configured; external names will not resolve.');
    }
    if (config.port !== 53) {
      issues.push(`DNS is configured for port ${config.port}; clients normally query port 53.`);
    }
    if (config.auto_port === false) {
      issues.push('Automatic alternate DNS port is disabled: a busy port 53 stops the DNS server.');
    }
    if (config.upstream_protocol === 'doh' && !/^https:\/\//.test(config.doh_url)) {
      issues.push('DoH URL is invalid.');
    }
    if (config.upstream_protocol === 'dot' && !config.dot_host) {
      issues.push('DoT host is not configured.');
    }
    const zones = await store.listZones();
    const records = await store.listRecords();
    const byZone = new Map();
    for (const record of records) {
      if (!record.name.endsWith(`.${zones.find(z => z.id === record.zone_id)?.name || ''}`)) {
        issues.push(`Record ${record.name} does not belong to its zone.`);
      }
      const key = `${record.zone_id}|${record.name}`;
      if (record.type === 'CNAME' && (byZone.get(key) || []).some(other => other.type !== 'CNAME')) {
        issues.push(`${record.name} has a CNAME next to other records, which is invalid.`);
      }
      if (!byZone.has(key)) byZone.set(key, []);
      byZone.get(key).push(record);
    }
    res.json({ success: true, valid: issues.length === 0, issues, checked_at: new Date().toISOString() });
  } catch (err) {
    fail(res, err);
  }
});

router.post('/diagnostics', async (req, res) => {
  try {
    const result = await dnsServer.diagnostics();
    res.json({ success: true, ...result });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

module.exports = router;
