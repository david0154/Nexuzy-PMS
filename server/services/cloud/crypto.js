// Signed outbound requests from the native PMS to Nexuzy PMS Cloud.
// Canonical string: METHOD\nPATH_WITH_QUERY\nTIMESTAMP\nNONCE\nSHA256(BODY)

const crypto = require('crypto');

function sha256Hex(value) {
  return crypto.createHash('sha256').update(value || '').digest('hex');
}

function signRequest({ deviceId, secret, method, path, body, timestamp, nonce }) {
  const ts = timestamp || String(Date.now());
  const n = nonce || crypto.randomBytes(16).toString('hex');
  const canonical = [
    String(method || 'GET').toUpperCase(),
    path,
    ts,
    n,
    sha256Hex(body || '')
  ].join('\n');
  const signature = crypto.createHmac('sha256', String(secret || '')).update(canonical).digest('hex');
  return {
    'x-nxp-device-id': deviceId,
    'x-nxp-timestamp': ts,
    'x-nxp-nonce': n,
    'x-nxp-signature': signature
  };
}

module.exports = { signRequest, sha256Hex };
