# Built-in DNS Server

Nexuzy PMS includes its own DNS server. **Technitium (or any other DNS
application) is not required** and must not be installed separately. The DNS
module starts and stops with the PMS process and is managed from
**Settings → Local Network → Built-in DNS Server** (admin and general manager).

## What it does

- Listens for DNS on **UDP and TCP port 53** (configurable) and answers IPv4 and
  IPv6 clients.
- Hosts authoritative local zones. The default zone `hotel.nexuzy` contains:
  - `pms.hotel.nexuzy` A → this server's LAN IP
  - `guest.hotel.nexuzy` A → this server's LAN IP
- **Auto-setup:** the server's private LAN address is detected at every start. The
  two default A records follow a new DHCP lease automatically, and the LAN
  Manager's DNS server field is filled in on first run. Room QR posters therefore
  use `guest.hotel.nexuzy:3030` without any manual DNS/IP entry.
- Supports **A, AAAA, CNAME, MX, TXT, NS, PTR, SRV and SOA** records, with a
  per-record TTL or the zone TTL. SOA is generated for each zone; NS falls back to
  `ns1.<zone>`.
- Never forwards a query for a local zone: a missing local name returns NXDOMAIN,
  so the hotel keeps working with no internet.
- Forwards everything else to the configured upstreams (forwarder mode):
  - multiple primary and fallback servers;
  - UDP or TCP port 53, or encrypted **DNS-over-HTTPS** / **DNS-over-TLS**;
  - timeout and retry settings;
  - response cache with TTL, hit/miss counters, entry cap and a Clear cache
    button.
- Refuses queries from non-private client addresses, so the PMS can never become
  an open recursive resolver on the internet.
- Logs queries (client IP, domain, type, action, response code, latency,
  upstream) with configurable retention, and keeps live counters plus database
  statistics and top queried domains.
- Detects a port 53 conflict, reports it in the dashboard and keeps the PMS and
  guest portal running. DNS can be restarted from the UI after the conflicting
  service is stopped.

## Filtering and security

- **Blocklist**: exact domains, subdomains of a plain domain, and `*.example.com`
  wildcards. Blocked A/AAAA queries are answered with `0.0.0.0`/`::`; other types
  return NXDOMAIN.
- **Allowlist** overrides every block rule.
- **External blocklist sources**: add a maintained hosts/domain list URL and press
  **Update now**. Nothing is downloaded automatically. Downloads are
  administrator-triggered, time-limited, size-limited, parsed locally and stored
  in the database.
- **Custom rules** can be pasted in bulk (one domain per line, `#` comments).
- Query audit log and blocked-query counters are available in the dashboard.
- Device-level policies are **not** offered. The LAN address of a device can
  change and MAC addresses are not a reliable identity, so per-device filtering
  would give a false sense of security. Filtering is server-wide and the allowlist
  can exempt a specific service domain.

## Management API (`/api/v1/dns`, admin/general manager)

| Endpoint | Purpose |
| --- | --- |
| `GET /status` | Running state, listen address, LAN IP, counters, cache, totals, top domains |
| `GET/PATCH /config` | Read or save upstreams, protocol, cache, filtering, logging, auto-start |
| `POST /start`, `/stop`, `/restart` | Lifecycle control |
| `GET/POST /zones`, `PATCH/DELETE /zones/:id` | Zone management |
| `GET/POST /records`, `PATCH/DELETE /records/:id` | Record management |
| `POST /apply-defaults` | Point both hotel hostnames at the current LAN IP |
| `GET/POST /filters`, `PATCH/DELETE /filters/:id` | Allow/block rules and bulk paste |
| `GET/POST /blocklist-sources`, `POST /blocklist-sources/:id/update`, `DELETE` | External list management |
| `GET /logs`, `DELETE /logs` | Query history |
| `GET /stats`, `POST /cache/clear` | Statistics and cache |
| `GET /export`, `POST /import` | Backup and restore (zones, records, lists, config) |
| `POST /validate`, `POST /diagnostics` | Configuration validation and live checks |

## Windows

- The DNS module starts automatically with the PMS (settings **Start with PMS**
  is on by default); the PMS itself starts with Windows through the normal
  installation/startup entry.
- Binding port 53 does not need administrator rights, but opening the firewall
  does. Run **`enable-lan-firewall.bat`** once as Administrator; it adds inbound
  rules for UDP and TCP 53 (and the Node program rule for staff/guest ports).
- If another program owns port 53, the DNS badge shows the conflict and the rest
  of the PMS keeps working. Stop the other service (for example Windows Internet
  Connection Sharing or another DNS server) and press **Restart DNS**.
- Nexuzy never changes the Windows DNS client configuration. Point the router's
  DHCP DNS setting at this computer only when you intend to; the PMS does not
  rewrite it for you.

## When port 53 is already in use

Windows allows only one program to own port 53 (UDP **and** TCP). Nexuzy now
starts anyway: it always tries port 53 first, then the next free port from the
configured list (`54, 52, 51, 5053, 5354, 5355, 5356` by default). The panel shows
**“Port 53 is busy; DNS is answering on port N”**, and the chosen port is kept
only in memory so the next start tries 53 again.

A non-53 port only helps clients that are told about it. Router DHCP DNS
settings, phones and tablets normally query port 53 only, so the best result is
still to free 53. Turn the fallback on or off with **“If port 53 is busy, use the
next free port automatically”** in the DNS panel (`auto_port`, `port_candidates`
in `/api/v1/dns/config`).

The DNS panel also names the owner as soon as you press **Start DNS**, and the
button **🔎 Find port 53 owner & retry** re-checks the port and starts DNS in one
click (`GET /api/v1/dns/port` and `POST /api/v1/dns/retry`).

To do the same by hand, open Command Prompt:

```bat
netstat -ano | findstr :53
```

The last column is the PID. Identify it:

```bat
tasklist /FI "PID eq <PID>"
```

Or with the full program path:

```powershell
Get-CimInstance Win32_Process -Filter "ProcessId=<PID>" | Select-Object Name,ExecutablePath
```

Stop it (use an Administrator prompt if access is denied):

```bat
taskkill /PID <PID> /F
```

Common owners:

- **Your own Nexuzy PMS** — `…\Programs\Nexuzy PMS\node\node.exe …\server\index.js`.
  A second installation, or the same one started twice, already owns DNS. Close
  the extra PMS window completely; never run two installations' DNS at once.
- **Internet Connection Sharing / a VPN** — stop the sharing service or VPN, or
  use a machine that does not share its connection.
- **Another DNS server** (Acrylic, Pi-hole, Technitium, a Windows DNS role) — stop
  or uninstall it.

Do not choose another DNS port to work around this: routers and phones always
ask on 53, so a server on 5353 does not resolve names for them. The port field
exists only for testing.

## Client setup

1. Give the computer a static LAN IP or DHCP reservation.
2. Start the DNS server; confirm it is listening on `0.0.0.0:53` or the chosen
   bind address.
3. Set the router's DHCP DNS server to this computer. A second router must be in
   Access Point/bridge mode with DHCP disabled.
4. On Android, turn **Private DNS** off for the hotel Wi-Fi, otherwise Android
   bypasses local DNS.
5. On Windows clients, `ipconfig /flushdns` after changing the DNS server.

## Limitations

- The built-in server is authoritative for zones you add; it is not a
  general-purpose recursive resolver with DNSSEC validation. External names are
  answered by the configured upstreams.
- DoH/DoT requires the upstream to be reachable; UDP forwarding remains available
  as a fallback configuration.
- HTTPS for the PMS and guest portal is not part of this build.
