// Nexuzy PMS diagnostics agent.
//
// Sends sanitized technical diagnostics to the central Nexuzy diagnostics
// server. It is pre-integrated: hotels need no settings screen and no API key.
// The central URL and product id are built-in defaults; a deployment admin may
// override them with NEXUZY_DIAGNOSTICS_URL / NEXUZY_DIAGNOSTICS_PRODUCT.
//
// Everything here fails safely. No function throws into the caller, the PMS
// works fully offline, and diagnostics never block hotel operations.

const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');

const DEFAULT_URL = 'https://ncds.nexuzy.in';
// Installations enrolled before the central host moved stored no URL. Treat them
// as enrolled at the old default host so they enroll again at the new one.
const LEGACY_DEFAULT_URL = 'https://nx.onvoroa.com';
const PRODUCT = (process.env.NEXUZY_DIAGNOSTICS_PRODUCT || 'pms').toLowerCase() === 'booking' ? 'booking' : 'pms';
const pkg = require('../../../package.json');

const QUEUE_LIMIT = 500;
const QUEUE_MAX_BYTES = 2 * 1024 * 1024;
const BATCH = { events: 50, crashes: 50, security: 50, health: 20, findings: 100 };

let started = false;
let flushing = false;
let consoleCaptureInstalled = false;
let consoleCaptureBusy = false;
const recentConsoleErrors = new Map();
let timers = [];
let lastHealthProbe = null;
let contactProbe = null;
let options = {};
let hotelContact = {};

function dataDir() {
  const dbPath = process.env.DB_PATH || path.join(__dirname, '..', '..', '..', 'data', 'nexuzy.db');
  return path.dirname(path.resolve(dbPath));
}

function statePath() { return path.join(dataDir(), 'diagnostics-state.json'); }
function queuePath() { return path.join(dataDir(), 'diagnostics-queue.json'); }

function baseUrl() {
  const raw = String(process.env.NEXUZY_DIAGNOSTICS_URL || DEFAULT_URL).trim().replace(/\/+$/, '');
  if (!/^https:\/\//i.test(raw) && !/^http:\/\/(127\.0\.0\.1|localhost)(:|\/|$)/i.test(raw)) return null;
  return raw;
}

function enrollmentToken() {
  return String(process.env.NEXUZY_DIAGNOSTICS_ENROLLMENT_TOKEN || '').trim();
}

// Hotel business contact details. These are not guest data. They are sent on
// enrollment and on heartbeat so the central dashboard shows the real hotel
// contact. Central fills only blank fields and never overwrites saved values.
function cleanContact(info) {
  const fields = {
    hotelName: [info.hotelName, 200],
    hotelEmail: [info.hotelEmail, 190],
    hotelPhone: [info.hotelPhone, 40],
    hotelCity: [info.hotelCity, 80],
    hotelCountry: [info.hotelCountry, 80]
  };
  const out = {};
  for (const [key, [value, max]] of Object.entries(fields)) {
    const text = String(value || '').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
    if (text) out[key] = text;
  }
  return out;
}

function rememberHotelContact(info) {
  if (!info || typeof info !== 'object') return;
  const clean = cleanContact(info);
  if (Object.keys(clean).length) hotelContact = { ...hotelContact, ...clean };
}

// Read the current hotel profile from the local database before enrollment and
// heartbeat, so contact changes in Settings reach central without a restart.
async function refreshHotelContact() {
  if (typeof contactProbe !== 'function') return;
  try {
    const info = await contactProbe();
    if (info && typeof info === 'object') rememberHotelContact(info);
  } catch (err) { /* diagnostics must never affect PMS */ }
}

// When the central URL changes, drop the old credential so the agent enrolls
// again at the new central server instead of sending requests it cannot sign for.
function migrateCentralUrl() {
  const state = readState();
  if (!state) return;
  const base = baseUrl();
  if (!base) return;
  const stored = state.url || LEGACY_DEFAULT_URL;
  if (stored === base) return;
  try { fs.unlinkSync(statePath()); } catch (err) { /* ignore */ }
}

function readJson(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (err) { return fallback; }
}

function writeJson(file, value) {
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(value), { mode: 0o600 });
    fs.renameSync(tmp, file);
    try { fs.chmodSync(file, 0o600); } catch (err) { /* Windows */ }
    return true;
  } catch (err) {
    return false;
  }
}

