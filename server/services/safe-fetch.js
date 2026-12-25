// Outbound HTTP for administrator-supplied URLs (DNS blocklist sources, LAN
// checks, QR probes). A URL is resolved and every address it points at is
// checked before a socket is opened, redirects are validated again, and the
// response has a time limit and a size limit. This closes the SSRF path where
// a server-side request could reach loopback, private networks or the cloud
// metadata address (169.254.169.254).
const dns = require('dns').promises;
const net = require('net');
const http = require('http');
const https = require('https');
const HARD_MAX_BYTES = 50 * 1024 * 1024;
const MAX_TIMEOUT_MS = 60 * 1000;

const METADATA_ADDRESSES = new Set(['169.254.169.254', '169.254.170.2', '100.100.100.200', 'fd00:ec2::254']);

function ipv4ToInt(ip) {
  return ip.split('.').reduce((value, part) => ((value << 8) + Number(part)) >>> 0, 0);
}

function ipv4Range(ip, base, bits) {
  const value = ipv4ToInt(ip);
  const network = ipv4ToInt(base);
  const mask = bits === 0 ? 0 : (~0 << (32 - bits)) >>> 0;
  return (value & mask) === (network & mask);
}

// Unwrap IPv4-mapped IPv6 (::ffff:127.0.0.1) so the IPv4 rules apply.
function normalizeAddress(address) {
  let value = String(address || '').trim().toLowerCase().split('%')[0];
  const mapped = value.match(/^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/);
  if (mapped) return mapped[1];
  const hexMapped = value.match(/^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/);
  if (hexMapped) {
    const high = parseInt(hexMapped[1], 16);
    const low = parseInt(hexMapped[2], 16);
    return `${(high >> 8) & 255}.${high & 255}.${(low >> 8) & 255}.${low & 255}`;
  }
  if (value.includes(':') && value.includes('.')) {
    // Any other mixed IPv6 notation is refused rather than guessed at.
    return value;
  }
  return value.replace(/^0+(?=[0-9a-f])/g, '');
}

// Returns null when the address is allowed, otherwise the reason it is blocked.
function blockedAddressReason(address, options = {}) {
  const value = normalizeAddress(address);
  if (!net.isIP(value)) return 'not an IP address';
  if (METADATA_ADDRESSES.has(value)) return 'cloud metadata address is not allowed';

  if (net.isIPv4(value)) {
    if (ipv4Range(value, '127.0.0.0', 8)) return options.allowLoopback ? null : 'loopback address is not allowed';
    if (value === '0.0.0.0') return 'unspecified address is not allowed';
    if (ipv4Range(value, '169.254.0.0', 16)) return 'link-local address is not allowed';
    if (ipv4Range(value, '224.0.0.0', 4) || ipv4Range(value, '240.0.0.0', 4)
      || ipv4Range(value, '192.0.0.0', 24) || ipv4Range(value, '198.18.0.0', 15)) {
      return 'multicast or reserved address is not allowed';
    }
    const priv = ipv4Range(value, '10.0.0.0', 8) || ipv4Range(value, '172.16.0.0', 12)
      || ipv4Range(value, '192.168.0.0', 16) || ipv4Range(value, '100.64.0.0', 10);
    return priv && !options.allowPrivate ? 'private network address is not allowed' : null;
  }

  if (value === '::1' || value === '0:0:0:0:0:0:0:1') {
    return options.allowLoopback ? null : 'loopback address is not allowed';
  }
  if (value === '::' || value === '0:0:0:0:0:0:0:0') return 'unspecified address is not allowed';
  const head = value.split(':')[0] || '';
  const first = parseInt(head || '0', 16);
  if ((first & 0xff00) === 0xff00) return 'multicast address is not allowed';
  if ((first & 0xffc0) === 0xfe80) return 'link-local address is not allowed';
  if ((first & 0xfe00) === 0xfc00) return options.allowPrivate ? null : 'private network address is not allowed';
  return null;
}

async function resolveHost(hostname) {
  const host = String(hostname || '').replace(/^\[|\]$/g, '');
  if (!host) throw badRequest('The address is empty.');
  if (net.isIP(host)) return [host];
  const lower = host.toLowerCase().replace(/\.$/, '');
  // Local host names never leave this computer.
  if (lower === 'localhost' || lower.endsWith('.localhost') || lower.endsWith('.local')) {
    return ['127.0.0.1'];
  }
  const rows = await dns.lookup(host, { all: true, verbatim: true });
  if (!rows || !rows.length) throw badRequest('The address did not resolve to any IP address.');
  return rows.map(row => row.address);
}

function badRequest(message) {
  const err = new Error(message);
  err.status = 400;
  err.code = 'UNSAFE_URL';
  return err;
}

// Validate scheme, credentials and every resolved address. Returns the parsed
// URL and the resolved addresses. Throws an UNSAFE_URL error when refused.
async function validateUrl(target, options = {}) {
  let parsed;
  try {
    parsed = new URL(String(target || ''));
  } catch (err) {
    throw badRequest('The URL is not valid.');
  }
  if (!['http:', 'https:'].includes(parsed.protocol)) {
    throw badRequest('Only http and https addresses are allowed.');
  }
  if (parsed.username || parsed.password) {
    throw badRequest('URLs with a username or password are not allowed.');
  }
  if (!parsed.hostname) throw badRequest('The URL has no host name.');
  const addresses = await resolveHost(parsed.hostname);
  for (const address of addresses) {
    const reason = blockedAddressReason(address, options);
    if (reason) throw badRequest(`The address ${parsed.hostname} is not allowed: ${reason}.`);
  }
  return { parsed, addresses };
}

