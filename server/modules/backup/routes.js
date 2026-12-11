const express = require('express');
const router = express.Router();
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const jwt = require('jsonwebtoken');
const db = require('../../config/database');
const { authenticateToken, requireRoles, JWT_SECRET } = require('../../middleware/auth');
const { logAudit } = require('../../middleware/audit');
const gdrive = require('../../services/gdrive');

const ROOT_DIR = path.join(__dirname, '..', '..', '..');
const BACKUP_DIR = path.join(ROOT_DIR, 'backups');
if (!fs.existsSync(BACKUP_DIR)) {
  fs.mkdirSync(BACKUP_DIR, { recursive: true });
}

// Images (logo, signature) and the installation key live beside the database,
// not inside it. A database-only package restored on a new computer showed
// broken images and could not decrypt the saved website credentials. Both are
// now part of the same verified .nxp file.
const DATA_DIR = process.env.DB_PATH
  ? path.dirname(path.resolve(process.env.DB_PATH))
  : path.join(ROOT_DIR, 'data');
const UPLOAD_DIR = path.join(DATA_DIR, 'uploads');
const INSTALLATION_KEY_FILE = path.join(DATA_DIR, 'jwt-secret.key');
const MAX_SUPPORT_FILE_BYTES = 25 * 1024 * 1024;

function collectSupportFiles() {
  const files = {};
  let bytes = 0;

  const add = (absolutePath, storedName) => {
    try {
      const stat = fs.statSync(absolutePath);
      if (!stat.isFile() || stat.size === 0 || stat.size > MAX_SUPPORT_FILE_BYTES) return;
      files[storedName] = fs.readFileSync(absolutePath).toString('base64');
      bytes += stat.size;
    } catch (err) { /* a missing optional file is not an export failure */ }
  };

  add(INSTALLATION_KEY_FILE, 'jwt-secret.key');

  const walk = (dir, prefix = 'uploads') => {
    let entries = [];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (err) { return; }
    for (const entry of entries) {
      const absolute = path.join(dir, entry.name);
      const stored = `${prefix}/${entry.name}`;
      if (entry.isDirectory()) walk(absolute, stored);
      else add(absolute, stored);
    }
  };
  walk(UPLOAD_DIR);

  return { files, bytes };
}

// Only known support files can be written. A crafted package cannot use this
// path to write outside data/ (no absolute paths, no "..").
async function restoreSupportFiles(nxpData) {
  const files = nxpData && nxpData.files && typeof nxpData.files === 'object' ? nxpData.files : {};
  let restored = 0;
  let secretRestored = false;

  for (const [storedName, base64] of Object.entries(files)) {
    const name = String(storedName).replace(/\\/g, '/');
    const safe = name === 'jwt-secret.key' || /^uploads\/[A-Za-z0-9._-]+(?:\/[A-Za-z0-9._-]+)*$/.test(name);
    if (!safe || name.includes('..')) continue;
    let buffer;
    try { buffer = Buffer.from(String(base64 || ''), 'base64'); } catch (err) { continue; }
    if (!buffer.length || buffer.length > MAX_SUPPORT_FILE_BYTES) continue;

    const target = path.join(DATA_DIR, name);
    if (path.relative(DATA_DIR, target).startsWith('..')) continue;
    try {
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, buffer, { mode: name === 'jwt-secret.key' ? 0o600 : 0o644 });
      restored += 1;
      if (name === 'jwt-secret.key') secretRestored = true;
    } catch (err) {
      console.warn(`Backup file ${name} could not be restored: ${err.message}`);
    }
  }

  return { restored, secretRestored };
}

// Tables come from the live schema. A hardcoded list silently left newer
// modules (room allocations, guest QR sessions, expenses, suppliers, purchase
// orders...) out of the "complete database" package, and a restore then lost
// that data.
async function listTables(conn = db) {
  const rows = await conn.all(
    "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name"
  );
  return rows.map(row => row.name);
}