function readState() {
  const state = readJson(statePath(), null);
  if (!state || !state.installationId || !state.keyId || !state.secret) return null;
  return state;
}

function emptyQueue() {
  return { events: [], crashes: [], security: [], health: [], findings: [] };
}

function readQueue() {
  const q = readJson(queuePath(), null);
  if (!q || typeof q !== 'object') return emptyQueue();
  for (const key of Object.keys(emptyQueue())) if (!Array.isArray(q[key])) q[key] = [];
  return q;
}

function trimQueue(queue) {
  let total = 0;
  for (const key of Object.keys(queue)) total += queue[key].length;
  while (total > QUEUE_LIMIT) {
    let removed = false;
    for (const key of Object.keys(queue)) {
      if (total <= QUEUE_LIMIT) break;
      if (queue[key].length > 0) { queue[key].shift(); total -= 1; removed = true; }
    }
    if (!removed) break;
  }
  let text = JSON.stringify(queue);
  let guard = 0;
  while (text.length > QUEUE_MAX_BYTES && guard < QUEUE_LIMIT) {
    let removed = false;
    for (const key of Object.keys(queue)) {
      if (queue[key].length > 0) { queue[key].shift(); removed = true; break; }
    }
    if (!removed) break;
    guard += 1;
    text = JSON.stringify(queue);
  }
}

// ---- sanitization (runs before data leaves the computer) ----
const EMAIL_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
const PHONE_RE = /(?<![A-Za-z0-9-])(?:\+?\d[\d\s().-]{7,}\d)/g;
const BEARER_RE = /(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]+/gi;
const JWT_RE = /eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{4,}/g;
const LONG_SECRET_RE = /\b(?:sk|pk|api|key|tok)[_-][A-Za-z0-9_-]{12,}\b/gi;
const WIN_USER_RE = /([A-Za-z]:\\Users\\)[^\\/\s]+/gi;
const NIX_HOME_RE = /(\/(?:home|Users)\/)[^/\s]+/g;

function sanitizeText(value, max = 4000) {
  if (value === null || value === undefined) return null;
  let text = String(value);
  text = text.replace(BEARER_RE, '$1 [redacted]');
  text = text.replace(JWT_RE, '[redacted-jwt]');
  text = text.replace(LONG_SECRET_RE, '[redacted-secret]');
  text = text.replace(EMAIL_RE, '[redacted-email]');
  text = text.replace(PHONE_RE, match => {
    const digits = match.replace(/\D/g, '');
    return digits.length >= 8 && digits.length <= 15 ? '[redacted-phone]' : match;
  });
  text = text.replace(WIN_USER_RE, '$1[user]').replace(NIX_HOME_RE, '$1[user]');
  if (text.length > max) text = `${text.slice(0, max)}…`;
  return text;
}

function sanitizeStack(stack) {
  if (!stack) return null;
  const lines = String(stack).split(/\r?\n/).slice(0, 60).map(line => sanitizeText(line, 400));
  const text = lines.join('\n');
  return text.length > 12000 ? text.slice(0, 12000) : text;
}

function normalizeFrame(line) {
  return String(line || '')
    .replace(/0x[0-9a-f]+/gi, '0xADDR')
    .replace(/(?:[A-Za-z]:[\\/]|\/)[^()\s]*[\\/](app|server|src|public|scripts|modules|routes|resources)[\\/]/gi, '$1/')
    .replace(/[A-Za-z]:\\Users\\[^\\/\s]+/gi, '[user]')
    .replace(/\/(?:home|Users)\/[^/\s]+/g, '[user]')
    .replace(/:\d+:\d+/g, ':LINE:COL')
    .replace(/\(\d+\)/g, '(N)')
    .replace(/\s+/g, ' ')
    .trim();
}

function fingerprint(parts) {
  const stack = String(parts.stackTrace || '')
    .split(/\r?\n/).map(s => s.trim())
    .filter(s => s && (/^\s*at\s/.test(s) || /\.(?:js|php|ts|tsx|jsx):\d+/.test(s)))
    .slice(0, 8).map(normalizeFrame).join('|');
  const base = [
    PRODUCT,
    String(parts.eventCode || parts.errorCode || '').toLowerCase(),
    String(parts.category || '').toLowerCase(),
    String(parts.module || '').toLowerCase(),
    String(parts.title || parts.errorTitle || '').toLowerCase().replace(/\d+/g, 'N').slice(0, 160),
    stack
  ].join('::');
  return crypto.createHash('sha256').update(base).digest('hex');
}

