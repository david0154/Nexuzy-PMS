// Shared outbound mail helper. Configuration is read from system_settings so
// credentials are never passed through the client on a resend.
const nodemailer = require('nodemailer');
const db = require('../config/database');
const secretBox = require('./secret-box');

function trim(value) {
  return String(value === undefined || value === null ? '' : value).trim();
}

// Mail hosts differ in how they treat pasted credentials: a trailing space in a
// password or a "mail.example.com:465" host breaks authentication silently.
// Normalising here keeps every send path (test mail, documents) consistent.
function normalizeSmtpConfig(raw) {
  const config = raw || {};
  let host = trim(config.host);
  const lowerHost = host.toLowerCase();
  if (lowerHost.startsWith('smtps://')) host = host.slice(8);
  else if (lowerHost.startsWith('smtp://')) host = host.slice(7);
  while (host.endsWith('/')) host = host.slice(0, -1);
  let port = Number(config.port) || 587;
  const colon = host.lastIndexOf(':');
  if (colon > 0 && host.indexOf(':') === colon) {
    const portText = host.slice(colon + 1);
    const isDigits = portText.length >= 1 && portText.length <= 5 && [...portText].every(ch => ch >= '0' && ch <= '9');
    if (isDigits) {
      port = Number(portText) || port;
      host = host.slice(0, colon);
    }
  }

  // Port 465 is implicit TLS. Sending plaintext to it looks like a hung
  // connection ("Greeting never received"), so TLS is forced for that port even
  // when the checkbox was left unticked.
  const secure = port === 465 ? true : config.secure === true || config.secure === 'true' || config.secure === 1;
  const user = bareAddress(config.user) || trim(config.user);
  const configuredFrom = bareAddress(config.from_email) || trim(config.from_email);

  // A mail server only signs mail for the mailbox it hosts. When the saved From
  // address sits on another domain the server accepts the message and the
  // recipient drops it as spoofing, so send as the authenticated mailbox and
  // point replies at the hotel's own address.
  let fromEmail = configuredFrom;
  const userDomain = domainOf(user);
  const fromDomain = domainOf(configuredFrom);
  let replyTo = '';
  if (userDomain && fromDomain && userDomain !== fromDomain) {
    replyTo = configuredFrom;
    fromEmail = user;
  }

  return {
    host,
    port,
    secure,
    requireTLS: !secure && port === 587,
    user,
    // Outer whitespace is always removed. Google shows an app password as four
    // groups of four characters ("abcd efgh ijkl mnop") and rejects it with the
    // spaces still in it, which is the most common "SMTP does not work" case.
    pass: cleanPassword(host, config.pass),
    from_email: fromEmail || user,
    reply_to: replyTo
  };
}

// "Hotel Name <front@hotel.com>" and "front@hotel.com (Front Desk)" are both
// accepted by people but break the SMTP envelope, which needs the bare mailbox.
function bareAddress(value) {
  const text = trim(value);
  let candidate = text;
  const open = text.indexOf('<');
  const close = open === -1 ? -1 : text.indexOf('>', open + 1);
  if (open !== -1 && close !== -1) candidate = text.slice(open + 1, close).trim();
  while (candidate.startsWith('"') || candidate.startsWith("'")) candidate = candidate.slice(1);
  while (candidate.endsWith('"') || candidate.endsWith("'")) candidate = candidate.slice(0, -1);
  candidate = candidate.trim();
  const at = candidate.indexOf('@');
  if (at <= 0 || at !== candidate.lastIndexOf('@')) return '';
  const local = candidate.slice(0, at);
  const domain = candidate.slice(at + 1);
  const bad = /[\s<>]/;
  if (!local || !domain || bad.test(local) || bad.test(domain)) return '';
  if (!domain.includes('.') || domain.startsWith('.') || domain.endsWith('.') || domain.includes('..')) return '';
  return candidate;
}

// Mail passwords may legitimately contain spaces, so only Google app passwords
// (16 letters/digits shown in four groups) are collapsed to their real value.
function cleanPassword(host, pass) {
  const value = String(pass === undefined || pass === null ? '' : pass).trim();
  const googleHost = /(^|\.)(gmail\.com|googlemail\.com)$/i.test(trim(host));
  if (googleHost && value.length > 16 && value.length <= 40) {
    let compact = '';
    let spaces = 0;
    let other = false;
    for (const ch of value) {
      if (ch === ' ' || ch === '\t') { spaces += 1; continue; }
      const code = ch.charCodeAt(0);
      const isAlnum = (code >= 48 && code <= 57) || (code >= 65 && code <= 90) || (code >= 97 && code <= 122);
      if (!isAlnum) { other = true; break; }
      compact += ch;
    }
    if (!other && spaces > 0 && compact.length === 16) return compact;
  }
  return value;
}

