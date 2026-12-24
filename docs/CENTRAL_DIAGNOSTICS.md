# Central Diagnostics Deployment Guide

This guide deploys the central diagnostics service and connects Nexuzy PMS and
Nexuzy Booking to it.

Public URL: `https://central.example.com`

The central service is a Node.js app with a PostgreSQL database. The PMS and
Booking agents are already in the product code. The central dashboard shows
only installations that enrolled with a valid enrollment token.

## 1. What runs where

| Part | Where it runs | What it does |
| --- | --- | --- |
| Central service | Voroa web service + managed PostgreSQL | Receives signed diagnostics, shows the dashboard |
| PMS agent | Inside Nexuzy PMS (`server/services/diagnostics/agent.js`) | Sends sanitized PMS diagnostics |
| Booking agent | Inside Nexuzy Booking (`app/Services/DiagnosticsAgent.php`) | Sends sanitized Booking diagnostics |

The default URL in all parts is `https://central.example.com`. You can change the
central URL with `NEXUZY_DIAGNOSTICS_URL` if the host changes.

## 2. Deploy the central service on Voroa

1. Put the `central-diagnostics/` folder in its own private repository. Do not
   commit `.env`, keys or tokens.
2. Create a web service on Voroa and connect this repository.
3. Settings:
   - Build command: `npm ci --omit=dev` (or leave it empty, because Voroa
     installs dependencies from `package.json` by itself)
   - Start command: `npm start`
   - Node version: 18.17 or newer (20 is recommended; the app works on Node 18)
   - Port: use the port the host gives (`PORT` is read from the environment).
4. Create a managed PostgreSQL database and copy its connection string into
   `DATABASE_URL`.
5. Set these environment variables:

| Name | Value |
| --- | --- |
| `NODE_ENV` | `production` |
| `BASE_URL` | `https://central.example.com` |
| `DATABASE_URL` | Connection string from the managed PostgreSQL service |
| `APP_KEY` | Recommended: 32+ random characters. If empty, the server makes one and saves it to `data/app-key` |
| `DIAGNOSTICS_SETUP_TOKEN` | One-time random token, 32+ characters |
| `COOKIE_SECURE` | `1` |
| `AUTO_ENROLL` | Optional. Default `1`: every PMS and Booking installation enrolls without a token. Set `0` to require enrollment tokens |

Generate `APP_KEY`:

```bash
node -e "console.log(require('crypto').randomBytes(48).toString('hex'))"
```

Optional: `AI_BASE_URL`, `AI_API_KEY`, `AI_MODEL`, `SMTP_HOST`, `SMTP_PORT`,
`SMTP_USER`, `SMTP_PASS`, `SMTP_FROM_EMAIL`.

6. Add `central.example.com` as the custom domain of the web service and create the
   DNS record the host shows. Wait until HTTPS is active.
7. Run `npm run migrate` once, then open `https://central.example.com/api/v1/health`.
   The expected reply is `{"ok":true,"database":"ok"}`.

### If the deploy fails because a variable is missing

The server stops when `DATABASE_URL` is missing, and prints the missing name.

1. Open the web service in the Voroa dashboard.
2. Open the Environment tab and add: `NODE_ENV=production`,
   `BASE_URL=https://central.example.com`, `DATABASE_URL` from the managed
   PostgreSQL service, `DIAGNOSTICS_SETUP_TOKEN`, `COOKIE_SECURE=1`.
   Add `APP_KEY` too if you want your own key. Without it, the server makes
   one and saves it to `data/app-key`.
3. Save the variables and redeploy the service.
4. Open `https://central.example.com/api/v1/health`.

Do not put secrets in the repository or in `package.json`. Use environment
variables only.

### If the URL shows "no available server"

Cloudflare shows this `503` page when the domain exists but no web service is
connected to it. The DNS record is not enough. Complete steps 2 to 6 above:
create the web service, start it, and attach `central.example.com` to it.

