# API documentation — Nexuzy Booking ↔ Nexuzy PMS

The hotel's own Nexuzy PMS is the **only** client of this API. It always initiates the connection outbound over
HTTPS, so no inbound port is opened on the hotel network and SQLite is never exposed.

Base URL: `https://your-domain.com/api/pms`

All endpoints are `POST` with a JSON body and return JSON.

## 1. Authentication

Credentials are generated on the website (**Admin → Settings → API & Integrations → Add Nexuzy PMS**) and
pasted into the PMS (**Settings → Integrations → Nexuzy Booking Website → Connect with API key**):

* `key_id` — public identifier, safe to log.
* `secret` — shown once, stored encrypted on both sides.

Every request carries:

| Header | Value |
| --- | --- |
| `x-nxb-key` | the key id |
| `x-nxb-timestamp` | Unix seconds, UTC |
| `x-nxb-nonce` | random 16–40 characters, unique per request |
| `x-nxb-signature` | see below |
| `Content-Type` | `application/json` |

Signature:

```
bodyHash  = sha256(rawRequestBody)          // hex
signature = HMAC-SHA256(secret, timestamp + "\n" + nonce + "\n" + bodyHash)   // hex
```

Verification rules:

* The timestamp must be within **300 seconds** of server time; otherwise `409 stale_timestamp`.
* A nonce is accepted **once** (stored in `pms_nonces`); a replay returns `401 replayed_nonce`.
* The signature is compared with `hash_equals` to avoid timing leaks.
* Revoked or unknown keys return `401 unknown_key`.
* Rate limit: 240 requests per minute per key.

Error body:

```json
{ "success": false, "error": "invalid_signature", "server_time": "2026-12-01T10:00:00+00:00" }
```

## 2. Endpoints

### `POST /api/pms/handshake`

Verifies credentials and returns the website profile. Use it for **Test connection**.

Response:

```json
{
  "success": true,
  "product": "Nexuzy Booking",
  "version": "1.0.0",
  "website": "https://your-domain.com",
  "hotel": { "name": "…", "currency": "INR" },
  "room_types": [{ "pms_room_type_id": "…", "name": "Deluxe" }],
  "connection": { "key_id": "nxb_…", "label": "Hotel A PMS", "hotel_name": "Hotel A", "hotel_email": "reservations@hotel.com" },
  "status": { "connected": true, "online": true, "label": "Connected and syncing" }
}
```

### `POST /api/pms/pull`

Returns queued website→PMS events. Request `{ "limit": 25 }` (max 50).

```json
{
  "success": true,
  "server_time": "…",
  "events": [
    { "event_id": "uuid", "type": "reservation.request", "payload": { }, "created_at": "…" }
  ],
  "pending": 3
}
```

Events are marked `delivered` when handed out. They are re-offered if the PMS never acknowledges, so a network
drop cannot lose a reservation.

### `POST /api/pms/ack`

Acknowledge processed events: `{ "event_ids": ["uuid", "uuid"] }` → `{ "success": true, "acknowledged": 2 }`.

### `POST /api/pms/push`

Send one to 100 inbound events:

```json
{ "events": [ { "event_id": "uuid", "type": "availability.snapshot", "payload": { } } ] }
```

Response:

```json
{ "success": true, "accepted": ["uuid"], "rejected": [{ "event_id": "uuid", "error": "unsupported_event" }] }
```

Every event id is stored uniquely, so resending is a no-op (`duplicate: true`).

### `POST /api/pms/status`

Returns connection health and queue depth: `{ success, connection, queue, server_time }`.

## 3. Event types

### Website → PMS (via `pull`)

