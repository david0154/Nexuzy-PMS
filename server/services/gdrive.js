// Google Drive backup for the PMS.
//
// This uses a Google service account, so no browser sign-in is needed on the
// hotel computer: the hotel creates a service account in Google Cloud, shares
// its Drive folder with the service account address, and pastes the JSON key
// here. Every call talks to the real Drive API. There is no simulated sync: if
// Google refuses a request, the error reaches the screen.
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const db = require('../config/database');
const secretBox = require('./secret-box');

const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const DRIVE_API = 'https://www.googleapis.com/drive/v3';
const UPLOAD_API = 'https://www.googleapis.com/upload/drive/v3';
const SCOPE = 'https://www.googleapis.com/auth/drive.file';
// A Google Drive folder ID is a short base64url-style token. Refusing anything
// else keeps quotes, slashes and query syntax out of the Drive API request.
const FOLDER_ID_PATTERN = /^[A-Za-z0-9_-]{10,200}$/;

function validateFolderId(value) {
  const id = String(value || '').trim();
  if (!id) return '';
  if (!FOLDER_ID_PATTERN.test(id)) {
    const error = new Error('The Google Drive folder ID is not valid. Copy the folder ID from the Drive folder link (letters, numbers, - and _ only).');
    error.status = 400;
    throw error;
  }
  return id;
}

function assertFolderId(value) {
  const id = String(value || '').trim();
  if (!id) throw Object.assign(new Error('Google Drive folder ID is missing. Create a folder and share it with the service account email.'), { status: 400 });
  return validateFolderId(id);
}

// A backup name is written into the upload metadata and the local folder. Only
// a plain .nxp file name is accepted.
function safeUploadName(filename) {
  const name = path.basename(String(filename || '').trim());
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,180}\.nxp$/.test(name)) {
    const error = new Error('The backup filename is not valid.');
    error.status = 400;
    throw error;
  }
  return name;
}

function base64url(value) {
  return Buffer.from(value).toString('base64').replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_');
}

async function getConfig() {
  const row = await db.get("SELECT setting_value FROM system_settings WHERE setting_key = 'gdrive_config'");
  let config = {};
  try { config = row ? JSON.parse(row.setting_value) : {}; } catch (err) { config = {}; }
  const mode = config.mode === 'api'
    ? 'api'
    : (config.desktop_folder && !config.client_email ? 'desktop' : (config.mode === 'desktop' || !config.client_email ? 'desktop' : 'api'));
  const privateKey = secretBox.open(String(config.private_key || '')) || '';
  return {
    mode,
    enabled: Boolean(config.enabled),
    folder_id: String(config.folder_id || '').trim(),
    desktop_folder: String(config.desktop_folder || '').trim(),
    auto_every_entry: config.auto_every_entry !== false,
    client_email: String(config.client_email || '').trim(),
    private_key: privateKey,
    last_sync: config.last_sync || null,
    last_file: config.last_file || null,
    last_file_size: config.last_file_size || null,
    status: config.status || 'Not configured',
    last_error: config.last_error || null
  };
}

async function saveConfig(config) {
  const clean = {
    mode: config.mode === 'api' ? 'api' : 'desktop',
    enabled: Boolean(config.enabled),
    folder_id: validateFolderId(config.folder_id),
    desktop_folder: String(config.desktop_folder || '').trim(),
    auto_every_entry: config.auto_every_entry !== false,
    client_email: String(config.client_email || '').trim(),
    private_key: secretBox.seal(String(config.private_key || '')),
    last_sync: config.last_sync || null,
    last_file: config.last_file || null,
    last_file_size: config.last_file_size || null,
    status: config.status || (config.client_email && config.private_key ? 'Ready' : 'Not configured'),
    last_error: config.last_error || null
  };
  await db.run(
    `INSERT OR REPLACE INTO system_settings (setting_key, setting_value, updated_at)
     VALUES ('gdrive_config', ?, CURRENT_TIMESTAMP)`,
    [JSON.stringify(clean)]
  );
  return clean;
}

