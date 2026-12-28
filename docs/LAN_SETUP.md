# Local Network (LAN) Setup

Nexuzy PMS normally runs on one host computer. LAN mode lets other staff devices
on the **same private Wi-Fi/LAN** use that same installation from a browser. The
host computer keeps the only database; client devices never store a writable
copy.

> **Security first.** LAN mode is off by default. Never forward the PMS port from
> your router or expose it to the public internet. This build serves plain HTTP;
> passwords and session data are **not encrypted in transit**. Use it only on a
> trusted private network until HTTPS is implemented.

## 1. Start the host

1. Start the PMS on the host with `start.bat` (Windows) or `./start.sh`
   (Linux/macOS), or run `npm start`.
2. Open `http://localhost:5056` on the host and sign in as an administrator.
   See [UNIVERSAL_LAN.md](UNIVERSAL_LAN.md) for the staff/guest hostnames and the
   separate guest portal on port 3030, and [DNS_SERVER.md](DNS_SERVER.md) for the
   built-in DNS server (no separate Technitium installation is needed).
3. Confirm the Dashboard and Settings screens load normally.

If port 5056 is occupied, start with another port, for example:

```bash
PORT=5050 npm start
```

The Settings panel always shows the port the server is actually listening on.

## 2. Enable LAN access

1. Go to **Settings & Backup → Local Network & Connected Devices**.
2. Read the warning, then tick **Enable access on this local network**.
3. Set the staff port (default `5056`) and click **Apply Network Settings**.
4. Confirm the panel shows:
   - host computer name;
   - private LAN IPv4 address (for example `192.168.1.20`);
   - port;
   - full URL (for example `http://192.168.1.20:5056`);
   - security status: **HTTP demo · not encrypted**;
   - active device sessions.
5. Use **Copy URL** or **Show QR** to open the URL on another device.

If the port is already in use, the server keeps the previous working port and
shows an error. Choose another port; the displayed URL updates to match.

## 3. Connect staff devices

1. Put the device on the same private Wi-Fi/LAN as the host.
2. Open the displayed URL (or scan the QR code).
3. Sign in with that staff member's own account. Do not share the administrator
   account between devices.
4. Confirm the role restrictions match the person's job: for example, a captain
   should not see financial reversal or settings actions.

Every device gets its own session. Administrators can review **Recent Device
Sessions** and click **Revoke** to sign a device out immediately.

### Works on any router out of the box

A new install needs no network configuration: LAN sharing is **on by default**,
the staff and guest listeners bind every adapter, and the Windows installer opens
the app ports (plus UDP/TCP 53) while it installs, so phones can connect as soon
as the app starts. The application itself accepts any private range
(`192.168.x.x`, `10.x.x.x`, `172.16–31.x.x`, `169.254.x.x`, `100.64–127.x.x`) and
rejects only public internet clients, so the router brand, its DHCP range and the
Wi-Fi name do not matter. Changing the staff or guest port in Settings rebuilds
the firewall rule from the in-app repair button.

### Any router, same network

The router brand does not matter, and the hotel does not need internet access for
LAN mode. Any private address the router hands out is accepted — `192.168.x.x`,
`10.x.x.x`, `172.16–31.x.x`, `169.254.x.x` and carrier-grade NAT
`100.64–127.x.x` (common on ISP routers and phone hotspots). The listener binds
dual-stack where the operating system supports it and falls back to IPv4, so an
IPv6-only router still works. Do not port-forward: staff and guest devices must
be on the same private network. If the host has both Wi-Fi and Ethernet, use the
address listed for the adapter that is on the same network as the device.

Room QR posters use the same detected private address. A guest phone on the same
Wi-Fi can open the room portal even when staff LAN sign-in is switched off, but a
phone on mobile data cannot. Re-print or re-open a poster after changing the
host's network so it carries the current address.

### Two adapters, one hotel computer

A computer can hold a private address on more than one network — for example
Wi-Fi `192.168.0.106` on the hotel router and Ethernet `192.168.1.8` on a second
router or switch cabled to the same computer. By default the staff URL, guest URL,
DNS records and room QR follow the adapter that carries the default gateway (the
hotel Wi-Fi). Settings → Local Network lets you pick the other adapter
**explicitly**: Nexuzy PMS then keeps that choice across restarts and uses its
address for every staff, guest and room QR, because devices connected to that
second router reach it directly over the cable even though this computer has no
default route through it. The panel shows a warning explaining who can reach that
address. Settings → Local Network → **QR for every network** draws the staff and
guest code for each detected adapter.

### Multiple routers / more than one subnet

