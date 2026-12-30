# Nexuzy PMS Cloud — Internet Room QR

Nexuzy PMS v1.4.6 · Developed by Nexuzy Lab

## Local and internet QR

- The permanent room QR remains one token per room.
- With **Internet Room QR** off, printed QR codes use the local hotel address as before.
- With **Internet Room QR** on and the hotel connected, printed QR codes use the verified cloud guest address: a verified custom guest domain (`https://guest.hotelname.com/room/101?t=...`) or `https://guest.nexuzy.in/g/<hotelConnectionId>/room/101?t=...`.
- Local QR access remains available from the hotel network.

## Guest session flow

1. Guest scans the room QR. The cloud guest page asks the hotel PMS (through the relay) to resolve the room token for the currently occupied stay.
2. The native PMS creates its normal stay-bound guest session token. Cloud stores only a short-lived binding: token hash → hotel connection, stay ID, expiry. The internal stay ID is not shown to the guest.
3. Guest API calls go to `/api/guest/<hotelId>/<path>`. Cloud validates the binding and revoked-stay marker, then relays the request with the guest token to native `/api/v1/guest-room/...`.
4. Native checks session status, stay status, room status, feature switches and expiry on every request.
5. If native says the stay ended, cloud marks the stay revoked and the guest page shows an expired-session screen.

## Checkout security

When checkout completes (single room, combined checkout payment, staggered group room checkout, group room checkout or whole group checkout):

1. Native revokes guest sessions inside the same database transaction.
2. Native sends a signed checkout invalidation to cloud.
3. Cloud records the stay as revoked for 7 days and sends a checkout event.
4. Old guest browsers receive HTTP 401 with `session_state: "expired"` and must scan the room QR again.
5. A new guest check-in creates a new stay ID and a new token. The old token belongs to the old stay and stays refused.
6. Previous orders, bills and history remain with the old stay and are never moved to the new guest.

If the cloud push is missed (internet outage), native rejects the old token on the next request and cloud marks the stay revoked then. Local invalidation always works without internet.

## Dual branding

- Hotel branding: name, logo (uploaded in Settings → Hotel Logo & Branding), tagline, primary colour, accent colour, optional banner URL and contact details from **Settings → Cloud & guest portal → Guest Portal → Branding**.
- The hotel logo is sent as a small data URL with the guest resolve payload so the internet page does not need private network access. Nothing permanent is stored in cloud.
- Platform branding: Nexuzy PMS logo and "Powered by Nexuzy PMS · Developed by Nexuzy Lab" always appear in the guest footer.
- Branding is per hotel connection and cannot be read by another hotel's guest session.

## Guest features

Menu and room-service ordering, order tracking, housekeeping/reception/maintenance requests, bill view and stay review, using existing native guest APIs and feature switches. Requests are processed by the native PMS and notifications reach staff through the local inbox and cloud live notifications.