function cleanMetadata(metadata) {
  if (!metadata || typeof metadata !== 'object') return {};
  const forbidden = /(guest|customer|reservation|booking|room_?number|invoice|folio|payment|phone|mobile|email|password|secret|token|cookie|jwt|session)/i;
  const out = {};
  for (const [key, value] of Object.entries(metadata).slice(0, 20)) {
    if (forbidden.test(key) || !/^[a-z][a-z0-9_.-]{0,60}$/i.test(key)) continue;
    if (typeof value === 'string') out[key] = sanitizeText(value, 300);
    else if (typeof value === 'number' || typeof value === 'boolean') out[key] = value;
  }
  return out;
}

// Find the first stack frame from this app. Node internal frames (node:) and
// third-party modules come first for many warnings, so skip them to show the
// real source file of the problem.
function moduleFromStack(stack) {
  const lines = String(stack || '').split(/\r?\n/).map(s => s.trim()).filter(s => /^at\s/.test(s));
  for (const line of lines) {
    if (/node:|node_modules/i.test(line)) continue;
    const m = line.match(/([A-Za-z0-9_.-]+)\.(?:js|ts|tsx|jsx|php):\d+/);
    if (m) return m[1].slice(0, 60);
  }
  return 'application';
}

function describeError(error) {
  if (!error) return { title: 'Unknown error', stack: null, code: null };
  if (typeof error === 'string') return { title: sanitizeText(error.split('\n')[0], 200), stack: null, code: null };
  const name = error.name || 'Error';
  const message = String(error.message || error).split('\n')[0];
  return {
    title: sanitizeText(`${name}: ${message}`.slice(0, 240), 240),
    stack: sanitizeStack(error.stack || `${name}: ${message}`),
    code: error.code ? sanitizeText(String(error.code).slice(0, 60), 60) : null
  };
}

// ---- queue ----
function enqueue(kind, item, dedupeKey) {
  try {
    const queue = readQueue();
    if (!Array.isArray(queue[kind])) return false;
    const key = dedupeKey || item.idempotencyKey;
    if (key && queue[kind].some(existing => existing.idempotencyKey === key)) return true;
    const record = { ...item };
    if (key) record.idempotencyKey = key;
    if (!record.occurredAt && ['events', 'crashes', 'security'].includes(kind)) record.occurredAt = new Date().toISOString();
    queue[kind].push(record);
    trimQueue(queue);
    return writeJson(queuePath(), queue);
  } catch (err) {
    return false;
  }
}

// ---- signed requests ----
function signedHeaders(state, method, urlPath, bodyText) {
  const timestamp = String(Date.now());
  const nonce = crypto.randomBytes(12).toString('hex');
  const bodyHash = crypto.createHash('sha256').update(bodyText || '').digest('hex');
  const payload = `${method.toUpperCase()}\n${urlPath}\n${timestamp}\n${nonce}\n${bodyHash}`;
  const signature = crypto.createHmac('sha256', state.secret).update(payload).digest('hex');
  return {
    'Content-Type': 'application/json',
    'X-Nexuzy-Installation': state.installationId,
    'X-Nexuzy-Key-Id': state.keyId,
    'X-Nexuzy-Timestamp': timestamp,
    'X-Nexuzy-Nonce': nonce,
    'X-Nexuzy-Signature': signature
  };
}

async function request(method, urlPath, payload, timeoutMs = 8000) {
  const base = baseUrl();
  const state = readState();
  if (!base || !state) return { ok: false, status: 0 };
  const bodyText = payload === undefined ? '' : JSON.stringify(payload);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(base + urlPath, {
      method,
      headers: signedHeaders(state, method, urlPath, bodyText),
      body: method === 'GET' ? undefined : bodyText,
      signal: controller.signal
    });
    let data = null;
    try { data = await res.json(); } catch (err) { data = null; }
    return { ok: res.ok, status: res.status, data };
  } catch (err) {
    return { ok: false, status: 0 };
  } finally {
    clearTimeout(timer);
  }
}

function retryPath() { return path.join(dataDir(), 'diagnostics-retry.json'); }