async function buildPackage() {
  const tables = await listTables();
  const tableData = {};
  const rowCounts = {};
  for (const table of tables) {
    const rows = await db.all(`SELECT * FROM "${table}"`);
    tableData[table] = rows;
    rowCounts[table] = rows.length;
  }

  const property = await db.get('SELECT * FROM properties LIMIT 1');
  const timestamp = new Date().toISOString();
  const support = collectSupportFiles();
  const payload = {
    format: 'NEXUZY_PMS_PACKAGE',
    version: '1.3.0',
    exported_at: timestamp,
    app_version: require('../../../package.json').version,
    property_code: property ? property.code : 'NEX-01',
    property_name: property ? property.name : 'Nexuzy PMS',
    tables: tableData,
    row_counts: rowCounts,
    total_rows: Object.values(rowCounts).reduce((sum, count) => sum + count, 0),
    // Base64 images and the installation key. Settings and website API keys
    // are already in system_settings / website_integration above.
    files: support.files,
    support_file_count: Object.keys(support.files).length,
    support_bytes: support.bytes,
    includes_installation_key: Boolean(support.files['jwt-secret.key'])
  };

  // The checksum covers the package as written, before the checksum itself is
  // appended, so the file can be verified before any data is touched.
  payload.checksum = crypto.createHash('sha256').update(JSON.stringify(payload, null, 2)).digest('hex');

  const buffer = Buffer.from(JSON.stringify(payload, null, 2), 'utf8');
  const filename = `nexuzy_backup_${payload.property_code || 'pms'}_${timestamp.replace(/[:.]/g, '-')}.nxp`;
  fs.writeFileSync(path.join(BACKUP_DIR, filename), buffer);

  return { payload, buffer, filename, tables: tables.length };
}

async function auditExport(req, { payload, buffer, filename }) {
  await logAudit({
    propertyId: req.user.property_id,
    userId: req.user.id,
    action: 'EXPORT_NXP_BACKUP',
    entityType: 'backup',
    entityId: filename,
    details: {
      size_bytes: buffer.length,
      hash: payload.checksum,
      tables: Object.keys(payload.tables).length,
      total_rows: payload.total_rows
    },
    req
  });
}

// GET /api/v1/backup/export-nxp
// Exports the entire database into a portable, verified .nxp file
router.get('/export-nxp', authenticateToken, requireRoles('admin', 'general_manager'), async (req, res) => {
  try {
    const result = await buildPackage();
    await auditExport(req, result);
    res.setHeader('Content-Type', 'application/octet-stream');
    res.setHeader('Content-Disposition', `attachment; filename="${result.filename}"`);
    res.setHeader('Cache-Control', 'no-store');
    res.send(result.buffer);
  } catch (err) {
    console.error('Export error:', err);
    res.status(500).json({ success: false, error: `Could not create the backup: ${err.message}` });
  }
});

// POST /api/v1/backup/export-nxp/prepare
// Builds the package and returns a short-lived, signed download link. Browsers
// and embedded webviews that refuse blob downloads can still fetch the file
// natively through this URL.
router.post('/export-nxp/prepare', authenticateToken, requireRoles('admin', 'general_manager'), async (req, res) => {
  try {
    const result = await buildPackage();
    await auditExport(req, result);
    const token = jwt.sign({ scope: 'nxp-download', file: result.filename }, JWT_SECRET, { expiresIn: '10m' });
    res.json({
      success: true,
      filename: result.filename,
      size_bytes: result.buffer.length,
      tables: result.tables,
      total_rows: result.payload.total_rows,
      checksum: result.payload.checksum,
      includes_installation_key: result.payload.includes_installation_key,
      support_files: result.payload.support_file_count,
      download_url: `/api/v1/backup/download-nxp?token=${encodeURIComponent(token)}`,
      message: `Full backup ready: ${(result.buffer.length / 1024).toFixed(1)} KB across ${result.tables} tables, ${result.payload.total_rows} rows and ${result.payload.support_file_count} file(s).`
    });
  } catch (err) {
    console.error('Export prepare error:', err);
    res.status(500).json({ success: false, error: `Could not create the backup: ${err.message}` });
  }
});

