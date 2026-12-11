# Universal Hotel LAN Networking & Smart Room QR Access

Nexuzy PMS runs on one Windows computer and serves every hotel device from that
single installation. There is no cloud dependency and no Android application:
staff and guests use a normal browser.

## Two hostnames, two services

| Service | Hostname | Port | Used by |
| --- | --- | --- | --- |
| Staff | `pms.hotel.nexuzy` | 5056 | Reception, KDS, room service, housekeeping, managers, admin |
| Guest | `guest.hotel.nexuzy` | 3030 | Room QR posters, guest menu/ordering, service requests |

Both hostnames resolve to the same server. Department entry paths use the staff
hostname: `/kitchen` opens the KDS, `/reception` opens reception and `/service`
opens the guest-request inbox, all after normal sign-in. There is no separate KDS
or housekeeping hostname, and no per-room hostname.

The guest service is a **separate listener with a whitelist app**. On port 3030
only the guest portal page, its logo/uploads and guest APIs exist; staff pages,
staff APIs and admin routes return 404. Staff authentication, roles, property
isolation and sessions are unchanged on port 5056.

Configure both hostnames and ports in **Settings → Local Network → Nexuzy LAN
Manager**. The values above are the defaults. A LAN IP URL (for example
`http://192.168.50.10:5056`) always keeps working, so the install is usable even
before local DNS is finished.

## Recommended network

```
Internet (optional)
        |
   Main router (DHCP on; DNS = PMS server)
        |
   Gigabit switch
     /     |      \
PMS server  AP A   AP B
Windows     |       |
        staff    guests
```

- Give the PMS computer a static IP or a DHCP reservation (example
  `192.168.50.10`).
- Secondary routers must run in **Access Point / bridge mode**: DHCP off, NAT
  off, connected LAN-to-LAN. Then all devices share one subnet and one DNS.
- If a second router must stay in router/NAT mode, its clients are on a different
  subnet. Allow access to the PMS host and DNS from that subnet in the router
  firewall, or move it to AP mode. Nexuzy PMS cannot detect or fix that
  automatically and does not claim to.
- Guest Wi-Fi may be isolated (client isolation / VLAN). Permit guest devices to
  reach the PMS host on the guest port only; do not give them the staff port.
- Do not port-forward either port from the router.

## Local DNS (built in)

`hotel.nexuzy` is a private namespace, not a public domain. Nexuzy PMS includes
its own DNS server; **do not install Technitium or any other DNS application**.
See [DNS_SERVER.md](DNS_SERVER.md) for the full reference.

1. Start the built-in DNS server under **Settings → Local Network → Built-in DNS
   Server** (it starts with the PMS by default). It creates zone `hotel.nexuzy`
   with two A records pointing at this computer:
   - `pms.hotel.nexuzy` → server LAN IP
   - `guest.hotel.nexuzy` → server LAN IP
2. In the main router's DHCP settings, set the DNS server to the PMS computer and
   remove public DNS entries (or local names will be sent to the internet and
   fail). Keep the router as gateway.
3. Run `enable-lan-firewall.bat` once as Administrator to allow UDP/TCP 53 and the
   staff/guest ports.
4. On Android, set **Private DNS = Off/Automatic**. A DoT provider bypasses local
   DNS and the hostnames will not resolve.
5. If another program already uses port 53, the DNS panel reports the conflict;
   stop that program and press **Restart DNS**. The PMS and guest portal keep
   working while DNS is unavailable.

`Settings → Local Network` shows a live DNS check: whether each hostname resolves,
to which address, whether the configured DNS server answers, and what to fix. It
reports `unavailable` rather than claiming success.

### QR codes and router changes

Room posters use `http://guest.hotel.nexuzy:3030/room/<room>?t=<token>` when the
guest hostname resolves. Even if the router or subnet changes, the poster keeps
working as long as the DNS record still points to the server. If local DNS is not
configured yet, posters fall back to the detected private IP and the LAN Manager
shows a warning; reprint after DNS is working for a router-independent poster.
Old `?qr=` links remain valid.

## Nexuzy LAN Manager

