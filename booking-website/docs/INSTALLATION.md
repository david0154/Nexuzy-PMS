# Installation

Nexuzy Booking installs in about ten minutes on shared cPanel hosting. No SSH, Composer, Node.js or Docker is
needed: PHPMailer ships inside `vendor/` and the schema is created by the browser wizard.

## 1. Before you begin

Collect:

* Your domain, e.g. `https://www.yourhotel.com`.
* An empty MySQL database **name**, **user** and **password** from cPanel → MySQL® Databases.
* Your hotel's legal name, address, phone, email and GSTIN (optional).
* An administrator name, email and password (8+ characters).
* Optional: SMTP details, Google OAuth client ID/secret, Razorpay key ID/secret.

> Keep the database user limited to this one database. Never reuse your hosting control-panel password.

## 2. Upload the files

**Preferred layout** — document root points at `public/`:

```
/home/account/booking-website/      ← private application
/home/account/public_html/          ← contents of booking-website/public/
```

On cPanel, `public_html` cannot be moved, so use one of these:

* **Addon domain / subdomain:** set the document root to `booking-website/public` in *Domains*.
* **Main domain only:** upload the whole project one level above `public_html` (for example
  `/home/account/booking-website`) and copy `public/*` into `public_html`, adjusting `RewriteRule` paths. The
  supplied root `.htaccess` also forwards requests into `public/` when the project sits directly inside
  `public_html`.

Never upload `config/config.php`, `storage/` or `vendor/` into a public folder.

## 3. Run the installer

Open `https://your-domain.com/install/`.

| Step | What happens |
| --- | --- |
| 1 | PHP version, extensions and folder permissions are checked. Required items must pass. |
| 2 | You enter the website, hotel, database and administrator details. |
| 3 | The wizard writes `config/config.php`, runs the schema migration, seeds the hotel profile, policy pages, FAQ, amenities and gallery placeholders, creates the administrator, and writes `storage/installed.lock`. |

If the database connection fails, confirm the host is `localhost` (or the host your provider specifies), the user
has privileges on the database, and the password has no unsupported characters.

## 4. Lock the installer

Delete the `installer/` folder — or rename it to `installer-disabled`. The lock file already prevents a second
run, but removing the folder removes the attack surface completely.

## 5. First sign-in

1. Open `https://your-domain.com/admin/login`.
2. Sign in with the administrator account created in step 2.
3. Open **Settings**:
   * Hotel information, logo, favicon and hero image.
   * Booking rules: advance percentage and request expiry (72 hours by default).
   * Payments: Razorpay keys, webhook secret and the webhook URL shown on screen.
   * Email: SMTP host, port, encryption, credentials and a test email.
   * Google: client ID, secret and the exact redirect URI.
   * Policies, SEO and appearance.
4. Add room photographs and descriptions under **Rooms** (categories themselves come from the PMS).

## 6. Schedule cron

Open **Settings → API & Integrations** and copy the cron token, then add the jobs from
[`CPANEL.md`](CPANEL.md). Without cron, unpaid requests never expire, emails never send and backups never run.

## 7. Connect Nexuzy PMS

1. Website: **Settings → API & Integrations → Add Nexuzy PMS**. Enter the hotel name and its confirmation
   e-mail. The panel shows the website's auto-detected API base URL, the API key and the secret (shown once).
   Copy all three.
2. PMS: **Settings → Integrations → Nexuzy Booking Website**. Paste the website URL, API key and secret, then
   click **Connect with API key**. The PMS verifies the signed handshake and pushes the hotel profile, room
   categories, rates and 90 days of availability to the website.
3. Link each room category to its hotel under **Rooms → Hotel / Nexuzy PMS**.
4. Repeat step 1–2 to connect another hotel: every API key is independent and bookings are routed only to the
   hotel that owns the booked room category.
5. Place a test booking and verify it appears in the PMS marked **ONLINE WEBSITE BOOKING**, with the
   confirmation e-mail arriving at that hotel's address.

## 8. Go live checklist

- [ ] HTTPS is enforced and the certificate is valid.
- [ ] `installer/` deleted; `storage/installed.lock` present.
- [ ] `config/config.php` permissions `0640`.
- [ ] Razorpay switched from test to live keys, webhook secret set, one live test payment refunded.
- [ ] SMTP test email received (check spam, then SPF/DKIM).
- [ ] All eight cron jobs scheduled; the expiry worker returns "Skipped" never "Forbidden".
- [ ] A full booking tested end to end: request → staff approval → PMS confirmation → voucher PDF → email.
- [ ] A backup downloaded and stored off-server.

## Troubleshooting

| Symptom | Fix |
| --- | --- |
| Redirect loop to `/install/` | `config/config.php` missing or `storage/installed.lock` absent. |
| 500 on every page | Check `storage/logs/php-error.log`; usually a folder permission. |
| "View not found" | Deployment incomplete — re-upload `resources/`. |
| Emails not delivered | SMTP credentials, port/encryption mismatch, or provider requires an app password. |
| PMS test fails with `stale_timestamp` | The host clock is off by more than five minutes. |
| Availability never appears | Integration disabled, or the PMS cannot reach the website over HTTPS. |