### If the URL does not resolve

Add a DNS record for `central.example.com` that points to the host the web service
gives you. Wait for DNS to update, then check the health URL again.

## 2b. Deploy on Vercel with Supabase (current production)

The public URL is `https://central.example.com`.

1. Import the `central-diagnostics` repository in Vercel.
2. In Vercel, open Storage or Marketplace and connect Supabase to the project.
   Vercel adds `NX_POSTGRES_URL` (and related names). The app reads
   `DATABASE_URL` first, then `NX_POSTGRES_URL`, `NX_POSTGRES_PRISMA_URL` and
   `NX_POSTGRES_URL_NON_POOLING`.
3. Add these Environment Variables in Vercel for Production:

| Name | Value |
| --- | --- |
| `NODE_ENV` | `production` |
| `BASE_URL` | `https://central.example.com` |
| `APP_KEY` | **Required.** 32+ random characters. Vercel has no writable data folder, so a generated key is lost on restart and saved installation credentials cannot be read |
| `COOKIE_SECURE` | `1` |
| `AUTO_ENROLL` | `1` (default) |
| `DIAGNOSTICS_SETUP_TOKEN` | One-time random token for `/setup`. Remove it after setup |

Generate `APP_KEY` locally with:

```bash
node -e "console.log(require('crypto').randomBytes(48).toString('hex'))"
```

4. Set Project Settings → General → Node.js Version to 20 or newer.
5. Deploy. Open `https://central.example.com/api/v1/health`. The reply must be
   `{"ok":true,"database":"ok"}`.
6. In Vercel → Settings → Domains, add `central.example.com` and create the DNS
   records Vercel shows. Wait for HTTPS.
7. Open `https://central.example.com/setup` and create the first administrator.

The database tables are created automatically on the first request. If the
dashboard shows the red `APP_KEY` warning, add `APP_KEY` in Vercel and redeploy.

## 3. Create the first administrator (one time)

1. Open `https://central.example.com/setup`.
2. Enter `DIAGNOSTICS_SETUP_TOKEN`.
3. Create the super administrator account. The password is stored as a hash.
4. Add the account to an authenticator app. Save the recovery codes; they are
   shown once.
5. Check that `/setup` now returns "gone" (HTTP 410).
6. Remove `DIAGNOSTICS_SETUP_TOKEN` from the service environment, or set a new
   random value, and restart the service.

Setup closes permanently after the first administrator exists. There are no
default accounts and no built-in passwords.

## 4. Automatic enrollment of PMS and Booking

Every Nexuzy PMS and Nexuzy Booking installation enrolls automatically. The
user does not need a token or a settings screen.

How it works:

- When PMS starts (or finishes hotel setup), the agent sends one request to
  `https://central.example.com/api/v1/installations/enroll` with product `pms`.
- When Booking is installed (or its cron runs), the agent sends the same
  request with product `booking`.
- The server creates a hotel record with code `AUTO-XXXXXX` (the hotel name is
  used when the app has one) and returns a credential for that installation.
- The app saves the credential on its own computer
  (`data/diagnostics-state.json` for PMS, `storage/diagnostics/state.json` for
  Booking). It never sends the credential anywhere else.
- After that, the installation sends application errors, crashes, security
  events, health snapshots and scanner findings. The dashboard shows it under
  its hotel.

The default central URL is built into both apps. Set these variables only if
you want to change the behavior:

| Variable | Effect |
| --- | --- |
| `NEXUZY_DIAGNOSTICS_HOTEL_CODE` | Use an existing hotel code (for example `NEX-10001`) instead of an `AUTO-` code |
| `NEXUZY_DIAGNOSTICS_ENROLLMENT_TOKEN` | Optional. Enroll with a one-time token from the dashboard. The token binds the installation to the hotel you chose |
| `NEXUZY_DIAGNOSTICS_URL` | Use another central URL |
| `NEXUZY_DIAGNOSTICS_DISABLE=1` | Turn diagnostics off on this computer or site |