// A stable UUID for this installation is kept until central accepts it, so a
// retried enrollment cannot create a second installation record.
function pendingInstallUuid() {
  const data = readJson(retryPath(), {});
  if (typeof data.installUuid === 'string' && /^[a-f0-9-]{36}$/i.test(data.installUuid)) return data.installUuid;
  const uuid = crypto.randomUUID();
  writeJson(retryPath(), { ...data, installUuid: uuid });
  return uuid;
}

function clearPendingInstallUuid() {
  const data = readJson(retryPath(), {});
  if (data.installUuid) {
    delete data.installUuid;
    writeJson(retryPath(), data);
  }
}

async function enroll(hotelInfo = {}) {
  try {
    await refreshHotelContact();
    rememberHotelContact(hotelInfo);
    migrateCentralUrl();
    if (readState()) return true;
    const base = baseUrl();
    if (!base) return false;
    const token = enrollmentToken();
    const payload = {
      product: PRODUCT,
      name: `${os.hostname()} PMS`,
      environment: 'production',
      appVersion: pkg.version,
      runtimeVersion: process.version,
      os: process.platform,
      arch: process.arch,
      installationUuid: pendingInstallUuid()
    };
    if (token) payload.enrollmentToken = token;
    const hotelCode = hotelInfo.hotelCode || process.env.NEXUZY_DIAGNOSTICS_HOTEL_CODE || '';
    if (hotelCode) payload.hotelCode = String(hotelCode).slice(0, 40);
    const contact = cleanContact(hotelInfo);
    if (contact.hotelName) payload.hotelName = sanitizeText(contact.hotelName, 200);
    for (const key of ['hotelEmail', 'hotelPhone', 'hotelCity', 'hotelCountry']) {
      if (contact[key]) payload[key] = contact[key];
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 10000);
    try {
      const res = await fetch(`${base}/api/v1/installations/enroll`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload), signal: controller.signal
      });
      const data = await res.json().catch(() => null);
      if (!res.ok || !data || !data.installationId || !data.keyId || !data.secret) {
        // The UUID is unknown on central or was already used: try a new one next time.
        if (res.status === 409) clearPendingInstallUuid();
        return false;
      }
      const state = {
        installationId: data.installationId, keyId: data.keyId, secret: data.secret,
        hotelId: data.hotelId || null, product: PRODUCT, url: base,
        enrolledAt: new Date().toISOString()
      };
      const saved = writeJson(statePath(), state);
      if (saved) {
        clearPendingInstallUuid();
        scheduleFlush(0);
      }
      return saved;
    } finally {
      clearTimeout(timer);
    }
  } catch (err) {
    return false;
  }
}

function backoffState() {
  const q = readJson(retryPath(), { failures: 0, nextAt: 0 });
  return { failures: Number(q.failures) || 0, nextAt: Number(q.nextAt) || 0 };
}

function saveBackoff(failures) {
  const base = 30 * 1000;
  const delay = failures > 0 ? Math.min(base * Math.pow(2, failures - 1), 3600 * 1000) : 0;
  const data = readJson(retryPath(), {});
  writeJson(retryPath(), { ...data, failures, nextAt: Date.now() + delay });
}

async function flush(force = false) {
  if (flushing) return;
  if (!readState() || !baseUrl()) return;
  if (!force && Date.now() < backoffState().nextAt) return;
  flushing = true;
  let anyFailure = false;
  const paths = {
    events: '/api/v1/diagnostics/events',
    crashes: '/api/v1/diagnostics/crashes',
    security: '/api/v1/security/events',
    health: '/api/v1/health/snapshots',
    findings: '/api/v1/findings'
  };
  try {
    for (const kind of Object.keys(paths)) {
      let queue = readQueue();
      if (kind === 'events' && queue.events.length) queue.events = attachEventFingerprints(queue.events);
      while (queue[kind].length > 0) {
        const batch = queue[kind].slice(0, BATCH[kind]);
        const payload = kind === 'health' ? { snapshots: batch } : kind === 'security' ? { events: batch } : { [kind]: batch };
        const result = await request('POST', paths[kind], payload);
        if (!result.ok) {
          if (result.status === 400) {
            // A rejected item can never be accepted. Drop it so the queue moves again.
            queue = readQueue();
            const badKeys = new Set(batch.map(item => JSON.stringify(item)));
            queue[kind] = queue[kind].filter(item => !badKeys.has(JSON.stringify(item)));
            writeJson(queuePath(), queue);
            continue;
          }
          anyFailure = true;
          break;
        }
        queue = readQueue();
        const sentKeys = new Set(batch.map(item => JSON.stringify(item)));
        queue[kind] = queue[kind].filter(item => !sentKeys.has(JSON.stringify(item)));
        writeJson(queuePath(), queue);
      }
    }
    if (anyFailure) saveBackoff(backoffState().failures + 1);
    else {
      const b = backoffState();
      if (b.failures) saveBackoff(0);
    }
  } finally {
    flushing = false;
  }
}

