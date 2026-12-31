# Nexuzy PMS Cloud — Deployment Guide

Nexuzy PMS v1.4.6 · Cloud v1.1.1 · Developed by Nexuzy Lab

Cloud is optional and disabled by default. The native PMS works offline without it.

## 1. Easy local or server setup

Normal setup on a computer, VPS or single Render service with a persistent disk needs **Node.js 20.9 or newer** only. No Redis, Upstash, TOTP env secret or `.env` file is needed.

**Cloud stores no hotel business data.** Rooms, bookings, guests, bills, menus, staff and settings stay in the hotel PMS SQLite database. Cloud only relays live requests and keeps minimum control data (admin account, connection pairing, device credentials, sessions, audit and short-lived relay requests) with expiry.

### Windows

Open the `cloud` folder and double-click `start-cloud.bat`.

### Mac or Linux

```bash
cd cloud
npm run easy
```

The helper installs packages if needed, builds, starts cloud and opens the admin page.

Open `http://127.0.0.1:3000/admin`:

1. Create the **one** cloud admin account (email and password with at least 10 characters).
2. Scan the QR code shown on the next screen with Google Authenticator, Microsoft Authenticator or Authy.
3. Enter the 6-digit code to turn on 2FA.

You can change 2FA later from **Security & 2FA** in the admin panel.

Cloud saves its small control state in `cloud/.cloud-data/`:

- `store.json` — admin account, connection pairing and short-lived relay/session state (no hotel business records)
- `pepper` — automatic signing key

Keep this folder private and back it up. Do not delete it.

Remote staff do not need cloud accounts. They sign in at `/staff` with their own Nexuzy PMS username and password. Permissions still come from the hotel PMS.

The PMS connects outward to cloud; cloud never connects into the hotel network and never copies the hotel database. In PMS → **Settings → Nexuzy PMS Cloud**, **Enable cloud connection**, **Remote staff access** and **Internet Room QR** are independent switches. Turn on only what the hotel needs.

## 2. Deploy on Render or Vercel (optional)

### Render

Use `cloud/render.yaml` as a Blueprint. It creates one web service with a persistent disk at `/var/data`, sets `CLOUD_DATA_DIR=/var/data` and checks `/api/health`. This single-service setup needs no Redis, Upstash or signing secret.

Render free web services have a temporary filesystem. Use a paid persistent disk from the Blueprint, or add Upstash/Vercel KV and `CLOUD_SIGNING_PEPPER`.

### Vercel

Vercel serverless does not keep local files between instances, so a Vercel deployment needs shared storage for cloud control data and a shared signing key. Normal computer/VPS/Render-disk setup does not. Hotel data still stays in the hotel PMS database.

1. Push this repository to GitHub.
2. In Vercel, **Add New Project** and import the repository.
3. Set **Root Directory** to `cloud` when deploying from the main Nexuzy PMS repository, or the repository root for the standalone cloud repository.
4. Framework preset: **Next.js**. Build command: `next build`. Install command: `npm install`.
5. Connect Upstash Redis or Vercel KV to the project. Vercel adds `UPSTASH_REDIS_REST_URL` / `UPSTASH_REDIS_REST_TOKEN` or `KV_REST_API_URL` / `KV_REST_API_TOKEN`.
6. Add a long random `CLOUD_SIGNING_PEPPER` so all serverless instances use the same key.
7. Add public addresses when needed:

   - `CLOUD_ADMIN_BASE=https://cloudpms.nexuzy.in`
   - `CLOUD_API_BASE=https://apipms.nexuzy.in`
   - `CLOUD_GUEST_BASE=https://guest.nexuzy.in`
   - `CLOUD_BASE_HOSTS=cloudpms.nexuzy.in,apipms.nexuzy.in,guest.nexuzy.in`
   - Optional: `VERCEL_TOKEN`, `VERCEL_PROJECT_ID` for automatic custom domain registration

8. Deploy, open `https://<cloud-host>/admin`, create the admin account in the browser and scan the 2FA QR code.

Do not set `CLOUD_ADMIN_EMAIL`, `CLOUD_ADMIN_PASSWORD_HASH` or `CLOUD_ADMIN_TOTP_SECRET` for normal browser setup. They are optional advanced/legacy settings only.

`cloud/vercel.json` sets the framework, build command and function duration.

## 3. Attach base domains

In Vercel → Project → Domains add:

- `cloudpms.nexuzy.in`
- `apipms.nexuzy.in`
- `guest.nexuzy.in`

Follow the DNS values Vercel returns. Do not point these domains at the desktop application.

## 4. Health check

Open `https://<cloud-host>/api/health`. A healthy response shows `product: "Nexuzy PMS Cloud"`, `version: "1.1.1"`, `developer: "Nexuzy Lab"`, `storage: "ok"`, `storage_persistent: true` and `hotel_data_stored: false`.

The health response also shows `storage_mode`, `storage_persistent` and `hotel_data_stored: false`. On Vercel, `storage_mode` must be `upstash` and `storage_persistent` must be `true`. If status is `degraded`, check the Upstash/KV variables and `CLOUD_SIGNING_PEPPER` before creating the admin account. On a normal single server or Render service with a persistent disk, cloud uses the built-in `.cloud-data` folder automatically.

## 5. Connect a hotel

1. Open `/admin` and sign in with your cloud admin email and password. Enter the authenticator code when 2FA is on.
2. Confirm sensitive actions with your password (and authenticator code when 2FA is on).
3. **Connections → Create hotel connection**. Give it a clear hotel name and copy the one-time enrollment secret.
4. Click **Approve**.
5. In the hotel PMS: **Settings → Nexuzy PMS Cloud**. Enter the Cloud API domain (for example `https://apipms.nexuzy.in`), connection ID and one-time secret. Choose the independent switches. Save, then **Connect**.
6. Confirm the connection shows online and a recent heartbeat. Active remote staff clients appear after staff sign in.

## 6. Custom domains

1. Cloud Admin → **Custom domains** → add `guest.hotelname.com` (guest) or `pms.hotelname.com` (staff) for the hotel connection.
2. Add the shown DNS records at the hotel's own DNS provider:
   - CNAME hostname → `cname.vercel-dns.com`
   - TXT `_nexuzy-verify.<hostname>` → `nexuzy-verify=<token>`
3. Click **Verify DNS**, then **Activate**. With `VERCEL_TOKEN` and `VERCEL_PROJECT_ID`, the panel also registers the domain in Vercel.
4. The next heartbeat sends the active guest base URL to the hotel PMS, and newly printed room QR codes use it.
5. Revoking a domain removes hostname routing.

The cloud never changes DNS by itself without owner authorization.

## 7. Native PMS release

The native package remains Nexuzy PMS v1.4.6. Cloud is optional and disabled by default. The native client lives in:

- `server/services/cloud/`
- `server/modules/cloud/routes.js`
- `public/cloud-ui.js`

Native to cloud workflows are tested by `node test/cloud-tests.js`. Cloud protocol, security, staff and guest tests run with `cd cloud && npm test`.

## 8. Rollback

Disable cloud in the hotel PMS (Settings → Nexuzy PMS Cloud → Enable cloud connection off) or in Cloud Admin suspend/revoke the connection. Local PMS, LAN and Room QR continue to work. Removing the Vercel project does not delete any hotel business data because hotel data stays in local SQLite.

Full cloud guide: [`cloud/docs/SETUP.md`](../cloud/docs/SETUP.md).