A device can only open the address of the network (subnet) it is connected to.
For example, a hotel computer on Wi-Fi `192.168.0.106` that is also cabled to a
TP-Link router at `192.168.1.1` with the address `192.168.1.8` serves **two**
networks. A phone on the Wi-Fi opens `192.168.0.106`; a device on the other router
opens `192.168.1.8`. Neither address works from the other side, because the two
routers do not route between their LANs — the computer answers on both, and the
Local Network panel now lists both networks with the devices it has seen on each
(`0 device(s) seen yet` means the cable is not attached to a live network).
If the hotel has two routers that each run DHCP, they create two subnets — for
example `192.168.0.x` and `192.168.1.x` — and the QR that works in one area fails
in the other. Nexuzy PMS detects this and lists one QR card per subnet instead of
pretending one address covers the building.

Use one of these, in order of preference:

1. **Bridge the routers (best).** Set every extra router/access point to
   **Access Point / bridge mode** and switch off its **DHCP** and **NAT**. Every
   device then shares one subnet, and one address and one QR work everywhere.
2. **Let the second router route.** Keep it a router, but give it a static route
   back to `192.168.0.x` (many routers call this “route” or “LAN-to-LAN”), or
   forward the staff and guest ports from its LAN side to the PMS address. Never
   forward these ports from the internet.
3. **Use the matching QR per area.** Open **QR for every network**, pick the card
   whose address belongs to the network used in that area, and place that card in
   that area only. The room QR screen has the same per-address choice.

On every router and access point also turn off **AP isolation**, **client
isolation** and **guest network isolation**: with isolation on, wireless devices
can reach the internet but not the PMS, which looks exactly like a broken QR.
Because Windows Firewall is on for all profiles, no rule change is needed when a
device arrives through a second router.

### One hotel with several switches and routers

Switches do not create a new network and need no PMS setting. Each extra Wi-Fi
router that runs its own DHCP creates a new subnet, such as `192.168.1.x` while
the main network is `192.168.0.x`. A phone on that subnet cannot open the PMS
address on the main subnet, so staff sign-in and room QR stop working there.
The PMS computer cannot route between router LANs by itself.

Use this setup for staff and room QR on every access point:

1. Keep the main router as the only router with DHCP on.
2. Cable every extra router LAN port to the main switch or router LAN port
   (not to its WAN/Internet port).
3. Set every extra router to **Access Point / bridge mode**, and switch off its
   **DHCP** and **NAT**.
4. Turn off **AP isolation**, **client isolation** and **guest network
   isolation** on every router and access point.
5. Open **Settings → Local Network** on the PMS computer. Confirm one main
   network and scan the staff QR card on each phone. For room posters use
   **Room QR → Print Posters (all networks)**.

If an extra router must stay in router mode, add a route on it back to the PMS
computer's subnet, or forward only the staff and guest ports from its LAN side
to the PMS address. Never forward these ports from the internet.

## 4. Windows firewall

The app now handles this automatically: the installer creates the program, port
and DNS rules, and on first start the app asks for Administrator once if nothing
covers the `node.exe` it is running. The panel only reports success when a rule
targets **this** runtime (or its ports); a rule for another `node.exe` is listed
as wrong instead of being counted. If you ever move or replace the runtime, click
**Allow this app through (Administrator)** again.

The most common reason a phone cannot connect is Windows Firewall. Use
**Settings → Local Network → Windows Firewall → Allow this app through
(Administrator)**, or double-click **`enable-lan-firewall.bat`**, and approve the
Administrator prompt. Windows matches a rule by the exact executable path: a rule
for `C:\Program Files\nodejs\node.exe` does **not** open the bundled runtime at
`<install>\node\node.exe`, so phones stay blocked while the URL still works on the
host. The script rewrites the rule for the runtime that is actually serving the
PMS and adds the matching UDP rule.
Windows often marks a working hotel LAN as **Public** when it has no internet
gateway, so the rule covers the Windows network profiles; Nexuzy PMS still rejects
every non-private client address itself.

You can also use **Settings → Local Network → Test LAN Connection**; the checks
report the listener, the actual LAN URL, the firewall rule and the Windows
network profile.

To add the recommended executable-specific rule manually (administrator
PowerShell, adjust the Node path if needed):

```powershell
# Use the full path of the node.exe that runs server\index.js
# (installed app: %LOCALAPPDATA%\Programs\Nexuzy PMS\node\node.exe)
New-NetFirewallRule -DisplayName "Nexuzy PMS LAN (Node.js)" -Direction Inbound `
  -Program "C:\Users\<user>\AppData\Local\Programs\Nexuzy PMS\node\node.exe" -Protocol TCP -Action Allow -Profile Any
