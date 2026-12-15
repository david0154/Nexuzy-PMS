const express = require('express');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const router = express.Router();
const jwt = require('jsonwebtoken');
const db = require('../../config/database');
const { authenticateToken, requireRoles, JWT_SECRET } = require('../../middleware/auth');
const realtime = require('../../realtime');
const jobs = require('../../services/jobs');
const { logAudit } = require('../../middleware/audit');
const { getSmtpConfig } = require('../../services/mailer');
const network = require('../network/service');

const pkg = require('../../../package.json');
const ROOT = path.join(__dirname, '..', '..', '..');
const DATA_DIR = path.dirname(process.env.DB_PATH || path.join(ROOT, 'data', 'nexuzy.db'));
const UPDATE_DIR = path.join(DATA_DIR, 'updates');
const BACKUP_DIR = path.join(ROOT, 'backups');
const startedAt = Date.now();
const MAX_UPDATE_BYTES = 350 * 1024 * 1024;
const RELEASE_CACHE_MS = 5 * 60 * 1000;
// An update that has been available this long is installed without asking, as
// long as the computer can reach GitHub at that moment.
const AUTO_UPDATE_DELAY_DAYS = 14;
const AUTO_UPDATE_INTERVAL_MS = 6 * 60 * 60 * 1000;
const AUTO_UPDATE_STATE_KEY = 'update_state';
const AUTO_UPDATE_PREFS_KEY = 'update_preferences';
const DONATION_URL = process.env.NEXUZY_DONATION_URL || 'https://razorpay.me/@nexuzylab';
const DONATION_UPI = process.env.NEXUZY_DONATION_UPI || null;
const GITHUB_TOKEN = process.env.GITHUB_TOKEN || process.env.NEXUZY_GITHUB_TOKEN || '';

let releaseCache = { at: 0, release: null };

// Terms of use, license and developer details. The version string is stored with
// the acceptance, so a later change to these terms asks again instead of
// silently relying on an old agreement.
const TERMS_VERSION = '2026-12-07';
const TERMS_TITLE = 'Nexuzy PMS — Terms of Use, License & Developer';
const DEVELOPER_INFO = {
  company: 'Nexuzy Lab',
  name: 'Nexuzy Lab',
  lead: 'David',
  email: 'david@nexuzy.in',
  website: 'https://nexuzy.in',
  application_website: 'https://pms.nexuzy.in',
  repository: 'https://github.com/david0154/Nexuzy-PMS'
};
const TERMS_TEXT = [
  'Nexuzy PMS is property, restaurant, bar and operations management software for one hotel computer, used by its staff devices and guests over the private hotel network.',
  '',
  '1. License. Nexuzy PMS is released under the MIT License. You may use, copy, modify and distribute it, provided the copyright notice and this permission notice are included in all copies or substantial portions of the software. The software is provided "as is", without warranty of any kind, express or implied, including but not limited to the warranties of merchantability, fitness for a particular purpose and non-infringement.',
  '',
  '2. Your data and responsibility. The hotel owns the database, uploads and backups stored on this computer. You are responsible for taking backups and for keeping the computer, its Windows account and its network secure. Nexuzy Lab has no access to your data and does not host it.',
  '',
  '3. Private network only. This build serves plain HTTP for the hotel LAN. Do not expose its ports to the public internet and do not port-forward it from the router. LAN sharing accepts private-network clients only and refuses public internet addresses.',
  '',
  '4. Financial records. Invoices, taxes, GST and payment records produced by the software follow the values you enter. Verify tax rates, invoice details and statutory requirements for your property before issuing documents to guests.',
  '',
  '5. Updates. The app checks the public GitHub releases page for a newer version, and it shows a notice as soon as one is published. If an update has still not been installed 14 days after it became available, the app downloads it, verifies the published SHA-256 digest and installs it automatically when the computer can reach GitHub; this can be turned off under Settings > Release updates. An installation done by hand is always allowed at any time. Take backups regularly, because an update restarts the app.',
  '',
  '6. No warranty, limitation of liability. To the maximum extent permitted by law, the authors and copyright holders are not liable for any claim, damages or other liability arising from the use of the software or from data loss, network problems, power loss or hardware failure.',
  '',
  'By continuing you confirm that you are authorised to install and operate this software for the property and that you accept these terms and the MIT License.',
  '',
  `Developer: ${DEVELOPER_INFO.company}, lead developer ${DEVELOPER_INFO.lead} · ${DEVELOPER_INFO.email}`,
  `Company website: ${DEVELOPER_INFO.website} · Application website: ${DEVELOPER_INFO.application_website}`,
  `Source code: ${DEVELOPER_INFO.repository}`
].join('\n');

async function readTermsAcceptance() {
  try {
    const row = await db.get("SELECT setting_value FROM system_settings WHERE setting_key = 'terms_acceptance'");
    if (!row) return null;
    return JSON.parse(row.setting_value);
  } catch (err) {
    return null;
  }
}

// GET /api/v1/system/terms — public: the sign-in screen shows this before use.
router.get('/terms', async (req, res) => {
  const acceptance = await readTermsAcceptance();
  res.json({
    success: true,
    version: TERMS_VERSION,
    title: TERMS_TITLE,
    body: TERMS_TEXT,
    license: { name: 'MIT', url: 'https://opensource.org/license/mit' },
    developer: DEVELOPER_INFO,
    accepted: Boolean(acceptance && acceptance.version === TERMS_VERSION),
    accepted_at: acceptance ? acceptance.accepted_at : null
  });
});