// Domain part of an email address, lower-case, or '' when there is none.
function domainOf(email) {
  const value = trim(email).toLowerCase();
  const at = value.lastIndexOf('@');
  return at === -1 ? '' : value.slice(at + 1).trim();
}

async function getSmtpConfig() {
  const row = await db.get("SELECT setting_value FROM system_settings WHERE setting_key = 'smtp_config'");
  if (!row) return null;
  try {
    const raw = JSON.parse(row.setting_value);
    // Passwords are stored sealed (AES-256-GCM); legacy plaintext rows still
    // open unchanged and are sealed on the next save.
    if (raw && raw.pass !== undefined) raw.pass = secretBox.open(raw.pass);
    const config = normalizeSmtpConfig(raw);
    if (!config.host || !config.user) return null;
    return config;
  } catch (err) {
    return null;
  }
}

// Serialises an SMTP config for system_settings with the password sealed.
function serializeSmtpConfig(config) {
  const clean = normalizeSmtpConfig(config);
  clean.pass = clean.pass ? secretBox.seal(clean.pass) : '';
  return JSON.stringify(clean);
}

function createTransport(config) {
  const smtp = normalizeSmtpConfig(config);
  return nodemailer.createTransport({
    host: smtp.host,
    port: smtp.port,
    secure: smtp.secure,
    requireTLS: smtp.requireTLS,
    auth: { user: smtp.user, pass: smtp.pass },
    tls: { minVersion: 'TLSv1.2' },
    connectionTimeout: 15000,
    greetingTimeout: 15000,
    socketTimeout: 30000
  });
}

// Turns low-level SMTP failures into something the front desk can act on.
function describeSmtpError(err, config = {}) {
  const code = err && err.code ? String(err.code) : '';
  const response = err && err.response ? String(err.response) : '';
  const message = err && err.message ? String(err.message) : 'Unknown mail error';
  const combined = `${code} ${response} ${message}`;

  if (/EAUTH|535|534|Invalid login|authentication/i.test(combined)) {
    if (/(^|\.)(gmail\.com|googlemail\.com|google\.com)$/i.test(trim(config.host))) {
      return 'Google rejected this login. For smtp.gmail.com the password must be a 16-character App Password (Google Account → Security → 2-Step Verification → App passwords), not the normal Gmail password.';
    }
    return 'The mail server rejected the username or password. Check the full email address as the username and the mailbox password.';
  }
  if (/ETIMEDOUT|Greeting never received|timeout/i.test(combined) && Number(config.port) === 465) {
    return 'Port 465 needs SSL/TLS. Tick "Use SSL/TLS" (it is enabled automatically for port 465 after this update) and try again.';
  }
  if (/ETIMEDOUT|Greeting never received|timeout/i.test(combined)) {
    return 'The mail server did not answer in time. Check the SMTP host, the port and whether the provider blocks outgoing mail.';
  }
  if (/wrong version number|EPROTO|ssl3_get_record|packet length too long|record layer/i.test(combined)) {
    return `The mail server answered on ${config.port || 'this'} port but expects a different security setting. Use port 465 with "Use SSL/TLS" for a secure port, or port 587 without it.`;
  }
  if (/ECONNECTION|ECONNREFUSED|EHOSTUNREACH|ENOTFOUND|EAI_AGAIN/i.test(combined)) {
    return `Could not connect to ${config.host || 'the mail server'}. Check the SMTP host and port.`;
  }
  if (/self.signed|certificate|CERT_/i.test(combined)) {
    return 'The mail server certificate could not be verified. Ask the mail provider for a valid TLS certificate.';
  }
  if (/EENVELOPE|553|551|552|550|Recipient address rejected/i.test(combined)) {
    // Report the addresses actually used and the server's own words. Without
    // them the same 550 could mean a deleted mailbox, a full mailbox, a sender
    // the provider no longer allows, or a daily sending limit.
    const from = trim(config.from_email) || trim(config.user);
    const to = trim(config.to);
    const addresses = [
      from ? `sender ${from}` : 'sender address missing',
      to ? `recipient ${to}` : null
    ].filter(Boolean).join(', ');
    const serverSaid = (response || message || '').replace(/\s+/g, ' ').trim();
    return `The mail server rejected the message (${addresses}). Server said: ${serverSaid || 'no reason given'}. Check that the sender mailbox still exists on the mail server, has not hit its sending limit, and that the recipient address is spelled correctly.`;
  }
  return message;
}

