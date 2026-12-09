// Server-Sent Events hub for live screen updates.
//
// Screens used to refresh only on navigation, so two receptionists worked from
// stale room racks and a KDS could miss a ticket until the tab was reopened.
// Every successful write now publishes one small event to the browsers of the
// same property; the browser decides whether its current screen needs a reload.
//
// SSE rather than WebSockets: the traffic is one-way, it survives the reverse
// proxies hotels put in front of the app, and it reconnects by itself.

const clients = new Map();
let nextId = 1;
let heartbeat = null;

const HEARTBEAT_MS = 25000;

function startHeartbeat() {
  if (heartbeat) return;
  heartbeat = setInterval(() => {
    // A comment line keeps proxies and mobile browsers from dropping an idle
    // stream without sending anything the client has to parse.
    for (const client of clients.values()) {
      try {
        client.res.write(': ping\n\n');
      } catch (err) {
        drop(client.id);
      }
    }
  }, HEARTBEAT_MS);
  if (heartbeat.unref) heartbeat.unref();
}

function drop(id) {
  const client = clients.get(id);
  if (!client) return;
  clients.delete(id);
  try { client.res.end(); } catch (err) { /* already gone */ }
}

function addClient(res, meta) {
  startHeartbeat();
  const id = nextId++;
  clients.set(id, {
    id,
    res,
    propertyId: String(meta.propertyId || ''),
    userId: String(meta.userId || ''),
    clientId: meta.clientId ? String(meta.clientId) : null,
    connectedAt: Date.now()
  });
  return id;
}

function removeClient(id) {
  drop(id);
}

/**
 * Publishes one change to every open stream of the property.
 * `origin` is the browser that made the change, so it can skip its own event
 * instead of re-rendering the screen it has just updated.
 */
function publish({ propertyId, entity, action, userId = null, origin = null, at = null }) {
  if (!clients.size) return 0;
  const payload = JSON.stringify({
    type: 'change',
    entity: entity || null,
    action: action || null,
    user_id: userId ? String(userId) : null,
    origin: origin ? String(origin) : null,
    at: at || new Date().toISOString()
  });
  let sent = 0;
  for (const client of [...clients.values()]) {
    if (String(client.propertyId) !== String(propertyId || '')) continue;
    try {
      client.res.write(`event: change\ndata: ${payload}\n\n`);
      sent += 1;
    } catch (err) {
      drop(client.id);
    }
  }
  return sent;
}

function status() {
  return {
    connected: clients.size,
    clients: [...clients.values()].map(client => ({
      connected_at: new Date(client.connectedAt).toISOString(),
      user_id: client.userId
    }))
  };
}

function closeAll() {
  for (const id of [...clients.keys()]) drop(id);
  if (heartbeat) {
    clearInterval(heartbeat);
    heartbeat = null;
  }
}

module.exports = { addClient, removeClient, publish, status, closeAll };