function attachEventFingerprints(events) {
  return events.map(ev => {
    if (ev.fingerprint) return ev;
    return { ...ev, fingerprint: fingerprint(ev) };
  });
}

let flushTimer = null;
function scheduleFlush(delayMs) {
  if (flushTimer) clearTimeout(flushTimer);
  flushTimer = setTimeout(() => { flush().catch(() => {}); }, Math.max(0, delayMs));
  if (flushTimer.unref) flushTimer.unref();
}

// ---- capture API ----
function captureCrash(kind, error) {
  try {
    if (process.env.NEXUZY_DIAGNOSTICS_DISABLE === '1') return;
    const info = describeError(error);
    const moduleName = moduleFromStack(info.stack);
    const payload = {
      errorTitle: info.title,
      errorCode: info.code,
      module: moduleName,
      stackTrace: info.stack,
      appVersion: pkg.version,
      runtimeVersion: process.version,
      os: process.platform,
      arch: process.arch,
      count: 1,
      occurredAt: new Date().toISOString(),
      metadata: { source: String(kind || 'error').slice(0, 60) }
    };
    payload.fingerprint = fingerprint({ errorTitle: payload.errorTitle, errorCode: payload.errorCode, category: 'crash', module: payload.module, stackTrace: payload.stackTrace });
    payload.idempotencyKey = `crash-${crypto.randomBytes(10).toString('hex')}`;
    enqueue('crashes', payload);
    scheduleFlush(1500);
  } catch (err) { /* never throw */ }
}

function captureEvent(item) {
  try {
    if (process.env.NEXUZY_DIAGNOSTICS_DISABLE === '1') return;
    const allowedSeverity = ['critical', 'high', 'medium', 'low', 'info'];
    const payload = {
      eventType: sanitizeText(item.eventType || item.category || 'application', 80),
      category: sanitizeText(item.category || item.eventType || 'application', 80),
      severity: allowedSeverity.includes(String(item.severity || '').toLowerCase()) ? String(item.severity).toLowerCase() : 'medium',
      errorCode: item.errorCode ? sanitizeText(item.errorCode, 80) : null,
      title: sanitizeText(item.title || 'Application error', 280) || 'Application error',
      message: item.message ? sanitizeText(item.message, 3500) : null,
      module: item.module ? sanitizeText(item.module, 120) : null,
      stackTrace: item.stackTrace ? sanitizeStack(item.stackTrace) : null,
      appVersion: pkg.version,
      runtimeVersion: process.version,
      os: process.platform,
      arch: process.arch,
      count: Math.max(1, Math.min(100000, Number(item.count) || 1)),
      occurredAt: item.occurredAt || new Date().toISOString(),
      metadata: cleanMetadata(item.metadata)
    };
    payload.idempotencyKey = item.idempotencyKey || `evt-${crypto.randomBytes(10).toString('hex')}`;
    payload.fingerprint = fingerprint(payload);
    enqueue('events', payload, payload.idempotencyKey);
    scheduleFlush(1500);
  } catch (err) { /* never throw */ }
}

function captureSecurity(item) {
  try {
    if (process.env.NEXUZY_DIAGNOSTICS_DISABLE === '1') return;
    const allowedSeverity = ['critical', 'high', 'medium', 'low', 'info'];
    const payload = {
      category: sanitizeText(item.category || 'security', 80),
      severity: allowedSeverity.includes(String(item.severity || '').toLowerCase()) ? String(item.severity).toLowerCase() : 'medium',
      title: sanitizeText(item.title || 'Security event', 280) || 'Security event',
      detail: item.detail ? sanitizeText(item.detail, 3000) : null,
      occurredAt: item.occurredAt || new Date().toISOString(),
      count: Math.max(1, Math.min(100000, Number(item.count) || 1)),
      metadata: cleanMetadata(item.metadata),
      idempotencyKey: item.idempotencyKey || `sec-${crypto.randomBytes(10).toString('hex')}`
    };
    enqueue('security', payload, payload.idempotencyKey);
    scheduleFlush(1500);
  } catch (err) { /* never throw */ }
}

