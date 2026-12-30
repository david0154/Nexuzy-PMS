// Trusted loopback marker for requests that the local cloud agent relays from
// Nexuzy PMS Cloud. Only code in this process knows the random token.

const crypto = require('crypto');

const RELAY_TOKEN = crypto.randomBytes(32).toString('hex');

function trustedRelayHeader() {
  return RELAY_TOKEN;
}

function isTrustedCloudRelay(req) {
  const supplied = String((req && req.headers && req.headers['x-nexuzy-cloud-relay']) || '');
  if (!supplied) return false;
  const a = Buffer.from(supplied);
  const b = Buffer.from(RELAY_TOKEN);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

module.exports = { trustedRelayHeader, isTrustedCloudRelay };