| Type | Payload |
| --- | --- |
| `reservation.request` | `website_booking_id`, `request_reference`, `booking_number`, `pms_room_type_id`, `room_type_name`, `check_in`, `check_out`, `nights`, `rooms`, `adults`, `children`, `rate_per_night`, `total_amount`, `advance_amount`, `paid_amount`, `currency`, `booking_method` (`full`/`advance`/`reserve`), `hold`, `hold_until`, `ac_preference` (`ac` or `non_ac`), `special_requests`, `guest{name,email,phone,address,city,country,gstin}`, `payments[]`, `website_url`, `created_at`, and for staff approval `mode: "staff_confirm"`, `approved_by` |
| `booking.cancel` | `booking_id`, `booking_number`, `pms_reservation_id`, `reason` |
| `payment.record` | `booking_id`, `booking_number`, `pms_reservation_id`, `amount`, `method` (`cash`/`upi`/`bank_transfer`/`card_terminal`/`cheque`), `reference`, `paid_at`, `paid_amount`, `total_amount`, `balance_amount` |
| `sync.request` | `scope`: `availability`, `room_types`, `profile` or `all` |

### PMS → Website (via `push`)

| Type | Payload |
| --- | --- |
| `hotel.profile` | `name`, `tagline`, `description`, `address_line1`, `city`, `state`, `pincode`, `phone`, `email`, `gstin`, `checkin_time`, `checkout_time`, `currency`, `currency_symbol`, `timezone` |
| `roomtype.sync` | `room_types[]` with `pms_room_type_id`, `name`, `code`, `base_rate`, `max_occupancy`, `adult_capacity`, `child_capacity`, `extra_adult_rate`, `tax_rate`, `total_rooms`, `description`, `amenities[]`, `ac_types[]` (`ac`/`non_ac`), `ac_type` (`ac`, `non_ac` or `mixed`), `has_ac`, `has_non_ac`, `ac_room_counts` (`{ac, non_ac, both}`; a Both room counts in `ac` and in `non_ac`, and `both` says how many rooms it is). The payload also carries a top-level `ac_options[]`. |
| `availability.snapshot` | `days[]` = `{ date: "YYYY-MM-DD", rooms: [{ pms_room_type_id, available, rate }] }` |
| `booking.confirmed` | `website_booking_id`, `request_reference`, `booking_number`, `pms_reservation_id`, `pms_booking_reference`, `pms_assigned_room` |
| `booking.held` | same identifiers, for a request held pending staff approval (`hold_until` optional) |
| `booking.rejected` | same identifiers plus `reason` |
| `booking.cancelled` | same identifiers plus `reason` |
| `payment.recorded` | same identifiers plus `amount`, `method`, `reference`, `paid_at`, `paid_amount`, `total_amount`, `balance_amount` |
| `sync.ping` / `sync.error` | `{ message }` |

## 4. Guarantees and limits

* **Idempotency** — event ids are unique; repeating a push never duplicates a booking or payment.
* **Ordering** — events are delivered oldest first, but the PMS must compare booking state rather than assume order.
* **Retries** — unacknowledged events are re-offered after a delay; the PMS should be able to re-process them.
* **Authority** — the PMS owns inventory, allocation and confirmation. The website owns customers, content and
  payment records. A verified website payment never overrides a PMS rejection: the booking becomes
  `RECONCILIATION_REQUIRED`.
* **Offline website or PMS** — when the PMS cannot be reached, the website stops guaranteeing availability and
  routes new bookings to hotel confirmation. Nothing is confirmed automatically.

## 5. Example: signing a request in Node.js

```js
const crypto = require('crypto');

function sign(secret, bodyString) {
  const timestamp = String(Math.floor(Date.now() / 1000));
  const nonce = crypto.randomBytes(16).toString('hex');
  const bodyHash = crypto.createHash('sha256').update(bodyString).digest('hex');
  const signature = crypto.createHmac('sha256', secret)
    .update(`${timestamp}\n${nonce}\n${bodyHash}`)
    .digest('hex');
  return { timestamp, nonce, signature };
}
```

## 6. Versioning

The API path is stable for the 1.x series. New event types are additive and ignored by older installations with
`unsupported_event`. `server_time` is included in every response so a client can detect clock drift.