function sizeError(limit) {
  const err = new Error(`The response is larger than ${Math.round(limit / 1024)} KB.`);
  err.status = 400;
  return err;
}

function timeoutError(timeoutMs) {
  const err = new Error(`The request did not answer within ${Math.round(timeoutMs / 1000)} seconds.`);
  err.status = 504;
  err.code = 'TIMEOUT';
  return err;
}

// Reads an IncomingMessage with a hard byte limit. The stream is destroyed as
// soon as the limit is crossed, so a large or endless reply cannot fill memory.
function readLimited(response, maxBytes) {
  return new Promise((resolve, reject) => {
    const limit = Math.min(Number(maxBytes) > 0 ? Number(maxBytes) : 5 * 1024 * 1024, HARD_MAX_BYTES);
    const declared = Number(response.headers && response.headers['content-length']);
    if (Number.isFinite(declared) && declared > limit) {
      reject(sizeError(limit));
      response.destroy();
      return;
    }
    const chunks = [];
    let total = 0;
    let settled = false;
    const finish = (err, buffer) => {
      if (settled) return;
      settled = true;
      if (err) reject(err); else resolve(buffer);
    };
    response.on('data', (chunk) => {
      if (settled) return;
      total += chunk.length;
      if (total > limit) {
        finish(sizeError(limit));
        response.destroy();
        return;
      }
      chunks.push(chunk);
    });
    response.on('end', () => finish(null, Buffer.concat(chunks, total)));
    response.on('error', err => finish(err));
    response.on('aborted', () => finish(new Error('The response was interrupted.')));
  });
}

// Opens one HTTP(S) request to the already-checked IP address. The host name
// from the URL is used only for the Host header and TLS certificate check, so
// a second DNS lookup (DNS rebinding) cannot move the socket to another host.
function requestOnce(parsed, address, options, method, body, timeoutMs) {
  return new Promise((resolve, reject) => {
    const transport = parsed.protocol === 'https:' ? https : http;
    const headers = Object.assign({}, options.headers || {});
    headers.Host = parsed.host;
    let payload = null;
    if (body !== undefined && body !== null && method !== 'GET' && method !== 'HEAD') {
      payload = Buffer.isBuffer(body) ? body : Buffer.from(String(body), 'utf8');
      if (!Object.keys(headers).some(name => name.toLowerCase() === 'content-length')) {
        headers['Content-Length'] = String(payload.length);
      }
    }
    const requestOptions = {
      host: address,
      port: Number(parsed.port) || (parsed.protocol === 'https:' ? 443 : 80),
      path: `${parsed.pathname || '/'}${parsed.search || ''}`,
      method,
      headers,
      timeout: timeoutMs
    };
    // SNI (TLS server name) must be a host name, not an IP address.
    if (parsed.protocol === 'https:') {
      const tlsName = String(parsed.hostname || '').replace(/^\[|\]$/g, '');
      if (tlsName && !net.isIP(tlsName)) requestOptions.servername = tlsName;
    }
    let timedOut = false;
    const req = transport.request(requestOptions, (response) => {
      resolve({ status: response.statusCode || 0, headers: response.headers || {}, stream: response });
    });
    req.setTimeout(timeoutMs, () => {
      timedOut = true;
      req.destroy();
    });
    req.on('error', (err) => {
      reject(timedOut ? timeoutError(timeoutMs) : err);
    });
    if (payload) req.write(payload);
    req.end();
  });
}

// Fetch with address checks, pinned IP connection, manual redirects, a time
// limit and a byte limit. Options: allowPrivate, allowLoopback, timeoutMs,
// maxBytes, maxRedirects, headers, method, body, onlyHead.
async function safeFetch(target, options = {}) {
  const timeoutMs = Math.min(
    Number(options.timeoutMs) > 0 ? Number(options.timeoutMs) : 15000,
    MAX_TIMEOUT_MS
  );
  const maxBytes = Math.min(
    Number(options.maxBytes) > 0 ? Number(options.maxBytes) : 5 * 1024 * 1024,
    HARD_MAX_BYTES
  );
  const maxRedirects = Number.isInteger(options.maxRedirects) ? Math.max(0, Math.min(options.maxRedirects, 10)) : 3;
  let current = target;
  for (let hop = 0; hop <= maxRedirects; hop += 1) {
    const checked = await validateUrl(current, options);
    const parsed = checked.parsed;
    const address = checked.addresses[0];
    const method = hop === 0 ? String(options.method || 'GET').toUpperCase() : 'GET';
    const response = await requestOnce(parsed, address, options, method, hop === 0 ? options.body : null, timeoutMs);
    if ([301, 302, 303, 307, 308].includes(response.status)) {
      const location = response.headers.location;
      response.stream.destroy();
      if (!location) throw badRequest('The server sent a redirect with no target.');
      if (hop === maxRedirects) throw badRequest('Too many redirects.');
      current = new URL(location, current).toString();
      continue;
    }
    if (options.onlyHead) {
      response.stream.destroy();
      return { status: response.status, headers: response.headers, buffer: Buffer.alloc(0), url: current };
    }
    const buffer = await readLimited(response.stream, maxBytes);
    return { status: response.status, headers: response.headers, buffer, url: current };
  }
  throw badRequest('Too many redirects.');
}

async function safeFetchText(target, options = {}) {
  const result = await safeFetch(target, options);
  if (result.status < 200 || result.status >= 300) {
    const err = new Error(`The server returned HTTP ${result.status}.`);
    err.status = 400;
    throw err;
  }
  return { text: result.buffer.toString('utf8'), url: result.url, status: result.status };
}

module.exports = {
  safeFetch,
  safeFetchText,
  validateUrl,
  resolveHost,
  blockedAddressReason,
  readLimited
};
