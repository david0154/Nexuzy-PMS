<p align="center">
  <img src="logo.png" alt="Nexuzy Booking icon" width="120">
</p>

<p align="center">
  <img src="logo_txt.png" alt="Nexuzy Booking" width="360">
</p>

<h1 align="center">Nexuzy Booking</h1>

<p align="center">
  <strong>Open-source hotel booking website · Self-hosted · Powered by Nexuzy PMS</strong>
</p>

<p align="center">
  <a href="https://github.com/david0154/nexuzy-booking/releases/latest"><img src="https://img.shields.io/github/v/release/david0154/nexuzy-booking?style=for-the-badge&logo=github&label=Latest%20Release&color=blue" alt="Latest Release"></a>
  <a href="https://github.com/david0154/nexuzy-booking/stargazers"><img src="https://img.shields.io/github/stars/david0154/nexuzy-booking?style=for-the-badge&logo=github&label=Stars" alt="GitHub Stars"></a>
  <a href="https://github.com/david0154/nexuzy-booking/network/members"><img src="https://img.shields.io/github/forks/david0154/nexuzy-booking?style=for-the-badge&logo=git&label=Forks" alt="GitHub Forks"></a>
  <a href="https://github.com/david0154/nexuzy-booking/issues"><img src="https://img.shields.io/github/issues/david0154/nexuzy-booking?style=for-the-badge&label=Issues" alt="GitHub Issues"></a>
  <a href="https://github.com/david0154/nexuzy-booking/blob/main/LICENSE"><img src="https://img.shields.io/github/license/david0154/nexuzy-booking?style=for-the-badge&label=License" alt="License"></a>
</p>

<p align="center">
  <img src="https://img.shields.io/badge/PHP-8.2%2B-777BB4?style=flat-square&logo=php&logoColor=white" alt="PHP 8.2+">
  <img src="https://img.shields.io/badge/MySQL-5.7%2B-4479A1?style=flat-square&logo=mysql&logoColor=white" alt="MySQL 5.7+">
  <img src="https://img.shields.io/badge/Hosting-cPanel%20%7C%20Apache%20%7C%20Nginx-informational?style=flat-square" alt="Hosting">
  <img src="https://img.shields.io/badge/License-MIT-green?style=flat-square" alt="MIT License">
</p>

<p align="center">
  <a href="https://github.com/david0154/nexuzy-booking/releases/latest">Download</a> ·
  <a href="docs/INSTALLATION.md">Installation</a> ·
  <a href="docs/PMS_INTEGRATION.md">PMS Integration</a> ·
  <a href="https://github.com/david0154/nexuzy-booking/issues">Report an Issue</a>
</p>

---

**Version 1.4.4** — a complete, open-source hotel booking website with a direct, self-hosted integration into Nexuzy PMS.

