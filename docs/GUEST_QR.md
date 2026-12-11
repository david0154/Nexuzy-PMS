# Room QR & Guest Portal

Each room has **one permanent QR code**. The QR encodes an opaque, unguessable
room token; it is not a guest identity and it does not change between guests.
Scanning it opens the mobile guest portal on the hotel LAN.

```
Room poster QR  ->  /room/<room number>?t=<room token>   (LAN IP, port 3030)
Hostname URL    ->  /room/<room number>?t=<room token>   (guest hostname, when devices use the built-in DNS)
Older posters   ->  /guest-room.html?qr=<room token>      (still accepted)
                         |
                         v
               POST /api/v1/guest-room/resolve
                         |
                         v
        Temporary guest session (stay-bound, expiring, revocable)
```

## Why the QR is permanent

- Reception can print and laminate a poster once. Replacing a guest, an
  extension or a checkout does **not** invalidate the wall poster.
- The QR only identifies the room. The guest session is created only when the
  room has a currently checked-in stay.
- If a poster is lost or leaked, an admin can **Regenerate** that room's QR.
  Regeneration replaces the room token and immediately revokes every guest
  session opened from the old QR. Other rooms are unaffected.
- Disabling a room QR also revokes active sessions for that room.

Only the guest **session** tokens are stored as SHA-256 hashes. The permanent
room token must be recoverable to reprint the same poster, so it is stored as
the room's QR secret and is never placed in guest session storage.

## Setup

No manual address entry is required. On every start the PMS detects this
computer's private LAN address and the live guest-portal port, and repairs the
saved **Guest portal LAN address** when it is empty, points at another machine,
uses the staff port or uses an old guest port.

1. Start the PMS on the hotel server. The startup log prints both the staff and
   guest addresses that work on **any** router, for example
   `http://192.168.1.10:5056` and `http://192.168.1.10:3030`.
2. Open **Settings → Tax Configuration & Guest Portal**. The detected address is
   filled in automatically; **Use this computer's detected Wi-Fi address**
   refreshes it after a router change. Fill in the Wi-Fi network name, Wi-Fi
   password, optional instructions, reception and emergency contacts.
4. Enable room QR, guest portal and the services the hotel wants to offer.
5. Open **Room QR**, click **Generate All**, then **Print Posters** or
   **Download PDF**. Each A4 poster contains the hotel name, room number, QR,
   Wi-Fi network name and password, and guest instructions.

`localhost`, `127.0.0.1` and `0.0.0.0` are rejected for guest URLs. A saved
address that is not an address of this computer is also ignored in favour of
the detected Wi-Fi/Ethernet address, so an old IP cannot be printed into new
posters. A saved address that uses the **staff port** (or any port other than
the running guest port) is corrected to the guest port before a QR is generated,
so a poster can never point at a port that serves no room page. Use **Use this
computer's detected Wi-Fi address** in Settings to fill the current one. Guests scan
from their own phones, so a loopback URL can never work. Localhost is permitted
only in automated tests (`NODE_ENV=test`) or with the explicit
`NEXUZY_ALLOW_LOOPBACK_GUEST_URL` override.

## Guest portal

After scanning, the guest sees the room number and can:

- browse the live restaurant menu (with database-priced add-ons);
- place a room-service order, which creates KOTs for the kitchen/bar and posts
  exactly once to the room folio;
- add optional **order instructions** for the whole order and a separate note
  for any individual item. Both reach the KDS: the item note appears under its
  dish and the order instructions appear in a highlighted block on every KOT
  round. Either can be left empty; over-long notes are reported, never silently
  truncated;
- follow order and KOT status;
- view the room bill (welcome amenities are never shown as charges);
- request housekeeping, maintenance, amenities, room service or help.

Room links (`/room/<number>?t=<token>`) are also served on the staff port, so a
printed poster still opens the portal if the isolated guest listener could not
start. The guest portal is reachable only from the hotel LAN. Do not expose it
directly to the public internet; use a VPN or an authenticated reverse proxy if
remote access is ever required.

## Financial rules enforced on the server

- The browser sends menu item ids, quantities and add-on ids only. It never
  sends prices, tax, totals or a payable amount.
- Prices and add-on prices come from the database for the guest's property.
- Restaurant GST is **off by default**. While off, orders post with zero GST.
  When enabled, the server computes GST from the property/room-type settings.
- Guest order submission requires an idempotency key. A retried request returns
  the existing order and does not create a second order, KOT or folio charge.
- Checkout uses `POST /api/v1/stays/:id/checkout-payment` with only a payment
  method. The server computes local tax, rounding and the amount collected.
