// Last-resort error guard.
//
// A staff computer must not lose the open screen because one request raised an
// error that nothing caught. Before this guard, such an error stopped the whole
// Node process, the launcher saw the server exit, and the PMS window closed.
//
// Every unexpected error is now written to data/logs/crash.log and the process
// keeps running. One request may fail, but the till, the room rack and the
// kitchen display stay open.

const fs = require('fs');
const path = require('path');
const os = require('os');

const MAX_LOG_BYTES = 512 * 1024;
let installed = false;

function logDir() {
  const base = process.env.DB_PATH
    ? path.dirname(process.env.DB_PATH)
    : path.join(__dirname, '..', 'data');
  return path.join(base, 'logs');
}

function logPath() {
  return path.join(logDir(), 'crash.log');
}

function describe(error) {
  if (!error) return 'Unknown error';
  if (typeof error === 'string') return error;
  const stack = error.stack || `${error.name || 'Error'}: ${error.message || error}`;
  return stack;
}

function writeEntry(kind, error) {
  const line = `[${new Date().toISOString()}] ${kind} (pid ${process.pid})\n${describe(error)}\n\n`;
  try {
    const dir = logDir();
    fs.mkdirSync(dir, { recursive: true });
    const file = logPath();
    try {
      const stat = fs.statSync(file);
      // Keep one file from growing without limit on a long-running computer.
      if (stat.size > MAX_LOG_BYTES) fs.writeFileSync(file, '');
    } catch (err) {
      // The file does not exist yet.
    }
    fs.appendFileSync(file, line);
  } catch (err) {
    // Logging must never be the reason the app stops.
  }
  // Report the sanitized crash to the central diagnostics agent. It is fully
  // optional and must never affect recovery or logging.
  try {
    require('./services/diagnostics/agent').captureCrash(kind, error);
  } catch (agentErr) { /* diagnostics are optional */ }
  try {
    process.stderr.write(`Nexuzy PMS recovered from an unexpected error (${kind}). Details: ${logPath()}\n`);
  } catch (err) {
    // A closed console is not an error.
  }
}

function install() {
  if (installed) return;
  installed = true;

  // Send errors that routes log and recover from to central diagnostics too.
  try {
    require('./services/diagnostics/agent').installConsoleCapture();
  } catch (agentErr) { /* diagnostics are optional */ }

  // A rejected promise used to end the process on newer Node versions.
  process.on('unhandledRejection', (reason) => {
    writeEntry('unhandled rejection', reason);
  });

  // Keep the server alive after an unexpected exception. The error is logged,
  // and the request that raised it fails on its own.
  process.on('uncaughtException', (error) => {
    const fatalCodes = ['EADDRINUSE'];
    if (error && fatalCodes.includes(error.code)) {
      writeEntry('uncaught exception', error);
      process.exit(1);
      return;
    }
    writeEntry('uncaught exception', error);
  });

  // A full disk or a closed pipe must not crash the app either.
  process.on('warning', (warning) => {
    if (warning && warning.name === 'MaxListenersExceededWarning') return;
    try {
      process.stderr.write(`Warning: ${warning && warning.message ? warning.message : warning}\n`);
    } catch (err) { /* ignore */ }
  });
}

module.exports = { install, logPath, hostname: os.hostname };
