# Booking notifications

Nexuzy PMS keeps a per-property notification inbox so the front desk learns
about a booking without refreshing the reservations screen. Every new booking
raises one alert — taken at reception, or received from the hotel's own
**Nexuzy Booking** website (paid, partially paid or unpaid).

## Where it appears

The 🔔 bell in the top header shows the unread count. Clicking it opens the
latest 25 alerts; clicking an alert marks it read and opens the reservation.
**Mark all read** clears the badge. The bell polls every 60 seconds, so an
online request taken while nobody is looking still appears within a minute.

The inbox is also readable through the API:

| Method | Endpoint | Purpose |
| --- | --- | --- |
| `GET` | `/api/v1/notifications?limit=25&unread=1` | List alerts and the unread count |
| `POST` | `/api/v1/notifications/:id/read` | Mark one alert read |
| `POST` | `/api/v1/notifications/read-all` | Mark every alert read |

All three endpoints require a signed-in staff session and are scoped to the
`property_id` on that session. A hotel can never read another hotel's inbox.

## Alerts created today

| Type | Severity | Raised when |
| --- | --- | --- |
| `booking.new` | `info` (unpaid) / `success` | A reservation is created at the front desk |
| `booking.website` | `warning` (unpaid) / `success` | Nexuzy Booking sends a booking request |
| `booking.website_rejected` | `critical` | A website request is refused because no room is available |

Each alert carries `entity_type = "reservation"`, the PMS reservation id, and
JSON `metadata` with the booking reference, website booking id, payment status,
stay dates, total and guest name. An unpaid website request is a **warning** and
its title says *(unpaid)*, so it is never confused with a confirmed, paid stay.

## How an alert is written

`server/services/notifications.js` exposes `bookingCreated(propertyId, reservation,
{ source, unpaid })`, used by:

* `server/modules/reservations/routes.js` — after a front-desk reservation commits.
* `server/services/website-sync.js` — after an inbound website request is stored,
  and when it is rejected for lack of availability.

The write is deliberately defensive: a notification failure is logged and never
fails the booking or the payment transaction.

## Data model

Table `notifications` (created by `schema.sql` for new installs and by
`server/config/migrations.js` for upgrades):

| Column | Meaning |
| --- | --- |
| `id` | UUID |
| `property_id` | Owning property |
| `type` | One of the types above |
| `title`, `message` | Human-readable alert text |
| `severity` | `info`, `success`, `warning`, `critical` |
| `entity_type`, `entity_id` | What the alert points at (for example a reservation) |
| `link` | Optional API path used by integrations |
| `metadata` | JSON detail for debugging and future filters |
| `is_read`, `read_at`, `created_at` | Inbox state |

Indexes: `(property_id, is_read, created_at)` for the badge and
`(property_id, entity_type, entity_id)` for lookups.

## Duplicate protection

Alerts are created only when a **new** reservation row is written. A replayed
website event is answered by the idempotent branch in `website-sync.js` and does
not create a second booking or a second alert (asserted by
`test/website-integration-tests.js`).

## Adding a new alert type

1. Add the constant to `TYPES` in `server/services/notifications.js`.
2. Call `notifications.create(propertyId, { type, title, message, severity,
   entityType, entityId, metadata })` at the event boundary.
3. Nothing else is required — the header bell, the API and the unread count pick
   it up automatically.

## Verified behaviour

`test/website-integration-tests.js` covers: an unpaid website booking becomes a
tentative PMS reservation and raises a warning alert; a front-desk booking raises
its own alert; a replayed event does not duplicate the booking or the alert;
read/read-all update the unread count; an overbooked request is rejected and
alerted; another property's alerts never appear in this hotel's inbox.

Run it alone with:

```
npm run test:website
```
