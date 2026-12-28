// Local-network (LAN) mode.
//
// Nexuzy PMS is a single-host server: the host owns the SQLite database and
// every other device is a browser client. This module decides whether remote
// devices may reach the server, exposes the real LAN address/port, and can
// rebind the listener without restarting the process.

const os = require('os');
const net = require('net');
const fs = require('fs');
const path = require('path');
const http = require('http');
const https = require('https');
const dgram = require('dgram');
const dnsPromises = require('dns').promises;
const tlsCert = require('../../services/tls');
const { execFile } = require('child_process');
const db = require('../../config/database');

const DEFAULT_PORT = Number(process.env.PORT) || 5056;
const DEFAULT_CONFIG = {
  // A hotel installs this app so staff phones and room posters work. The guard
  // still rejects every non-private client, so LAN sharing starts on and a
  // fresh install needs no network step at all.
  enabled: true,
  port: DEFAULT_PORT,
  staff_port: DEFAULT_PORT,
  guest_port: 3030,
  staff_hostname: 'pms.hotel.nexuzy',
  guest_hostname: 'guest.hotel.nexuzy',
  local_domain: 'hotel.nexuzy',
  server_ip: '',
  dns_server_ip: '',
  // The adapter (Wi-Fi or Ethernet) the hotel chose for staff and guest URLs.
  // An empty value means "pick the best private adapter automatically".
  preferred_interface: '',
  automatic_health_check: true,
  // Set once the installer/startup has opened Windows Firewall for this runtime.
  firewall_auto_repair_done: false,
  firewall_auto_repair_signature: '',
  monitoring_interval_seconds: 30,
  https_enabled: false,
  allow_http_demo: true
};

let guestRuntime = { running: false, port: null, error: null };
// Whether the staff listener is actually serving TLS, and why it is not.
let secureRuntime = { active: false, error: null };

function setGuestRuntime(info) {
  guestRuntime = { running: false, port: null, error: null, ...info };
}

function stripHttpPrefix(value) {
  let text = String(value || '').trim().toLowerCase();
  if (text.startsWith('https://')) text = text.slice(8);
  else if (text.startsWith('http://')) text = text.slice(7);
  const slash = text.indexOf('/');
  return slash === -1 ? text : text.slice(0, slash);
}

function normalizeHostname(value, fallback) {
  const text = stripHttpPrefix(value);
  return text || fallback;
}

// Stored configs from earlier releases only have `port`. Normalize them once so
// every caller sees the same staff/guest hostnames and ports.
function normalizeConfig(config) {
  const raw = config || {};
  const next = { ...DEFAULT_CONFIG, ...raw };
  // An old saved config has only `port`; an explicit staff_port always wins.
  const staffSource = raw.staff_port !== undefined ? raw.staff_port : (raw.port !== undefined ? raw.port : DEFAULT_PORT);
  const staffPort = Number(staffSource) || DEFAULT_PORT;
  next.staff_port = staffPort;
  next.port = staffPort;
  next.guest_port = Number(next.guest_port) || 3030;
  next.staff_hostname = normalizeHostname(next.staff_hostname, DEFAULT_CONFIG.staff_hostname);
  next.guest_hostname = normalizeHostname(next.guest_hostname, DEFAULT_CONFIG.guest_hostname);
  next.local_domain = normalizeHostname(next.local_domain, DEFAULT_CONFIG.local_domain);
  next.preferred_interface = String(next.preferred_interface || '').trim();
  next.monitoring_interval_seconds = Math.min(600, Math.max(5, Number(next.monitoring_interval_seconds) || 30));
  return next;
}

let server = null;
let currentPort = null;
let cachedConfig = null;
let cacheAt = 0;
let cachedPrimaryAddress = null;
let cachedPrimaryAt = 0;

function stripIp(ip) {
  if (!ip) return '';
  const value = String(ip);
  return value.startsWith('::ffff:') ? value.slice(7) : value;
}

function isLoopback(ip) {
  const value = stripIp(ip);
  return value === '::1' || value === '127.0.0.1' || value.startsWith('127.');
}

function isPrivateIp(ip) {
  const value = stripIp(ip);
  if (isLoopback(value)) return true;
  if (/^10\./.test(value)) return true;
  if (/^192\.168\./.test(value)) return true;
  if (/^172\.(1[6-9]|2\d|3[0-1])\./.test(value)) return true;
  if (/^169\.254\./.test(value)) return true; // link-local
  // Carrier-grade NAT (100.64.0.0/10). Some ISP routers and phone hotspots
  // hand out these addresses on the LAN; they are not public internet.
  if (/^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(value)) return true;
  if (/^f[cd][0-9a-f]{2}:/i.test(value)) return true; // unique local IPv6
  if (/^fe80:/i.test(value)) return true; // IPv6 link-local
  return false;
}

// The network a device has to be on for a direct connection to work. Windows
// gives every adapter its own subnet; two routers on two subnets are two
// separate LANs even when both are cables from the same building.
function subnetOf(ip) {
  const value = stripIp(ip);
  const parts = value.split('.');
  if (parts.length !== 4) return value;
  return `${parts[0]}.${parts[1]}.${parts[2]}.*`;
}

// Live neighbours the operating system has already talked to on each adapter.
// They prove that a cable is attached to a real network and show the hotel
// which devices share the address printed on a QR card.
function arpPeers() {
  return new Promise((resolve) => {
    const command = process.platform === 'win32' ? 'arp' : 'ip';
    const args = process.platform === 'win32' ? ['-a'] : ['neigh'];
    execFile(command, args, { timeout: 4000, windowsHide: true }, (err, stdout) => {
      if (err) return resolve([]);
      const peers = [];
      let via = null;
      for (const raw of String(stdout || '').split(/\r?\n/)) {
        const line = raw.trim();
        const header = line.match(/^Interface:\s*(\d+\.\d+\.\d+\.\d+)/i);
        if (header) { via = header[1]; continue; }
        const win = line.match(/^(\d+\.\d+\.\d+\.\d+)\s+([0-9a-f]{2}(?:[\-:][0-9a-f]{2}){5})\s+(\S+)/i);
        if (!win) continue;
        const address = win[1];
        const mac = String(win[2]).replace(/:/g, '-').toLowerCase();
        if (/\.255$/.test(address) || /^22[34]\./.test(address) || /^239\./.test(address)) continue;
        if (mac === 'ff-ff-ff-ff-ff-ff' || /^01-00-5e/.test(mac)) continue;
        peers.push({ via, address, mac });
      }
      resolve(peers);
    });
  });
}