```

The rule is limited to the Node executable, and the PMS rejects every non-private
client address. Remove or disable the rule when LAN mode is not in use. Never
create a router port-forward for this port.

## 5. Network requirements and troubleshooting

| Symptom | Likely cause | Action |
| --- | --- | --- |
| Other device cannot open the URL | Wrong adapter URL, different Wi-Fi/VLAN, guest isolation, or firewall | Scan the card under **QR for every network** that matches the phone's Wi-Fi; run the firewall repair in Settings; use Test LAN Connection. |
| Host URL changed | DHCP gave the host a new address | Open Settings and refresh; use a DHCP reservation for a stable address. |
| Port conflict on start | Another program owns the port | Choose another port in Settings or start with `PORT=<number>`. |
| `403 LAN access is disabled` | LAN mode is off | Enable it in Settings, or use the host's `localhost` URL. |
| `403` for a public address | Request came from a non-private network | Connect through the private LAN only. |
| Page opens but sign-in fails | Wrong account, deactivated user, or revoked session | Sign in with an active staff account; ask an administrator to check sessions. |
| Works on host, not on phone | Phone on mobile data or guest Wi-Fi | Join the hotel's private Wi-Fi and disable mobile data for the test. |

Guest Wi-Fi client isolation, VLAN separation, different subnets and managed
switch rules can all prevent devices from reaching the host. Manual `IP:port`
access is always available; mDNS discovery is not included in this build.

## 6. Operating rules

- Keep the host powered on, awake and connected. If the host sleeps, shuts down,
  disconnects or the PMS server stops, every client loses access.
- Clients must not keep a separate editable copy of the database. All writes go
  to the host server.
- Retrying a dropped request is safe for payments, folio charges, restaurant
  settlement, invoices and orders because those endpoints use idempotency keys.
- Disable LAN mode immediately if an unknown device appears. Existing localhost
  access on the host continues to work.
- Use individual accounts. Do not share one login across reception, POS and
  housekeeping devices.

## 7. Backups before upgrades or host migration

The host is the single source of truth.

1. On the host, go to **Settings & Backup** and export a `.nxp` package.
2. Copy the `.nxp` file to another computer or drive. Keep it private: it
   contains every hotel record, the website API credentials and the installation
   key.
3. Or set **Google Drive folder on this computer** as the backup method. The
   Google Drive desktop app uploads each full `.nxp` file. No API key is needed.
4. Note the application version and port.
5. Only then replace application files or move to a new host.

To migrate to a new computer:

1. Install the same or newer Nexuzy PMS version on the new host.
2. Start it once and complete the setup wizard.
3. Restore the `.nxp` package from **Settings & Backup**.
4. Close and open Nexuzy PMS once (the restored installation key is used on the
   next start), then sign in again.
5. Verify rooms, bookings, folios, bills, uploaded logo and the website link.
6. Re-enable LAN mode and update staff bookmarks to the new host URL.

The database and uploaded images live in `data/` and backups in `backups/`.
Release packages never contain either directory.

## 8. Before relying on LAN mode

- [ ] Host starts and opens locally.
- [ ] LAN mode enabled; URL, IP and port are correct.
- [ ] Second computer and phone can sign in with separate accounts.
- [ ] Role restrictions verified on each device.
- [ ] A booking created on device A appears on device B.
- [ ] A restaurant order/KOT created on device B appears on device A.
- [ ] Two devices cannot assign the same room twice.
- [ ] Payments and folio balances match on all devices without duplicates.
- [ ] Disabling LAN mode blocks remote devices while the host still works.
- [ ] Internet disconnected; core LAN operations still work.
- [ ] Host restart preserves all records.
- [ ] Firewall allows only the PMS port on private networks.
- [ ] Staff understand that plain HTTP is not encrypted in transit.

HTTPS, mDNS discovery, automatic scheduled backups and in-app update application
are not part of version 1.2.0. See `docs/GAP_ANALYSIS.md`.

## Encrypt staff traffic (HTTPS)

LAN mode serves plain HTTP by default, so passwords and guest details cross the
hotel Wi-Fi unencrypted. Settings → Local Network → **Encrypt staff traffic**
switches the staff port to HTTPS.

The certificate is self-signed, because a private address (for example
`192.168.1.20`) cannot be issued a public one. It is generated on this computer
and covers `localhost`, the computer name, the staff hostname and every current
private address of this computer; it is reissued automatically when a new DHCP
lease adds an address.

Each staff device shows a certificate warning the first time. Accept it once
(*Advanced → Proceed*), or install `data/tls/lan-cert.pem` as a trusted root on
the devices you manage. The guest portal stays on HTTP so printed room QR codes
keep working.

If the certificate cannot be created, the app stays on HTTP and the panel shows
the reason instead of taking the screens offline.
