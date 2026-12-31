# Nexuzy PMS Cloud — Architecture

Version: Nexuzy PMS v1.4.6  
Developer: Nexuzy Lab

## Separation

Nexuzy PMS Cloud is a separate Next.js application in `cloud/`. It has its own package configuration, TypeScript configuration, build command, Vercel configuration and environment variables. The native desktop application and its Express server do not depend on cloud packages.

```text
Guest / Remote staff browser
        |
        v
Nexuzy PMS Cloud (Vercel: cloud/)
  - Admin panel (/admin)
  - Remote staff portal (/staff)
  - Internet guest portal (/g/<hotel>/<room>)
  - Signed relay API (/api/pms/*, /api/staff/*, /api/guest/*)
        ^
        | Outbound signed HTTPS polling + heartbeat
        |
Native PMS agent (server/services/cloud/agent.js)
        |
        v
Existing Express API (loopback only) -> Existing SQLite database
```

The native PMS starts every connection. No router port forwarding is needed. The cloud never holds a permanent hotel database.

## Components

### Cloud

- `lib/security.ts`: one browser-created administrator account, sessions, reauthentication, optional TOTP 2FA, rate limits, audit log.
- `lib/connections.ts`: hotel connections, one-time enrolment secrets, device issue/rotation/revocation, HMAC device authentication.
- `lib/relay.ts`: short-lived request/response relay queue, live events, guest stay binding, checkout invalidation.
- `lib/staff.ts`: staff remote sessions bound to one hotel connection and one native PMS token.
- `lib/domains.ts`: custom domain records, DNS verification, Vercel registration (optional token), activation, host boundary checks.
- `lib/branding.ts`: fixed Nexuzy platform branding plus hotel branding relayed from the PMS.
- `lib/store.ts`: time-limited key/value store. Built-in file storage in `.cloud-data/` by default; Upstash REST / Vercel KV optional for Vercel serverless or multiple servers; memory for local tests.
- `app/api/*`: HTTP route handlers.
- `app/admin`, `app/staff`, `app/g/[hotel]/[room]`, `app/domain`: user interfaces.

### Native PMS

- `server/services/cloud/config.js`: local cloud settings table (`cloud_connection`), sealed secrets, outbox table (`cloud_outbox`). Cloud is disabled by default.
- `server/services/cloud/agent.js`: enrolment, signed heartbeat, signed poll loop, relay execution, notification events, checkout invalidation, offline retry queue.
- `server/services/cloud/crypto.js`: HMAC-SHA256 request signing.
- `server/services/cloud/relay-trust.js`: per-process loopback trust token for cloud-relayed guest requests.
- `server/modules/cloud/routes.js`: `/api/v1/cloud/*` admin settings and status.
- `server/services/roomqr.js`: uses the cloud guest address for printed QR codes when Internet Room QR is enabled.
- `server/modules/guest/routes.js`: stay-bound sessions, branding payload, trusted cloud relay handling.

## Storage policy

Permanent hotel records remain in local SQLite. Cloud never stores guest, booking, room, bill or settings data; it relays requests live through the outbound PMS connection. Cloud's own control state (admin account, hotel connection pairing, device credentials, sessions, audit and short-lived relay items) uses the built-in `.cloud-data/` file on a single server/VPS or Render service with a disk, or Upstash/Vercel KV on serverless/multi-instance deployments. Cloud keys have explicit expiry:

- relay request/response: seconds to a few minutes,
- clerk/staff sessions: 12 hours (configurable),
- guest session binding: guest session lifetime,
- checkout invalidation marker: 7 days,
- live events: 7 days,
- connection metadata: refreshed with heartbeat, long expiry; revoked connections are removed from routing.

## Feature switches

Native Settings → Nexuzy PMS Cloud provides independent switches:

1. Cloud connection.
2. Remote staff access.
3. Internet Room QR.

Enabling cloud does not change switches 2 or 3. Turning Internet Room QR on prepares only the Room QR/Guest Portal features it uses. Local operations, SQLite, Wi-Fi/Ethernet LAN access and local Room QR work without cloud configuration.