// GET /api/v1/backup/download-nxp?token=...
// The token is a short-lived signed link issued by /export-nxp/prepare, so the
// browser can download without a custom Authorization header.
router.get('/download-nxp', async (req, res) => {
  try {
    let decoded;
    try {
      decoded = jwt.verify(String(req.query.token || ''), JWT_SECRET);
    } catch (err) {
      return res.status(401).json({ success: false, error: 'This download link has expired. Export the package again.' });
    }
    if (!decoded || decoded.scope !== 'nxp-download') {
      return res.status(403).json({ success: false, error: 'This download link is not valid for a backup file.' });
    }
    const filename = path.basename(String(decoded.file || ''));
    if (!filename || !filename.endsWith('.nxp')) {
      return res.status(400).json({ success: false, error: 'The backup filename is invalid.' });
    }
    const filePath = path.join(BACKUP_DIR, filename);
    if (!fs.existsSync(filePath)) {
      return res.status(404).json({ success: false, error: 'The backup file is no longer on this computer. Export it again.' });
    }
    res.setHeader('Content-Type', 'application/octet-stream');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.setHeader('Cache-Control', 'no-store');
    res.send(fs.readFileSync(filePath));
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// Restores a parsed .nxp package. Shared by the upload route and the Google
// Drive restore route, so both paths verify and restore in exactly one way.
async function restorePackage(nxpData) {
  if (!nxpData || nxpData.format !== 'NEXUZY_PMS_PACKAGE' || !nxpData.tables) {
    return { status: 400, error: 'Invalid Nexuzy PMS Package (.nxp). Header signature missing or corrupted.' };
  }

  // Verify the package before touching a single row.
  if (nxpData.checksum) {
    const { checksum, ...rest } = nxpData;
    const computed = crypto.createHash('sha256').update(JSON.stringify(rest, null, 2)).digest('hex');
    if (computed !== checksum) {
      return { status: 400, error: 'The .nxp package checksum does not match. The file is corrupted or was modified, so nothing was restored.' };
    }
  }

  // Only tables that exist in this installation are restored. Unknown tables
  // in an older/newer package are reported instead of aborting the restore.
  const schemaTables = await listTables();
  const schemaSet = new Set(schemaTables);
  const packageTables = Object.keys(nxpData.tables || {}).filter(table => schemaSet.has(table));
  const unknownTables = Object.keys(nxpData.tables || {}).filter(table => !schemaSet.has(table));

  // 1. Disable foreign keys outside transaction
  await db.run('PRAGMA foreign_keys = OFF;');

  let restoredRows = 0;
  try {
    await db.transaction(async () => {
      // 2. Clear current tables in reverse order to respect constraints
      for (const table of [...schemaTables].reverse()) {
        await db.run(`DELETE FROM "${table}";`);
      }

      // 3. Restore every record, using only columns this schema actually has.
      for (const table of packageTables) {
        const rows = nxpData.tables[table] || [];
        if (!rows.length) continue;

        const columnInfo = await db.all(`PRAGMA table_info("${table}")`);
        const validColumns = new Set(columnInfo.map(column => column.name));
        const cols = Object.keys(rows[0]).filter(column => validColumns.has(column));
        if (!cols.length) continue;

        const placeholders = cols.map(() => '?').join(', ');
        const sql = `INSERT INTO "${table}" (${cols.map(column => `"${column}"`).join(', ')}) VALUES (${placeholders})`;

        for (const row of rows) {
          await db.run(sql, cols.map(column => row[column]));
          restoredRows += 1;
        }
      }
    });
  } finally {
    // 4. Always re-enable foreign keys
    await db.run('PRAGMA foreign_keys = ON;');
  }

  // Images and the installation key are restored after the database. The new
  // key takes effect on the next start, so the current process keeps working.
  const support = await restoreSupportFiles(nxpData);

  // A package from an old build has no key and no images. Say so instead of
  // leaving the administrator with broken logos or an unusable website link.
  let websiteReconnect = [];
  try {
    websiteReconnect = await require('../../services/website-sync').credentialsUnreadableProperties();
  } catch (err) {
    console.warn('Restored website credentials could not be checked:', err.message);
  }

  const restartNote = support.secretRestored
    ? ' The installation key was restored. Close and open Nexuzy PMS once so the new key is used.'
    : '';
  const reconnectNote = websiteReconnect.length
    ? ' The Nexuzy Booking link has to be reconnected on this computer: its credentials were saved on another PC and cannot be decrypted here. Open Settings > Integrations, generate new credentials and paste them into Nexuzy Booking.'
    : '';

  return {
    status: 200,
    body: {
      success: true,
      message: `Full backup restored from the .nxp package: ${restoredRows} rows across ${packageTables.length} tables and ${support.restored} support file(s).${restartNote}${reconnectNote}`,
      restored_rows: restoredRows,
      restored_tables: packageTables.length,
      restored_files: support.restored,
      installation_key_restored: support.secretRestored,
      restart_required: support.secretRestored,
      ignored_tables: unknownTables,
      website_reconnect_required: websiteReconnect.length,
      exported_at: nxpData.exported_at || null
    }
  };
}

// POST /api/v1/backup/restore-nxp
// Restores data from an uploaded .nxp file
router.post('/restore-nxp', authenticateToken, requireRoles('admin'), async (req, res) => {
  try {
    const nxpData = req.body.package || req.body;
    const result = await restorePackage(nxpData);
    if (result.error) {
      return res.status(result.status).json({ success: false, error: result.error });
    }

    await logAudit({
      propertyId: req.user.property_id,
      userId: req.user.id,
      action: 'RESTORE_NXP_BACKUP',
      entityType: 'backup',
      entityId: nxpData.property_code || 'restored',
      details: { original_export_date: nxpData.exported_at },
      req
    });

    res.json(result.body);
  } catch (err) {
    console.error('Restore error:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

// GET /api/v1/backup/local-list
router.get('/local-list', authenticateToken, requireRoles('admin', 'general_manager'), async (req, res) => {
  try {
    const files = fs.readdirSync(BACKUP_DIR)
      .filter(f => f.endsWith('.nxp') || f.endsWith('.db'))
      .map(filename => {
        const filePath = path.join(BACKUP_DIR, filename);
        const stats = fs.statSync(filePath);
        return {
          filename,
          size_bytes: stats.size,
          size_formatted: `${(stats.size / 1024).toFixed(1)} KB`,
          created_at: stats.mtime
        };
      })
      .sort((a, b) => b.created_at - a.created_at);

    // Get Google Drive status
    const gdriveSetting = await db.get("SELECT setting_value FROM system_settings WHERE setting_key = 'gdrive_config'");
    const gdriveConfig = gdriveSetting ? JSON.parse(gdriveSetting.setting_value) : { enabled: false };
    gdriveConfig.has_key = Boolean(gdriveConfig.private_key);
    delete gdriveConfig.private_key;

    res.json({
      success: true,
      backups: files,
      google_drive: gdriveConfig
    });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// POST /api/v1/backup/gdrive-sync
// Builds the same complete .nxp package as a local export and uploads it to the
// hotel's Google Drive folder. Nothing is reported as synced unless Google
// accepted the file.
router.post('/gdrive-sync', authenticateToken, requireRoles('admin'), async (req, res) => {
  let config = null;
  try {
    config = await gdrive.getConfig();
    const problem = gdrive.credentialsProblem(config);
    if (problem) {
      return res.status(400).json({ success: false, error: problem });
    }

    const result = await buildPackage();
    const uploaded = config.mode === 'desktop'
      ? await gdrive.saveDesktopBackup(config, result.buffer, result.filename)
      : await gdrive.uploadBuffer(config, result.buffer, result.filename, 'application/json');
    const now = new Date().toISOString();
    await gdrive.saveConfig({
      ...config,
      last_sync: now,
      last_file: uploaded.name || result.filename,
      status: config.mode === 'desktop' ? 'Backup saved to Google Drive folder' : 'Connected & synced',
      last_error: null
    });

    await logAudit({
      propertyId: req.user.property_id,
      userId: req.user.id,
      action: 'GDRIVE_BACKUP_SYNC',
      entityType: 'backup',
      details: {
        mode: config.mode,
        folder_id: config.folder_id || null,
        desktop_folder: config.mode === 'desktop' ? gdrive.desktopFolder(config) : null,
        file: uploaded.name || result.filename,
        file_id: uploaded.id,
        size_bytes: result.buffer.length,
        tables: result.tables,
        total_rows: result.payload.total_rows,
        support_files: result.payload.support_file_count,
        sync_time: now
      },
      req
    });

    res.json({
      success: true,
      message: `Full backup saved to the Google Drive folder as ${uploaded.name || result.filename}: ${(result.buffer.length / 1024).toFixed(1)} KB across ${result.tables} tables, ${result.payload.total_rows} rows and ${result.payload.support_file_count} file(s).`,
      last_sync: now,
      file_id: uploaded.id,
      filename: uploaded.name || result.filename,
      folder: uploaded.folder || null,
      size_bytes: result.buffer.length
    });
  } catch (err) {
    if (config) {
      try {
        await gdrive.saveConfig({ ...config, status: 'Sync failed', last_error: err.message });
      } catch (saveErr) { /* keep the original error */ }
    }
    console.error('Google Drive sync error:', err.message);
    res.status(err.status || 500).json({ success: false, error: err.message });
  }
});

// GET /api/v1/backup/gdrive-files — the .nxp files in the shared Drive folder
router.get('/gdrive-files', authenticateToken, requireRoles('admin', 'general_manager'), async (req, res) => {
  try {
    const config = await gdrive.getConfig();
    const problem = gdrive.credentialsProblem(config);
    if (problem) return res.status(400).json({ success: false, error: problem });
    const files = config.mode === 'desktop'
      ? await gdrive.listDesktopBackups(config)
      : await gdrive.listBackups(config);
    res.json({ success: true, mode: config.mode, files });
  } catch (err) {
    res.status(err.status || 500).json({ success: false, error: err.message });
  }
});

// POST /api/v1/backup/gdrive-restore { file_id }
// Downloads a backup from Google Drive and restores it with the same verified
// path as a local .nxp upload.
router.post('/gdrive-restore', authenticateToken, requireRoles('admin'), async (req, res) => {
  try {
    const fileId = String((req.body && req.body.file_id) || '').trim();
    if (!fileId) return res.status(400).json({ success: false, error: 'Choose a Google Drive backup file first.' });

    const config = await gdrive.getConfig();
    const problem = gdrive.credentialsProblem(config);
    if (problem) return res.status(400).json({ success: false, error: problem });

    const buffer = config.mode === 'desktop'
      ? await gdrive.readDesktopBackup(config, fileId)
      : await gdrive.downloadBackup(config, fileId);
    let nxpData;
    try {
      nxpData = JSON.parse(buffer.toString('utf8'));
    } catch (err) {
      return res.status(400).json({ success: false, error: 'That Google Drive file is not a valid .nxp backup.' });
    }

    const result = await restorePackage(nxpData);
    if (result.error) return res.status(result.status).json({ success: false, error: result.error });

    await logAudit({
      propertyId: req.user.property_id,
      userId: req.user.id,
      action: 'RESTORE_GDRIVE_BACKUP',
      entityType: 'backup',
      entityId: fileId,
      details: { original_export_date: nxpData.exported_at, file_id: fileId },
      req
    });

    res.json({ ...result.body, source: 'google_drive', file_id: fileId });
  } catch (err) {
    console.error('Google Drive restore error:', err.message);
    res.status(err.status || 500).json({ success: false, error: err.message });
  }
});

// Automatic Drive backup. It runs once a day when the hotel enabled the switch,
// and again shortly after a real data change when "after every entry" is on.
// A failure is stored in the settings, so the Settings screen shows why the last
// automatic sync did not complete.
let entrySyncTimer = null;
let autoSyncRunning = false;

async function autoSyncIfDue({ force = false, reason = 'daily' } = {}) {
  const config = await gdrive.getConfig();
  if (!config.enabled) return { skipped: 'disabled' };
  if (reason === 'entry' && config.auto_every_entry === false) return { skipped: 'entry_disabled' };
  if (gdrive.credentialsProblem(config)) return { skipped: 'not_configured' };
  const last = config.last_sync ? Date.parse(config.last_sync) : 0;
  if (!force && last && Date.now() - last < 23 * 60 * 60 * 1000) return { skipped: 'recent' };
  // One full package at a time. A burst of edits must not build ten copies.
  if (autoSyncRunning) return { skipped: 'busy' };

  autoSyncRunning = true;
  try {
    const result = await buildPackage();
    const uploaded = config.mode === 'desktop'
      ? await gdrive.saveDesktopBackup(config, result.buffer, result.filename)
      : await gdrive.uploadBuffer(config, result.buffer, result.filename, 'application/json');
    const now = new Date().toISOString();
    await gdrive.saveConfig({
      ...config,
      last_sync: now,
      last_file: uploaded.name || result.filename,
      last_file_size: result.buffer.length,
      status: config.mode === 'desktop' ? 'Full backup saved to Google Drive folder' : 'Full backup uploaded to Google Drive',
      last_error: null
    });
    return { synced: true, filename: uploaded.name || result.filename, last_sync: now, size: result.buffer.length };
  } catch (err) {
    await gdrive.saveConfig({ ...config, status: 'Automatic sync failed', last_error: err.message });
    throw err;
  } finally {
    autoSyncRunning = false;
  }
}

// A data change asks for one backup. The short delay groups a busy minute of
// entries into a single complete package, so the Drive folder always receives
// a full file and never a half-written one.
function scheduleAutoSyncAfterChange() {
  if (entrySyncTimer) return;
  entrySyncTimer = setTimeout(() => {
    entrySyncTimer = null;
    autoSyncIfDue({ force: true, reason: 'entry' }).catch((err) => {
      console.warn('Automatic Google Drive backup after a change failed:', err.message);
    });
  }, 60 * 1000);
  if (entrySyncTimer.unref) entrySyncTimer.unref();
}

module.exports = router;
module.exports.autoSyncIfDue = autoSyncIfDue;
module.exports.scheduleAutoSyncAfterChange = scheduleAutoSyncAfterChange;