// The two fields a service account needs. The folder is required too, because
// the PMS only ever writes into the folder the hotel shared with it.
function credentialsProblem(config) {
  if (config.mode === 'desktop') return desktopFolderProblem(config);
  if (!config.client_email) return 'Google service account email is missing. Paste the service account JSON key in Settings.';
  if (!config.private_key || !/BEGIN PRIVATE KEY/.test(config.private_key)) return 'Google service account private key is missing or invalid. Paste the whole JSON key again.';
  if (!config.folder_id) return 'Google Drive folder ID is missing. Create a folder and share it with the service account email.';
  if (!FOLDER_ID_PATTERN.test(String(config.folder_id).trim())) {
    return 'The Google Drive folder ID is not valid. Copy the folder ID from the Drive folder link (letters, numbers, - and _ only).';
  }
  return null;
}

// Google Drive for desktop mounts the hotel's Drive as a normal folder. The PMS
// writes the .nxp file there, so Drive uploads it. No Google Cloud project, API
// key or service-account private key is needed.
function desktopFolder(config) {
  const raw = String((config && config.desktop_folder) || '').trim();
  return raw ? path.resolve(raw) : '';
}

function desktopFolderProblem(config) {
  const folder = desktopFolder(config);
  if (!folder) return 'Choose the Google Drive folder that is synced by the Google Drive desktop app.';
  let stat;
  try { stat = fs.statSync(folder); } catch (err) {
    return `The Google Drive folder was not found: ${folder}. Start Google Drive for desktop, or choose the folder again.`;
  }
  if (!stat.isDirectory()) return 'The Google Drive backup path is a file, not a folder. Choose the synced Google Drive folder.';
  try { fs.accessSync(folder, fs.constants.W_OK); } catch (err) {
    return 'The Google Drive folder is not writable. Check the folder permission in Google Drive for desktop.';
  }
  return null;
}

function safeBackupName(filename) {
  const name = path.basename(String(filename || ''));
  if (!name || !name.endsWith('.nxp') || name.includes('..')) {
    const error = new Error('The backup filename is not valid.');
    error.status = 400;
    throw error;
  }
  return name;
}

async function saveDesktopBackup(config, buffer, filename) {
  const problem = desktopFolderProblem(config);
  if (problem) {
    const error = new Error(problem);
    error.status = 400;
    throw error;
  }
  const folder = desktopFolder(config);
  const name = safeBackupName(filename);
  const target = path.join(folder, name);
  const temporary = `${target}.tmp`;
  fs.writeFileSync(temporary, buffer);
  // Windows rename does not replace an existing file.
  if (fs.existsSync(target)) fs.unlinkSync(target);
  fs.renameSync(temporary, target);
  const stat = fs.statSync(target);
  // Never report a successful upload for a zero-byte or short file. This is the
  // check that catches a folder that did not receive the backup.
  if (!stat.isFile() || stat.size !== buffer.length || stat.size === 0) {
    const error = new Error(`The backup file was not written correctly in ${folder}. Expected ${buffer.length} bytes, found ${stat.size} bytes.`);
    error.status = 500;
    throw error;
  }
  return { id: name, name, folder, size: String(stat.size), createdTime: stat.mtime.toISOString() };
}

async function listDesktopBackups(config, limit = 100) {
  const problem = desktopFolderProblem(config);
  if (problem) {
    const error = new Error(problem);
    error.status = 400;
    throw error;
  }
  const folder = desktopFolder(config);
  return fs.readdirSync(folder)
    .filter(name => name.endsWith('.nxp'))
    .map(name => {
      const stat = fs.statSync(path.join(folder, name));
      return { id: name, name, size: String(stat.size), createdTime: stat.mtime.toISOString() };
    })
    .sort((a, b) => new Date(b.createdTime) - new Date(a.createdTime))
    .slice(0, limit);
}

async function readDesktopBackup(config, filename) {
  const problem = desktopFolderProblem(config);
  if (problem) {
    const error = new Error(problem);
    error.status = 400;
    throw error;
  }
  const folder = desktopFolder(config);
  const name = safeBackupName(filename);
  const target = path.join(folder, name);
  if (!fs.existsSync(target)) {
    const error = new Error('That backup file is no longer in the Google Drive folder.');
    error.status = 404;
    throw error;
  }
  const buffer = fs.readFileSync(target);
  if (buffer.length > 512 * 1024 * 1024) {
    const error = new Error('The Google Drive backup is larger than 512 MB.');
    error.status = 400;
    throw error;
  }
  return buffer;
}

