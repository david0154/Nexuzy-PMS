# Changelog

All notable changes to Nexuzy Booking are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project uses
[Semantic Versioning](https://semver.org/).

## [1.1.2] — 2026-12-03

### Fixed
* PMS-confirmed website bookings now apply the cumulative advance payment reported by Nexuzy PMS to the website payment ledger, so the advance appears in the booking balance and receipts.

## [1.0.0] — 2026-12-01

First public release. Developed by Nexuzy Lab, powered by Nexuzy PMS.

### Added

**Website**
* Premium responsive public site: homepage with search, rooms, room detail, gallery, facilities, restaurant,
  about, contact, FAQ, tracking and policy pages.
* Light and dark themes, hotel structured data, Open Graph metadata, `sitemap.xml` and `robots.txt`.
* Room cards with photographs, amenities, occupancy and live availability.

**Booking**
* Three booking methods: full payment, advance payment (percentage, custom or fixed) and
  reserve-without-payment ("pay at hotel").
* Full status model with validated transitions and per-booking status history.
* `NXB-YYYY-000001` booking numbers plus a separate request reference before confirmation.
* Configurable expiry of unpaid, unconfirmed requests (24/48/72/96 hours or custom) with temporary hold release.
* Paid-but-unconfirmed bookings move to `RECONCILIATION_REQUIRED`; confirmed advance/full bookings are protected.
* Coupons, seasonal/weekend rate rules and GST handling.

**Payments**
* Razorpay per-hotel keys, server-side orders, signature verification, amount/currency checks and idempotent
  webhooks.
* Direct hotel payments (cash, UPI, bank transfer, card terminal, cheque) with duplicate reference detection.
* Refund workflow for online and direct payments, with reconciliation.

**Admin**
* Dashboard, reservations, customers, rooms and media, rates, coupons, payments, refunds, staff and roles,
  content (pages, FAQ, gallery, testimonials, amenities), settings, backups and logs.
* Hotel branding, booking rules, payment, SMTP, Google, SEO, appearance and policy settings.
* PMS integration panel with credential generation, rotation, revocation and sync status.

**Documents and email**
* Branded PDFs with QR verification: request acknowledgement (NOT CONFIRMED), confirmed voucher, payment
  receipts, cancellation and refund receipts.
* PHPMailer over the hotel's SMTP with 27 transactional templates and PDF attachments.

**Platform**
* One-click `/install/` wizard for cPanel without SSH or Composer.
* Eight locked cron workers for expiry, reminders, sync, reconciliation, email, backups and holds.
* Encrypted, SHA-256 verified database and full backups with restore.
* Customer accounts, email verification, password reset and Google sign-in.
* HMAC-secured, outbound-only Nexuzy PMS integration with replay protection and a durable queue.
* Nexuzy PMS: Settings → Integrations → Nexuzy Booking Website, website synchronisation worker, and
  `ONLINE WEBSITE BOOKING` identification on reservations.

### Security
* Argon2id/bcrypt passwords, CSRF protection, prepared statements, rate limiting, secure cookies, audit logs and
  encrypted secrets at rest.

[1.0.0]: https://github.com/david0154/Nexuzy-PMS/releases/tag/booking-v1.0.0
