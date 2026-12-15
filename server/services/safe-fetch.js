// Outbound HTTP for administrator-supplied URLs (DNS blocklist sources, LAN
// checks, QR probes). A URL is resolved and every address it points at is
// checked before a socket is opened, redirects are validated again, and the
// response has a time limit and a size limit. This closes the SSRF path where
// a server-side request could reach loopback, private networks or the cloud
// metadata address (169.254.169.254).
const dns = require('dns').promises;
const net = require('net');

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

async function readLimited(response, maxBytes) {
  if (!response.body) return Buffer.alloc(0);
  const limit = Number(maxBytes) > 0 ? Number(maxBytes) : 5 * 1024 * 1024;
  const declared = Number(response.headers.get('content-length') || 0);
  if (declared > limit) {
    const err = new Error(`The response is larger than ${Math.round(limit / 1024)} KB.`);
    err.status = 400;
    throw err;
  }
  const chunks = [];
  let total = 0;
  const reader = response.body.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > limit) {
      try { await reader.cancel(); } catch (err) { /* ignore */ }
      const err = new Error(`The response is larger than ${Math.round(limit / 1024)} KB.`);
      err.status = 400;
      throw err;
    }
    chunks.push(Buffer.from(value));
  }
  return Buffer.concat(chunks);
}

// fetch with address checks, manual redirects, a time limit and a byte limit.
// Options: allowPrivate, allowLoopback, timeoutMs, maxBytes, maxRedirects,
// headers, method, body.
async function safeFetch(target, options = {}) {
  const timeoutMs = Number(options.timeoutMs) > 0 ? Number(options.timeoutMs) : 15000;
  const maxBytes = Number(options.maxBytes) > 0 ? Number(options.maxBytes) : 5 * 1024 * 1024;
  const maxRedirects = Number.isInteger(options.maxRedirects) ? options.maxRedirects : 3;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    let current = target;
    for (let hop = 0; hop <= maxRedirects; hop += 1) {
      await validateUrl(current, options);
      const response = await fetch(current, {
        method: hop === 0 ? (options.method || 'GET') : 'GET',
        headers: options.headers || undefined,
        body: hop === 0 ? options.body : undefined,
        redirect: 'manual',
        signal: controller.signal
      });
      if ([301, 302, 303, 307, 308].includes(response.status)) {
        const location = response.headers.get('location');
        try { await response.body?.cancel(); } catch (err) { /* ignore */ }
        if (!location) throw badRequest('The server sent a redirect with no target.');
        if (hop === maxRedirects) throw badRequest('Too many redirects.');
        current = new URL(location, current).toString();
        continue;
      }
      if (options.onlyHead) {
        try { await response.body?.cancel(); } catch (err) { /* ignore */ }
        return { status: response.status, headers: response.headers, buffer: Buffer.alloc(0), url: current };
      }
      const buffer = await readLimited(response, maxBytes);
      return { status: response.status, headers: response.headers, buffer, url: current };
    }
    throw badRequest('Too many redirects.');
  } catch (err) {
    if (err && err.name === 'AbortError') {
      const timeout = new Error(`The request did not answer within ${Math.round(timeoutMs / 1000)} seconds.`);
      timeout.status = 504;
      timeout.code = 'TIMEOUT';
      throw timeout;
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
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
