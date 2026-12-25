// Self-signed TLS certificate for LAN HTTPS.
//
// LAN mode served plain HTTP, so staff passwords and guest data crossed the
// hotel Wi-Fi in clear text. A hotel cannot buy a certificate for a private
// address, and many Windows installs have no OpenSSL, so the certificate is
// built here with Node's own crypto and a small DER encoder. It is a normal
// X.509 certificate: browsers show a warning until it is trusted once, which is
// documented in docs/LAN_SETUP.md.

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const os = require('os');

const TLS_DIR = path.join(
  process.env.DB_PATH ? path.dirname(process.env.DB_PATH) : path.join(__dirname, '..', '..', 'data'),
  'tls'
);
const CERT_FILE = path.join(TLS_DIR, 'lan-cert.pem');
const KEY_FILE = path.join(TLS_DIR, 'lan-key.pem');
const META_FILE = path.join(TLS_DIR, 'lan-cert.json');

const VALID_DAYS = 825;
const OID_COMMON_NAME = '2.5.4.3';
const OID_ORGANIZATION = '2.5.4.10';
const OID_SHA256_RSA = '1.2.840.113549.1.1.11';
const OID_BASIC_CONSTRAINTS = '2.5.29.19';
const OID_KEY_USAGE = '2.5.29.15';
const OID_EXT_KEY_USAGE = '2.5.29.37';
const OID_SUBJECT_ALT_NAME = '2.5.29.17';
const OID_SERVER_AUTH = '1.3.6.1.5.5.7.3.1';

// ---------------------------------------------------------------------------
// Minimal DER encoding
// ---------------------------------------------------------------------------

function encodeLength(length) {
  if (length < 0x80) return Buffer.from([length]);
  const bytes = [];
  let value = length;
  while (value > 0) {
    bytes.unshift(value & 0xff);
    value >>= 8;
  }
  return Buffer.from([0x80 | bytes.length, ...bytes]);
}

function tlv(tag, content) {
  return Buffer.concat([Buffer.from([tag]), encodeLength(content.length), content]);
}

const seq = (...items) => tlv(0x30, Buffer.concat(items));
const setOf = (...items) => tlv(0x31, Buffer.concat(items));
const boolean = (value) => tlv(0x01, Buffer.from([value ? 0xff : 0x00]));
const utf8 = (text) => tlv(0x0c, Buffer.from(text, 'utf8'));
const printable = (text) => tlv(0x13, Buffer.from(text, 'ascii'));
const octet = (buffer) => tlv(0x04, buffer);
const contextTag = (tagNumber, content) => tlv(0xa0 + tagNumber, content);

function integerFromBuffer(buffer) {
  // DER requires the shortest form: drop leading zero bytes, keep one zero
  // for the value 0, then add a pad byte only when the top bit is set.
  let start = 0;
  while (start < buffer.length - 1 && buffer[start] === 0) start += 1;
  const trimmed = buffer.subarray(start);
  const body = trimmed[0] & 0x80 ? Buffer.concat([Buffer.from([0]), trimmed]) : trimmed;
  return tlv(0x02, body);
}

function encodeOid(oid) {
  const parts = oid.split('.').map(Number);
  const bytes = [parts[0] * 40 + parts[1]];
  for (const part of parts.slice(2)) {
    const chunk = [];
    let value = part;
    do {
      chunk.unshift(value & 0x7f);
      value >>= 7;
    } while (value > 0);
    for (let i = 0; i < chunk.length - 1; i += 1) chunk[i] |= 0x80;
    bytes.push(...chunk);
  }
  return tlv(0x06, Buffer.from(bytes));
}

function utcTime(date) {
  const pad = (value) => String(value).padStart(2, '0');
  const stamp = `${pad(date.getUTCFullYear() % 100)}${pad(date.getUTCMonth() + 1)}${pad(date.getUTCDate())}`
    + `${pad(date.getUTCHours())}${pad(date.getUTCMinutes())}${pad(date.getUTCSeconds())}Z`;
  return tlv(0x17, Buffer.from(stamp, 'ascii'));
}

function name(commonName, organization) {
  const attributes = [];
  if (organization) {
    attributes.push(setOf(seq(encodeOid(OID_ORGANIZATION), utf8(organization))));
  }
  attributes.push(setOf(seq(encodeOid(OID_COMMON_NAME), utf8(commonName))));
  return seq(...attributes);
}

// ---------------------------------------------------------------------------
// Certificate construction
// ---------------------------------------------------------------------------

function isIpAddress(value) {
  return /^\d{1,3}(\.\d{1,3}){3}$/.test(String(value || '')) || String(value || '').includes(':');
}

function ipToBuffer(address) {
  if (address.includes(':')) {
    // IPv6: eight groups of two bytes, with :: expansion.
    const [head, tail = ''] = address.split('::');
    const left = head ? head.split(':') : [];
    const right = tail ? tail.split(':') : [];
    const groups = [...left, ...Array(Math.max(0, 8 - left.length - right.length)).fill('0'), ...right];
    const buffer = Buffer.alloc(16);
    groups.forEach((group, index) => buffer.writeUInt16BE(parseInt(group || '0', 16), index * 2));
    return buffer;
  }
  return Buffer.from(address.split('.').map(Number));
}

function subjectAltName(names) {
  const entries = [];
  const seen = new Set();
  for (const raw of names) {
    const value = String(raw || '').trim();
    if (!value || seen.has(value)) continue;
    seen.add(value);
    if (isIpAddress(value)) entries.push(tlv(0x87, ipToBuffer(value)));
    else entries.push(tlv(0x82, Buffer.from(value, 'ascii')));
  }
  return tlv(0x30, Buffer.concat(entries));
}