// POST /api/v1/system/terms/accept — records the agreement on this computer.
router.post('/terms/accept', async (req, res) => {
  try {
    const version = String((req.body && req.body.version) || TERMS_VERSION);
    if (version !== TERMS_VERSION) {
      return res.status(400).json({ success: false, error: 'These terms changed. Reload the page and read them again.' });
    }
    const record = {
      version,
      accepted_at: new Date().toISOString(),
      accepted_by: (req.body && req.body.accepted_by) ? String(req.body.accepted_by).slice(0, 120) : null
    };
    await db.run(
      `INSERT OR REPLACE INTO system_settings (setting_key, setting_value, updated_at)
       VALUES ('terms_acceptance', ?, CURRENT_TIMESTAMP)`,
      [JSON.stringify(record)]
    );
    res.json({ success: true, ...record, developer: DEVELOPER_INFO });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

function safeStat(target) {
  try {
    return fs.statSync(target);
  } catch (err) {
    return null;
  }
}

function githubRepo() {
  const raw = pkg.repository && (typeof pkg.repository === 'string' ? pkg.repository : pkg.repository.url);
  const match = raw && String(raw).match(/github\.com[/:]([^/]+)\/([^/.]+)/i);
  if (!match) return null;
  return {
    owner: match[1],
    name: match[2],
    url: `https://github.com/${match[1]}/${match[2]}`
  };
}

function normalizeVersion(value) {
  return String(value || '').trim().replace(/^v/i, '').split(/[+-]/)[0];
}

function compareVersions(left, right) {
  const a = normalizeVersion(left).split('.').map(part => Number.parseInt(part, 10) || 0);
  const b = normalizeVersion(right).split('.').map(part => Number.parseInt(part, 10) || 0);
  for (let i = 0; i < Math.max(a.length, b.length); i += 1) {
    const difference = (a[i] || 0) - (b[i] || 0);
    if (difference !== 0) return difference > 0 ? 1 : -1;
  }
  return 0;
}

function sameOrigin(req) {
  const origin = req.get('origin');
  if (!origin) return true;
  try {
    return new URL(origin).host === req.get('host');
  } catch (err) {
    return false;
  }
}

function allowedReleaseUrl(value) {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && (
      url.hostname === 'github.com' ||
      url.hostname.endsWith('.github.com') ||
      url.hostname === 'objects.githubusercontent.com' ||
      url.hostname.endsWith('.githubusercontent.com')
    );
  } catch (err) {
    return false;
  }
}

function githubHeaders() {
  const headers = {
    'User-Agent': 'Nexuzy-PMS-Update',
    Accept: 'application/vnd.github+json'
  };
  if (GITHUB_TOKEN) headers.Authorization = `Bearer ${GITHUB_TOKEN}`;
  return headers;
}

function assetForThisComputer(assets) {
  const list = Array.isArray(assets) ? assets : [];
  let matcher;
  if (process.platform === 'win32') matcher = /^Nexuzy-PMS-Setup-.*\.exe$/i;
  else if (process.platform === 'linux') matcher = /^Nexuzy-PMS-.*linux-x64\.(run|tar\.gz)$/i;
  else if (process.platform === 'darwin') {
    matcher = new RegExp(`^Nexuzy-PMS-.*macos-${process.arch === 'arm64' ? 'arm64' : 'x64'}\\.tar\\.gz$`, 'i');
  }
  if (!matcher) return null;
  const candidates = list.filter(asset => matcher.test(asset.name || ''));
  candidates.sort((a, b) => {
    const aRun = /\.run$/i.test(a.name) ? 0 : 1;
    const bRun = /\.run$/i.test(b.name) ? 0 : 1;
    return aRun - bRun;
  });
  return candidates[0] || null;
}

async function latestRelease(force = false) {
  const repo = githubRepo();
  if (!repo) return { error: 'No GitHub repository is configured for update checks.' };

  if (!force && releaseCache.release && Date.now() - releaseCache.at < RELEASE_CACHE_MS) {
    return releaseCache.release;
  }

  let response;
  try {
    response = await fetch(`https://api.github.com/repos/${repo.owner}/${repo.name}/releases/latest`, {
      headers: githubHeaders()
    });
  } catch (err) {
    return { error: `Could not reach GitHub: ${err.message}` };
  }

  if (response.status === 404) {
    return { error: 'No published GitHub release was found for this repository.' };
  }
  if (!response.ok) {
    const remaining = response.headers.get('x-ratelimit-remaining');
    const hint = remaining === '0' ? ' GitHub API rate limit reached; try again later.' : '';
    return { error: `GitHub returned HTTP ${response.status}.${hint}` };
  }

  let release;
  try {
    release = await response.json();
  } catch (err) {
    return { error: 'GitHub returned an unreadable release response.' };
  }

  releaseCache = { at: Date.now(), release };
  return release;
}

function installationInfo() {
  const info = {
    installed: false,
    uninstall_available: false,
    kind: 'source',
    install_dir: ROOT,
    data_dir: DATA_DIR,
    platform: process.platform,
    arch: process.arch
  };

  if (process.platform === 'win32') {
    const uninstaller = path.join(ROOT, 'unins000.exe');
    if (fs.existsSync(uninstaller)) {
      info.installed = true;
      info.uninstall_available = true;
      info.kind = 'inno';
      info.uninstaller = uninstaller;
    }
  } else if (process.platform === 'darwin') {
    const uninstaller = path.join(ROOT, '..', 'uninstall.sh');
    if (ROOT.includes('.app/Contents/Resources/app') && fs.existsSync(uninstaller)) {
      info.installed = true;
      info.uninstall_available = true;
      info.kind = 'script';
      info.uninstaller = uninstaller;
    }
  } else if (process.platform === 'linux') {
    const uninstaller = path.join(ROOT, 'uninstall.sh');
    if (fs.existsSync(uninstaller)) {
      info.installed = true;
      info.uninstall_available = true;
      info.kind = 'script';
      info.uninstaller = uninstaller;
    }
  }

  return info;
}

function publicInstallationInfo() {
  const info = installationInfo();
  return {
    installed: info.installed,
    uninstall_available: info.uninstall_available,
    kind: info.kind,
    install_dir: info.install_dir,
    data_dir: info.data_dir,
    platform: info.platform,
    arch: info.arch
  };
}

// --------------------------------------------------------------------------
// Update settings and the 14-day automatic install
// --------------------------------------------------------------------------

async function readJsonSetting(key, fallback) {
  try {
    const row = await db.get('SELECT setting_value FROM system_settings WHERE setting_key = ?', [key]);
    if (!row || !row.setting_value) return fallback;
    return JSON.parse(row.setting_value);
  } catch (err) {
    return fallback;
  }
}

async function writeJsonSetting(key, value) {
  await db.run(
    `INSERT OR REPLACE INTO system_settings (setting_key, setting_value, updated_at)
     VALUES (?, ?, CURRENT_TIMESTAMP)`,
    [key, JSON.stringify(value)]
  );
}

// Automatic installs are on unless an administrator turned them off.
async function updatePreferences() {
  const stored = await readJsonSetting(AUTO_UPDATE_PREFS_KEY, null);
  return { auto_update: !stored || stored.auto_update !== false };
}

async function updateState() {
  return readJsonSetting(AUTO_UPDATE_STATE_KEY, {});
}

// A consistent copy of the database taken immediately before an installer runs.
// VACUUM INTO writes a complete database from a live connection; copying the
// file would miss whatever is still only in the write-ahead log.
async function snapshotBeforeUpdate(reason = 'update') {
  try {
    fs.mkdirSync(BACKUP_DIR, { recursive: true });
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const filename = `pre-update-${pkg.version}-${stamp}.db`;
    const destination = path.join(BACKUP_DIR, filename);
    await db.run('VACUUM INTO ?', [destination]);
    const bytes = fs.statSync(destination).size;
    const state = await updateState();
    await writeJsonSetting(AUTO_UPDATE_STATE_KEY, {
      ...state,
      last_backup: { file: filename, bytes, reason, created_at: new Date().toISOString() }
    });
    return { file: filename, bytes };
  } catch (err) {
    console.warn(`Pre-update backup failed: ${err.message}`);
    return { error: err.message };
  }
}

function updateBackups() {
  if (!fs.existsSync(BACKUP_DIR)) return [];
  return fs.readdirSync(BACKUP_DIR)
    .filter(name => /^pre-update-.*\.db$/.test(name))
    .map(name => {
      const full = path.join(BACKUP_DIR, name);
      const stat = fs.statSync(full);
      return { file: name, bytes: stat.size, created_at: stat.mtime.toISOString() };
    })
    .sort((a, b) => b.created_at.localeCompare(a.created_at));
}

// What the screen shows about the countdown, without exposing internals.
async function autoUpdateSummary(latestVersion, updateAvailable, state) {
  const prefs = await updatePreferences();
  const current = state || await updateState();
  const firstSeen = current.version === latestVersion && current.first_seen_at
    ? Date.parse(current.first_seen_at)
    : null;
  const deadline = Number.isFinite(firstSeen) && firstSeen
    ? firstSeen + AUTO_UPDATE_DELAY_DAYS * 24 * 60 * 60 * 1000
    : null;
  return {
    enabled: prefs.auto_update,
    days_delay: AUTO_UPDATE_DELAY_DAYS,
    first_seen_at: Number.isFinite(firstSeen) && firstSeen ? new Date(firstSeen).toISOString() : null,
    deadline_at: deadline ? new Date(deadline).toISOString() : null,
    days_left: deadline ? Math.max(0, Math.ceil((deadline - Date.now()) / (24 * 60 * 60 * 1000))) : null,
    installs_when_available: Boolean(updateAvailable && prefs.auto_update)
  };
}

// Only a Nexuzy installer file name is accepted, and the resolved path must
// stay inside the update folder. This keeps a crafted release asset name from
// choosing the file path that is later executed.
function safeInstallerName(name) {
  const base = path.basename(String(name || ''));
  if (!/^Nexuzy-PMS-[A-Za-z0-9][A-Za-z0-9._-]{0,80}\.(exe|run)$/.test(base)) return null;
  if (base.includes('..')) return null;
  return base;
}

function installerDestination(asset) {
  const name = asset ? safeInstallerName(asset.name) : null;
  if (!name) return null;
  const root = path.resolve(UPDATE_DIR) + path.sep;
  const destination = path.resolve(UPDATE_DIR, name);
  return destination.startsWith(root) ? destination : null;
}

async function downloadVerifiedInstaller(release) {
  const asset = assetForThisComputer(release.assets || []);
  if (!asset || !allowedReleaseUrl(asset.browser_download_url)) {
    const err = new Error('No downloadable installer is published for this platform. Open the GitHub release page instead.');
    err.status = 404;
    throw err;
  }

  fs.mkdirSync(UPDATE_DIR, { recursive: true });
  const filename = safeInstallerName(asset.name);
  const destination = installerDestination(asset);
  if (!filename || !destination) {
    const err = new Error('The published installer file name is not valid for this update.');
    err.status = 400;
    throw err;
  }

  const response = await fetch(asset.browser_download_url, { headers: githubHeaders() });
  if (!response.ok) {
    const err = new Error(`Update download returned HTTP ${response.status}.`);
    err.status = 400;
    throw err;
  }
  const declaredSize = Number(response.headers.get('content-length') || 0);
  if (declaredSize > MAX_UPDATE_BYTES) {
    const err = new Error('The published installer is larger than the safe download limit.');
    err.status = 413;
    throw err;
  }
  const buffer = Buffer.from(await response.arrayBuffer());
  if (buffer.length > MAX_UPDATE_BYTES) {
    const err = new Error('The published installer is larger than the safe download limit.');
    err.status = 413;
    throw err;
  }

  // An update is code that runs with administrator rights, so it is only
  // accepted when GitHub publishes a digest and the bytes match it.
  const digest = String(asset.digest || '').match(/^sha256:([a-f0-9]{64})$/i);
  if (!digest) {
    const err = new Error('GitHub did not publish a SHA-256 digest for this installer; download was rejected.');
    err.status = 400;
    throw err;
  }
  const actual = crypto.createHash('sha256').update(buffer).digest('hex');
  if (digest[1].toLowerCase() !== actual) {
    const err = new Error('The downloaded update failed its SHA-256 verification.');
    err.status = 400;
    throw err;
  }

  fs.writeFileSync(destination, buffer);
  return { asset, filename, destination, bytes: buffer.length, checksumVerified: true };
}

// Used by both the Install now button and the automatic installer. A backup is
// taken before the installer is allowed to touch the program files, so an
// update that goes wrong never costs the hotel its data.
function verifiedInstallerPath(destination) {
  const resolved = path.resolve(String(destination || ''));
  const root = path.resolve(UPDATE_DIR) + path.sep;
  if (!resolved.startsWith(root)) return null;
  const name = safeInstallerName(path.basename(resolved));
  if (!name) return null;
  if (!fs.existsSync(resolved) || !fs.statSync(resolved).isFile()) return null;
  const allowed = process.platform === 'win32' ? name.toLowerCase().endsWith('.exe') : name.endsWith('.run');
  return allowed ? resolved : null;
}

async function launchUpdateInstaller(destination, { reason = 'update', skipSnapshot = false } = {}) {
  const installerPath = verifiedInstallerPath(destination);
  if (!installerPath) {
    const err = new Error('The downloaded update installer is not valid and was not started.');
    err.status = 400;
    throw err;
  }
  const backup = skipSnapshot ? null : await snapshotBeforeUpdate(reason);
  setTimeout(() => {
    try {
      if (process.platform === 'win32') {
        const child = spawn(installerPath, ['/SILENT', '/SUPPRESSMSGBOXES', '/NORESTART'], {
          detached: true,
          stdio: 'ignore'
        });
        child.unref();
      } else {
        // Linux installs without auto-launch so the old server has time to exit
        // before the new copy claims the port.
        try { fs.chmodSync(installerPath, 0o700); } catch (chmodErr) { /* run with sh */ }
        const child = spawn('/bin/sh', [installerPath, '--no-launch'], { detached: true, stdio: 'ignore' });
        child.unref();
      }
    } catch (err) {
      console.error('Update installer could not start:', err.message);
    }
    setTimeout(() => process.exit(0), 1500);
  }, 700);
  return backup;
}

let autoUpdateBusy = false;
let autoUpdateTimer = null;

async function firstPropertyId() {
  try {
    const row = await db.get('SELECT id FROM properties ORDER BY created_at LIMIT 1');
    return row ? row.id : null;
  } catch (err) {
    return null;
  }
}

// Checks the release page, remembers when an update first became available and
// installs it once that is AUTO_UPDATE_DELAY_DAYS old. Hotel operations never
// depend on it: every failure is recorded and retried on the next tick.
async function runAutoUpdate({ force = false, trigger = 'schedule' } = {}) {
  if (autoUpdateBusy) return { skipped: 'busy' };
  autoUpdateBusy = true;
  let state = {};
  try {
    state = await updateState();
    if (!githubRepo()) return { skipped: 'no_repository' };

    const release = await latestRelease(force);
    if (!release || release.error) {
      await writeJsonSetting(AUTO_UPDATE_STATE_KEY, {
        ...state,
        last_check_at: new Date().toISOString(),
        last_trigger: trigger,
        last_error: (release && release.error) || 'The release service could not be reached.'
      });
      return { error: (release && release.error) || 'release_unavailable' };
    }

    const latest = normalizeVersion(release.tag_name || release.name || '');
    const now = Date.now();
    const available = compareVersions(latest, pkg.version) > 0;

    if (!available) {
      await writeJsonSetting(AUTO_UPDATE_STATE_KEY, {
        version: null,
        last_check_at: new Date().toISOString(),
        last_trigger: trigger,
        last_error: null
      });
      return { up_to_date: true, latest };
    }

    const firstSeen = state.version === latest && state.first_seen_at && Number.isFinite(Date.parse(state.first_seen_at))
      ? Date.parse(state.first_seen_at)
      : now;
    const deadline = firstSeen + AUTO_UPDATE_DELAY_DAYS * 24 * 60 * 60 * 1000;
    const next = {
      version: latest,
      first_seen_at: new Date(firstSeen).toISOString(),
      deadline_at: new Date(deadline).toISOString(),
      last_check_at: new Date().toISOString(),
      last_trigger: trigger,
      last_error: null,
      installed_attempt_at: state.version === latest ? (state.installed_attempt_at || null) : null
    };

    const prefs = await updatePreferences();
    if (!prefs.auto_update) {
      await writeJsonSetting(AUTO_UPDATE_STATE_KEY, next);
      return { update_available: true, auto_update: false, latest };
    }
    if (now < deadline) {
      await writeJsonSetting(AUTO_UPDATE_STATE_KEY, next);
      return {
        update_available: true,
        days_left: Math.ceil((deadline - now) / (24 * 60 * 60 * 1000)),
        latest
      };
    }
    if (next.installed_attempt_at) {
      await writeJsonSetting(AUTO_UPDATE_STATE_KEY, next);
      return { update_available: true, already_attempted: true, latest };
    }

    const info = installationInfo();
    if (!info.installed) {
      next.last_error = 'Automatic install needs an installed copy; this one runs from source. Install the release by hand.';
      await writeJsonSetting(AUTO_UPDATE_STATE_KEY, next);
      console.warn(`Nexuzy PMS ${latest} is available; automatic install is skipped for a source checkout.`);
      return { update_available: true, skipped: 'not_installed', latest };
    }

    const asset = assetForThisComputer(release.assets || []);
    const destination = asset && allowedReleaseUrl(asset.browser_download_url) ? installerDestination(asset) : null;
    const canAutoInstall = Boolean(asset && destination) && (
      (process.platform === 'win32' && info.kind === 'inno' && destination.toLowerCase().endsWith('.exe')) ||
      (process.platform === 'linux' && info.kind === 'script' && destination.endsWith('.run'))
    );
    if (!canAutoInstall) {
      next.last_error = 'This installation has to be updated by running the downloaded installer.';
      await writeJsonSetting(AUTO_UPDATE_STATE_KEY, next);
      return { update_available: true, skipped: 'manual_install', latest };
    }

    const downloaded = await downloadVerifiedInstaller(release);
    next.installed_attempt_at = new Date().toISOString();
    await writeJsonSetting(AUTO_UPDATE_STATE_KEY, next);

    await logAudit({
      propertyId: await firstPropertyId(),
      userId: null,
      action: 'AUTO_INSTALL_APP_UPDATE',
      entityType: 'system',
      entityId: null,
      details: {
        version: latest,
        asset: downloaded.filename,
        bytes: downloaded.bytes,
        checksum_verified: downloaded.checksumVerified,
        days_available: Math.floor((now - firstSeen) / (24 * 60 * 60 * 1000))
      }
    });
    console.log(`Nexuzy PMS ${latest} has been available for ${AUTO_UPDATE_DELAY_DAYS} days; installing it now (${trigger}).`);
    await launchUpdateInstaller(downloaded.destination, { reason: 'automatic' });
    return { installing: true, latest };
  } catch (err) {
    console.error('Automatic update failed:', err.message);
    try {
      await writeJsonSetting(AUTO_UPDATE_STATE_KEY, {
        ...state,
        last_check_at: new Date().toISOString(),
        last_trigger: trigger,
        last_error: err.message
      });
    } catch (saveErr) {
      // The next tick tries again.
    }
    return { error: err.message };
  } finally {
    autoUpdateBusy = false;
  }
}

// Started once by the server. The first check waits a minute so startup,
// migrations and the guest portal settle first.
function startAutoUpdater() {
  if (autoUpdateTimer) return autoUpdateTimer;
  const tick = () => {
    runAutoUpdate({}).catch(err => console.error('Automatic update check failed:', err.message));
  };
  const first = setTimeout(tick, 60 * 1000);
  if (first.unref) first.unref();
  autoUpdateTimer = setInterval(tick, AUTO_UPDATE_INTERVAL_MS);
  if (autoUpdateTimer.unref) autoUpdateTimer.unref();
  return autoUpdateTimer;
}

// POST /api/v1/system/update/auto — turn automatic installation on or off
router.post('/update/auto', authenticateToken, requireRoles('admin'), async (req, res) => {
  try {
    if (!sameOrigin(req)) return res.status(403).json({ success: false, error: 'This action must come from the Nexuzy PMS window.' });
    const enabled = Boolean(req.body && req.body.enabled);
    await writeJsonSetting(AUTO_UPDATE_PREFS_KEY, { auto_update: enabled });
    await logAudit({
      propertyId: req.user.property_id,
      userId: req.user.id,
      action: 'SET_AUTO_UPDATE',
      entityType: 'system',
      entityId: null,
      details: { auto_update: enabled },
      req
    });
    res.json({
      success: true,
      auto_update: { enabled, days_delay: AUTO_UPDATE_DELAY_DAYS }
    });
  } catch (err) {
    res.status(500).json({ success: false, error: `Could not save the update setting: ${err.message}` });
  }
});

// GET /api/v1/system/version
router.get('/version', (req, res) => {
  res.json({
    success: true,
    product: 'Nexuzy PMS',
    version: pkg.version,
    developer: pkg.author,
    homepage: pkg.homepage,
    repository: pkg.repository || null,
    license: pkg.license || 'MIT',
    node: process.version
  });
});

// GET /api/v1/system/about — app, developer, support and installation details
router.get('/about', authenticateToken, (req, res) => {
  const repo = githubRepo();
  res.json({
    success: true,
    product: 'Nexuzy PMS',
    version: pkg.version,
    description: 'Nexuzy PMS is a complete hotel management system. It handles the front desk, reservations, rooms, billing, restaurant, inventory, accounting and reports. It runs on your own computer and works on your local network without the internet.',
    node: process.version,
    platform: process.platform,
    arch: process.arch,
    license: pkg.license || 'MIT',
    developer: {
      name: 'Nexuzy Lab',
      lead: 'David',
      email: 'david@nexuzy.in',
      website: 'https://pms.nexuzy.in'
    },
    repository: repo ? { label: 'GitHub', url: repo.url } : null,
    booking_website: {
      name: 'Nexuzy Booking',
      description: 'Nexuzy Booking is the public hotel booking website made for Nexuzy PMS. Guests can see room types, photos and prices, check availability and send a booking request. Room and rate details stay in step with the PMS through the website sync.',
      repository: { label: 'GitHub', url: 'https://github.com/david0154/nexuzy-booking' },
      latest_release: 'v1.2.6',
      release_url: 'https://github.com/david0154/nexuzy-booking/releases/latest',
      logo: '/logo_txt.png'
    },
    donation: {
      url: DONATION_URL,
      upi: DONATION_UPI,
      note: 'Support ongoing Nexuzy PMS development, hosting and documentation.'
    },
    installation: publicInstallationInfo()
  });
});

// GET /api/v1/system/health — admin operations view
router.get('/health', authenticateToken, async (req, res) => {
  const checks = {};
  let healthy = true;

  const dbStart = Date.now();
  try {
    const row = await db.get('SELECT 1 AS ok');
    checks.database = {
      status: row && row.ok === 1 ? 'ok' : 'degraded',
      latency_ms: Date.now() - dbStart
    };
    if (checks.database.status !== 'ok') healthy = false;
  } catch (err) {
    checks.database = { status: 'failed', error: 'Database is not reachable' };
    healthy = false;
  }

  try {
    fs.accessSync(DATA_DIR, fs.constants.W_OK);
    checks.storage = { status: 'ok', data_directory: DATA_DIR };
  } catch (err) {
    checks.storage = { status: 'failed', error: 'Data directory is not writable', data_directory: DATA_DIR };
    healthy = false;
  }

  const backups = fs.existsSync(BACKUP_DIR)
    ? fs.readdirSync(BACKUP_DIR).filter(f => f.endsWith('.nxp')).map(f => {
        const stat = safeStat(path.join(BACKUP_DIR, f));
        return { filename: f, size: stat ? stat.size : 0, modified_at: stat ? stat.mtime.toISOString() : null };
      }).sort((a, b) => String(b.modified_at).localeCompare(String(a.modified_at)))
    : [];
  checks.backups = {
    status: backups.length ? 'ok' : 'none',
    count: backups.length,
    latest: backups[0] || null
  };

  try {
    const smtp = await getSmtpConfig();
    checks.email = { status: smtp ? 'configured' : 'not_configured', host: smtp ? smtp.host : null };
  } catch (err) {
    checks.email = { status: 'unknown' };
  }

  try {
    const lan = await network.status();
    checks.network = {
      status: lan.enabled ? 'lan_enabled' : 'local_only',
      port: lan.port,
      lan_url: lan.lan_url,
      security_mode: lan.security_mode,
      active_sessions: lan.active_sessions
    };
  } catch (err) {
    checks.network = { status: 'unknown' };
  }

  checks.background_jobs = {
    status: 'not_configured',
    note: 'No background job runner is installed in this build.'
  };

  const mem = process.memoryUsage();
  res.json({
    success: true,
    status: healthy ? 'healthy' : 'degraded',
    product: 'Nexuzy PMS',
    version: pkg.version,
    uptime_seconds: Math.round((Date.now() - startedAt) / 1000),
    node: process.version,
    checked_at: new Date().toISOString(),
    checks,
    memory_mb: {
      rss: Math.round(mem.rss / 1024 / 1024),
      heap_used: Math.round(mem.heapUsed / 1024 / 1024)
    }
  });
});

// GET /api/v1/system/update-check — GitHub release check
router.get('/update-check', authenticateToken, requireRoles('admin'), async (req, res) => {
  try {
    const repo = githubRepo();
    if (!repo) {
      return res.json({
        success: true,
        configured: false,
        current_version: pkg.version,
        message: 'No GitHub repository is configured for update checks.'
      });
    }

    const release = await latestRelease(req.query.force === '1');
    if (!release || release.error) {
      return res.json({
        success: true,
        configured: true,
        checked: false,
        current_version: pkg.version,
        message: (release && release.error) || 'The release service could not be reached.'
      });
    }

    const latest = normalizeVersion(release.tag_name || release.name || '');
    const recommended = assetForThisComputer(release.assets || []);
    const updateAvailable = compareVersions(latest, pkg.version) > 0;
    const auto = await autoUpdateSummary(latest, updateAvailable, await updateState());
    return res.json({
      success: true,
      configured: true,
      checked: true,
      current_version: normalizeVersion(pkg.version),
      latest_version: latest,
      update_available: updateAvailable,
      auto_update: auto,
      release_url: release.html_url,
      release_name: release.name,
      published_at: release.published_at,
      notes: release.body ? String(release.body).slice(0, 6000) : null,
      recommended_asset: recommended ? {
        name: recommended.name,
        size: recommended.size,
        download_url: recommended.browser_download_url
      } : null,
      assets: (release.assets || []).map(asset => ({
        name: asset.name,
        size: asset.size,
        download_url: asset.browser_download_url,
        recommended: Boolean(recommended && asset.name === recommended.name)
      }))
    });
  } catch (err) {
    return res.json({
      success: true,
      configured: true,
      checked: false,
      current_version: pkg.version,
      message: `Could not check for updates: ${err.message}`
    });
  }
});

// POST /api/v1/system/update/download — download the matching installer
router.post('/update/download', authenticateToken, requireRoles('admin'), async (req, res) => {
  try {
    if (!sameOrigin(req)) return res.status(403).json({ success: false, error: 'This action must come from the Nexuzy PMS window.' });

    const release = await latestRelease(true);
    if (!release || release.error) {
      return res.status(400).json({ success: false, error: (release && release.error) || 'No release is available.' });
    }
    const latest = normalizeVersion(release.tag_name || '');
    if (compareVersions(latest, pkg.version) <= 0) {
      return res.status(400).json({ success: false, error: 'This copy is already up to date.' });
    }

        const downloaded = await downloadVerifiedInstaller(release);
    await logAudit({
      propertyId: req.user.property_id,
      userId: req.user.id,
      action: 'DOWNLOAD_APP_UPDATE',
      entityType: 'system',
      entityId: null,
      details: {
        version: latest,
        asset: downloaded.filename,
        bytes: downloaded.bytes,
        checksum_verified: downloaded.checksumVerified
      },
      req
    });

    return res.json({
      success: true,
      message: 'Update downloaded and verified.',
      version: latest,
      asset_name: downloaded.filename,
      bytes: downloaded.bytes,
      checksum_verified: downloaded.checksumVerified,
      release_url: release.html_url
    });
  } catch (err) {
    return res.status(err.status || 500).json({ success: false, error: `Could not download the update: ${err.message}` });
  }
});

// POST /api/v1/system/update/install — launch the downloaded installer where safe
router.post('/update/install', authenticateToken, requireRoles('admin'), async (req, res) => {
  try {
    if (!sameOrigin(req)) return res.status(403).json({ success: false, error: 'This action must come from the Nexuzy PMS window.' });

    const release = await latestRelease(false);
    if (!release || release.error) {
      return res.status(400).json({ success: false, error: (release && release.error) || 'No release is available.' });
    }
    const asset = assetForThisComputer(release.assets || []);
    if (!asset) return res.status(404).json({ success: false, error: 'No installer is published for this platform.' });

    const destination = installerDestination(asset);
    if (!destination) {
      return res.status(400).json({ success: false, error: 'The published installer file name is not valid.' });
    }
    if (!fs.existsSync(destination)) {
      return res.status(400).json({ success: false, error: 'Download the update first.' });
    }
    const installDigest = String(asset.digest || '').match(/^sha256:([a-f0-9]{64})$/i);
    if (!installDigest || crypto.createHash('sha256').update(fs.readFileSync(destination)).digest('hex') !== installDigest[1].toLowerCase()) {
      return res.status(400).json({ success: false, error: 'The downloaded installer is not verified against the current GitHub release. Download it again.' });
    }

    const info = installationInfo();
    const canAutoInstall =
      (process.platform === 'win32' && info.kind === 'inno' && destination.toLowerCase().endsWith('.exe')) ||
      (process.platform === 'linux' && info.kind === 'script' && destination.endsWith('.run'));

    if (!canAutoInstall) {
      const opener = process.platform === 'win32'
        ? ['explorer.exe', ['/select,', destination]]
        : (process.platform === 'darwin' ? ['open', ['-R', destination]] : ['xdg-open', [UPDATE_DIR]]);
      try {
        const child = spawn(opener[0], opener[1], { detached: true, stdio: 'ignore' });
        child.unref();
      } catch (err) { /* The user can still open the folder manually. */ }
      return res.json({
        success: true,
        manual: true,
        message: `Update downloaded to ${destination}. Run the installer — it closes Nexuzy PMS for you and starts it again — and your data is kept.`
      });
    }

    const backup = await snapshotBeforeUpdate('manual');

    await logAudit({
      propertyId: req.user.property_id,
      userId: req.user.id,
      action: 'INSTALL_APP_UPDATE',
      entityType: 'system',
      entityId: null,
      details: { version: normalizeVersion(release.tag_name), asset: asset.name, backup: backup.file || null },
      req
    });

    const backupNote = backup.file
      ? ` A copy of your data was saved as ${backup.file} in the backups folder first.`
      : ' An automatic data backup could not be taken; use Backups to make one.';

    res.json({
      success: true,
      manual: false,
      backup: backup.file || null,
      message: (process.platform === 'win32'
        ? 'The installer is starting. Nexuzy PMS will close and reopen when the update finishes.'
        : 'The update installer is starting. Nexuzy PMS will close while files are replaced.') + backupNote
    });

    launchUpdateInstaller(destination, { skipSnapshot: true });
  } catch (err) {
    return res.status(500).json({ success: false, error: `Could not start the update: ${err.message}` });
  }
});

// POST /api/v1/system/uninstall — remove this installed copy, preserving hotel data
router.post('/uninstall', authenticateToken, requireRoles('admin'), async (req, res) => {
  try {
    if (!sameOrigin(req)) return res.status(403).json({ success: false, error: 'This action must come from the Nexuzy PMS window.' });
    if (String((req.body && req.body.confirm) || '') !== 'UNINSTALL') {
      return res.status(400).json({ success: false, error: 'Type UNINSTALL exactly to confirm removal.' });
    }

    const info = installationInfo();
    if (!info.uninstall_available) {
      return res.status(400).json({
        success: false,
        error: 'Uninstall is available only in an installed Nexuzy PMS build, not when running from source.'
      });
    }
    const deleteData = Boolean(req.body && req.body.delete_data);

    await logAudit({
      propertyId: req.user.property_id,
      userId: req.user.id,
      action: 'UNINSTALL_APP',
      entityType: 'system',
      entityId: null,
      details: { kind: info.kind, install_dir: info.install_dir, data_dir: info.data_dir, delete_data: deleteData },
      req
    });

    res.json({
      success: true,
      message: deleteData
        ? 'Uninstalling Nexuzy PMS and deleting its hotel database, uploads and backups.'
        : (info.kind === 'inno'
          ? 'Uninstalling Nexuzy PMS. The app will close; hotel data stays in the data folder.'
          : 'Uninstalling Nexuzy PMS. Hotel data is preserved in the stated data folder.')
    });

    setTimeout(() => {
      try {
        const child = process.platform === 'win32'
          ? spawn(info.uninstaller, [
            '/SILENT', '/SUPPRESSMSGBOXES', '/NORESTART',
            ...(deleteData ? ['/DELETEDATA=1'] : [])
          ], { detached: true, stdio: 'ignore' })
          : spawn('sh', [info.uninstaller, '--yes', ...(deleteData ? ['--delete-data'] : [])], { detached: true, stdio: 'ignore' });
        child.unref();
      } catch (err) {
        console.error('Uninstaller could not start:', err.message);
      }
      setTimeout(() => process.exit(0), 1800);
    }, 800);
  } catch (err) {
    return res.status(500).json({ success: false, error: `Uninstall could not start: ${err.message}` });
  }
});

router.startAutoUpdater = startAutoUpdater;
router.runAutoUpdate = runAutoUpdate;

// ---------------------------------------------------------------------------
// Live updates (Server-Sent Events)
// ---------------------------------------------------------------------------

// POST /api/v1/system/events/ticket — short-lived credential for the event stream.
// EventSource cannot send an Authorization header, and putting a full session
// token in a URL means it ends up in proxy logs. A ticket proves the same
// session and expires after two minutes.
router.post('/events/ticket', authenticateToken, (req, res) => {
  const ticket = jwt.sign(
    {
      scope: 'live-events',
      sid: req.sessionId || null,
      id: req.user.id,
      property_id: req.user.property_id,
      role: req.user.role,
      client: req.body && req.body.client_id ? String(req.body.client_id).slice(0, 64) : null
    },
    JWT_SECRET,
    { expiresIn: '2m' }
  );
  res.setHeader('Cache-Control', 'no-store');
  res.json({ success: true, ticket, expires_in: 120, url: '/api/v1/system/events' });
});

// GET /api/v1/system/events?ticket=… — the stream itself.
router.get('/events', async (req, res) => {
  let claims;
  try {
    claims = jwt.verify(String(req.query.ticket || ''), JWT_SECRET);
  } catch (err) {
    return res.status(401).json({ success: false, error: 'This live-update ticket has expired. Reconnect.' });
  }
  if (!claims || claims.scope !== 'live-events') {
    return res.status(403).json({ success: false, error: 'This ticket is not valid for live updates.' });
  }
  // A revoked device must not keep receiving the hotel's data through a stream
  // that outlives the token that opened it.
  if (claims.sid) {
    const session = await db.get('SELECT * FROM lan_sessions WHERE id = ?', [claims.sid]);
    if (!session || !session.is_active || session.revoked_at) {
      return res.status(401).json({ success: false, error: 'Session revoked. Please sign in again.' });
    }
  }

  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-store, no-transform',
    Connection: 'keep-alive',
    // Nginx buffers proxied responses unless told not to, which would hold
    // every event until the connection closed.
    'X-Accel-Buffering': 'no'
  });
  res.write('retry: 5000\n\n');
  res.write(`event: ready\ndata: ${JSON.stringify({ at: new Date().toISOString() })}\n\n`);

  const id = realtime.addClient(res, {
    propertyId: claims.property_id,
    userId: claims.id,
    clientId: claims.client
  });
  req.on('close', () => realtime.removeClient(id));
  req.on('error', () => realtime.removeClient(id));
});

