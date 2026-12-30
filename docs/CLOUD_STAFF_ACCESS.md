# Nexuzy PMS Cloud — Remote Staff Access

Nexuzy PMS v1.4.6 · Developed by Nexuzy Lab

## Purpose

Remote staff access lets hotel staff reach the native PMS over the internet through Nexuzy PMS Cloud, without exposing the hotel computer or opening a router port. Multiple routers, separate internet lines and guest Wi-Fi isolation do not stop the outbound hotel connection.

## Setup

1. Nexuzy Lab administrator creates a hotel connection in Cloud Admin → Connections and copies the one-time enrolment secret.
2. Hotel administrator opens **Settings → Nexuzy PMS Cloud**, enters the Cloud API domain, hotel connection ID and enrolment secret, turns on **Enable cloud connection** and **Remote staff access**, saves and clicks **Connect**.
3. Nexuzy Lab approves the connection and sees device health and heartbeat.
4. Staff open `<CLOUD_ADMIN_BASE>/staff` (or a verified custom PMS domain) and enter the hotel connection ID, their normal PMS username and password.

## Authorization

- The cloud sends the sign-in request to the native PMS `/api/v1/auth/login`.
- The native PMS validates the password, account status and role.
- The cloud keeps a short-lived session bound to that one hotel connection and that native token.
- Every remote request is relayed to the local PMS with the native token. Existing permissions and role checks decide the result. Remote staff never bypass PMS authorization.
- Blocked areas: settings, backup, setup, system, network, DNS, website, accounting, GST, properties, staff management and cloud settings.

## Supported operations

Supported through the relay allowlist and existing native APIs:

- Room management (`/api/v1/rooms`)
- Reservations (`/api/v1/reservations`, `/api/v1/groups`)
- Guest information and front desk (`/api/v1/stays`, `/api/v1/folios`)
- Check-in and checkout (native stay routes)
- Restaurant and room service (`/api/v1/restaurant`)
- Housekeeping (`/api/v1/housekeeping`)
- Maintenance (`/api/v1/maintenance`)
- Guest requests (`/api/v1/guest-requests`)
- Notifications (`/api/v1/notifications`)

The cloud remote staff portal shows notifications, reservations, rooms, front desk, restaurant, housekeeping and maintenance screens. Browser desktop notifications and a sound alert work after the staff member enables desktop alerts.

## Live notifications

Guest requests are processed by the native PMS first. After a successful write, the native notification service creates a local inbox row and pushes a signed event to cloud (when remote staff access is on). Remote staff browsers poll `/api/staff/<hotel>/events` and show the browser notification, inbox item and sound. No success is reported to a guest before the native PMS acknowledges the request.

## Monitoring and revocation

- **Settings → Nexuzy PMS Cloud** shows connection status, last heartbeat, last error and active remote clients.
- Cloud Admin shows connection health, devices, last heartbeat and active clients.
- Revoking a device or connection, or suspending a connection, stops relay immediately.
- Rotating device credentials makes the old key invalid; the hotel must update and reconnect.
- Turning **Remote staff access** off keeps guest internet QR and the local PMS working.

## Internet outage

When cloud is unreachable, the local PMS works normally. Remote staff requests fail with an offline message. The agent retries polling and heartbeats and reconnects automatically.