- Product: **Nexuzy Booking v1.4.4**
- Source code: **https://github.com/david0154/nexuzy-booking**
- Release packages: [`Nexuzy-Booking-v1.4.4-cpanel.zip`](https://github.com/david0154/nexuzy-booking/releases/download/v1.4.4/Nexuzy-Booking-v1.4.4-cpanel.zip) · [`Nexuzy-Booking-v1.4.4-source.zip`](https://github.com/david0154/nexuzy-booking/releases/download/v1.4.4/Nexuzy-Booking-v1.4.4-source.zip)
- Hotel system: **Nexuzy PMS v1.4.4 or newer** — [https://github.com/david0154/Nexuzy-PMS](https://github.com/david0154/Nexuzy-PMS) (separate repository, separate download)
- Documentation: [`docs/`](docs/INSTALLATION.md) — installation, cPanel, database, API, PMS integration, backup, upgrade
- Developed by [Nexuzy Lab](https://nexuzy.in) · Powered by Nexuzy PMS · MIT licensed
- Contact: [info@nexuzy.in](mailto:info@nexuzy.in)

---

Nexuzy Booking is the guest-facing website for hotels that run **Nexuzy PMS**. Each hotel downloads it,
installs it on its own domain and cPanel hosting, configures its own Razorpay, Google and SMTP credentials, and
connects it to its own PMS installation.

There is **no Nexuzy account, API key, licence server, central database or subscription**. Every hotel owns its
website, database, customers, reservations, photographs and payment records.

## What's new in v1.4.4

The v1.4.4 release adds review QR support from Nexuzy PMS and richer guest reviews:

- The connected PMS generates a front-desk review QR automatically and syncs it to this website.
- The QR opens the public website review form. Hotel name and email must match the website hotel profile. Reviews from the room QR guest portal are also sent from the PMS and published on the website.
- The PMS can enable or disable Review QR in Settings. Disabling it deactivates the printed token on this website.
- Guests add name and review; email, rating and photo are optional.
- Reviews from a valid PMS QR or a verified website booking publish straight away. Other public reviews wait for hotel approval.
- Website booking reviews and front-desk QR reviews show on the Reviews page and in the home page testimonials, with source, rating and photo.
- Reviews and moderation status sync back to the PMS. The review QR is not printed on bills or invoices.

## What's new in v1.4.3

The v1.4.3 release fixes the payment-mode checkout display and reserve booking fields:

- When Razorpay is disabled, checkout offers only Reserve now, pay at the hotel.
- The 30% advance and remaining balance split are no longer shown when online payment is unavailable.
- Checkout shows the full booking total as amount payable at the hotel and states that no online payment is required.
- The server rejects full and advance booking methods when Razorpay is disabled.
- New reserve bookings store advance amount 0, paid amount 0 and balance equal to the total.
- Room pricing, GST and website date adjustments are unchanged.

## What's new in v1.4.2

The v1.4.2 release fixes date-wise website price display and PDF totals:

- Each night of a stay uses its own price: hike dates use the date adjustment, normal dates keep the standard rate.
- Room cards, room details and checkout list every night's rate. They no longer show an averaged adjustment as a price for every night.
- Booking PDFs show standard room charges, the website date adjustment, room charges, GST, total, paid and balance correctly. They match the booking page.
- The PMS room rate is unchanged.

## What's new in v1.4.1

The v1.4.1 release adds website-only date-wise price adjustments:

- Admin → Rates & seasonal pricing can add a fixed amount per night on selected dates (for example standard ₹1,500 + ₹500 on 24 Dec 2026 = ₹2,000 on the website).
- The PMS room rate does not change. Normal PMS and walk-in bookings keep the hotel rate.
- Room cards, room details, checkout, booking summary and payment page show the standard rate and the adjusted website price.
- The server recalculates the final price when the booking is saved.
- Rules can be enabled or disabled without deleting them.

## What's new in v1.4.0

The v1.4.0 release adds central diagnostics and keeps the recent website improvements:

- **Central diagnostics** — the website sends sanitized error logs, crash reports, security events and health snapshots to the central diagnostics dashboard. Data waits in a local queue when the site is offline. No guest data, passwords or tokens are sent.
- **Diagnostics cron worker** — new `cron/diagnostics.php` sends the queue from cPanel cron or the site URL.
- **Includes all v1.3.9, v1.3.8 and v1.3.7 changes** — Nexuzy v2.0 theme, editable dining details, readable colours, phone layout fixes, booking invoice PDF fixes, refunds from Nexuzy PMS and security headers.

Release: [Nexuzy Booking v1.4.2](https://github.com/david0154/nexuzy-booking/releases/tag/v1.4.2)

---

## Branding assets

The repository includes these Nexuzy Booking brand assets:

| File | Purpose |
| --- | --- |
| [`logo.png`](logo.png) | Logo mark / application logo |
| [`logo_txt.png`](logo_txt.png) | Nexuzy Booking text logo / wordmark |
| [`icon.ico`](icon.ico) | Windows/browser icon asset |

The README header uses `logo.png` and `logo_txt.png` directly from the repository root. Hotels can replace the temporary hotel-facing logo and email branding from **Settings → Branding** after installation.

---

## What it does

* Premium, responsive, mobile-first hotel website (homepage, rooms, gallery, restaurant, facilities, FAQ,
  contact, legal pages, light/dark themes, SEO, structured data, sitemap).
* Live room availability published by the hotel's own Nexuzy PMS.
* Three booking methods:
  * **Full payment** through the hotel's Razorpay account.
  * **Advance payment** (10/20/25/30/50 %, custom percentage or a fixed amount) with a balance due later.
  * **Reserve now, pay at hotel** — a labelled *PENDING HOTEL CONFIRMATION* request, no online payment.
* Server-verified payments (signature + amount + currency + idempotent webhooks). The browser is never trusted.
* Hotel staff admin panel: reservations, direct payments (cash/UPI/bank/card terminal), refunds, rooms and
  photographs, seasonal rates, coupons, customers, staff roles, content, backups, security and sync logs.
* Branded PDFs: booking request (marked *not confirmed — pending hotel confirmation*), confirmed voucher,
  **booking invoice** (full or advance payment, with balance due), payment receipts, cancellation and refund
  receipts.
* Temporary default logo, icon and e-mail header ship with the release; every hotel replaces them under
  **Settings → Branding**. The *Powered by Nexuzy PMS* credit in the website footer and on every PDF is part
  of the licence and cannot be removed.
* Privacy, terms, refund, cancellation, cookie and payment policies are edited from **Settings → Policies**
  and published in the site footer automatically.
* Automatic expiry of unpaid, unconfirmed requests (72 hours by default) with temporary hold release.
* Customer accounts, Google sign-in, booking tracking, invoices and receipts.
* Encrypted, SHA-256 verified backups with restore.
* One-click `/install/` wizard that needs no SSH, Composer or build step.

## Requirements

| Component | Requirement |
| --- | --- |
| PHP | 8.2 or newer (8.3 recommended) |
| Extensions | `pdo_mysql`, `openssl`, `mbstring`, `curl`, `zlib` (required); `gd`, `zip`, `fileinfo` (recommended) |
| Database | MySQL 5.7+ / MariaDB 10.3+ |
| Web server | Apache with `mod_rewrite`, or Nginx with the supplied rules |
| HTTPS | Required for secure cookies and online payments |
| Cron | cPanel cron or system cron for the eight workers |
| PMS | Nexuzy PMS 1.4.4 or newer for the optional integration |

## Download v1.4.4

- **cPanel / production package:** [Nexuzy-Booking-v1.4.4-cpanel.zip](https://github.com/david0154/nexuzy-booking/releases/download/v1.4.4/Nexuzy-Booking-v1.4.4-cpanel.zip)
- **Source package:** [Nexuzy-Booking-v1.4.4-source.zip](https://github.com/david0154/nexuzy-booking/releases/download/v1.4.4/Nexuzy-Booking-v1.4.4-source.zip)
- **Checksums:** [SHA256SUMS.txt](https://github.com/david0154/nexuzy-booking/releases/download/v1.4.4/SHA256SUMS.txt)
- **All release assets and notes:** [GitHub v1.4.4 release](https://github.com/david0154/nexuzy-booking/releases/tag/v1.4.4)

## Installation (cPanel, no SSH)

1. Create an empty MySQL database and user in cPanel → **MySQL® Databases**; grant the user all privileges.
2. Upload the release ZIP and extract it so that `public/` is your document root. If your host only allows
   `public_html`, extract the project one level above `public_html` and point the domain at `public/`, or keep the
   supplied root `.htaccess` which forwards everything into `public/`.
3. Visit `https://your-domain.com/install/`.
4. Follow the wizard: server checks → hotel details → database → administrator account → optional email,
   Google and Razorpay.
5. Delete the `installer/` folder.
6. Sign in at `/admin/login`, then open **Settings** to finish branding, policies, SMTP and payments.
7. Open **Settings → API & Integrations**, click **Add Nexuzy PMS**, give the hotel a name and confirmation
   e-mail, then copy the website URL, API key and secret into the PMS (**Settings → API & Integrations**).
8. Schedule the cron jobs listed in `docs/CPANEL.md`.

Detailed steps: [`docs/INSTALLATION.md`](docs/INSTALLATION.md) · cPanel specifics and the one-click installer: [`docs/CPANEL.md`](docs/CPANEL.md) · PMS integration: [`docs/PMS_INTEGRATION.md`](docs/PMS_INTEGRATION.md)

## Connect the PMS

The PMS always initiates the connection **outbound** to your website, so no router port is opened and your PMS
and SQLite database are never exposed to the internet.

1. **Website:** Admin → **Settings → API & Integrations** → enter the hotel name and its confirmation e-mail
   → **Add Nexuzy PMS**. The panel shows the website's own API base URL (detected automatically from the
   domain, including behind a proxy), the API key and the secret. Copy all three; the secret is shown once.
2. **PMS:** **Settings → API & Integrations → Nexuzy Booking Website** → paste the website URL, API key and
   secret → **Connect with API key**. The PMS verifies the signed handshake, saves the encrypted secret and
   immediately pushes the hotel profile, room categories, rates and live availability to the website.
3. Repeat for each hotel: the website supports **multiple API keys**, and every room category is linked to the
   hotel that owns it. A booking is sent only to that hotel's PMS and its confirmations go to that hotel's
   e-mail.

## Payments, confirmations and invoices

* A request is always created as *pending hotel confirmation* until the PMS confirms it.
* **Zero payment** — the guest receives the request PDF marked *not confirmed*; if the stay is not paid and the
  hotel has not confirmed within the configured window (3 days by default) the request expires automatically.
* **Advance payment** (10/20/25/30/50 %, custom or fixed) — once Razorpay's signature, amount and currency are
  verified server-side, the advance is recorded and the booking invoice (paid advance + balance due) is mailed.
* **Full payment** — after server-side verification the booking is confirmed by the PMS and the confirmed
  voucher plus paid invoice are mailed.
* If a paid request cannot be confirmed, it becomes `RECONCILIATION_REQUIRED`; nothing is ever deleted.
* Every invoice is a branded PDF with the hotel logo, GSTIN, verification code and the fixed Nexuzy footer.

Requests are signed with HMAC-SHA256 over `timestamp + nonce + sha256(body)` with a 300-second clock window,
single-use nonces, idempotent event ids and a durable retry queue. See [`docs/API_DOCUMENTATION.md`](docs/API_DOCUMENTATION.md).

### Notifications on the PMS

Every booking sent to Nexuzy PMS — paid, advance or **reserve now, pay at hotel** — appears in the PMS 🔔
booking notification bell and in its reservations list. Unpaid online requests arrive as `tentative` / `unpaid`
and are flagged with a warning, and a request refused for lack of availability raises a critical alert, so
reception never has to guess that an online booking arrived. When the hotel confirms or cancels it in the PMS,
the new status is pushed back to this website automatically. PMS-side details: `docs/NOTIFICATIONS.md` in the
[Nexuzy PMS repository](https://github.com/david0154/Nexuzy-PMS).

End-to-end flow, event reference and the setup checklist: [`docs/PMS_INTEGRATION.md`](docs/PMS_INTEGRATION.md).

## Cron workers

| Script | Suggested schedule |
| --- | --- |
| `cron/expire-bookings.php` | every 5 minutes |
| `cron/send-expiry-reminders.php` | every 30 minutes |
| `cron/process-booking-queue.php` | every 1–5 minutes |
| `cron/reconcile-payments.php` | every 5–15 minutes |
| `cron/send-booking-emails.php` | every 1–5 minutes |
| `cron/backup-database.php` | every 6 hours |
| `cron/backup-files.php` | daily |
| `cron/cleanup-expired-holds.php` | every 10 minutes |
| `cron/diagnostics.php` | every 5–15 minutes |

Every worker takes a row lock in `job_locks`, so overlapping runs are skipped instead of duplicating work. From
the web they require `?token=...` (the token shown in Admin → Settings → Nexuzy PMS).

## Project structure

```
booking-website/
  app/            Controllers, Services, Core, Support, Models
  config/         config.sample.php and the generated config.php
  database/       Migrations (schema) and seeds
  installer/      One-click installation wizard
  cron/           Eight locked background workers
  public/         Document root: index.php, assets, uploads
  resources/      Views (public + admin), CSS, JS, email templates
  routes/         web.php, admin.php, api.php
  storage/        logs, cache, backups, private, sessions
  vendor/         Bundled PHPMailer (no Composer needed at runtime)
```

## Documentation

* [Installation](docs/INSTALLATION.md)
* [cPanel deployment](docs/CPANEL.md)
* [API and PMS integration](docs/API_DOCUMENTATION.md)
* [Database schema](docs/DATABASE.md)
* [Backup and restore](docs/BACKUP.md)
* [Upgrading](docs/UPGRADE.md)
* [Security](SECURITY.md)
* [Changelog](CHANGELOG.md)

## Security in brief

Argon2id/bcrypt passwords, prepared statements everywhere, CSRF on every state-changing route, HTTP-only
SameSite cookies, rate limiting, HMAC API authentication with replay protection, Razorpay signature and amount
verification, encrypted backups, secure upload validation and audit logging. Secrets are encrypted at rest and
never rendered into JavaScript.

## License

MIT — see [LICENSE](LICENSE). PHPMailer is bundled under LGPL-2.1 (`vendor/PHPMailer/LICENSE`).

---

Developed by **Nexuzy Lab** · Powered by **Nexuzy PMS** · <https://nexuzy.in>
