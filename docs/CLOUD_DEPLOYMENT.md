# Nexuzy PMS Cloud — Deployment Guide

Nexuzy PMS v1.4.6 · Developed by Nexuzy Lab

## 1. Create the independent Vercel project

1. Push this repository to GitHub.
2. In Vercel, **Add New Project**, import the repository.
3. Set **Root Directory** to `cloud`.
4. Framework preset: **Next.js**. Build command: `next build`. Install command: `npm install`.
5. Do not deploy the repository root as the cloud application.

`cloud/vercel.json` sets the framework, build command and function duration.

## 2. Configure environment variables

Copy values from `cloud/.env.example` into the Vercel project settings (Production and Preview).

Required:

- `CLOUD_ADMIN_EMAIL`
- `CLOUD_ADMIN_PASSWORD_HASH` (generate with `node cloud/scripts/hash-password.mjs "long-password"`)
- `CLOUD_ADMIN_TOTP_SECRET` (base32 authenticator secret; mandatory MFA)
- `CLOUD_SIGNING_PEPPER` (long random string)
- `UPSTASH_REDIS_REST_URL` and `UPSTASH_REDIS_REST_TOKEN` (or Vercel KV variables) for temporary time-limited storage

Recommended:

- `CLOUD_ADMIN_BASE=https://cloudpms.nexuzy.in`
- `CLOUD_API_BASE=https://apipms.nexuzy.in`
- `CLOUD_GUEST_BASE=https://guest.nexuzy.in`
- `CLOUD_BASE_HOSTS=cloudpms.nexuzy.in,apipms.nexuzy.in,guest.nexuzy.in`
- `CLOUD_ADMIN_ROLE=owner`
- `VERCEL_TOKEN` and `VERCEL_PROJECT_ID` for automatic Vercel custom domain registration (optional; without them the admin panel shows manual DNS records)

Optional tuning: `CLOUD_ADMIN_SESSION_HOURS`, `CLOUD_STAFF_SESSION_HOURS`, `VERCEL_CNAME_TARGET`.

## 3. Attach base domains

In Vercel → Project → Domains add:

- `cloudpms.nexuzy.in`
- `apipms.nexuzy.in`
- `guest.nexuzy.in`

Follow the DNS values Vercel returns. Do not point these domains at the desktop application.

## 4. Health check

After deployment open `https://<cloud-host>/api/health`. A healthy response shows `product: "Nexuzy PMS Cloud"`, `developer: "Nexuzy Lab"` and `storage: "ok"`.

If storage is not `ok`, check the Upstash/KV variables. Production must use an external store so all serverless instances share relay state.

## 5. Connect a hotel

1. Open `/admin` and sign in with the Nexuzy Lab email, password and authenticator code.
2. Confirm sensitive actions with password + authenticator code.
3. **Connections → Create hotel connection**. Copy the one-time enrolment secret.
4. Approve the connection.
5. In the hotel PMS: **Settings → Nexuzy PMS Cloud**. Enter Cloud API domain `https://apipms.nexuzy.in`, connection ID, one-time secret. Choose the independent switches. Save, then **Connect**.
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
