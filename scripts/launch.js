// Desktop launcher: starts the PMS and opens it in its own application window
// (Chrome/Edge/Brave/Chromium --app mode) instead of a normal browser tab, so
// staff see a native-feeling app without an address bar. Falls back to the
// default browser when no Chromium-based browser is installed.
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const runtimeFile = path.join(root, 'data', 'runtime.json');
const LOG_FILE = path.join(root, 'data', 'launcher.log');
const WINDOW_SIZE = '1440,900';

function appendLog(message) {
  try {
    fs.mkdirSync(path.dirname(LOG_FILE), { recursive: true });
    fs.appendFileSync(LOG_FILE, `[${new Date().toISOString()}] ${message}\n`);
  } catch (err) {
    // Logging must never stop the launcher.
  }
}

function log(message) {
  appendLog(message);
  console.log(message);
}

// A hidden-console launch that fails otherwise looks like nothing happened.
// Show a native message box with the log path so staff can report the cause.
function showFailure(message) {
  if (process.env.NO_OPEN === '1' || process.platform !== 'win32') return;
  try {
    const safe = String(message).replace(/'/g, "''").replace(/\r?\n/g, ' ');
    const child = spawn('powershell.exe', [
      '-NoProfile',
      '-WindowStyle', 'Hidden',
      '-Command',
      `Add-Type -AssemblyName System.Windows.Forms; [System.Windows.Forms.MessageBox]::Show('${safe}', 'Nexuzy PMS')`
    ], { detached: true, stdio: 'ignore' });
    child.unref();
  } catch (err) {
    // The log still records the failure.
  }
}

function exists(target) {
  try { return fs.existsSync(target); } catch (err) { return false; }
}

function findCommand(name) {
  const dirs = String(process.env.PATH || '').split(path.delimiter).filter(Boolean);
  for (const dir of dirs) {
    const candidate = path.join(dir, name);
    if (exists(candidate)) return candidate;
  }
  return null;
}

function findBrowser() {
  if (process.platform === 'win32') {
    const bases = [
      process.env.PROGRAMFILES,
      process.env['PROGRAMFILES(X86)'],
      process.env.LOCALAPPDATA,
      process.env.PROGRAMW6432
    ].filter(Boolean);
    const relatives = [
      ['Google', 'Chrome', 'Application', 'chrome.exe'],
      ['Microsoft', 'Edge', 'Application', 'msedge.exe'],
      ['BraveSoftware', 'Brave-Browser', 'Application', 'brave.exe'],
      ['Chromium', 'Application', 'chrome.exe']
    ];
    for (const base of bases) {
      for (const relative of relatives) {
        const candidate = path.join(base, ...relative);
        if (exists(candidate)) return candidate;
      }
    }
    return null;
  }

  if (process.platform === 'darwin') {
    return [
      '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
      '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser',
      '/Applications/Chromium.app/Contents/MacOS/Chromium'
    ].find(exists) || null;
  }

  return ['google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser', 'microsoft-edge', 'brave-browser']
    .map(findCommand)
    .find(Boolean) || null;
}

function openInDefaultBrowser(url) {
  let command;
  let args;
  if (process.platform === 'win32') {
    command = 'cmd';
    args = ['/c', 'start', '', url];
  } else if (process.platform === 'darwin') {
    command = 'open';
    args = [url];
  } else {
    command = 'xdg-open';
    args = [url];
  }
  try {
    const child = spawn(command, args, { detached: true, stdio: 'ignore' });
    child.unref();
  } catch (err) {
    // Opening a window is a convenience; startup never fails because of it.
  }
}

function openAppWindow(url) {
  if (process.env.NO_OPEN === '1') return;
  const browser = findBrowser();
  if (browser) {
    try {
      const child = spawn(
        browser,
        [`--app=${url}`, `--window-size=${WINDOW_SIZE}`, '--no-first-run', '--no-default-browser-check'],
        { detached: true, stdio: 'ignore' }
      );
      child.unref();
      return;
    } catch (err) {
      // Fall through to the default browser.
    }
  }
  openInDefaultBrowser(url);
}

function readRuntime() {
  try {
    return JSON.parse(fs.readFileSync(runtimeFile, 'utf8'));
  } catch (err) {
    return null;
  }
}

// A port that answers is not enough. The server must say it is Nexuzy PMS and
// its database must be reachable before a window is opened.
// Returns { state: 'ready' | 'unhealthy' | 'none', url, detail }.
async function healthCheck(runtime, timeoutMs = 2500) {
  if (!runtime || !runtime.local_url) return { state: 'none', detail: 'No runtime address.' };
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(`${runtime.local_url}/api/health`, { signal: controller.signal });
    let data = null;
    try { data = await response.json(); } catch (err) { data = null; }
    if (response.ok && data && data.product === 'Nexuzy PMS' && data.database === 'ok') {
      return { state: 'ready', url: runtime.local_url, detail: `v${data.version || '?'}` };
    }
    return {
      state: 'unhealthy',
      url: runtime.local_url,
      detail: data ? `HTTP ${response.status}, database ${data.database || 'unknown'}` : `HTTP ${response.status}`
    };
  } catch (err) {
    return { state: 'none', url: runtime.local_url, detail: err && err.name === 'AbortError' ? 'timeout' : ((err && (err.code || err.message)) || 'no answer') };
  } finally {
    clearTimeout(timer);
  }
}