- Local tax is charged once per chargeable period using deterministic ledger
  keys, including at check-in, extension and checkout catch-up. Per-night types
  key on `local-tax:<stayId>:<date>`; per-stay and per-booking types key on
  `local-tax:<stayId>:stay`. Only the nights actually stayed are charged.
- Rounding follows the property's rounding method. "Round final payable" posts
  one `rounding` ledger entry; "round individual tax amount" rounds each local
  tax line; "no rounding" keeps monetary precision.
- Checkout issues the final invoice and receipt, closes the stay and folio,
  creates the housekeeping task and revokes the guest session.

## API summary

Guest endpoints (header `X-Guest-Session: <token>` after resolve):

| Method | Path | Purpose |
| --- | --- | --- |
| POST | `/api/v1/guest-room/resolve` | Exchange a room QR token for a stay-bound session |
| GET | `/api/v1/guest-room/menu` | Property menu, add-ons and GST visibility |
| GET/POST | `/api/v1/guest-room/orders` | Order history / place an order |
| GET | `/api/v1/guest-room/bill` | Current room bill |
| GET/POST | `/api/v1/guest-room/requests` | Guest requests |

Staff endpoints:

| Method | Path | Purpose |
| --- | --- | --- |
| GET/POST | `/api/v1/room-qr` | List / generate room QRs |
| POST | `/api/v1/room-qr/generate-all` | Generate QRs for every room |
| PATCH | `/api/v1/room-qr/:roomId` | Enable/disable (disable revokes sessions) |
| POST | `/api/v1/room-qr/:roomId/regenerate` | Replace token and revoke old sessions |
| GET | `/api/v1/room-qr/:roomId/poster.png` | Single poster PNG |
| GET | `/api/v1/room-qr/:roomId/poster.pdf` | Single A4 poster PDF |
| GET/PATCH | `/api/v1/guest-requests` | Guest request inbox |

Every staff endpoint is property-scoped: a user can only see or change records
for their own `property_id`.

## Tests

`npm run test:security` covers:

- cross-property settings, rooms, folios, menu items, stock items, reservations
  and check-in attempts;
- every stock movement type, invalid input, insufficient stock, duplicate item
  names, permanent movement ledger and concurrent stock updates;
- local tax per guest-night, checkout idempotency and rounding adjustment;
- room QR generation, disable/rejection, guest ordering, single KOT, single
  folio posting, guest bill isolation, guest requests and checkout session
  revocation;
- the permanent QR working for the next guest without exposing the previous
  guest's bill.

## Why a phone shows "site can't be reached"

The QR must contain an address the phone can route to. Two things break that:

1. **A hostname.** `guest.hotel.nexuzy` only resolves on devices that use this
   computer as their DNS server. A phone on the normal router DNS cannot resolve
   it, so the QR always uses the private IP address instead. If the hotel router
   hands out this computer as DHCP DNS, the hostname also works — but the IP is
   the safe default.
2. **A different subnet.** A computer can be on `192.168.1.x` and `192.168.0.x`
   at the same time. A QR for `192.168.1.8` cannot open from a phone on
   `192.168.0.x`. Open **Room QR**, choose the network the guest phones use under
   **Guest phones are on**, then print. `/api/v1/room-qr?address=<ip>` and the
   poster endpoints accept the same choice.

A changed staff/guest port also invalidates old printed posters: the QR is built
from the live guest port at the time of printing. Reprint after changing ports.

Devices on mobile data, another building's Wi-Fi or a different VLAN cannot reach
a LAN-only server. That is by design: never forward these ports from the router.

## Feature switches

Three switches control this workflow, and each one is enforced by the server:

| Switch | Where | When it is off |
| --- | --- | --- |
| Room QR | Settings → Guest Portal and Room QR | No generation, no poster preview or download, and no guest session from a room token. Existing tokens stay saved. |
| Guest Portal | Same screen | No new guest session; the portal and its APIs return HTTP 403. |
| Local Network | Settings → Local Network | The guest listener stops and remote devices are refused. The hotel computer keeps working. |

Ordering, room bill, service requests and help also have their own switches. A
disabled service returns HTTP 403 even when its API is called directly.

## Diagnostics

Open **Room QR → Room QR & Guest Portal diagnostics → Run checks**. It reports
the switches, guest listener and port, selected adapter, private IP, guest URL,
room token, QR image, guest route and firewall. Fix the item marked **Fix** before
printing a poster.

For a hotel with several subnets, use **Print All Networks** or **All-Network
PDF**. Each room poster then carries the main QR code plus a small labelled code
for each other detected network. All codes use the same permanent room token.
Only private addresses are printed. Put the card for the correct network in each
wing, or bridge the routers into one subnet.