async function localPeers(addresses) {
  let peers = [];
  try { peers = await arpPeers(); } catch (err) { peers = []; }
  const byAdapter = new Map();
  for (const item of addresses || []) {
    const found = peers.filter(peer => peer.via === item.address);
    item.peer_count = found.length;
    item.peers = found.slice(0, 12).map(peer => ({ address: peer.address, mac: peer.mac }));
    byAdapter.set(item.address, item.peers);
  }
  return byAdapter;
}

function adapterScore(entry) {
  const name = String(entry.interface || '').toLowerCase();
  const address = String(entry.address || '');
  let score = 0;
  if (/wi-?fi|wlan|wireless|eth|ethernet|en0|en1/.test(name)) score += 20;
  if (/virtual|vbox|vmware|hyper-v|vethernet|docker|wsl|loopback|vpn|tailscale|zerotier|tap|tun/.test(name)) score -= 40;
  if (/^192\.168\./.test(address)) score += 6;
  else if (/^10\./.test(address)) score += 4;
  else if (/^172\./.test(address)) score += 2;
  if (/^169\.254\./.test(address)) score -= 20;
  return score;
}

function lanAddresses() {
  const interfaces = os.networkInterfaces();
  const addresses = [];
  for (const [name, entries] of Object.entries(interfaces)) {
    for (const entry of entries || []) {
      if (entry.family !== 'IPv4' || entry.internal) continue;
      if (!isPrivateIp(entry.address)) continue;
      addresses.push({
        interface: name,
        address: entry.address,
        subnet: subnetOf(entry.address),
        score: adapterScore({ interface: name, address: entry.address })
      });
    }
  }
  return addresses.sort((a, b) => b.score - a.score || a.interface.localeCompare(b.interface));
}

// Finds the address Windows/Linux would use for the default route. This avoids
// advertising an unrelated Ethernet adapter when the staff devices are on Wi-Fi.
function primaryLanAddress() {
  // Re-detect often so switching routers or adapters does not keep advertising
  // an address that no longer belongs to this computer.
  if (cachedPrimaryAddress && Date.now() - cachedPrimaryAt < 8000) return Promise.resolve(cachedPrimaryAddress);
  return new Promise((resolve) => {
    const socket = dgram.createSocket('udp4');
    let settled = false;
    const finish = (address) => {
      if (settled) return;
      settled = true;
      try { socket.close(); } catch (err) { /* already closed */ }
      cachedPrimaryAddress = address || null;
      cachedPrimaryAt = Date.now();
      resolve(cachedPrimaryAddress);
    };
    socket.once('error', () => finish(null));
    socket.connect(53, '8.8.8.8', () => {
      try { finish(socket.address().address); } catch (err) { finish(null); }
    });
    setTimeout(() => finish(null), 800).unref();
  });
}

// Which adapters own a default route. An "Unidentified network", a spare switch
// port or a leftover static address has an IP but no gateway: phones attached to
// it can never reach this computer, so it must not win over the live LAN.
let cachedGateways = null;
let cachedGatewaysAt = 0;

function defaultGatewayAliases() {
  if (cachedGateways !== null && Date.now() - cachedGatewaysAt < 15000) return Promise.resolve(cachedGateways);
  return new Promise((resolve) => {
    const finish = (aliases) => {
      cachedGateways = aliases;
      cachedGatewaysAt = Date.now();
      resolve(aliases);
    };
    if (process.platform !== 'win32') return finish(null);
    execFile(
      'powershell',
      ['-NoProfile', '-NonInteractive', '-Command',
        "Get-NetRoute -DestinationPrefix '0.0.0.0/0' -ErrorAction SilentlyContinue | ForEach-Object { $_.InterfaceAlias }"],
      { timeout: 4000, windowsHide: true },
      (err, stdout) => {
        if (err) return finish(null);
        const aliases = String(stdout || '').split(/\r?\n/).map(line => line.trim().toLowerCase()).filter(Boolean);
        finish(aliases.length ? new Set(aliases) : null);
      }
    );
  });
}

async function getConfig(force = false) {
  const now = Date.now();
  if (!force && cachedConfig && now - cacheAt < 3000) return cachedConfig;
  let config = { ...DEFAULT_CONFIG };
  try {
    const row = await db.get("SELECT setting_value FROM system_settings WHERE setting_key = 'lan_config'");
    if (row) config = { ...config, ...JSON.parse(row.setting_value) };
  } catch (err) {
    // Settings table unavailable during very early startup: fall back to defaults.
  }
  cachedConfig = normalizeConfig(config);
  cacheAt = now;
  return cachedConfig;
}

async function saveConfig(updates) {
  const config = normalizeConfig({ ...(await getConfig(true)), ...updates });
  await db.run(
    `INSERT OR REPLACE INTO system_settings (setting_key, setting_value, updated_at)
     VALUES ('lan_config', ?, CURRENT_TIMESTAMP)`,
    [JSON.stringify(config)]
  );
  cachedConfig = config;
  cacheAt = Date.now();
  return config;
}

// A self-signed certificate covering this computer's current addresses. When it
// cannot be created the caller keeps serving HTTP and says so, instead of
// taking the staff screens offline.
function secureOptions(config) {
  try {
    const loaded = tlsCert.loadSecureContext({
      commonName: config.staff_hostname || 'Nexuzy PMS',
      organization: 'Nexuzy PMS',
      extraNames: [config.staff_hostname, config.server_ip, config.dns_server_ip].filter(Boolean)
    });
    if (!loaded) throw new Error('The certificate could not be created.');
    secureRuntime = { active: true, error: null };
    return { key: loaded.key, cert: loaded.cert };
  } catch (err) {
    secureRuntime = { active: false, error: err.message };
    console.error(`HTTPS is enabled but the certificate is unavailable: ${err.message}. Continuing on HTTP.`);
    return null;
  }
}