async function main() {
  const existing = readRuntime();
  const probe = await healthCheck(existing);
  if (probe.state === 'ready') {
    log(`Nexuzy PMS is already running. Opening ${existing.local_url}`);
    openAppWindow(existing.local_url);
    return;
  }
  if (probe.state === 'unhealthy') {
    // Another Nexuzy server owns this address but its database is not ready.
    // Starting a second copy would only add a second window and a second
    // writer, so report the real problem and leave the running process alone.
    log(`An existing Nexuzy PMS server answered but is not ready (${probe.detail}). Not starting a second copy.`);
    showFailure(`Nexuzy PMS is running but it is not ready yet (${probe.detail}). Wait a moment and open it again. Details: ${LOG_FILE}`);
    process.exitCode = 1;
    return;
  }

  try {
    fs.rmSync(runtimeFile, { force: true });
  } catch (err) { /* ignore */ }

  log('Starting Nexuzy PMS...');

  // The window stays open when the server process stops. The launcher starts it
  // again, so a hotel does not have to reopen the app after one bad request.
  const MAX_RESTARTS = 3;
  let opened = false;
  let restarts = 0;
  let shuttingDown = false;
  let child = null;
  const startedAt = Date.now();

  const READY_TIMEOUT = 45000;
  let checking = false;
  const timer = setInterval(async () => {
    if (opened || checking) return;
    const runtime = readRuntime();
    if (runtime && runtime.local_url) {
      checking = true;
      const status = await healthCheck(runtime);
      checking = false;
      if (opened) return;
      if (status.state === 'ready') {
        // The window opens only after the server, the database and the setup
        // endpoint are answering. This is what stopped the logo-only window.
        opened = true;
        clearInterval(timer);
        log(`Server is ready (${status.detail}). Opening Nexuzy PMS in its own window: ${runtime.local_url}`);
        openAppWindow(runtime.local_url);
        return;
      }
      if (Date.now() - startedAt > READY_TIMEOUT) {
        opened = true;
        clearInterval(timer);
        log(`Server did not become ready in time (${status.detail}).`);
        showFailure(`Nexuzy PMS did not become ready within 45 seconds (${status.detail}). Details: ${LOG_FILE}`);
        process.exit(1);
      }
    } else if (Date.now() - startedAt > READY_TIMEOUT) {
      clearInterval(timer);
      log('Server did not report a URL in time.');
      showFailure(`Nexuzy PMS could not start within 45 seconds. Details: ${LOG_FILE}`);
      process.exit(1);
    }
  }, 700);

  function startServer() {
    child = spawn(process.execPath, [path.join(root, 'server', 'index.js')], {
      cwd: root,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: process.env
    });

    child.stdout.on('data', chunk => {
      process.stdout.write(chunk);
      appendLog(chunk.toString().trimEnd());
    });
    child.stderr.on('data', chunk => {
      process.stderr.write(chunk);
      appendLog(chunk.toString().trimEnd());
    });

    child.on('exit', (code) => {
      if (shuttingDown) {
        process.exit(0);
        return;
      }
      if (!opened) {
        clearInterval(timer);
        if (code) {
          log(`Server exited with code ${code} before the app window opened.`);
          showFailure(`Nexuzy PMS could not start (exit code ${code}). Details: ${LOG_FILE}`);
        }
        process.exit(code == null ? 0 : code);
        return;
      }
      if (restarts >= MAX_RESTARTS) {
        log(`Server stopped again (exit code ${code}). Not restarting after ${MAX_RESTARTS} attempts. Details: ${LOG_FILE}`);
        process.exit(code == null ? 1 : code);
        return;
      }
      restarts += 1;
      log(`Server stopped unexpectedly (exit code ${code}). Restarting (${restarts}/${MAX_RESTARTS})...`);
      setTimeout(startServer, 2000);
    });
  }

  const forward = (signal) => {
    shuttingDown = true;
    try { if (child) child.kill(signal); } catch (err) { /* ignore */ }
  };
  process.on('SIGINT', () => forward('SIGINT'));
  process.on('SIGTERM', () => forward('SIGTERM'));

  startServer();
}

if (require.main === module) {
  main();
}

module.exports = { healthCheck, readRuntime, findBrowser, openAppWindow, main };