// Route every console.error call to central as a diagnostic event. Many PMS
// routes catch an error, log it, and keep the request alive. Without this hook
// those caught errors never reach central.
function installConsoleCapture() {
  try {
    if (consoleCaptureInstalled) return;
    consoleCaptureInstalled = true;
    const original = console.error.bind(console);
    console.error = function (...args) {
      try { original(...args); } catch (e) { /* ignore */ }
      try {
        if (process.env.NEXUZY_DIAGNOSTICS_DISABLE === '1' || consoleCaptureBusy) return;
        consoleCaptureBusy = true;
        try {
          const parts = args.map(a => {
            if (a instanceof Error) return a.message || String(a);
            if (typeof a === 'string') return a;
            try { return JSON.stringify(a); } catch (e) { return String(a); }
          });
          const text = sanitizeText(parts.join(' '), 1000);
          if (!text) return;
          const errorArg = args.find(a => a instanceof Error);
          const info = errorArg
            ? describeError(errorArg)
            : { title: text.split('\n')[0].slice(0, 200), stack: null, code: null };
          const now = Date.now();
          const key = `${info.title}|${text.slice(0, 200)}`;
          const last = recentConsoleErrors.get(key);
          if (last && now - last < 60000) return;
          recentConsoleErrors.set(key, now);
          if (recentConsoleErrors.size > 200) recentConsoleErrors.clear();
          captureEvent({
            eventType: 'application',
            category: 'error-log',
            severity: errorArg ? 'high' : 'medium',
            title: info.title ? `Error log: ${info.title}`.slice(0, 280) : 'Error log',
            message: text,
            errorCode: info.code,
            module: moduleFromStack(info.stack),
            stackTrace: info.stack,
            metadata: { source: 'console.error' }
          });
        } finally {
          consoleCaptureBusy = false;
        }
      } catch (err) { /* diagnostics are optional */ }
    };
  } catch (err) { /* ignore */ }
}

function reportFindings(list) {
  try {
    for (const finding of list || []) {
      const payload = {
        findingType: String(finding.findingType || '').toLowerCase(),
        engine: sanitizeText(finding.engine || 'unknown', 60),
        title: sanitizeText(finding.title || 'Finding', 280),
        description: finding.description ? sanitizeText(finding.description, 3500) : null,
        severity: String(finding.severity || 'medium').toLowerCase(),
        confidence: finding.confidence || 'medium',
        filePath: finding.filePath ? sanitizeText(finding.filePath, 450) : null,
        fileHash: /^[a-f0-9]{32,128}$/i.test(String(finding.fileHash || '')) ? String(finding.fileHash).toLowerCase() : null,
        ruleId: finding.ruleId ? sanitizeText(finding.ruleId, 100) : null,
        packageName: finding.packageName ? sanitizeText(finding.packageName, 180) : null,
        installedVersion: finding.installedVersion ? sanitizeText(finding.installedVersion, 60) : null,
        fixedVersion: finding.fixedVersion ? sanitizeText(finding.fixedVersion, 60) : null,
        cve: finding.cve ? sanitizeText(finding.cve, 60) : null,
        remediation: finding.remediation ? sanitizeText(finding.remediation, 900) : null,
        evidence: cleanMetadata(finding.evidence)
      };
      if (!['malware', 'dependency', 'secret', 'config', 'website', 'vulnerability'].includes(payload.findingType)) continue;
      enqueue('findings', payload);
    }
    scheduleFlush(1500);
  } catch (err) { /* never throw */ }
}

function bandFromPercent(percent, warn, critical) {
  if (typeof percent !== 'number' || !Number.isFinite(percent)) return 'unknown';
  if (percent < warn) return 'ok';
  if (percent < critical) return 'warning';
  return 'critical';
}

function memoryMetrics() {
  try {
    const total = os.totalmem();
    const free = os.freemem();
    const used = Math.max(0, total - free);
    return {
      totalMb: Math.round(total / 1048576),
      usedMb: Math.round(used / 1048576),
      usedPct: total > 0 ? Math.round((used / total) * 1000) / 10 : null
    };
  } catch (err) { return { totalMb: null, usedMb: null, usedPct: null }; }
}

