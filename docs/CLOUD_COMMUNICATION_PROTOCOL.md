# Nexuzy PMS Cloud — Communication Protocol

Version 1.0 for Nexuzy PMS v1.4.6

## Base endpoints

- Admin UI: `CLOUD_ADMIN_BASE` (default `https://cloudpms.nexuzy.in`)
- API: `CLOUD_API_BASE` (default `https://apipms.nexuzy.in`)
- Guest base: `CLOUD_GUEST_BASE` (default `https://guest.nexuzy.in`)

All PMS traffic is outbound HTTPS from the hotel computer. Vercel serverless functions cannot keep unlimited permanent WebSockets, so the protocol uses short signed HTTP polling (every 2 seconds) and heartbeats (every 30 seconds).

## Device signature

Every `/api/pms/*` request after enrolment carries:

```text
x-nxp-device-id: nxd_...
x-nxp-timestamp: <unix milliseconds>
x-nxp-nonce: <random 32 hex chars, single use>
x-nxp-signature: <hex HMAC-SHA256>
```

Signature input:

```text
METHOD\nPATH_WITH_QUERY\nTIMESTAMP\nNONCE\nSHA256_HEX(BODY)
```

`HMAC-SHA256` key is the device secret. Timestamp must be within 5 minutes. Nonces are stored for 10 minutes and repeats are refused.

## Endpoints

| Endpoint | Sign | Purpose |
|---|---|---|
| `POST /api/pms/enroll` | no (one-time secret) | Exchange connection ID + one-time enrolment secret for device ID/secret |
| `POST /api/pms/heartbeat` | yes | Connection health, active remote clients, guest base URL and domain list |
| `POST /api/pms/poll` | yes | Fetch pending relayed staff/guest requests and directives |
| `POST /api/pms/respond` | yes | Return result for one relayed request |
| `POST /api/pms/events` | yes | Push live notification events for remote staff |
| `POST /api/pms/invalidate` | yes | Push checkout stay invalidation for internet guest sessions |

### Enrolment

Request:

```json
{
  "connection_id": "nxh_...",
  "enrollment_secret": "nxes_...",
  "device_name": "Hotel PC",
  "agent_version": "1.4.6"
}
```

Response (once): `connection_id`, `device_id`, `device_secret`, `hotel_name`, `guest_base_url`, `cloud_api_base`, `heartbeat_seconds`, `poll_seconds`.

### Poll and relay envelope

Poll response:

```json
{
  "success": true,
  "requests": [
    {
      "id": "rel_...",
      "connectionId": "nxh_...",
      "kind": "staff",
      "method": "GET",
      "path": "/api/v1/stays/in-house",
      "headers": { "authorization": "Bearer ..." },
      "body": null,
      "expiresAt": "..."
    }
  ],
  "directives": {
    "guest_base_url": "https://guest.hotelname.com",
    "domains": [{ "hostname": "guest.hotelname.com", "type": "guest" }],
    "active_clients": []
  }
}
```

The native agent executes each request against the local server on loopback, forwards only safe headers and allowed paths, then posts:

```json
{
  "request_id": "rel_...",
  "status": 200,
  "body": { "success": true },
  "headers": { "content-type": "application/json" }
}
```

Requests expire if not answered. Responses have short expiry. Nothing permanent is stored in the cloud relay.

### Live events

```json
{
  "events": [{
    "type": "notification",
    "type_id": "guest.request",
    "title": "Room 101 · Housekeeping",
    "message": "Fresh towels",
    "severity": "info",
    "sound": true,
    "created_at": "..."
  }]
}
```

Events are kept for 7 days and are read by remote staff with a `since` sequence cursor.

### Checkout invalidation

```json
{ "stay_ids": ["stay-uuid"], "reason": "checked_out" }
```

Cloud marks each stay revoked for 7 days and adds a `checkout_invalidation` event. Guest API requests for revoked stays return HTTP 401 with `code: "GUEST_SESSION_ENDED"` and `session_state: "expired"`.

## Error handling

- `401 DEVICE_*`: device unknown, revoked, signature invalid, replay or clock outside window. The native agent stops polling and reports the error.
- `403 CONNECTION_INACTIVE`: connection suspended. Native shows the error and retries later.
- Network failure: native marks status `offline`, keeps the local PMS working, queues notification events and checkout invalidations in `cloud_outbox`, and sends them after reconnection.