- Staff/guest hostnames, staff/guest ports, DNS zone and DNS server IP.
- Copyable staff and guest URLs with QR codes.
- Live DNS and port status, plus the built-in DNS server dashboard: running state,
  listener, LAN IP, query rate, totals, cache, blocked/failed queries, upstream
  status, zones, records, allow/block lists, blocklist sources, query log,
  diagnostics and export/import backup.
- **LAN devices**: a device is recorded when a staff member signs in from the
  network. Administrators can register, rename, revoke or disable a device.
  Revoking also signs out that IP's active sessions. MAC addresses are optional
  inventory metadata and are never used for authorization.
- **Diagnostics** test the listener, LAN URL, guest portal, DNS resolution,
  firewall rule and Windows network profile.

## Ports

| Port | Protocol | Purpose |
| --- | --- | --- |
| 5056 | TCP | Staff PMS |
| 3030 | TCP | Guest portal |
| 53 | UDP/TCP | Built-in DNS server (authoritative local zones + forwarding) |

Windows firewall helper: run `enable-lan-firewall.bat` once as Administrator. It
opens inbound TCP for the Node.js process and UDP/TCP 53 for DNS, on all network
profiles (Windows often labels an internet-less hotel LAN as "Public"). The app
and DNS server still reject every non-private client address.

## Offline behaviour

Staff login, reservations, check-in/out, billing, KDS, room service, housekeeping,
guest portal, QR validation, ordering and local requests work without internet.
OTA channels, online payments and cloud services may fail independently and never
block local operations. The dashboard shows LAN and internet status separately.

## Connection recovery

A staff screen keeps its current view if Wi-Fi drops, shows a reconnect banner and
retries the health endpoint automatically. It never redirects to another server
and never places the session token in a URL.

## HTTPS

HTTP is supported for isolated LAN use with a clear warning. For production,
prefer a hotel-controlled registered domain with split-horizon DNS and a trusted
certificate. Do not expect Android browsers to trust a self-signed certificate,
and do not disable certificate verification.

## Turning LAN sharing off

When `lan_config.enabled` is false the server still runs on this computer, but:

- Remote staff devices are refused with HTTP 403.
- The guest listener is stopped, and remote guest devices are refused.
- Room QR generation and printing are paused, because a printed code could not
  open anything.
- Saved network addresses, ports and room tokens are kept for the day LAN sharing
  is switched on again.

The hotel computer itself can always open the PMS and the guest portal for
testing. Disabling Room QR never disables LAN sharing, and disabling LAN sharing
never disables the hotel database, billing or desktop screens.

## Several routers or floors

A hotel can use many access points, routers, switches or mesh units. Two cases
behave differently:

- **Access points in bridge mode (recommended).** DHCP and NAT stay on the main
  router, so every floor has one subnet. Use one PMS address, one room poster and
  the same QR code everywhere. Disable client isolation on the guest Wi-Fi.
- **Separate routers with separate subnets.** The PMS computer listens on each
  subnet it is connected to, but it cannot serve a subnet it has no cable or
  address on. Either enable routing between the subnets, make the extra router an
  access point, or give the PMS computer an address on that network.

LAN Manager lists every detected network with its staff URL and guest URL. A
phone can only open the address of the network it is on.

### Printing for more than one network

On **Room QR**:

- **Print Posters / Download PDF** print the selected network.
- **Print All Networks** adds a small labelled QR code for every other detected
  network to each room poster.
- **All-Network PDF** makes the bulk package for every room and every network.

Every code keeps the same permanent room token and room number; no extra room QR
records are created. Loopback, `169.254.x.x` and public addresses are never
printed. Put the matching poster or card in each area, or bridge the routers so
one code works everywhere.

### What the check can and cannot prove

The diagnostics show, per network: detected, server listening, firewall rule,
gateway present, guest listener running and QR readiness. They also state clearly
that **guest-device reachability is not verified**. A local health check only
proves the server answers on its own address. Open the guest URL from a phone on
each network to verify real access. Client isolation and VLAN rules can still
block a guest phone after every local check passes.
