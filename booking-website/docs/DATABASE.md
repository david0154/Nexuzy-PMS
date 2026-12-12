# Database

MySQL 5.7+ / MariaDB 10.3+, `utf8mb4` / `utf8mb4_unicode_ci`, InnoDB, UTC timestamps stored as `DATETIME`.
Money is `DECIMAL(12,2)`; never floats. The schema is created by `database/migrations/0001_initial.sql`, applied
by the installer or by `php cron/_bootstrap.php`-style migration runs. Applied files are recorded in `migrations`.

## Tables

### Configuration and identity

| Table | Purpose |
| --- | --- |
| `settings` | Key/value application settings (SMTP, Razorpay, Google, booking rules, branding). Values marked secret are encrypted. |
| `hotels` | Hotel profile, address, contact, GSTIN, check-in/out times, currency, logo. Single-row in practice; multi-property ready. |
| `users` | Customers and staff. `role` ∈ `admin`, `manager`, `staff`, `customer`; `is_active` enables/disables an account; password hash + `email_verified_at`. |
| `oauth_accounts` | Google (or other) identities linked to a user. Never grants staff role. |
| `sessions` | Server-side sessions, revocable per user. |
| `password_resets` | Single-use, expiring reset tokens (hashed). |

### Inventory and pricing

| Table | Purpose |
| --- | --- |
| `room_types` | Website-facing room categories, mirrored from the PMS by `pms_room_type_id` (name, rate, occupancy, amenities, media id, and the AC / Non-AC choice: `ac_type`, `ac_options`, `ac_room_counts`; a Both room counts in the AC list and in the Non-AC list, and `both` says how many such rooms exist). |
| `room_media` | Photographs and captions per room type, ordered. |
| `room_availability` | Per date per room type: `available_rooms`, `rate`, `stop_sell`, `min_stay`, `closed_arrival` published by the PMS. |
| `rate_rules` | Seasonal/weekend/custom rules: date range, adjustment type (percent/fixed), priority. |
| `coupons` | Discount codes: type, value, min/max, usage limits, validity window, room-type restriction. |

### Bookings

| Table | Purpose |
| --- | --- |
| `bookings` | One row per reservation or request. `booking_number` (`NXB-YYYY-000001`), `request_reference`, guest snapshot, dates, rooms, occupancy, `room_total`, `discount_total`, `tax_total`, totals, `booking_method` (full/advance/reserve), `status`, `payment_status`, `source`, `pms_sync_status`, `pms_reservation_id`, `pms_assigned_room`, `expires_at`, `hold_until`, `coupon_code`. |
| `booking_guests` | Additional guests per booking (name, age, ID type/number). |
| `booking_holds` | Temporary inventory holds created by a request, released on expiry or confirmation. |
| `booking_status_history` | Append-only audit: `from_status`, `to_status`, `actor_type`, `actor_id`, `reason`, `payment_reference`, `pms_reference`, `created_at`. |
| `payments` | `provider` (razorpay/manual), `gateway_order_id`, `gateway_payment_id`, `gateway_signature`, amount, currency, method, status, `recorded_by`, reconciliation flags. |
| `refunds` | Refund amount, reason, gateway refund id, status, who processed it. |
| `number_sequences` | Per-year counters behind `NXB-YYYY-000001`, incremented under a lock. |

### PMS integration

| Table | Purpose |
| --- | --- |
| `pms_connections` | One row per PMS key: `key_id`, encrypted `secret`, `secret_hint`, permissions, enabled flags, sync interval, last success/error, revoked timestamp. |
| `pms_nonces` | Replay protection — every accepted nonce with its expiry. |
| `sync_events` | Website→PMS queue: `event_id`, `type`, `payload`, direction, status (pending/delivered/processed/failed), attempts, `available_at`, `delivered_at`, `processed_at`, last error. |
| `sync_queue` | PMS→website inbound events awaiting processing. |
| `webhook_events` | Raw Razorpay webhooks by unique `event_id` (idempotency). |
| `idempotency_records` | Generic idempotency keys for API writes. |

### Content

| Table | Purpose |
| --- | --- |
| `pages` | Policy/legal/content pages with slug, title, body, SEO fields, publish state. |
| `galleries` | `title`, `caption`, `image_path`, `category`, `sort_order`, `is_active`. |
| `faqs` | Question, answer, category, order, active. |
| `testimonials` | `guest_name`, `location`, `rating`, `message`, `stay_date`, active. |
| `amenities` | `name`, `icon`, `description` — used by rooms and the hotel page. |

### Operations

| Table | Purpose |
| --- | --- |
| `email_logs` | Every outbound email: recipient, template, subject, status (queued/sent/failed), error, sent_at, related booking. |
| `admin_activity_logs` | Who changed what and when. |
| `security_logs` | Sign-in attempts, rate-limit hits, API authentication failures. |
| `backup_logs` | Backup type, filename, size, SHA-256, encryption flag, status. |
| `job_locks` | One row per running cron worker with an expiry, so overlapping runs are skipped. |
| `migrations` | Applied migration files with timestamps. |

## Booking status model

`DRAFT` → `PENDING_PAYMENT` / `PENDING_HOTEL_CONFIRMATION` → `CONFIRMED` → `CHECKED_IN` → `CHECKED_OUT` → `COMPLETED`,
plus `CANCELLED`, `EXPIRED`, `NO_SHOW` and `RECONCILIATION_REQUIRED`. Transitions are validated in
`BookingService` and every accepted change writes a `booking_status_history` row. Records are never deleted.

Expiry: an unpaid, unconfirmed request expires at `expires_at` (default 72 h) — its hold is released and the status
becomes `EXPIRED`. Confirmed full or advance bookings never expire. A paid booking the PMS has not confirmed becomes
`RECONCILIATION_REQUIRED` and is left for staff.

## Retention and maintenance

* Bookings, payments and audit rows are retained indefinitely; the application has no destructive cleanup.
* `pms_nonces` rows older than the signing window are pruned by `cron/cleanup-expired-holds.php`.
* `sessions` and `password_resets` expire automatically.
* Backups do not delete data; restore is explicit and confirmed.

## Backing up

Use **Admin → Backups** or `cron/backup-database.php`. See [`BACKUP.md`](BACKUP.md). Never copy a live
`ibdata1`/`.frm` file set; always use `mysqldump` (the application does) so the dump is transactionally consistent.