function bindServer(app, port, host, secure) {
  return new Promise((resolve, reject) => {
    const candidate = secure
      ? https.createServer({ key: secure.key, cert: secure.cert }, app)
      : http.createServer(app);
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
    if (host) candidate.listen(port, host);
    else candidate.listen(port);
  });
}

// Bind dual-stack where the operating system supports it so an IPv6-only router
// still reaches the app. Fall back to IPv4 when IPv6 is unavailable.
async function listen(app, port, secure) {
  try {
    return await bindServer(app, port, '::', secure);
  } catch (err) {
    if (!['EAFNOSUPPORT', 'EADDRNOTAVAIL', 'ERR_INVALID_ARG_VALUE', 'EINVAL'].includes(err.code)) throw err;
    return bindServer(app, port, '0.0.0.0', secure);
  }
}

function closeServer(target) {
  return new Promise((resolve) => {
    if (!target) return resolve();
    target.close(() => resolve());
    // Do not wait forever for idle keep-alive sockets from tablets.
    setTimeout(() => {
      try { target.closeAllConnections && target.closeAllConnections(); } catch (err) { /* ignore */ }
      resolve();
    }, 3000).unref();
  });
}

async function start(app, portOverride) {
  const config = await getConfig(true);
  const port = Number(portOverride || config.staff_port || config.port || DEFAULT_PORT);
  let secure = null;
  if (config.https_enabled) secure = secureOptions(config);
  else secureRuntime = { active: false, error: null };
  server = await listen(app, port, secure);
  currentPort = port;
  return { port, addresses: lanAddresses(), https: Boolean(secure) };
}

function getPort() {
  return currentPort;
}

// What the LAN panel needs to describe encryption truthfully.
function httpsStatus() {
  return {
    enabled: Boolean(cachedConfig && cachedConfig.https_enabled),
    active: Boolean(secureRuntime.active),
    error: secureRuntime.error,
    certificate: tlsCert.certificateInfo()
  };
}

async function restartOnPort(app, port) {
  if (!server) return start(app, port);
  const config = await getConfig(true);
  let secure = null;
  if (config.https_enabled) secure = secureOptions(config);
  else secureRuntime = { active: false, error: null };
  const previous = currentPort;
  server.close();
  try {
    const next = await listen(app, port, secure);
    server = next;
    currentPort = port;
  } catch (err) {
    // Never silently move the port: restore the previous working listener and
    // surface the conflict so the displayed URL remains truthful.
    server = await listen(app, previous, secure);
    currentPort = previous;
    if (err.code === 'EADDRINUSE') {
      const conflict = new Error(`Port ${port} is already in use. The server remains on port ${previous}.`);
      conflict.code = 'PORT_IN_USE';
      throw conflict;
    }
    throw err;
  }
  return { port: currentPort, addresses: lanAddresses() };
}

async function stop() {
  await closeServer(server);
  server = null;
  currentPort = null;
}