async function getAccessToken(config) {
  const problem = credentialsProblem(config);
  if (problem) {
    const err = new Error(problem);
    err.status = 400;
    throw err;
  }
  const now = Math.floor(Date.now() / 1000);
  const header = base64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const claim = base64url(JSON.stringify({
    iss: config.client_email,
    scope: SCOPE,
    aud: TOKEN_URL,
    iat: now,
    exp: now + 3600
  }));
  const unsigned = `${header}.${claim}`;
  let signature;
  try {
    signature = crypto.createSign('RSA-SHA256').update(unsigned).sign(config.private_key.replace(/\\n/g, '\n'));
  } catch (err) {
    const error = new Error(`The Google service account private key could not be used: ${err.message}`);
    error.status = 400;
    throw error;
  }
  const assertion = `${unsigned}.${base64url(signature)}`;

  const response = await fetch(TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
      assertion
    }).toString()
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok || !data.access_token) {
    const detail = (data && (data.error_description || data.error)) || `HTTP ${response.status}`;
    const error = new Error(`Google rejected the service account sign-in: ${detail}`);
    error.status = 502;
    throw error;
  }
  return data.access_token;
}

function driveError(status, data) {
  const detail = data && data.error && (data.error.message || data.error.status);
  const error = new Error(`Google Drive request failed: ${detail || `HTTP ${status}`}`);
  error.status = status === 401 || status === 403 ? 403 : 502;
  return error;
}

async function uploadBuffer(config, buffer, filename, mimeType = 'application/json') {
  const folderId = assertFolderId(config.folder_id);
  const uploadName = safeUploadName(filename);
  const token = await getAccessToken(config);
  const boundary = `nexuzy${crypto.randomBytes(12).toString('hex')}`;
  const metadata = JSON.stringify({ name: uploadName, parents: [folderId], mimeType });
  const body = Buffer.concat([
    Buffer.from(`--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${metadata}\r\n`),
    Buffer.from(`--${boundary}\r\nContent-Type: ${mimeType}\r\n\r\n`),
    buffer,
    Buffer.from(`\r\n--${boundary}--`)
  ]);

  const response = await fetch(`${UPLOAD_API}/files?uploadType=multipart&fields=id,name,size,createdTime,webViewLink`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': `multipart/related; boundary=${boundary}`
    },
    body
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw driveError(response.status, data);
  return data;
}

async function listBackups(config, limit = 50) {
  const folderId = assertFolderId(config.folder_id);
  const token = await getAccessToken(config);
  const pageSize = Math.max(1, Math.min(1000, Number(limit) || 50));
  const query = encodeURIComponent(`'${folderId}' in parents and trashed = false and name contains '.nxp'`);
  const fields = encodeURIComponent('files(id,name,size,createdTime,modifiedTime,webViewLink)');
  const response = await fetch(`${DRIVE_API}/files?q=${query}&orderBy=createdTime desc&pageSize=${pageSize}&fields=${fields}`, {
    headers: { Authorization: `Bearer ${token}` }
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw driveError(response.status, data);
  return data.files || [];
}

async function downloadBackup(config, fileId) {
  if (!/^[A-Za-z0-9_-]+$/.test(String(fileId || ''))) {
    const error = new Error('The Google Drive file ID is not valid.');
    error.status = 400;
    throw error;
  }
  const token = await getAccessToken(config);
  const response = await fetch(`${DRIVE_API}/files/${encodeURIComponent(fileId)}?alt=media`, {
    headers: { Authorization: `Bearer ${token}` }
  });
  if (!response.ok) {
    const data = await response.json().catch(() => ({}));
    throw driveError(response.status, data);
  }
  const buffer = Buffer.from(await response.arrayBuffer());
  if (buffer.length > 200 * 1024 * 1024) {
    const error = new Error('The Google Drive backup is larger than 200 MB. Download it in a browser and restore from the file instead.');
    error.status = 400;
    throw error;
  }
  return buffer;
}

module.exports = {
  getConfig,
  saveConfig,
  credentialsProblem,
  getAccessToken,
  uploadBuffer,
  listBackups,
  downloadBackup,
  desktopFolder,
  desktopFolderProblem,
  saveDesktopBackup,
  listDesktopBackups,
  readDesktopBackup,
  validateFolderId,
  safeUploadName
};