// Connection-level failures only. A rejected password must not be retried on
// another port: the result would be a second, misleading error.
function isConnectionFailure(err) {
  const combined = `${err && err.code ? err.code : ''} ${err && err.message ? err.message : ''}`;
  return /ETIMEDOUT|ESOCKET|ECONNECTION|ECONNREFUSED|EHOSTUNREACH|EPROTO|wrong version number|Greeting never received|socket hang up|ssl3_get_record/i.test(combined);
}

// Hosting panels move between an SSL port (465) and a STARTTLS port (587).
// Trying the other setting once turns "SMTP does not work" into a working mail
// box without the hotel having to know which one its provider uses.
function alternateTlsConfig(smtp) {
  if (smtp.port === 465) {
    return { ...smtp, port: 587, secure: false, requireTLS: true };
  }
  if (smtp.port === 587 || smtp.port === 25) {
    return { ...smtp, port: 465, secure: true, requireTLS: false };
  }
  return null;
}

async function sendMail(config, message) {
  const smtp = normalizeSmtpConfig(config);
  if (!smtp.from_email) {
    throw new Error('The SMTP sender address is empty. Enter the mailbox address (for example front@hotel.com) as both the username and the From address, save, then test again.');
  }
  const { from_name: fromName, ...rest } = message;
  const buildOptions = (candidate) => {
    // No explicit envelope: nodemailer derives it from the headers, so the
    // recipient is always carried. Setting envelope.from alone made nodemailer
    // throw "No recipients defined" because its envelope replaces the header
    // derived one, including the recipient list.
    const sendOptions = {
      from: `"${fromName || 'Nexuzy PMS'}" <${candidate.from_email || candidate.user}>`,
      ...rest
    };
    if (candidate.reply_to) {
      sendOptions.replyTo = candidate.reply_to;
    }
    return sendOptions;
  };

  try {
    return await createTransport(smtp).sendMail(buildOptions(smtp));
  } catch (err) {
    // The caller describes the failure; say which addresses the server saw.
    err.mailFrom = smtp.from_email || smtp.user || '';
    err.mailTo = Array.isArray(rest.to) ? rest.to.join(', ') : String(rest.to || '');
    const alternative = isConnectionFailure(err) ? alternateTlsConfig(smtp) : null;
    if (!alternative) throw err;
    return createTransport(alternative).sendMail(buildOptions(alternative));
  }
}

// Verifies the login and returns the configuration that actually worked, so the
// caller can report and save the port that is really in use.
async function verifySmtp(config) {
  const smtp = normalizeSmtpConfig(config);
  try {
    await createTransport(smtp).verify();
    return smtp;
  } catch (err) {
    const alternative = isConnectionFailure(err) ? alternateTlsConfig(smtp) : null;
    if (!alternative) throw err;
    await createTransport(alternative).verify();
    return alternative;
  }
}

async function sendDocumentEmail({ to, subject, html, text, attachments = [] }) {
  const config = await getSmtpConfig();
  if (!config) {
    return { sent: false, reason: 'SMTP is not configured' };
  }
  if (!to) {
    return { sent: false, reason: 'The guest has no email address on record. Add it in the guest profile and send again.' };
  }
  const property = await db.get('SELECT name FROM properties LIMIT 1');
  const hotelName = property ? property.name : 'Nexuzy PMS';
  try {
    await sendMail(config, {
      from_name: hotelName,
      to,
      subject,
      text,
      html,
      attachments
    });
    return { sent: true };
  } catch (err) {
    return { sent: false, reason: describeSmtpError(err, { ...config, to }), error: err.message };
  }
}

module.exports = {
  getSmtpConfig,
  serializeSmtpConfig,
  createTransport,
  isConnectionFailure,
  normalizeSmtpConfig,
  describeSmtpError,
  sendMail,
  verifySmtp,
  sendDocumentEmail
};