async function status() {
  const config = await getConfig();
  const hostname = os.hostname();
  const addresses = lanAddresses();
  const port = currentPort || config.staff_port || config.port || DEFAULT_PORT;
  // The guest portal is a separate listener. Advertising its address with the
  // staff port sends guests to a port that serves no room page at all.
  const guestPort = (guestRuntime.running && Number(guestRuntime.port)) || Number(config.guest_port) || 3030;
  const routeAddress = await primaryLanAddress();
  const gateways = await defaultGatewayAliases();
  // An adapter can hold a private address and still be unreachable: Windows
  // calls it "Unidentified network" when it has no gateway/DHCP, and a spare
  // Ethernet port or a stale static address does the same. Mark each adapter so
  // a dead network never becomes the staff URL or the printed room QR.
  for (const item of addresses) {
    item.has_gateway = gateways ? gateways.has(String(item.interface || '').toLowerCase()) : true;
  }
  await localPeers(addresses);
  const routed = addresses.find(a => a.address === routeAddress && a.score >= 0 && a.has_gateway);
  // Prefer the address the administrator already pointed the router/DNS at, so
  // hostnames, QR codes and the LAN URL all describe one and the same network.
  // A laptop with Wi-Fi and a USB tether otherwise advertises the wrong subnet.
  const configuredAddresses = [config.server_ip, config.dns_server_ip]
    .map(value => String(value || '').trim())
    .filter(Boolean);
  const configuredPrimary = addresses.find(a => configuredAddresses.includes(a.address) && a.has_gateway);
  // An explicitly chosen Wi-Fi/Ethernet adapter wins when it is a live network;
  // a saved choice on a network with no gateway is ignored and reported, so the
  // hotel is never stuck on a dead adapter after a cable or router change.
  const preferredAdapter = addresses.find(a => config.preferred_interface && a.interface === config.preferred_interface);
  // An explicit choice always wins, even without a default gateway. A second
  // router or switch cabled to this computer hands out an address that its own
  // devices reach directly over that cable, so hiding it is what made staff and
  // room QR codes fail for every device behind the second router.
  const usablePreferred = preferredAdapter || null;
  // Automatic workflow: follow the network that real devices are using. The
  // ARP table shows which adapter phones have actually reached, so an adapter
  // with live peers wins over a faster-sounding adapter with no clients. When
  // the hotel has only Ethernet (or only Wi-Fi), that single adapter is used
  // even without a default gateway.
  // Phones on a second router may be visible in ARP on an adapter that has no
  // default gateway. Prefer the adapter with real clients even when the
  // internet default route stays on the Ethernet adapter.
  // Never let a virtual adapter (Hyper-V, WSL, Docker, VPN) become the staff or
  // guest QR address just because it has ARP entries. A real Wi-Fi/Ethernet
  // adapter has score >= 0.
  const realAdapters = addresses.filter(a => Number(a.score) >= 0);
  const liveWithPeers = realAdapters
    .filter(a => (a.peer_count || 0) > 0)
    .sort((a, b) => (b.peer_count || 0) - (a.peer_count || 0)
      || Number(b.has_gateway !== false) - Number(a.has_gateway !== false)
      || (b.score || 0) - (a.score || 0));
  const gatewayAdapters = realAdapters
    .filter(a => a.has_gateway !== false)
    .sort((a, b) => (b.score || 0) - (a.score || 0));
  const primary = usablePreferred
    || configuredPrimary
    || liveWithPeers[0]
    || (routed && realAdapters.some(a => a.address === routed.address && a.has_gateway !== false) ? routed : null)
    || gatewayAdapters[0]
    || addresses.filter(a => (a.peer_count || 0) > 0).sort((a, b) => (b.peer_count || 0) - (a.peer_count || 0) || (b.score || 0) - (a.score || 0))[0]
    || addresses.filter(a => a.has_gateway !== false).sort((a, b) => (b.score || 0) - (a.score || 0))[0]
    || addresses[0]
    || null;
  const subnets = [...new Set(addresses.map(a => a.subnet))];
  // One entry per network, so the panel can say who reaches which address.
  const subnetGroups = [];
  for (const item of addresses) {
    let group = subnetGroups.find(entry => entry.subnet === item.subnet);
    if (!group) {
      group = { subnet: item.subnet, has_gateway: false, addresses: [] };
      subnetGroups.push(group);
    }
    group.addresses.push({
      interface: item.interface,
      address: item.address,
      has_gateway: item.has_gateway !== false,
      peer_count: item.peer_count || 0
    });
    group.peer_count = (group.peer_count || 0) + (item.peer_count || 0);
    if (item.has_gateway !== false) group.has_gateway = true;
  }
  for (const group of subnetGroups) {
    group.note = group.has_gateway
      ? `Devices on ${group.subnet} reach this computer normally.`
      : `No default gateway on ${group.subnet}: this is a second router or switch cabled to this computer. Devices connected to that router reach ${group.addresses[0].address} directly; devices on another subnet do not.`;
    if (group.peer_count === 0) {
      group.note += ' No other device has answered on this cable yet, so the link may be unplugged or the router may be off.';
    }
  }
  // Staff URLs follow the live listener: on HTTPS a printed http:// link would
  // land on a TLS port and fail.
  const scheme = secureRuntime.active ? 'https' : 'http';
  const url = primary ? `${scheme}://${primary.address}:${port}` : `${scheme}://localhost:${port}`;
  const lanUrls = addresses.map(a => ({
    interface: a.interface,
    address: a.address,
    url: `${scheme}://${a.address}:${port}`
  }));
  const guestLanUrls = addresses.map(a => ({
    interface: a.interface,
    address: a.address,
    url: `http://${a.address}:${guestPort}`
  }));

  let activeSessions = 0;
  try {
    const row = await db.get('SELECT COUNT(*) AS count FROM lan_sessions WHERE is_active = 1');
    activeSessions = Number(row.count || 0);
  } catch (err) { /* session table may not exist during migration */ }

  return {
    enabled: Boolean(config.enabled),
    port,
    staff_port: port,
    guest_port: config.guest_port,
    staff_hostname: config.staff_hostname,
    guest_hostname: config.guest_hostname,
    local_domain: config.local_domain,
    // Report an address this computer owns even when the saved one is stale
    // (a changed DHCP lease must not leave a dead URL in the panel).
    server_ip: primary ? primary.address : '',
    dns_server_ip: addresses.some(a => a.address === config.dns_server_ip)
      ? config.dns_server_ip
      : (primary ? primary.address : ''),
    configured_server_ip: config.server_ip || '',
    preferred_interface: config.preferred_interface || '',
    staff_url: `${scheme}://${config.staff_hostname}:${port}`,
    staff_lan_url: primary ? `${scheme}://${primary.address}:${port}` : null,
    guest_url: guestRuntime.running ? `http://${config.guest_hostname}:${guestPort}` : null,
    guest_ip_url: primary ? `http://${primary.address}:${guestPort}` : null,
    guest_port_live: guestPort,
    guest_running: Boolean(guestRuntime.running),
    guest_service: guestRuntime,
    automatic_health_check: Boolean(config.automatic_health_check),
    monitoring_interval_seconds: config.monitoring_interval_seconds,
    bind_address: '0.0.0.0 / ::',
    configured_port: config.staff_port,
    host_name: hostname,
    primary_address: primary ? primary.address : null,
    subnets,
    addresses,
    lan_urls: lanUrls,
    lan_url: url,
    guest_lan_url: primary ? `http://${primary.address}:${guestPort}` : null,
    guest_lan_urls: guestLanUrls,
    // One row per adapter: a hotel computer on two private networks must offer
    // a QR/URL for the network each phone is actually connected to.
    connect_urls: addresses.map(a => ({
      interface: a.interface,
      address: a.address,
      subnet: a.subnet,
      has_gateway: a.has_gateway !== false,
      staff_url: `${scheme}://${a.address}:${port}`,
      guest_url: `http://${a.address}:${guestPort}`,
      peer_count: a.peer_count || 0,
      peers: a.peers || [],
      note: a.has_gateway !== false
        ? `Hotel network — devices on ${a.subnet} reach this address.`
        : `Second router or switch (no gateway) — devices connected to ${a.subnet} reach this address directly; devices on another subnet cannot.`
    })),
    subnet_groups: subnetGroups,
    multi_router: {
      detected: subnetGroups.length > 1,
      groups: subnetGroups,
      guidance: subnetGroups.length > 1
        ? [
          `This computer is on ${subnetGroups.length} networks: ${subnetGroups.map(group => group.subnet).join(', ')}. Nexuzy PMS picks the network with live devices automatically and shows a QR card for every network.`,
          'A phone can open only the address of the network it is connected to. Scan the QR card for the Wi-Fi the phone uses, or set every extra router to Access Point / bridge mode with DHCP and NAT off so one network and one QR work everywhere. Switches can stay as they are.',
          `If an extra router must stay a router, allow it to reach ${primary ? primary.address : 'this computer'} (a static route or a LAN-to-LAN forward of the staff and guest ports) — never forward these ports from the internet.`,
          'Turn off AP/client isolation and guest-network isolation on every router and access point; otherwise wireless devices cannot reach the PMS at all.'
        ]
        : []
    },
    hostname_note: 'The hotel.nexuzy names resolve only on devices that use this computer as their DNS server. Phones on the normal router DNS must use the IP URL above.',
    local_url: `${scheme}://localhost:${port}`,
    security_mode: secureRuntime.active ? 'https' : 'http_demo',
    https_enabled: Boolean(config.https_enabled),
    https_active: Boolean(secureRuntime.active),
    https_error: secureRuntime.error,
    https_available: true,
    https_certificate: tlsCert.certificateInfo(),
    active_sessions: activeSessions,
    warnings: [
      ...(config.enabled && !config.https_enabled
        ? ['LAN sharing is using plain HTTP. Passwords and session data are not encrypted in transit. Use only on a trusted private network.']
        : []),
      ...(config.enabled
        ? ['Do not forward this port from your router. Nexuzy PMS must stay on the private network.']
        : []),
      ...(preferredAdapter && !preferredAdapter.has_gateway
        ? [`${preferredAdapter.interface} (${preferredAdapter.address}) has no default gateway and is used on purpose: it is cabled to a second router or switch, and devices on that network reach it directly. Devices on any other network must scan the QR card for their own address.`]
        : []),
      ...(subnets.length > 1
        ? [`This computer is on ${subnets.length} private networks (${subnets.join(', ')}). Nexuzy PMS follows the live network automatically. A device can open only the address of the network it is connected to, so putting the second router in Access Point/bridge mode (DHCP and NAT off) makes one address and one QR work everywhere at the same time.`]
        : [])
    ],
    notes: [
      'Guest Wi-Fi isolation, VLAN separation, different subnets or host firewall rules can block devices from connecting.',
      'Remote devices cannot connect while the host is shut down, asleep, disconnected, or the server is stopped.'
    ]
  };
}