function extension(oid, critical, value) {
  const parts = [encodeOid(oid)];
  if (critical) parts.push(boolean(true));
  parts.push(octet(value));
  return seq(...parts);
}

function buildCertificate({ privateKey, publicKey, commonName, organization, altNames, days = VALID_DAYS }) {
  const serial = crypto.randomBytes(16);
  serial[0] &= 0x7f;
  const now = new Date();
  const notBefore = new Date(now.getTime() - 24 * 60 * 60 * 1000);
  const notAfter = new Date(now.getTime() + days * 24 * 60 * 60 * 1000);
  const algorithm = seq(encodeOid(OID_SHA256_RSA), tlv(0x05, Buffer.alloc(0)));
  const subject = name(commonName, organization);

  const extensions = seq(
    extension(OID_BASIC_CONSTRAINTS, true, seq(boolean(true))),
    // digitalSignature | keyEncipherment | keyCertSign
    extension(OID_KEY_USAGE, true, tlv(0x03, Buffer.from([0x02, 0xa4]))),
    extension(OID_EXT_KEY_USAGE, false, seq(encodeOid(OID_SERVER_AUTH))),
    extension(OID_SUBJECT_ALT_NAME, false, subjectAltName(altNames))
  );

  const tbs = seq(
    contextTag(0, integerFromBuffer(Buffer.from([2]))),
    integerFromBuffer(serial),
    algorithm,
    subject,
    seq(utcTime(notBefore), utcTime(notAfter)),
    subject,
    // The key is already a DER SubjectPublicKeyInfo.
    publicKey,
    contextTag(3, extensions)
  );

  const signature = crypto.createSign('RSA-SHA256').update(tbs).sign(privateKey);
  const certificate = seq(tbs, algorithm, tlv(0x03, Buffer.concat([Buffer.from([0]), signature])));
  return certificate;
}

function toPem(der, label) {
  const base64 = der.toString('base64').match(/.{1,64}/g).join('\n');
  return `-----BEGIN ${label}-----\n${base64}\n-----END ${label}-----\n`;
}

// ---------------------------------------------------------------------------
// Files
// ---------------------------------------------------------------------------

function candidateNames(extra = []) {
  const names = new Set(['localhost', '127.0.0.1', os.hostname()]);
  for (const item of extra) if (item) names.add(String(item));
  const interfaces = os.networkInterfaces();
  for (const entries of Object.values(interfaces)) {
    for (const entry of entries || []) {
      if (entry && entry.family === 'IPv4' && !entry.internal) names.add(entry.address);
    }
  }
  return [...names];
}

function readMetadata() {
  try {
    return JSON.parse(fs.readFileSync(META_FILE, 'utf8'));
  } catch (err) {
    return null;
  }
}

function certificateInfo() {
  if (!fs.existsSync(CERT_FILE) || !fs.existsSync(KEY_FILE)) {
    return { exists: false, cert_file: CERT_FILE, key_file: KEY_FILE, names: [], expires_at: null };
  }
  const meta = readMetadata() || {};
  let expires = null;
  try {
    const x509 = new crypto.X509Certificate(fs.readFileSync(CERT_FILE));
    expires = new Date(x509.validTo).toISOString();
  } catch (err) {
    expires = null;
  }
  return {
    exists: true,
    cert_file: CERT_FILE,
    key_file: KEY_FILE,
    names: Array.isArray(meta.names) ? meta.names : [],
    common_name: meta.common_name || null,
    created_at: meta.created_at || null,
    expires_at: expires
  };
}

/**
 * Returns a usable certificate, creating one when it is missing, expired, or no
 * longer covers an address this computer now uses (a new DHCP lease otherwise
 * makes every staff phone show a hostname error).
 */
function ensureCertificate({ commonName = 'Nexuzy PMS', organization = 'Nexuzy PMS', extraNames = [], force = false } = {}) {
  fs.mkdirSync(TLS_DIR, { recursive: true });
  const wanted = candidateNames(extraNames);
  const meta = readMetadata();
  const current = certificateInfo();

  let needsIssue = force || !current.exists;
  if (!needsIssue) {
    try {
      const x509 = new crypto.X509Certificate(fs.readFileSync(CERT_FILE));
      const expires = new Date(x509.validTo).getTime();
      if (!Number.isFinite(expires) || expires - Date.now() < 7 * 24 * 60 * 60 * 1000) needsIssue = true;
      const missing = wanted.filter(nameValue => !(meta && (meta.names || []).includes(nameValue)));
      if (missing.length) needsIssue = true;
    } catch (err) {
      needsIssue = true;
    }
  }

  if (!needsIssue) return { ...current, created: false };

  const { privateKey, publicKey } = crypto.generateKeyPairSync('rsa', {
    modulusLength: 2048,
    publicKeyEncoding: { type: 'spki', format: 'der' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' }
  });
  const der = buildCertificate({
    privateKey,
    publicKey,
    commonName,
    organization,
    altNames: wanted
  });
  fs.writeFileSync(KEY_FILE, privateKey, { mode: 0o600 });
  fs.writeFileSync(CERT_FILE, toPem(der, 'CERTIFICATE'), { mode: 0o600 });
  fs.writeFileSync(META_FILE, JSON.stringify({
    common_name: commonName,
    names: wanted,
    created_at: new Date().toISOString()
  }, null, 2));

  return { ...certificateInfo(), created: true };
}

function loadSecureContext(options = {}) {
  const info = ensureCertificate(options);
  if (!info.exists) return null;
  return {
    info,
    key: fs.readFileSync(KEY_FILE),
    cert: fs.readFileSync(CERT_FILE)
  };
}

module.exports = {
  ensureCertificate,
  certificateInfo,
  loadSecureContext,
  candidateNames,
  TLS_DIR,
  CERT_FILE,
  KEY_FILE
};
