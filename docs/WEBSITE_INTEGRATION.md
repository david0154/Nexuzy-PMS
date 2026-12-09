# Nexuzy Booking ↔ Nexuzy PMS integration

Nexuzy Booking is the guest-facing hotel website
([github.com/david0154/nexuzy-booking](https://github.com/david0154/nexuzy-booking));
this repository is the hotel system it talks to
([github.com/david0154/Nexuzy-PMS](https://github.com/david0154/Nexuzy-PMS)).
Each hotel self-hosts both, on its own domain and its own database. There is no
Nexuzy account, central database, licence server or subscription.

## Who owns what

| Area | Authoritative system |
| --- | --- |
| Rooms, room categories, rates, availability, allocation | **Nexuzy PMS** |
| Guest records, website content, payments taken online | **Nexuzy Booking** |
| Booking confirmation, room number, check-in/out | **Nexuzy PMS** |
| Documents, invoices, receipts | Each system for its own documents |

The PMS never accepts a booking on the website's word alone: availability is
re-checked inside SQLite before a reservation row is written.

## Connection (one direction, outbound HTTPS)

The PMS always initiates the connection. It opens no inbound port, never exposes
SQLite and keeps its admin interface on the local network.

1. **Nexuzy Booking** → *Settings → API & Integrations → Add Nexuzy PMS*: enter
   the hotel name and confirmation e-mail. The panel shows the auto-detected
   website API URL, a **key id** and a **secret** (shown once).
2. **Nexuzy PMS** → *Settings → Integrations → Nexuzy Booking Website*: paste the
   URL, key id and secret, then **Connect with API key**.
3. The PMS verifies a signed handshake, stores the secret encrypted
   (AES-256-GCM), and immediately pushes the hotel profile, room categories,
   rates and live availability.

Every request is signed with
`HMAC-SHA256(secret, timestamp + "\n" + nonce + "\n" + sha256(rawBody))`, carries
a 5-minute timestamp window and a single-use nonce, and is replayed safely by
event id. Credentials can be rotated or revoked from either side.

Multi-hotel: the website stores one `pms_connections` row per hotel, with its own
label, hotel name, hotel e-mail and API key. Rooms and bookings remember which
connection they belong to, so confirmations and hotel e-mails never cross hotels.

## Booking lifecycle

| Step | Website status | PMS status | Notification in PMS |
| --- | --- | --- | --- |
| Guest reserves without paying | `PENDING_HOTEL_CONFIRMATION` | `tentative`, `unpaid` | `booking.website` (warning, *unpaid*) |
| Guest pays an advance or in full | `CONFIRMED` / payment verified | `confirmed` / `partially_paid` | `booking.website` (success) |
| Hotel staff confirm a request | `CONFIRMED` | `confirmed` | header badge clears when read |
| Hotel staff cancel | `CANCELLED` | `cancelled` | push `booking.cancelled` |
| No room available | `REJECTED` | no row written | `booking.website_rejected` (critical) |
| Guest arrives / leaves | booking tracking page | `checked_in` → `checked_out` | — |

**Unpaid bookings always reach the PMS.** The website queues
`reservation.request` for every booking, including *reserve now, pay at hotel*.
The PMS stores it as `tentative` with `payment_status = unpaid`, `booking_source =
website`, the website booking id, reference and method in `internal_notes`, and it
appears in the reservations list (badge **ONLINE WEBSITE BOOKING**) and in the
notification bell. Nothing is deleted if the website later expires the unpaid
request: the PMS keeps the reservation for the hotel's own records.

## Events

Inbound (website → PMS, pulled and acknowledged by the PMS worker):

| Type | Effect |
| --- | --- |
| `reservation.request` | Creates or holds a reservation after re-checking availability |
| `payment.record` | Records a verified online payment against the reservation, exactly once |
| `booking.cancel` | Cancels the reservation and pushes the status back |
| `sync.request` | Re-pushes profile, room types or availability |

Outbound (PMS → website, signed):

| Type | Effect on the website |
| --- | --- |
| `booking.held` | Turns the request into *pending hotel confirmation* with the PMS reference |
| `booking.confirmed` | Confirms the booking, stores the PMS room number and reference |
| `booking.rejected` | Rejects the request (no availability) |
| `booking.cancelled` | Cancels the booking with the reason |

The PMS pushes `booking.confirmed` and `booking.cancelled` from
`POST /api/v1/reservations/:id/confirm` and `/:id/cancel` whenever the reservation
came from the website, so the guest's tracking page never stays on *pending*.

## Synchronisation worker

`server/services/website-sync.js` starts with the server (disable with
`NXB_DISABLE_WEBSITE_SYNC=1`). Every `sync_interval` seconds (5–60, default 10) it:

1. Pulls up to 25 pending events, applying each idempotently.
2. Acknowledges what it applied (failures stay queued and are logged).
3. Pushes the hotel profile and room catalogue every 10 minutes.
4. Pushes availability at least once a minute, with exponential back-off on errors.

The website side has matching cron workers (`process-booking-queue.php`,
`reconcile-payments.php`, `expire-bookings.php`, …) listed in
`booking-website/docs/CPANEL.md`.

## Notifications

Every booking — desk or website, paid or unpaid — is written to the PMS
notification inbox and appears on the 🔔 bell. See
[NOTIFICATIONS.md](NOTIFICATIONS.md) for the API, data model and alert types.

## Setup checklist

1. PMS: hotel profile, GSTIN, logo, room types, rooms, rates and availability are correct.
2. Website: installed, hotel content and branding done, Razorpay/SMTP configured.
3. Website: generate the API key for the PMS and copy URL + key + secret.
4. PMS: paste them and press **Connect with API key**. Confirm the handshake and
   that room categories and availability arrived.
5. Website: create a test *reserve now, pay at hotel* booking.
6. PMS: the reservation appears as `tentative`, unpaid, with a warning in the bell.
7. PMS: confirm it → the website shows it confirmed with the PMS reference.
8. Website: make a paid test booking and check the PMS payment is recorded once.
9. PMS: cancel a website booking → the website shows it cancelled.

## Troubleshooting

| Symptom | Check |
| --- | --- |
| PMS says handshake failed | Website URL uses HTTPS (or localhost), secret copied completely, website reachable from the PMS computer |
| Availability never updates | The website's `process-booking-queue.php` cron runs; PMS sync log shows `availability.sync` ok |
| Booking missing in PMS | PMS sync log / website sync events; reservation must not be filtered by status; request may have been rejected for no availability |
| Notification bell empty | User signed in, property has notifications, `GET /api/v1/notifications` returns data |
| Website stays on *pending hotel* | Confirm the booking in the PMS and check the sync log for `booking.confirmed` |
| Duplicate booking | Only one `website_booking_id` row is allowed; replayed events are acknowledged, not re-applied |

## Tests

```
npm run test:website     # unpaid website booking, notifications, idempotency, isolation
npm test                 # full PMS suite
```

The website's own checks are described in `booking-website/docs/API_DOCUMENTATION.md`.