async function httpProbe(url, timeoutMs = 1800) {
  // Only this computer or the private hotel LAN is probed. The host name is
  // resolved once, every address is checked, and the socket is opened to the
  // checked address itself (not to the name again). A public address is refused
  // so this helper can never be used to reach the internet.
  let parsed;
  try { parsed = new URL(String(url || '')); } catch (err) {
    return { ok: false, error: 'invalid-url' };
  }
  if (!['http:', 'https:'].includes(parsed.protocol)) {
    return { ok: false, error: 'invalid-scheme' };
  }
  const rawHost = parsed.hostname.replace(/^\[|\]$/g, '');
  let addresses;
  if (net.isIP(rawHost)) {
    addresses = [rawHost];
  } else if (rawHost.toLowerCase() === 'localhost') {
    addresses = ['127.0.0.1'];
  } else {
    try {
      const rows = await dnsPromises.lookup(rawHost, { all: true, verbatim: true });
      addresses = (rows || []).map(row => row.address);
    } catch (err) {
      return { ok: false, error: 'dns-failed' };
    }
  }
  if (!addresses.length) return { ok: false, error: 'dns-failed' };
  for (const address of addresses) {
    if (!isPrivateIp(address)) return { ok: false, error: 'address-not-allowed' };
  }
  const address = addresses[0];
  return new Promise((resolve) => {
    let settled = false;
    const finish = (value) => { if (!settled) { settled = true; resolve(value); } };
    const transport = parsed.protocol === 'https:' ? https : http;
    const options = {
      host: address,
      port: Number(parsed.port) || (parsed.protocol === 'https:' ? 443 : 80),
      path: `${parsed.pathname || '/'}${parsed.search || ''}`,
      method: 'GET',
      headers: { Host: parsed.host },
      timeout: timeoutMs
    };
    // SNI (TLS server name) must be a host name, not an IP address.
    if (parsed.protocol === 'https:' && !net.isIP(rawHost)) options.servername = rawHost;
    // A probe to this computer's own HTTPS listener must trust the generated
    // local certificate, otherwise every https probe fails as "self-signed".
    if (parsed.protocol === 'https:') {
      try { options.ca = fs.readFileSync(tlsCert.CERT_FILE); } catch (err) { /* system store */ }
    }
    const request = transport.request(options, (response) => {
      const status = response.statusCode;
      response.destroy();
      finish({ ok: status >= 200 && status < 500, status });
    });
    request.setTimeout(timeoutMs, () => {
      request.destroy();
      finish({ ok: false, error: 'timeout' });
    });
    request.on('error', (err) => {
      finish({ ok: false, error: err.code || err.message });
    });
    request.end();
  });
}