function diskMetrics() {
  try {
    if (typeof fs.statfsSync !== 'function') return null;
    const stat = fs.statfsSync(dataDir());
    const total = Number(stat.blocks) * Number(stat.bsize);
    const free = Number(stat.bavail) * Number(stat.bsize);
    if (!total) return null;
    const used = Math.max(0, total - free);
    return {
      totalGb: Math.round((total / 1073741824) * 10) / 10,
      freeGb: Math.round((free / 1073741824) * 10) / 10,
      usedPct: Math.round((used / total) * 1000) / 10
    };
  } catch (err) { return null; }
}

function cpuTimes() {
  let idle = 0, total = 0;
  for (const cpu of os.cpus()) {
    for (const value of Object.values(cpu.times)) total += value;
    idle += cpu.times.idle;
  }
  return { idle, total };
}

// Measures CPU use over a short window. Works on Windows, where os.loadavg()
// always returns zero.
async function cpuUsagePercent() {
  try {
    const a = cpuTimes();
    await new Promise(resolve => setTimeout(resolve, 120));
    const b = cpuTimes();
    const total = b.total - a.total;
    const idle = b.idle - a.idle;
    if (!(total > 0)) return null;
    return Math.max(0, Math.min(100, Math.round((1 - idle / total) * 1000) / 10));
  } catch (err) { return null; }
}

function bandCpu(percent) {
  try {
    if (typeof percent === 'number') return bandFromPercent(percent, 70, 90);
    if (os.platform() === 'win32') return 'unknown';
    const load = os.loadavg()[0];
    const cores = os.cpus().length || 1;
    if (!load) return 'unknown';
    return bandFromPercent((load / cores) * 100, 100, 200);
  } catch (err) { return 'unknown'; }
}

async function probeDatabase() {
  try {
    if (typeof lastHealthProbe === 'function') return Boolean(await lastHealthProbe());
    return true;
  } catch (err) {
    return false;
  }
}

async function healthSnapshot() {
  try {
    const memory = memoryMetrics();
    const disk = diskMetrics();
    const cpuPct = await cpuUsagePercent();
    const cpus = os.cpus();
    const load = os.platform() === 'win32' ? null : (os.loadavg()[0] || null);
    const snapshot = {
      appVersion: pkg.version,
      runtimeVersion: process.version,
      os: process.platform,
      arch: process.arch,
      capturedAt: new Date().toISOString(),
      runtimeOk: true,
      databaseOk: await probeDatabase(),
      diskFreeBand: disk ? bandFromPercent(disk.usedPct, 85, 93) : 'unknown',
      memoryBand: bandFromPercent(memory.usedPct, 80, 92),
      cpuBand: bandCpu(cpuPct),
      details: {
        uptimeHours: Math.round(process.uptime() / 36) / 100,
        processors: cpus.length,
        nodeMajor: Number(process.versions.node.split('.')[0]) || 0,
        cpuModel: cpus[0] && cpus[0].model ? String(cpus[0].model).slice(0, 120) : null,
        cpuUsagePct: cpuPct,
        loadAvg1: load,
        memoryUsedMb: memory.usedMb,
        memoryTotalMb: memory.totalMb,
        memoryUsedPct: memory.usedPct,
        diskFreeGb: disk ? disk.freeGb : null,
        diskTotalGb: disk ? disk.totalGb : null,
        diskUsedPct: disk ? disk.usedPct : null
      }
    };
    enqueue('health', snapshot);
    scheduleFlush(1000);
  } catch (err) { /* ignore */ }
}

async function heartbeat() {
  try {
    await refreshHotelContact();
    const payload = {
      appVersion: pkg.version, runtimeVersion: process.version, os: process.platform, arch: process.arch, status: 'online'
    };
    Object.assign(payload, hotelContact);
    const result = await request('POST', '/api/v1/installations/heartbeat', payload);
    if (result.ok) scheduleFlush(500);
    return result.ok;
  } catch (err) { return false; }
}

async function rotateCredentials() {
  try {
    const state = readState();
    if (!state) return false;
    const result = await request('POST', '/api/v1/installations/rotate-credentials', {});
    if (!result.ok || !result.data || !result.data.keyId || !result.data.secret) return false;
    state.keyId = result.data.keyId;
    state.secret = result.data.secret;
    state.updatedAt = new Date().toISOString();
    return writeJson(statePath(), state);
  } catch (err) { return false; }
}

