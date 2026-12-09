// Lifecycle for the guest portal listener (default port 3030).
//
// It is a second HTTP listener in the same process: it shares the database but
// serves only the guest app. Keeping it separate lets the router/firewall allow
// guests to reach the portal without exposing the staff application.

const http = require('http');

let server = null;
let currentPort = null;

function bind(app, port) {
  return new Promise((resolve, reject) => {
    const candidate = http.createServer(app);
    const onError = (err) => {
      candidate.removeListener('listening', onListening);
      try { candidate.close(); } catch (closeErr) { /* never started */ }
      reject(err);
    };
    const onListening = () => {
      candidate.removeListener('error', onError);
      resolve(candidate);
    };
    candidate.once('error', onError);
    candidate.once('listening', onListening);
    candidate.listen(port, '0.0.0.0');
  });
}

async function start(app, requestedPort = 3030, attempts = 10) {
  if (server) return { port: currentPort, alreadyRunning: true };
  const first = Number(requestedPort) > 0 ? Number(requestedPort) : 3030;
  let lastError = null;
  for (let port = first; port < first + attempts; port += 1) {
    try {
      server = await bind(app, port);
      currentPort = port;
      return { port: currentPort, alreadyRunning: false };
    } catch (err) {
      lastError = err;
      if (err.code !== 'EADDRINUSE') throw err;
    }
  }
  throw lastError || new Error(`No free guest-port found between ${first} and ${first + attempts - 1}.`);
}

function getPort() {
  return currentPort;
}

function isRunning() {
  return Boolean(server);
}

async function stop() {
  if (!server) return;
  const target = server;
  server = null;
  currentPort = null;
  await new Promise((resolve) => {
    target.close(() => resolve());
    setTimeout(() => {
      try { target.closeAllConnections && target.closeAllConnections(); } catch (err) { /* ignore */ }
      resolve();
    }, 3000).unref();
  });
}

module.exports = { start, stop, getPort, isRunning };
