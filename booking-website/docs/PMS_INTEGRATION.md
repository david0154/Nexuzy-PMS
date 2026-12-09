# Nexuzy PMS integration

Nexuzy Booking is the guest website; **Nexuzy PMS v1.2.3**
([github.com/david0154/Nexuzy-PMS](https://github.com/david0154/Nexuzy-PMS)) is the
hotel system this website talks to. Both run on the hotel's own hosting. There is
no Nexuzy account, API key, licence server, central database or subscription.

## What the connection does

* **PMS → website**: hotel profile and branding, room categories with rates and
  photos, and live availability. The website never invents availability.
* **Website → PMS**: every booking request (paid, advance or *reserve now, pay at
  hotel*), verified online payments, and cancellations.
* **PMS → website**: confirmation, rejection, cancellation, the PMS booking
  reference and the assigned room number.

The PMS opens the connection outbound over HTTPS. The website never needs an open
API port and the PMS is never exposed to the internet.

## When the PMS is offline

Guests can still book. The website keeps the last availability snapshot it
received, marks it as stale, and offers **Reserve now, pay at the hotel** instead
of online payment. The request is stored immediately and queued in `sync_events`.

When the PMS reconnects, its next poll collects the queue, validates
availability and returns `booking.confirmed`, `booking.held` or
`booking.rejected`; the next availability push replaces the stale snapshot. No
online payment is taken while availability is unverified, so nothing has to be
refunded if the room is gone.

## Connect

1. In the website: **Admin → Settings → API & Integrations**.
2. Choose **Add Nexuzy PMS**. A connection label is enough: the hotel name and
   the confirmation mailbox are filled from the PMS profile on the first sync
   (you may type them ahead of time if you prefer).
3. Copy the three values the panel shows:
   * **API base URL** — detected automatically (`https://your-hotel.com`), with a
     copy button. Set `app.url` in `config/config.php` if your site sits behind a
     proxy that hides the real host.
   * **API key** (`key_id`).
   * **API secret** — shown once; only a hash is stored on the website.
4. In Nexuzy PMS: **Settings → Integrations → Nexuzy Booking Website**, paste the
   URL, key and secret, then **Connect with API key**.
5. The PMS performs a signed handshake and immediately pushes its hotel profile,
   room categories, rates and availability. The website's rooms page is live.

Repeat steps 2–4 for each hotel this website serves. Every connection has its own
key, its own PMS, its own confirmation e-mail and its own rooms; a booking is only
ever sent to the PMS that owns its room category.

## Cron is part of the integration

The website talks to the PMS from its workers, not from the guest's browser:

| Worker | What it does |
| --- | --- |
| `cron/process-booking-queue.php` | Sends booking requests and acknowledgements to the PMS |
| `cron/reconcile-payments.php` | Confirms payments the PMS reports and re-checks gateway status |
| `cron/expire-bookings.php` | Expires unpaid, unconfirmed requests (72 h by default) |
| `cron/send-booking-emails.php` | Sends request/confirmation/payment e-mails |

See [CPANEL.md](CPANEL.md) for the exact cron lines. If these workers do not run,
the PMS handshake succeeds but booking events never leave the website.

## Statuses the guest sees

| Website status | Meaning |
| --- | --- |
| `PENDING_PMS` | Request queued for the PMS |
| `PENDING_HOTEL_CONFIRMATION` | The PMS holds the room; the hotel has not approved an unpaid request yet |
| `CONFIRMED` | Confirmed by the PMS or paid in full |
| `REJECTED` | The PMS refused the request (no availability) |
| `CANCELLED` | Cancelled from either side |
| `EXPIRED` | An unpaid, unconfirmed request passed its expiry window |

## Unpaid bookings

*Reserve now, pay at hotel* is a first-class booking method. The website sends a
`reservation.request` with `paid_amount = 0`; the PMS stores it as `tentative` /
`unpaid` and raises a **warning** in its notification bell, titled
*Website booking … (unpaid)*. Reception can approve it from the PMS reservations
screen, which pushes `booking.confirmed` back to the website.

Expiry never deletes the booking on either side: the website marks its own record
`EXPIRED`, and the PMS keeps its reservation (cancel it there if the hotel wants
the room back).

## Notifications in the PMS

Every website booking — paid, advance or unpaid — appears in the PMS 🔔 booking
notifications, and an overbooked request raises a critical alert. Details are in
the PMS repository: `docs/NOTIFICATIONS.md`.