function currentHotelInfo() {
  return {
    hotelCode: options.hotelCode || process.env.NEXUZY_DIAGNOSTICS_HOTEL_CODE || '',
    ...cleanContact(options)
  };
}

async function enrollAndSync(withHealth = false) {
  if (!baseUrl()) return false;
  if (!readState()) {
    const ok = await enroll(currentHotelInfo());
    if (!ok || !readState()) return false;
  }
  await heartbeat();
  if (withHealth) await healthSnapshot();
  await flush(true);
  return true;
}

function start(opts = {}) {
  try {
    if (process.env.NEXUZY_DIAGNOSTICS_DISABLE === '1') return;
    options = { ...(options || {}), ...(opts || {}) };
    contactProbe = typeof options.contactProbe === 'function' ? options.contactProbe : contactProbe;
    lastHealthProbe = typeof options.healthProbe === 'function' ? options.healthProbe : lastHealthProbe;
    rememberHotelContact(options);
    if (!baseUrl()) return;
    migrateCentralUrl();
    if (started) {
      // Late configuration (hotel profile after setup) must refresh central
      // contact and app version without starting a second set of timers.
      if (readState()) {
        heartbeat().then(() => flush(true)).catch(() => {});
      }
      return;
    }
    started = true;
    enrollAndSync(true).catch(() => {});
    const retryMs = Math.max(250, Number(options.enrollRetryMs) || 60000);
    // A hotel that was offline during first start, or a new setup, must enroll
    // by itself later without waiting for an app restart.
    const enrollT = setInterval(() => {
      if (readState()) return;
      enrollAndSync(false).catch(() => {});
    }, retryMs);
    const flushT = setInterval(() => { flush().catch(() => {}); }, 30000);
    const beatT = setInterval(() => { heartbeat().catch(() => {}); }, 300000);
    const healthT = setInterval(() => { healthSnapshot().catch(() => {}); }, 900000);
    for (const t of [enrollT, flushT, beatT, healthT]) if (t.unref) t.unref();
    timers = [enrollT, flushT, beatT, healthT];
  } catch (err) { /* diagnostics must never affect PMS startup */ }
}

function onHotelSetup(info = {}) {
  try {
    if (process.env.NEXUZY_DIAGNOSTICS_DISABLE === '1') return;
    if (!baseUrl()) return;
    if (info.hotelCode) options.hotelCode = String(info.hotelCode).slice(0, 40);
    for (const key of ['hotelName', 'hotelEmail', 'hotelPhone', 'hotelCity', 'hotelCountry']) {
      if (info[key]) options[key] = info[key];
    }
    rememberHotelContact(info);
    (async () => {
      await enroll({
        hotelCode: info.hotelCode, hotelName: info.hotelName,
        hotelEmail: info.hotelEmail, hotelPhone: info.hotelPhone,
        hotelCity: info.hotelCity, hotelCountry: info.hotelCountry
      });
      if (readState()) {
        await heartbeat();
        await healthSnapshot();
        await flush(true);
      }
    })().catch(() => {});
  } catch (err) { /* ignore */ }
}

// Used before a fatal startup exit: send the crash now instead of leaving it
// in the local queue until a later run that may never happen.
async function finalReport(kind, error) {
  try {
    captureCrash(kind, error);
    if (!baseUrl()) return false;
    if (!readState()) await enroll(currentHotelInfo());
    if (!readState()) return false;
    await flush(true);
    return true;
  } catch (err) {
    return false;
  }
}

function stop() {
  for (const t of timers) clearInterval(t);
  timers = [];
  if (flushTimer) clearTimeout(flushTimer);
  flushTimer = null;
  started = false;
}

module.exports = {
  PRODUCT, DEFAULT_URL, start, stop, enroll, onHotelSetup, heartbeat, healthSnapshot, flush, finalReport,
  captureCrash, captureEvent, captureSecurity, reportFindings, rotateCredentials, installConsoleCapture,
  // exported for tests
  _test: { sanitizeText, sanitizeStack, fingerprint, cleanMetadata, describeError, dataDir, statePath, queuePath, readQueue, enqueue, baseUrl, migrateCentralUrl, cleanContact }
};