During enrollment the agents also send the hotel's own business contact details
(name, email, phone, city, country). These are hotel details, not guest data.
The central server stores them on the hotel record and fills only blank or
placeholder fields, for example `unknown@invalid`. If a hotel record already
exists, an administrator can complete or correct the details with **Edit** on
the Hotels page. Saved values are never overwritten by an installation.

The app works fully offline. If the central server is down or the host has
no internet, the agent keeps a bounded local queue and retries later.

For Booking on cPanel, add the cron job so queued diagnostics are sent:

```
/usr/local/bin/php /home/USER/public_html/cron/diagnostics.php
```

No token is needed in the cron command. The site and PMS work normally when
the central server is down.

On Voroa, set `AUTO_ENROLL=0` if you want to stop automatic enrollment and
require one-time tokens again.

## 5. What the dashboard shows

The dashboard lists every installation that completed enrollment. Auto-enrolled
installations appear under their `AUTO-` hotel record. To remove one, suspend
or revoke its credential in the dashboard, or delete the hotel record and its
data. A hotel that you create yourself (for example `NEX-10001`) can still be
used by setting `NEXUZY_DIAGNOSTICS_HOTEL_CODE`, or by creating an enrollment
token in Settings.

## 6. Check that the installation is connected

1. Open the dashboard and sign in.
2. Open Hotels or Installations. The new installation appears under its
   `AUTO-` hotel, with the product (`pms` or `booking`) and its last heartbeat.
3. Trigger one test error in the app, then open the dashboard again. The
   sanitized error appears within about one minute.

If the installation does not appear, check that the computer or site can
reach `https://central.example.com/api/v1/health`.

## 7. What data is sent

Only technical diagnostics: sanitized events, crashes, health snapshots,
security events and scanner findings. The agents and the server reject or
redact guest data, payments, passwords, tokens, cookies, secrets and raw
request bodies.

## 8. Backups and restore

Back up two things:

- the managed PostgreSQL database (host backups or `pg_dump`)
- `APP_KEY` in a password manager

Without `APP_KEY`, encrypted fields cannot be read.

Restore steps:

1. Create a new PostgreSQL database and set `DATABASE_URL` to it.
2. Restore the dump: `psql "$DATABASE_URL" < backup.sql`.
3. Set the same `APP_KEY`.
4. Start the service and open `/api/v1/health`.
5. Sign in and check installations and recent diagnostics.

Test a restore once before you depend on it.

## 9. Updates and rollback

1. Push to the private repository.
2. Let the host rebuild the service.
3. Run `npm run migrate` if the release notes say so.
4. Check `/api/v1/health` and sign in.

Keep the previous deployment available. Installations do not need to enroll
again after a server upgrade. To roll back, deploy the previous release. Do
not delete database tables.

## Scanner tools on the central server

On a Linux x64 server, `npm install` runs `scripts/install-scanners.js`. It
downloads Trivy, Gitleaks and OSV-Scanner into `central-diagnostics/bin/`,
checks each SHA-256 digest and marks the files executable. If the download
fails, the install still finishes. Set `NEXUZY_SKIP_SCANNER_INSTALL=1` to turn
this off. ClamAV, YARA and ZAP are optional system packages; install them on
the server to use them in central scans. A scanner path can be set with
`CLAMSCAN_BIN`, `YARA_BIN`, `TRIVY_BIN`, `OSV_SCANNER_BIN`, `GITLEAKS_BIN` or
`ZAP_BIN`.

More details: `central-diagnostics/docs/DEPLOYMENT.md`,
`central-diagnostics/docs/API.md` and
`central-diagnostics/docs/UPGRADE_ROLLBACK.md`.

## 10. Local test run

From the repository root:

```bash
node test/diagnostics-agent-tests.js
cd central-diagnostics && node test/run-tests.js
```

Both suites must pass before you deploy.
