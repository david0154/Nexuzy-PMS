// Local DNS status for the two canonical hotel hostnames.
//
// Nexuzy PMS includes the DNS server itself. This module detects the configured
// resolver, resolves pms.hotel.nexuzy and guest.hotel.nexuzy, and tells the
// administrator exactly what is missing. It never reports DNS as working when
// the hostnames do not resolve.

const dns = require('dns');
const net = require('net');
const network = require('./service');

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function resolverFor(serverIp, timeout = 1500) {
  const resolver = new dns.promises.Resolver({ timeout, tries: 1 });
  if (serverIp) resolver.setServers([serverIp]);
  return resolver;
}

async function resolveHost(hostname, serverIp) {
  const attempts = [];
  if (serverIp) {
    try {
      const viaLocal = await resolverFor(serverIp).resolve4(hostname);
      if (viaLocal && viaLocal.length) return { addresses: viaLocal, via: serverIp };
    } catch (err) {
      attempts.push(`${serverIp}: ${err.code || err.message}`);
    }
  }
  try {
    const viaSystem = await dns.promises.resolve4(hostname);
    return { addresses: viaSystem, via: 'system DNS' };
  } catch (err) {
    attempts.push(`system: ${err.code || err.message}`);
  }
  return { addresses: [], via: null, error: attempts.join('; ') };
}

function tcpProbe(host, port, timeout = 1200) {
  return new Promise((resolve) => {
    const socket = net.connect({ host, port });
    let settled = false;
    const finish = (ok, error) => {
      if (settled) return;
      settled = true;
      try { socket.destroy(); } catch (err) { /* ignore */ }
      resolve({ ok, port, host, error: error || null });
    };
    socket.setTimeout(timeout);
    socket.once('connect', () => finish(true));
    socket.once('timeout', () => finish(false, 'TIMEOUT'));
    socket.once('error', (err) => finish(false, err.code || err.message));
  });
}

async function dnsStatus() {
  const config = await network.getConfig(true);
  const status = await network.status();
  const expectedIp = String(config.server_ip || '').trim() || (status.addresses[0] ? status.addresses[0].address : '');
  const dnsServer = String(config.dns_server_ip || '').trim();

  const staff = await resolveHost(config.staff_hostname, dnsServer);
  const guest = await resolveHost(config.guest_hostname, dnsServer);

  let dnsServerReachable = null;
  if (dnsServer) {
    const probe = await tcpProbe(dnsServer, 53, 1000);
    dnsServerReachable = probe.ok;
  }

  const staffOk = staff.addresses.includes(expectedIp) || staff.addresses.length > 0;
  const guestOk = guest.addresses.includes(expectedIp) || guest.addresses.length > 0;

  const guidance = [];
  if (!staffOk || !guestOk) {
    guidance.push(
      `Start the built-in DNS server in Settings > Local Network > Built-in DNS Server (no separate DNS application is needed).`,
      `It creates the ${config.local_domain} zone with A records for ${config.staff_hostname} and ${config.guest_hostname}. Use "Point pms/guest hostnames at this server's LAN IP" to set both to ${expectedIp || 'this computer\'s static LAN IP'}.`,
      `Set the router's DHCP DNS server to ${dnsServer || expectedIp || 'this computer'}. Remove any public DNS entry from DHCP, or local names will not resolve.`,
      `Secondary routers/access points must run in Access Point/bridge mode with DHCP and NAT disabled, so every device shares this DNS and subnet.`,
      `On Android, Private DNS (DoT) must be Off/Automatic; a private DNS provider bypasses this local resolver.`
    );
  }
  if (dnsServer && dnsServerReachable === false) {
    guidance.push(`DNS server ${dnsServer} did not answer on port 53. Start the built-in DNS server and allow UDP/TCP 53 through Windows Firewall.`);
  }
  if (staffOk && expectedIp && !staff.addresses.includes(expectedIp)) {
    guidance.push(`${config.staff_hostname} resolves to ${staff.addresses.join(', ')}, not this server (${expectedIp}). Update the A record.`);
  }

  return {
    zone: config.local_domain,
    dns_server_ip: dnsServer || null,
    dns_server_reachable: dnsServerReachable,
    expected_ip: expectedIp || null,
    hostnames: {
      staff: { hostname: config.staff_hostname, port: status.staff_port, resolved: staff.addresses, via: staff.via, ok: staffOk },
      guest: { hostname: config.guest_hostname, port: status.guest_port, resolved: guest.addresses, via: guest.via, ok: guestOk }
    },
    local_hostnames_available: staffOk && guestOk,
    status: staffOk && guestOk ? 'online' : 'unavailable',
    guidance,
    note: 'hotel.nexuzy is a private DNS namespace. Without local DNS (or a hosts entry on each device) these hostnames do not resolve; the LAN IP URL keeps working.'
  };
}

async function servicePorts() {
  const config = await network.getConfig(true);
  const status = await network.status();
  const host = (status.addresses[0] && status.addresses[0].address) || '127.0.0.1';
  const staffProbe = await tcpProbe(host, status.staff_port);
  const guestProbe = status.guest_service && status.guest_service.running
    ? await tcpProbe(host, status.guest_service.port)
    : { ok: false, port: config.guest_port, host, error: 'GUEST_SERVICE_NOT_RUNNING' };
  return { staff: staffProbe, guest: guestProbe };
}

module.exports = { dnsStatus, servicePorts, resolveHost, tcpProbe, sleep };