function normalizeProgram(value) {
  return String(value || '').trim().replace(/\//g, '\\').toLowerCase();
}

// Every enabled inbound allow rule: which program it opens and which ports. A
// rule that points at a different node.exe (for example the system Node.js
// install) does NOT open the bundled runtime this app runs, which is the most
// common reason phones cannot connect while the same URL works locally.
function inboundAllowRules(execPath) {
  if (process.platform !== 'win32') return Promise.resolve(null);
  const quote = value => `'${String(value).replace(/'/g, "''")}'`;
  const command = [
    `$p = ${quote(execPath)};`,
    '$rules = @();',
    '$rules += Get-NetFirewallApplicationFilter -Program $p -ErrorAction SilentlyContinue | Get-NetFirewallRule -ErrorAction SilentlyContinue;',
    "$rules += Get-NetFirewallRule -DisplayName 'Nexuzy PMS*' -ErrorAction SilentlyContinue;",
    '$rules | Sort-Object InstanceID -Unique | ForEach-Object {',
    '  if ($_.Direction -ne "Inbound" -or $_.Enabled -ne "True" -or $_.Action -ne "Allow") { return }',
    '  $app = ($_ | Get-NetFirewallApplicationFilter).Program;',
    '  $port = ($_ | Get-NetFirewallPortFilter).LocalPort;',
    "  $_.DisplayName + '|' + $app + '|' + $_.Profile + '|' + $port }",
  ].join(' ');
  return new Promise((resolve) => {
    execFile('powershell', ['-NoProfile', '-NonInteractive', '-Command', command], { timeout: 9000, windowsHide: true }, (err, stdout) => {
      if (err) return resolve(null);
      const rules = String(stdout || '').split(/\r?\n/).map(line => line.trim()).filter(Boolean).map((line) => {
        const [displayName, program, profile, port] = line.split('|');
        return { displayName, program: program || '', profile: profile || '', port: port || '' };
      });
      resolve(rules);
    });
  });
}

async function firewallStatus(ports = []) {
  if (process.platform !== 'win32') {
    return { supported: false, present: null, covers_app: null, note: 'Windows firewall check applies only to Windows hosts.' };
  }
  const rules = await inboundAllowRules(process.execPath);
  if (!rules) {
    return {
      supported: true,
      present: null,
      covers_app: null,
      enabled: null,
      needs_repair: null,
      exec_path: process.execPath,
      note: 'Windows Firewall rules could not be read. Run enable-lan-firewall.bat as Administrator once.'
    };
  }
  const execPath = normalizeProgram(process.execPath);
  const wantedPorts = [...new Set(ports.map(Number).filter(p => Number.isInteger(p) && p > 0))];
  const apps = rules.map(rule => normalizeProgram(rule.program)).filter(Boolean);
  // A rule only opens a program when its Program is exactly the executable this
  // process runs. A rule for another node.exe (the system Node.js install) does
  // NOT open the bundled runtime, which is the most common reason phones fail
  // while the same URL still works on the host computer.
  const portCovered = (rule) => {
    const covered = String(rule.port || '').split(',').map(value => value.trim().toLowerCase()).filter(Boolean);
    if (!covered.length) return false;
    if (covered.includes('any')) return true;
    if (!wantedPorts.length) return false;
    return wantedPorts.every(port => covered.includes(String(port)));
  };
  const runtimeRules = rules.filter(rule => normalizeProgram(rule.program) === execPath);
  // A program rule for this node.exe only covers the app when it also opens
  // every port the app listens on. An old rule that opens one port leaves the
  // guest portal or the TLS port blocked even though a rule exists.
  const programRule = runtimeRules.find(rule => portCovered(rule)) || null;
  const partialProgramRule = runtimeRules.find(rule => !portCovered(rule)) || null;
  // A port rule has no program path (Windows stores it as an empty/any program).
  const portRule = rules.find((rule) => {
    const program = normalizeProgram(rule.program);
    if (program && program !== '*' && program !== 'any') return false;
    return portCovered(rule);
  }) || null;
  const covering = programRule || portRule || null;
  const wrongProgramSignatures = [...new Set(rules
    .map(rule => rule.program)
    .filter((program) => {
      const value = normalizeProgram(program);
      return value && value !== execPath && value !== 'any' && value !== '*'; // port rules have no program
    }))].slice(0, 10);
  const coveredPorts = wantedPorts.filter(port => {
    const sources = [programRule, portRule].filter(Boolean);
    return sources.some((source) => {
      const covered = String(source.port || '').split(',').map(value => value.trim().toLowerCase());
      return covered.includes('any') || covered.includes(String(port));
    });
  });
  let note;
  if (programRule) {
    note = `Windows Firewall allows ${programRule.displayName} inbound (profiles: ${programRule.profile || 'Any'}), and that rule targets the node.exe this PMS is running. Phones on the private network can connect.`;
  } else if (partialProgramRule) {
    note = `Windows Firewall rule "${partialProgramRule.displayName}" targets this PMS node.exe but does not open all app ports (${wantedPorts.length ? wantedPorts.join(', ') : 'app ports'}). Some phones or the guest portal may stay blocked; run the repair (Administrator prompt) or enable-lan-firewall.bat.`;
  } else if (portRule) {
    note = `No rule names this node.exe, but the port rule "${portRule.displayName}" opens ${wantedPorts.length ? wantedPorts.join(', ') : 'the app ports'} for every program. Phones on the private network can connect.`;
  } else if (wrongProgramSignatures.length) {
    note = `Windows Firewall only has a rule for ${wrongProgramSignatures[0]}, which is NOT the node.exe this PMS runs (${process.execPath}). Every phone is blocked even on the right Wi-Fi; run the repair (Administrator prompt) or enable-lan-firewall.bat.`;
  } else {
    note = 'Windows Firewall has no inbound rule for the node.exe this PMS is running or for its ports. Every phone is blocked even on the right Wi-Fi; run the repair (Administrator prompt) or enable-lan-firewall.bat.';
  }
  return {
    supported: true,
    present: Boolean(programRule) || apps.some(Boolean),
    enabled: Boolean(covering),
    covers_app: Boolean(covering),
    matches_runtime: runtimeRules.length > 0,
    partial_program_rule: partialProgramRule ? { name: partialProgramRule.displayName, ports: String(partialProgramRule.port || '').split(',').map(v => v.trim()).filter(Boolean) } : null,
    port_rule: portRule ? { name: portRule.displayName, ports: String(portRule.port || '').split(',').map(v => v.trim()).filter(Boolean) } : null,
    ports_covered: coveredPorts,
    wrong_program_rules: wrongProgramSignatures,
    exec_path: process.execPath,
    rule_name: covering ? covering.displayName : null,
    programs: [...new Set(apps)].slice(0, 20),
    needs_repair: !covering,
    note
  };
}

// Called at startup. A fresh install must not need a manual firewall step, so
// when nothing covers this runtime the app opens the Administrator prompt once
// and records that it did. A declined prompt is reported, never retried in a
// loop, and the panel keeps the one-click button.
async function ensureFirewall(ports = []) {
  const config = await getConfig(true);
  const firewall = await firewallStatus(ports);
  if (!firewall.supported || firewall.covers_app !== false) return { attempted: false, firewall };
  // Retry automatically after an update when the runtime path or ports change;
  // a stored rule for an older node.exe silently blocks every phone.
  const signature = `${process.execPath}|${[...new Set(ports.map(Number).filter(Boolean))].sort((a, b) => a - b).join(',')}`;
  if (config.firewall_auto_repair_done && config.firewall_auto_repair_signature === signature) {
    return { attempted: false, firewall, skipped: 'already_attempted' };
  }
  try {
    const result = await repairFirewall(ports);
    await saveConfig({ firewall_auto_repair_done: true, firewall_auto_repair_signature: signature });
    return { attempted: true, firewall, result };
  } catch (err) {
    await saveConfig({ firewall_auto_repair_done: true, firewall_auto_repair_signature: signature });
    return { attempted: true, firewall, error: err.message };
  }
}

// Runs the bundled firewall script with a normal UAC prompt. The script rebuilds
// the rule against the node.exe that is actually serving this PMS.
function repairFirewall(ports = []) {
  if (process.platform !== 'win32') {
    return Promise.reject(new Error('Windows firewall repair applies only to Windows hosts.'));
  }
  const script = path.join(__dirname, '..', '..', '..', 'scripts', 'enable-lan-firewall.ps1');
  if (!fs.existsSync(script)) {
    return Promise.reject(new Error('The firewall script was not found. Reinstall Nexuzy PMS or run enable-lan-firewall.bat as Administrator.'));
  }
  const quote = value => `'${String(value).replace(/'/g, "''")}'`;
  const numbers = [...new Set(ports.map(Number).filter(port => Number.isInteger(port) && port >= 1024 && port <= 65535))];
  const portArgs = numbers.length
    ? `,'-StaffPort',${quote(numbers[0])}${numbers[1] ? `,'-GuestPort',${quote(numbers[1])}` : ''}`
    : '';
  const command = `Start-Process -FilePath 'powershell.exe' -Verb RunAs -ArgumentList '-NoProfile','-ExecutionPolicy','Bypass','-File',${quote(script)}${portArgs}`;
  return new Promise((resolve, reject) => {
    execFile('powershell', ['-NoProfile', '-NonInteractive', '-Command', command], { timeout: 20000, windowsHide: true }, (err) => {
      if (err) {
        reject(new Error(`Windows did not start the firewall repair. Approve the Administrator prompt and try again. (${err.message})`));
        return;
      }
      resolve({
        started: true,
        script,
        message: 'Approve the Windows Administrator prompt that just opened. The rule is rebuilt for the node.exe this PMS runs; reload Settings afterwards.'
      });
    });
  });
}

async function networkProfiles() {
  if (process.platform !== 'win32') return [];
  return new Promise((resolve) => {
    const command = "Get-NetConnectionProfile | ForEach-Object { $_.Name + '|' + $_.NetworkCategory }";
    execFile('powershell', ['-NoProfile', '-NonInteractive', '-Command', command], { timeout: 5000, windowsHide: true }, (err, stdout) => {
      if (err) return resolve([]);
      const profiles = String(stdout || '').split(/\r?\n/).map(line => line.trim()).filter(Boolean).map(line => {
        const [name, category] = line.split('|');
        return { name, category };
      });
      resolve(profiles);
    });
  });
}

async function diagnostics() {
  const current = await status();
  const localProbe = await httpProbe(`${current.local_url}/api/health`);
  const lanProbe = current.addresses.length ? await httpProbe(`${current.lan_url}/api/health`) : { ok: false, error: 'NO_PRIVATE_ADDRESS' };
  // Probe every adapter, not just the advertised one: this proves the listener
  // also answers on a second router's cable.
  const probeScheme = current.https_active || current.security_mode === 'https' ? 'https' : 'http';
  const addressProbes = await Promise.all((current.addresses || []).map(async (item) => {
    const probe = await httpProbe(`${probeScheme}://${item.address}:${current.staff_port || current.port}/api/health`);
    return {
      interface: item.interface,
      address: item.address,
      subnet: item.subnet,
      has_gateway: item.has_gateway !== false,
      ok: probe.ok,
      status: probe.status || null,
      error: probe.error || null
    };
  }));
  const guestProbe = current.guest_service && current.guest_service.running
    ? await httpProbe(`http://127.0.0.1:${current.guest_service.port}/`)
    : { ok: false, error: 'GUEST_SERVICE_NOT_RUNNING' };
  const dns = require('dns').promises;
  let staffHost = { ok: false, addresses: [], error: null };
  let guestHost = { ok: false, addresses: [], error: null };
  try {
    staffHost.addresses = await dns.resolve4(current.staff_hostname);
    staffHost.ok = staffHost.addresses.length > 0;
  } catch (err) { staffHost.error = err.code || err.message; }
  try {
    guestHost.addresses = await dns.resolve4(current.guest_hostname);
    guestHost.ok = guestHost.addresses.length > 0;
  } catch (err) { guestHost.error = err.code || err.message; }
  const firewall = await firewallStatus([current.staff_port, current.guest_port_live]);
  const profiles = await networkProfiles();

  // Per-network summary for the LAN Manager. It separates what is proven
  // (detected, listener answering) from what only a real guest phone can prove
  // (reachability from that network).
  let qrFlags = {};
  try {
    qrFlags = await db.get('SELECT room_qr_enabled, guest_portal_enabled FROM properties LIMIT 1') || {};
  } catch (err) { qrFlags = {}; }
  const guestRunning = Boolean(current.guest_service && current.guest_service.running);
  const networks = addressProbes.map(item => {
    const address = String(item.address || '');
    const printable = isPrivateIp(address) && !isLoopback(address) && !address.startsWith('169.254.');
    const qrAvailable = Boolean(current.enabled && guestRunning && printable
      && Number(qrFlags.room_qr_enabled) === 1 && Number(qrFlags.guest_portal_enabled) === 1);
    const routing = item.has_gateway
      ? `Default gateway present on ${item.subnet}. Devices on this subnet can use the URL if the router and Wi-Fi allow client-to-client traffic.`
      : `No default gateway on ${item.subnet}: this looks like a second router or switch. Devices cabled to it can use the URL; devices on another subnet cannot.`;
    return {
      interface: item.interface,
      address,
      subnet: item.subnet,
      has_gateway: item.has_gateway,
      peer_count: ((current.connect_urls || []).find(row => row.address === address) || {}).peer_count || 0,
      staff_url: `${current.https_active ? 'https' : 'http'}://${address}:${current.staff_port || current.port}`,
      guest_url: `http://${address}:${current.guest_port_live}`,
      guest_listener: guestRunning,
      server_listening: item.ok,
      firewall_configured: !firewall.supported ? null : Boolean(firewall.present && firewall.enabled),
      qr_available: qrAvailable,
      guest_verified: false,
      status: item.ok ? 'detected · listener answers' : 'detected · listener did not answer',
      routing,
      explanation: qrAvailable
        ? 'Print or scan this network’s QR code. Only a phone on this network can confirm guest access.'
        : (Number(qrFlags.room_qr_enabled) !== 1 || Number(qrFlags.guest_portal_enabled) !== 1
          ? 'QR codes are off because Room QR or the Guest Portal is disabled in settings.'
          : (guestRunning ? 'No printable QR address: the address is not a private LAN address.' : 'The guest listener is not running, so no guest QR code can be generated for this network.'))
    };
  });

  return {
    ...current,
    firewall,
    network_profiles: profiles,
    networks,
    guest_verified: false,
    guest_verification_note: 'Guest device reachability is not tested by this check. Open the guest URL from a phone connected to the network shown. A local health check only proves that the server listens on its own address.',
    firewall_script: process.platform === 'win32' ? 'enable-lan-firewall.bat' : null,
    hostnames: { staff: staffHost, guest: guestHost },
    probes: { local: localProbe, lan_url: lanProbe, guest: guestProbe, by_address: addressProbes },
    checks: [
      {
        key: 'enabled',
        ok: current.enabled,
        label: 'LAN sharing is enabled',
        detail: current.enabled ? 'Private-network devices are allowed to sign in.' : 'Enable it under Settings > Local Network.'
      },
      {
        key: 'address',
        ok: current.addresses.length > 0,
        label: 'A private LAN address is available',
        detail: current.addresses.length ? current.addresses.map(a => a.address).join(', ') : 'Connect this computer to Wi-Fi or Ethernet.'
      },
      {
        key: 'per_address',
        ok: addressProbes.length > 0 && addressProbes.every(item => item.ok),
        label: 'The server answers on every detected network',
        detail: addressProbes.length
          ? addressProbes.map(item => `${item.address} (${item.subnet}${item.has_gateway ? '' : ', no gateway'}): ${item.ok ? `HTTP ${item.status}` : (item.error || 'no answer')}`).join(' · ')
          : 'No private address detected'
      },
      {
        key: 'listener',
        ok: localProbe.ok,
        label: 'The PMS server is responding on this computer',
        detail: localProbe.ok ? `HTTP ${localProbe.status}` : `Failed: ${localProbe.error || 'unknown error'}`
      },
      {
        key: 'lan_url',
        ok: lanProbe.ok && lanProbe.status !== 403,
        label: 'The LAN URL reaches the PMS server',
        detail: lanProbe.ok ? `HTTP ${lanProbe.status}` : `Failed: ${lanProbe.error || 'unknown error'} (enable LAN sharing first)`
      },
      {
        key: 'guest_port',
        ok: guestProbe.ok,
        label: 'The guest portal is responding',
        detail: guestProbe.ok ? `HTTP ${guestProbe.status} on port ${current.guest_service.port}` : `Failed: ${guestProbe.error || 'unknown error'}`
      },
      {
        key: 'staff_url',
        ok: Boolean(current.staff_lan_url),
        label: 'Auto-detected staff URL',
        detail: current.staff_lan_url || 'No private LAN address detected. Connect this computer to the hotel Wi-Fi or Ethernet.'
      },
      {
        key: 'guest_qr_url',
        ok: Boolean(current.guest_ip_url && current.guest_running),
        label: 'Auto-detected room QR base URL',
        detail: current.guest_ip_url
          ? `${current.guest_ip_url}${current.guest_running ? '' : ' (guest listener is not running)'}`
          : 'No private LAN address detected. Connect this computer to the hotel Wi-Fi or Ethernet.'
      },
      {
        key: 'staff_hostname',
        // Optional local name: do not show a red failure while the LAN IP URL
        // works. Phones on normal router DNS use the detected IP URL.
        ok: staffHost.ok ? true : (current.staff_lan_url ? null : false),
        label: `${current.staff_hostname} (optional local name)`,
        detail: staffHost.ok
          ? staffHost.addresses.join(', ')
          : `Not in router DNS (${staffHost.error}). Optional only; staff QR and URL use the detected LAN IP automatically.`
      },
      {
        key: 'guest_hostname',
        ok: guestHost.ok ? true : (current.guest_ip_url ? null : false),
        label: `${current.guest_hostname} (optional local name)`,
        detail: guestHost.ok
          ? guestHost.addresses.join(', ')
          : `Not in router DNS (${guestHost.error}). Optional only; room QR codes use the detected LAN IP and guest port automatically.`
      },
      {
        key: 'firewall',
        ok: !firewall.supported ? null : Boolean(firewall.present && firewall.enabled),
        label: 'Windows Firewall allows the Node.js server',
        detail: firewall.note
      },
      {
        key: 'guest_verified',
        ok: null,
        label: 'Guest device reachability is not verified here',
        detail: 'Open the guest portal from a phone on each hotel network. Client isolation, VLAN rules or a missing route can still block it even when every check above passes.'
      }
    ]
  };
}

function lanGuard(req, res, next) {
  // Applies to every request, including static files. Host-local access always
  // works; remote access requires LAN mode and a private source address.
  const remote = stripIp(req.socket && req.socket.remoteAddress);
  if (isLoopback(remote)) return next();

  if (!isPrivateIp(remote)) {
    return res.status(403).json({
      success: false,
      error: 'Nexuzy PMS only accepts local-network clients. Public or non-private addresses are blocked.'
    });
  }

  // Guest pages stay reachable while LAN sharing is on. When it is off, remote
  // guest devices must be refused too — the room portal is a LAN feature, not a
  // way around the switch. The host computer can still open it for testing.
  const guestPath = String(req.path || '');
  const guestOnly =
    guestPath === '/guest-room.html' ||
    guestPath.startsWith('/room/') ||
    guestPath.startsWith('/api/v1/guest-room') ||
    guestPath === '/logo.png' ||
    guestPath === '/favicon.ico' ||
    guestPath.startsWith('/uploads/');

  getConfig()
    .then(config => {
      if (!config.enabled) {
        return res.status(403).json({
          success: false,
          error: guestOnly
            ? 'Guest services are unavailable because local network access is disabled. Enable it from the host computer under Settings > Local Network.'
            : 'Local network access is disabled. Enable it from the host computer under Settings > Local Network.'
        });
      }
      next();
    })
    .catch(() => res.status(503).json({ success: false, error: 'Network configuration unavailable' }));
}

module.exports = {
  DEFAULT_PORT,
  setGuestRuntime,
  normalizeConfig,
  isLoopback,
  isPrivateIp,
  lanAddresses,
  getConfig,
  saveConfig,
  start,
  getPort,
  restartOnPort,
  status,
  httpsStatus,
  secureOptions,
  diagnostics,
  firewallStatus,
  ensureFirewall,
  repairFirewall,
  lanGuard,
  closeServer,
  stop
};
