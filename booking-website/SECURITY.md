# Security

Nexuzy Booking handles guest personal data, reservations and payments. This document explains what the
application implements, what the hotel must do, and how to report a problem.

## Reporting a vulnerability

Email **security@nexuzy.in** with reproduction steps and the affected version. Please do not open a public issue
for an unpatched vulnerability. We aim to acknowledge within three working days.

## Implemented controls

### Authentication and sessions

* Passwords hashed with **Argon2id** where available, otherwise bcrypt (cost 12). Minimum 8 characters.
* Session cookies are `HttpOnly`, `SameSite=Lax`, `Secure` on HTTPS, with strict mode enabled and periodic ID
  regeneration. Sessions are stored server-side and can be revoked per user.
* Every user has a `session_version` checked on each request. Password change, password reset, staff role
  change and deactivation invalidate older sessions and remember-me tokens.
* Customer and staff sign-in are rate limited per IP and per email; every staff attempt is written to
  `security_logs`. Login return paths accept only local paths (no `//`, backslashes or control characters).
* Google sign-in creates **customer** accounts only. If Google verifies an email that belongs to an unverified
  password account, the old password and all sessions are removed before linking.
* Booking lists match a signed-in user's email only when that email is verified (`email_verified_at`).
* One active administrator must always remain; the panel refuses to remove the last one.

### Request handling

* All SQL uses prepared statements through PDO; identifiers are validated before interpolation.
* CSRF tokens protect every state-changing route (`csrf` middleware).
* All output is escaped with `e()`. Rich text (CMS pages, policies, map embed) is sanitised with a strict
  allow-list (`HtmlSanitizer`) on save and on render; page routes are administrator-only.
* Manual payment entry, rates and coupons require manager or administrator. PMS re-sync is POST with CSRF.
* Security headers: `X-Content-Type-Options`, `X-Frame-Options`, `Referrer-Policy`, `Permissions-Policy`.
* Uploads are validated by MIME type and extension, size-limited, renamed randomly and stored outside executable
  paths; PHP execution is disabled inside `public/uploads`.
* Private folders (`app`, `config`, `database`, `storage`, `resources`, `vendor`, `cron`) are blocked by
  `.htaccess` and by the bootstrap guard.

### Payments

* Razorpay orders are created server-side; the amount and currency are compared with the booking before an order
  is reused.
* `payment_id|order_id` signatures are verified with the hotel's own key secret. Webhooks are verified with the
  webhook secret.
* Every webhook is stored by unique `event_id`, so duplicate deliveries are no-ops.
* A browser "success" response never confirms a booking. Confirmation requires a verified payment **and** PMS
  availability confirmation; otherwise the booking moves to `RECONCILIATION_REQUIRED`.
* Card data never reaches this application.
* Only Razorpay payments with status `captured` are accepted for booking verification; the server-side payment
  ID is set on the row before verification.
* Direct payments recorded by staff are stored with `gateway = manual` and are never presented as Razorpay.

### PMS integration

* Per-hotel credentials generated on the PMS; the secret is displayed once and stored encrypted.
* Every request is signed: `HMAC-SHA256(secret, timestamp + "\n" + nonce + "\n" + sha256(rawBody))`.
* 300-second timestamp window, single-use nonces (`pms_nonces`), unique event ids and idempotency keys.
* The PMS only ever makes **outbound** HTTPS calls. No inbound port, no exposed SQLite, no public PMS admin UI.
* Revoking the connection immediately stops syncing; the website keeps all bookings.

### Data protection

* Secrets (Razorpay, SMTP, Google, Gemini, PMS) are encrypted with AES-256-GCM using the application key and are
  never rendered into HTML or JavaScript.
* Booking PDFs are served through authenticated routes or signed, expiring tokens — never guessable URLs.
* Backups are encrypted and SHA-256 verified; they live in a private folder and are downloadable only by an
  administrator.
* Logs deliberately exclude passwords, API secrets and card data.
* Expired, cancelled and refunded bookings are retained for audit; nothing is silently deleted.

## What the hotel must do

1. **Serve the site over HTTPS only** and redirect HTTP to HTTPS at the host level.
2. **Delete `installer/`** after installation and keep `storage/installed.lock`.
3. Use a **dedicated database user** limited to this database.
4. Keep `config/config.php` at `0640` and out of version control.
5. Use **test Razorpay keys** until the live account is verified, then switch to live keys and set the webhook
   secret to the same value configured in the Razorpay dashboard.
6. Configure SMTP with an app password rather than the mailbox password where possible.
7. Run the cron workers; expiry and reconciliation depend on them.
8. Download and store backups off-server regularly, and test a restore at least once.
9. Review **Admin → Logs → Security** after any suspicious activity.

## Serving with nginx

The shipped `.htaccess` files are Apache-only. On nginx they are ignored, so the
server block must enforce the same rules. A minimal configuration:

```nginx
# The document root must be public/ — never the repository root.
root /var/www/nexuzy-booking/public;
index index.php;

location ~* ^/(app|config|database|storage|resources|vendor|integrations|cron|installer|docs|tests|tools|routes)/ {
    deny all;
    return 404;
}

location ~* /(composer\.(json|lock)|version\.json|CHANGELOG\.md|SECURITY\.md|\.env.*|\.git.*) {
    deny all;
    return 404;
}

# Uploads are data, never code: refuse to hand PHP files to PHP-FPM.
location ^~ /uploads/ {
    location ~* \.(php|phtml|phar|php[0-9]?|pht|shtml|cgi|pl|py|sh)$ {
        deny all;
        return 403;
    }
    add_header X-Content-Type-Options nosniff always;
}

location ~ \.php$ {
    include fastcgi_params;
    fastcgi_pass unix:/run/php/php8.2-fpm.sock;
    fastcgi_param SCRIPT_FILENAME $document_root$fastcgi_script_name;
}

add_header Referrer-Policy no-referrer always;
```

Set `app.trust_proxy` only when the app runs behind exactly one trusted proxy;
the rate limiter then uses the right-most `X-Forwarded-For` entry.

## Release authenticity

Package downloads are always checked against the release's SHA-256. Because a
checksum published beside the package proves integrity but not authorship, the
updater also verifies a detached Ed25519 signature when a release public key is
configured: set `'update_public_key' => '<base64 key>'` under `app` in
`config/config.php` (or the `update_public_key` setting). Sign releases with
your private key and publish `<package>.zip.sig` (base64 of the 64-byte
signature) as a release asset. With a key configured, an update without a valid signature
is refused.

## Known limitations

* There is no Web Application Firewall in the application; use your host's WAF or Cloudflare if available.
* Shared hosting may not support Argon2id; bcrypt is used automatically.
* The application cannot prevent a compromised hosting account from reading the database — hosting security is
  the hotel's responsibility.
* Email deliverability depends on the hotel's SMTP provider and DNS (SPF/DKIM/DMARC).
