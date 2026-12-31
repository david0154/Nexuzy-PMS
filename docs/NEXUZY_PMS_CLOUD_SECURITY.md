# Nexuzy PMS Cloud — Security

Nexuzy PMS v1.4.6 · Developed by Nexuzy Lab

## Cloud administrator security

- Separate Nexuzy Lab administrator panel at `/admin`.
- One-time first-run setup creates the single cloud administrator account in the browser. After setup, the setup endpoint refuses new accounts.
- Passwords stored as scrypt hashes. The signing key and account data are saved in the private `.cloud-data/` folder by default.
- TOTP 2FA is set up from the admin panel **Security & 2FA** tab by scanning a QR code and entering a 6-digit code. When 2FA is on, login issues a short-lived challenge after the password step and a session only after a valid authenticator code.
- Optional advanced/legacy env-managed admin configuration (`CLOUD_ADMIN_EMAIL`, `CLOUD_ADMIN_PASSWORD_HASH`, `CLOUD_ADMIN_TOTP_SECRET`) is still supported.
- Sessions are random tokens stored as hashes; expiry 8 hours by default; logout revokes them.
- Creating, rotating or revoking connections, devices and domains requires reauthentication (password, plus authenticator code when 2FA is on, valid 5 minutes).
- Login, MFA and reauthentication attempts are rate limited.
- Roles: `owner`, `operator`, `viewer` through `CLOUD_ADMIN_ROLE`. Sensitive actions are restricted by role.
- Admin actions write an audit trail (actor, action, target, time).
- Cloud administrators do not get access to hotel guest or financial data models. Cloud keeps no hotel business database.

## Hotel and device credentials

- Each hotel connection gets a unique ID and a one-time enrolment secret. The secret is hashed in cloud storage and expires after 24 hours.
- Enrolment issues a device-specific secret. It is displayed once and stored sealed (AES-256-GCM) for signature verification. A shared global hotel secret is never used.
- Native PMS signs every request with HMAC-SHA256 over method, path, timestamp, nonce and body hash.
- Cloud checks device ID, active connection, timestamp window (±5 minutes), single-use nonce (10 minutes), and signature. Replays, bad signatures and unknown devices are refused.
- Device credential rotation replaces the secret; the old key is refused. Device revocation or connection revocation stops relay immediately.
- Native stores enrolment and device secrets sealed with the local installation key (AES-256-GCM). API responses only report whether secrets exist.
- Suspending a connection refuses relay, heartbeat and staff/guest access.

## Relay and permissions

- Remote staff sign in with their own native PMS username and password. The native PMS validates the login; cloud keeps a short session bound to one hotel connection and one native token.
- Every relayed staff request carries the native token to the local PMS over loopback. Native authentication and role checks remain in force.
- Both cloud and native enforce a path allowlist. Settings, backup, system, setup, network, DNS, website, accounting, GST and cloud administration paths are blocked from remote relay.
- Idempotency keys are forwarded for write operations.
- Native PMS is never exposed publicly and requires no router port forwarding.

## Guest security

- Every guest session is bound to one occupied stay ID, not only a room number.
- Permanent room QR tokens resolve to the active stay; only the hashed stay-bound session token is stored natively.
- Cloud stores only a short-lived mapping of session token hash → hotel, stay and expiry.
- Checkout revokes local guest sessions inside the PMS transaction. The PMS then sends a signed checkout invalidation to cloud, which marks the stay revoked and returns an expired-session state to old guest browsers. If the push is missed, native rejection also forces cloud to mark the stay revoked.
- A new guest check-in creates a new stay identity and new token. Old stay tokens never authorize the new guest. Historical orders stay with the old stay.
- Local invalidation and local guest portal work without internet.

## Transport and headers

- HTTPS only for cloud API domains (HTTP allowed only for localhost development).
- Cloud sends security headers: HSTS, nosniff, frame deny, strict referrer policy.
- Custom domain hostnames are unique per hotel; host checks prevent cross-hotel routing. Guest and staff sessions are bound to their hotel connection.

## Reporting

Report security issues to Nexuzy Lab through the repository security contact. Do not open a public issue with exploit details.