// GET /api/v1/system/events/status — who is connected right now.
router.get('/events/status', authenticateToken, requireRoles('admin', 'general_manager'), (req, res) => {
  res.json({ success: true, ...realtime.status() });
});

// ---------------------------------------------------------------------------
// Audit log export
// ---------------------------------------------------------------------------

function csvCell(value) {
  if (value === null || value === undefined) return '';
  const text = String(value);
  return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

// GET /api/v1/system/audit/export?format=csv&from=YYYY-MM-DD&to=YYYY-MM-DD
router.get('/audit/export', authenticateToken, requireRoles('admin', 'general_manager'), async (req, res) => {
  try {
    const format = String(req.query.format || 'csv').toLowerCase();
    if (!['csv', 'json'].includes(format)) {
      return res.status(400).json({ success: false, error: 'Choose csv or json.' });
    }
    const limit = Math.min(50000, Math.max(1, Number(req.query.limit) || 20000));
    const where = ['property_id = ?'];
    const params = [req.user.property_id];
    if (req.query.from) {
      where.push('created_at >= ?');
      params.push(String(req.query.from));
    }
    if (req.query.to) {
      // A date-only upper bound means "through the end of that day".
      const to = String(req.query.to);
      where.push('created_at <= ?');
      params.push(/^\d{4}-\d{2}-\d{2}$/.test(to) ? `${to} 23:59:59` : to);
    }
    if (req.query.action) {
      where.push('action = ?');
      params.push(String(req.query.action));
    }

    const rows = await db.all(
      `SELECT id, created_at, user_id, action, entity_type, entity_id, details, device, ip_address
         FROM audit_logs WHERE ${where.join(' AND ')}
        ORDER BY created_at DESC LIMIT ?`,
      [...params, limit]
    );

    const stamp = new Date().toISOString().slice(0, 10);
    await logAudit({
      propertyId: req.user.property_id,
      userId: req.user.id,
      action: 'EXPORT_AUDIT_LOG',
      entityType: 'audit_logs',
      entityId: null,
      details: { format, rows: rows.length, from: req.query.from || null, to: req.query.to || null },
      req
    });

    if (format === 'json') {
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="audit-log-${stamp}.json"`);
      res.setHeader('Cache-Control', 'no-store');
      return res.send(JSON.stringify({ exported_at: new Date().toISOString(), rows }, null, 2));
    }

    const header = ['created_at', 'action', 'entity_type', 'entity_id', 'user_id', 'device', 'ip_address', 'details'];
    const lines = [header.join(',')];
    for (const row of rows) {
      lines.push([
        csvCell(row.created_at),
        csvCell(row.action),
        csvCell(row.entity_type),
        csvCell(row.entity_id),
        csvCell(row.user_id),
        csvCell(row.device),
        csvCell(row.ip_address),
        csvCell(row.details)
      ].join(','));
    }
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="audit-log-${stamp}.csv"`);
    res.setHeader('Cache-Control', 'no-store');
    return res.send(lines.join('\r\n'));
  } catch (err) {
    return res.status(500).json({ success: false, error: `Could not export the audit log: ${err.message}` });
  }
});

// ---------------------------------------------------------------------------
// Pre-update backups and rollback
// ---------------------------------------------------------------------------

// GET /api/v1/system/update/backups — the copies taken before each install.
router.get('/update/backups', authenticateToken, requireRoles('admin'), async (req, res) => {
  const state = await updateState();
  res.json({ success: true, backups: updateBackups(), last_backup: state.last_backup || null });
});

// POST /api/v1/system/update/rollback — restore the database saved before the
// last update. The swap happens at the next start, before SQLite opens the file.
router.post('/update/rollback', authenticateToken, requireRoles('admin'), async (req, res) => {
  try {
    if (!sameOrigin(req)) return res.status(403).json({ success: false, error: 'This action must come from the Nexuzy PMS window.' });
    const name = path.basename(String((req.body && req.body.file) || ''));
    if (!/^pre-update-[A-Za-z0-9._-]+\.db$/.test(name)) {
      return res.status(400).json({ success: false, error: 'Choose one of the pre-update backups.' });
    }
    const file = path.join(BACKUP_DIR, name);
    if (!fs.existsSync(file)) {
      return res.status(404).json({ success: false, error: 'That backup file is no longer on this computer.' });
    }

    fs.mkdirSync(DATA_DIR, { recursive: true });
    fs.writeFileSync(
      path.join(DATA_DIR, 'pending-rollback.json'),
      JSON.stringify({ file, requested_by: req.user.id, requested_at: new Date().toISOString() }, null, 2)
    );

    await logAudit({
      propertyId: req.user.property_id,
      userId: req.user.id,
      action: 'ROLLBACK_APP_UPDATE',
      entityType: 'system',
      entityId: name,
      details: { applied_on_next_start: true },
      req
    });

    res.json({
      success: true,
      file: name,
      message: `Your data will be restored from ${name} the next time Nexuzy PMS starts. Close the app completely and open it again to finish the rollback.`
    });
  } catch (err) {
    return res.status(500).json({ success: false, error: `Could not prepare the rollback: ${err.message}` });
  }
});

// ---------------------------------------------------------------------------
// Background jobs
// ---------------------------------------------------------------------------

router.get('/jobs', authenticateToken, requireRoles('admin', 'general_manager'), async (req, res) => {
  try {
    const status = req.query.status ? String(req.query.status) : null;
    const rows = await jobs.list({ status, limit: Math.min(200, Number(req.query.limit) || 50) });
    res.json({ success: true, counts: await jobs.counts(), jobs: rows, types: jobs.types() });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

router.post('/jobs/:id/retry', authenticateToken, requireRoles('admin'), async (req, res) => {
  try {
    if (!sameOrigin(req)) return res.status(403).json({ success: false, error: 'This action must come from the Nexuzy PMS window.' });
    const job = await jobs.retry(String(req.params.id));
    if (!job) return res.status(404).json({ success: false, error: 'That job no longer exists.' });
    res.json({ success: true, message: 'The job will run again on the next pass.', job });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

module.exports = router;
