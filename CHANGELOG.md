# Changelog

All notable changes to Nexuzy PMS are recorded here. The project follows
[Semantic Versioning](https://semver.org/). Release tags use `v<version>` and
must match `package.json`.

## [1.4.6] — 2026-12-30

### Including GST checkout, Without GST auto-delete and cloud auto-setup

- **Including GST checkout option.** Reservation checkout, combined checkout and payment, instant/walk-in checkout, group room checkout and whole group checkout now show a third bill type: **Including GST**. The room price is treated as already including GST; each room rent line splits into net room value plus embedded CGST/SGST and the payable total stays at the room price. Other charges keep normal GST. Bills, group settlement statements and PDFs show the included tax clearly and never add it on top again.
- **Including GST accounting and GST reports.** The included GST posts to output GST and room revenue posts at the net value. Including GST invoices remain normal GST tax invoices in GST summaries, GSTR-1 and GSTR-3B. They are never treated as Without GST.
- **Without GST auto-delete setting.** Settings → Tax Configuration has a new **Auto-delete Without GST booking and bill records 20 minutes after checkout** switch. It is off by default. When enabled, each Without GST checkout is retained for 20 minutes and then removed; cleanup also runs again every 20 minutes and at PMS startup. Settings changes apply immediately to old eligible records.
- **20-minute visibility across Reservations, Folios and GST.** A Without GST checkout stays visible in Reservations (including after checkout from the Checked In filter), Folios and GST reports for the full 20 minutes, with an auto-delete time shown on the reservation and folio. Cleanup now publishes a live update so open screens refresh when the record is removed, sweeps every minute to catch missed timers after a restart, and removes the reservation, stay, folio, invoice, payment and GST rows together. Static script cache versions were bumped so updated screens load after the update.
- **Only Without GST data is removed.** Cleanup deletes the checked-out stay/folio/invoice/payment/refund/journal rows, linked reservation or group room data, whole completed groups, settlement documents and snapshots, and unreferenced guest profiles. With GST and Including GST bills, stays, groups and records are never deleted. The hotel profile, rooms and master data stay. A short audit row is written without guest name, phone or email.
- **Independent cloud switches.** Enabling the cloud connection no longer turns on Remote staff access or Internet Room QR. The hotel owner can turn on only what the hotel needs: cloud connection, remote staff access, Internet Room QR, and/or Wi-Fi/Ethernet LAN staff and guest access. Explicitly turning on Internet Room QR prepares the Room QR/Guest Portal features and missing room QR tokens; turning switches off is respected.
- **Cloud Room QR poster and diagnostics.** Room QR generation, regeneration, posters and diagnostics work through the verified Nexuzy PMS Cloud guest address even when Local Network is off. Diagnostics reports cloud link detection and cloud route checks instead of marking LAN off as a failure.
- **Tests and version.** Added `test/v146-including-cleanup-tests.js` covering Including GST individual/group checkout, embedded GST accounting and GST summary, the auto-delete setting and 20-minute retention, full group cleanup, protection of With GST/Including GST data, and cloud auto-config with LAN-off poster printing. PMS version remains 1.4.6.

### Nexuzy PMS Cloud — optional communication infrastructure

- **Separate cloud project.** New `cloud/` folder is an independent Next.js project named **Nexuzy PMS Cloud**, with its own package, TypeScript config, Vercel config, environment example and deployment guide. Developed by Nexuzy Lab. It does not replace the native PMS, Express backend or SQLite database.
- **Cloud administration.** Secure Nexuzy Lab admin panel at `/admin` with password login, mandatory TOTP MFA, roles, session expiry and logout, rate limits, reauthentication for sensitive actions, change audit history, hotel connection creation/approval/suspension/revocation, one-time enrolment secrets, device issue/rotation/revocation, connection health and active remote client list.
- **Outbound native connection.** New native client (`server/services/cloud/`) connects only outward over signed HTTPS (HMAC-SHA256 with timestamp, single-use nonce and body hash). No router port forwarding. Cloud is **disabled by default**; local PMS, LAN and local Room QR work normally without it.
- **Settings → Nexuzy PMS Cloud.** New settings card shows cloud API domain, hotel connection ID, one-time enrolment secret, device status, connection status, last heartbeat, active remote clients and Test / Connect / Disconnect / Reconnect controls. Independent switches for cloud connection, remote staff access and Internet Room QR. Secrets are encrypted at rest and never returned by the API.
- **Remote staff access.** Cloud remote staff portal (`/staff`) signs in with the hotel's own PMS account. Every request is relayed to the native PMS over loopback, so existing authentication and role permissions still apply. Settings, backup, system, network and other admin areas are blocked on both cloud and native sides.
- **Live notifications.** Native notifications (guest requests, bookings, guest QR orders) push signed events to cloud. Remote staff browsers receive browser notifications, an inbox/live list and a sound alert. Unread count and event timestamps are kept. Events expire after 7 days.
- **Internet Room QR.** When enabled, room QR codes use the verified cloud guest address (custom domain or `guest.nexuzy.in`). The cloud guest page offers hotel info, menu ordering, orders, service requests, bill view and stay review. Stay-bound sessions and native stay checks remain in force. Works even when local LAN sharing is off, and still follows its own switch.
- **Checkout invalidation and old-token rejection.** Single checkout, combined checkout payment, staggered group checkout, group room checkout and whole group checkout revoke local guest sessions and send a signed checkout invalidation to cloud. Cloud returns an expired-session state to old guest browsers. A new check-in creates a new stay identity; old tokens never authorize the new guest. Historical orders stay with the old stay. Offline invalidations wait in a local retry queue.
- **Dual branding.** Settings → Cloud & guest portal → **Guest Portal → Branding** sets hotel tagline, primary/accent colour and optional banner. The hotel logo and branding are relayed to the guest page, which always shows Nexuzy PMS attribution (Powered by Nexuzy PMS · Developed by Nexuzy Lab). Branding is per hotel; no permanent cloud branding storage.
- **Custom domains.** Cloud admin domain manager supports guest and staff custom domains, DNS record generation (CNAME + verification TXT), DNS verification, optional Vercel domain registration, activation, revoke and health check. Hostname routing is bound to one hotel; cross-hotel host access is refused.
- **Temporary cloud storage only.** No permanent cloud hotel database. Cloud relays hotel data live from the PMS SQLite database; rooms, bookings, guests, bills and settings are never stored in cloud. Only minimal cloud control data (admin account, connection pairing, device credentials, sessions, audit and short-lived relay items) is kept, with explicit expiry. The native PMS stays the source of truth.
- **Cloud deployment and dependencies (cloud v1.1.1).** Added a Render Blueprint with a persistent disk for a no-Redis single-service deploy. Vercel/Render-free shared storage requirements are documented clearly and `/api/health` reports `storage_mode`, `storage_persistent` and `hotel_data_stored: false`. Updated transitive `postcss` and `sharp` to remove reported dependency vulnerabilities.
- **Tests.** Added cloud protocol/security tests (`cd cloud && npm test`) and native-to-cloud integration tests (`node test/cloud-tests.js`). Native version is 1.4.6.
- **Cloud relay hardening.** The native cloud agent checks that the local relay base is a loopback address, allows only supported `/api/v1/` paths and methods, and sends relayed requests through a fixed loopback host and path. This closes the CodeQL server-side request forgery alert in `server/services/cloud/agent.js`. The cloud integration test now skips cloud project file checks when the separate `cloud/` repository is not present in the checkout.

## [1.4.5] — 2026-12-28

### With GST / Without GST checkout

- **Bill type choice at checkout.** Reservation checkout, combined checkout and payment, group room checkout and whole group checkout now show a **With GST** / **Without GST** choice. **With GST is always selected by default.** The front desk must choose Without GST by hand for each checkout.
- **Settings switch.** Settings → Tax Configuration & Guest Portal has a new **Allow Without GST billing at checkout** checkbox. It is on by default. When it is off, the Without GST choice is hidden from checkout screens and the server rejects any Without GST checkout request.
- **Without GST bills have no GST.** A Without GST bill removes all GST, CGST and SGST from the bill. The bill shows the room and service charges as the payable amount, hides the GST breakup, and keeps the original charge lines plus one clear "Without GST bill - GST removed" adjustment line in the folio history. With GST bills work as before.
- **Group checkout without GST.** Whole group checkout applies the Without GST choice to every checked-in room bill and to the consolidated group checkout invoice. Group preview PDF and WhatsApp bill follow the selected bill type.
- **Server-side control and audit.** The server checks the Settings switch, computes the tax change itself, ignores client tax values, stays idempotent on retries and records the bill type in checkout audit logs.
- **Group booking screen fit.** Group cards, room tables and group checkout windows now fit smaller screens. Wide tables scroll inside their own box, cards and buttons wrap, and the window no longer widens the page.
- **Tests.** Added automated tests for the Settings switch, default With GST, Without GST previews and bills with zero GST, CGST and SGST, server rejection when disabled, and group checkout without GST.
- **Version.** PMS version is 1.4.5.

## [1.4.4] — 2026-12-28

### Fixed — instant walk-in AC / Non-AC, single room QR and LAN detection

- **Instant walk-in edit shows AC / Non-AC.** The Edit Instant Booking window now shows the AC / Non-AC choice for the current room, including a room set to AC / Non-AC (Both). The choice is saved on the stay, updates the room rent lines with the correct label, and rejects a type the room cannot provide. The walk-in stay now stores the cooling type chosen at check-in.
- **One QR per room.** Room QR posters and the Room QR screen now print one QR for the selected auto-detected hotel network and live guest port. The previous multi-code poster is no longer the default, so guests do not scan the wrong small code.
- **Better automatic network choice.** The app ignores virtual adapters (Hyper-V, WSL, Docker, VPN) when it picks the staff/guest IP automatically, and prefers a real Wi-Fi/Ethernet adapter with a gateway and live devices. Staff URL, guest URL and room QR codes use the detected IP and current ports.
- **No false DNS failure.** Network diagnostics now show the auto-detected staff URL and room QR base URL as real checks. The optional `pms.hotel.nexuzy` and `guest.hotel.nexuzy` names show as information, not a red failure, when the IP URLs work. Phones on normal router DNS use the IP URL.
- **Tests.** Added checks for instant walk-in AC / Non-AC edit, single-QR posters and optional hostname diagnostics.

### Guest review QR and website reviews

- **Review QR switch in Settings.** Settings → Room QR & Guest Services now has **Enable Review QR (front desk + room QR)**. Turning it off blocks the review poster and sync, deactivates the printed token on the connected website and hides guest review options in the Room QR guest portal. Turning it on syncs the active token again.
- **Room QR guest rating and review.** When Review QR is enabled, the Room QR guest portal shows a **Rate Your Stay** tile with a 1–5 star rating, optional title and review. The guest uses the existing room QR session and submits the review directly. Staff see these reviews in the Review QR tab with the room number.
- **Clean review poster wording.** The printed review poster says RATE YOUR STAY and Choose your star rating. It does not print sign-in or account instructions.
- **Reservation stay-status tabs.** Reservations now have stay-status tabs next to the source tabs: All, Checked In and Checked Out, with counts. Source and stay-status filters work together.
- **WhatsApp share on all group checkout bills.** Preview PDF, checkout PDF, room checkout preview, payment history, group invoices and the group GST panel now show a **WhatsApp Bill** button. It downloads the preview or final group checkout PDF and opens WhatsApp with the ready message.
- **Tests.** Review QR tests now cover the Settings enable/disable switch, poster no-login text, Room QR guest rating and review, and disabled-state enforcement. The full PMS test suite and Booking PHP tests pass.
- **Review QR generated automatically.** When Nexuzy PMS is connected to the Nexuzy Booking website, one permanent review QR is generated in the PMS and synced to the website. No manual setup is needed. The QR opens the connected website's review form. A new QR can be created by an administrator, and the old token stops working on the website.
- **Hotel name and email must match.** The website accepts a review QR only when the hotel name and hotel email in the sync match the website's hotel profile. A token from another hotel or a disabled connection is refused.
- **Review QR tab in the PMS.** Administrators, general managers and front desk staff can open Review QR, view the QR, copy the review link, open a print-ready PDF poster and download the QR PNG. Administrators and general managers can sync the QR again or create a new QR.
- **Guest review form improved.** Guests can add their name, review, optional email, optional rating and an optional photo (JPG, PNG or WebP up to 4 MB). All reviews are stored on the website.
- **Automatic publish for verified reviews.** Reviews from a valid PMS review QR or a verified website booking publish straight away. Other public form entries stay pending for hotel approval in Admin → Guest reviews.
- **Reviews show on the website and home page.** The public Reviews page and the home page testimonials show reviews from website bookings and from the front-desk review QR, with a source label, rating when given, and photo when added.
- **Reviews sync back to the PMS.** The PMS Review QR tab lists reviews from the website, including their source and moderation status. Admin approve, hide and delete actions sync the new status back to the PMS.
- **Review QR is not printed on bills.** The review QR is a separate front-desk poster. It is never added to bills, invoices or booking PDFs.
- **Version.** PMS version is 1.4.4.

## [1.4.3] — 2026-12-28

### Reservation edit: AC / Non-AC

- **AC / Non-AC in Edit Reservation.** The edit window now shows the cooling choice for the selected room category, with AC only, Non-AC only, or both for a mixed category. The choice follows the same manager edit setting as dates, room and rate.
- **Rate and room list follow the choice.** Changing AC / Non-AC fills that variant's rate and lists only free rooms that match the choice. The server saves the new type and recalculates the booking total with the usual price-confirmation step.

### Group checkout PDF and WhatsApp bill

- **PDF preview in group checkout.** The group checkout window keeps Preview PDF, and the completed checkout dialog now offers Download Checkout PDF directly.
- **WhatsApp bill for groups.** Group cards, the group checkout window and the completed checkout dialog have a WhatsApp Bill button. It downloads the checkout PDF (preview before completion, final settlement invoice after) and opens the WhatsApp chat with a ready message for the group contact.
- **WhatsApp preview is truthful.** Before checkout the message says preview; after checkout it carries the final invoice number. The share does not create a duplicate settlement document.

### Staff and room QR on every hotel network

- **Room QR lists every network.** The guest portal URL list shows each private network this computer is attached to, with its interface, address and subnet, so the desk can preview or print the QR for the network each phone uses.
- **Posters cover all networks.** Download PDF and Print Posters now include one extra labelled QR for every other detected network (up to seven alternates) on the same permanent room token.
- **Clear multi-router guidance.** Local Network and Room QR explain that switches can stay as they are, while every extra router or Wi-Fi access point must run in Access Point / bridge mode with DHCP and NAT off and AP/client isolation off. A router left in router mode creates a separate subnet, and phones on it cannot reach the PMS computer.
- **Version.** PMS version is 1.4.3.

## [1.4.2] — 2026-12-25

### Website booking price matches the PMS bill

- **PMS uses the website price breakdown.** A website reservation request now carries the room rent, website date price adjustment, discount, GST and total. The PMS stores that exact breakdown instead of recalculating the standard PMS rate, so the reservation, advance bill and website show the same room rent, GST, total, paid and balance.
- **PMS confirmation no longer overwrites the website total.** The website keeps its own server-calculated total after PMS confirmation. Only a booking with no stored total takes the PMS amount.
- **Advance booking bill fixed.** The bill uses the stored room rent and GST for the room line, taxable value, grand total and balance. The grand total is the sum of the bill lines, not a separate saved value that can disagree with them.
- **Older website reservations are repaired.** When the website re-sends a booking or records a payment, the PMS updates the existing website reservation price instead of keeping the old standard-rate amount. The website admin reservation page has the re-sync action.

### Central diagnostics registration, logs and crashes

- **PMS enrolls again by itself.** The diagnostics agent retries enrollment every 60 seconds when the first attempt fails or the central server was offline during install. Setup also sends the hotel profile when enrollment succeeds later. Booking retries enrollment after 60 seconds instead of 300 seconds.
- **Startup crashes are sent.** The PMS starts the diagnostics agent before database setup, so early errors are queued and enrolled. A fatal startup exit now tries a final enroll and flush before the process ends.
- **Queued logs flush after enrollment.** Crashes, console errors, security events and health snapshots wait in the local queue and send as soon as a credential exists.
- **Central status is enforced.** Suspended or revoked installations and suspended hotels are refused on every signed request. Suspended or revoked hosts cannot bypass it by enrolling with a fresh UUID; they must be activated first.
- **Suspend and revoke can be activated again.** Activate now restores the newest credential and sets both installation and credential status to active. The Installations page shows Activate for suspended and revoked rows and Suspend only for active rows.

### LAN and staff/guest QR on two routers

- **A QR card for every network.** Settings > Local Network now draws a staff and guest QR for every private adapter automatically. Phones on a second router scan the card for their own network.
- **Live clients win.** Automatic selection prefers an adapter with live ARP clients even when that adapter has no default gateway (second router or switch).
- **Multi-network room posters fixed.** `posterNetworkBases()` now reads the actual guest URL from `connect_urls`; alternate QR codes on `networks=all` posters are printed again, and multi-network is the default poster mode.
- **No local hostname QR failure.** Saved `*.nexuzy` / `*.local` guest URLs are replaced automatically with the live private IP so phones using normal router DNS can open the QR. `autoConfigureGuestUrl()` follows the same rule.
- **Firewall auto-repair after updates.** The startup repair compares the running node.exe path and ports with the saved signature, so a rule for an old runtime is repaired automatically after an update.
- **HTTPS staff URLs.** `connect_urls` now uses the live HTTPS scheme for staff links.
- **HTTPS no longer breaks the desktop app.** `runtime.json` now stores the real local scheme (`https://` when HTTPS is on). The launcher health check trusts the local certificate and also tries the other scheme for old runtime files. Before this fix an HTTPS server looked like "fetch failed", the app window did not open, and every click started another server copy on a new port.
- **LAN diagnostics probe over HTTPS.** Per-adapter health probes and local HTTPS probes now use the live scheme and trust the local certificate. A probe timeout now stops the spawned server, so no orphan copies stay running.

### Hotel website name and URL on all PDFs

- **Website fields in Settings.** Hotel profile now has an optional website name and an optional website URL. A plain domain is saved as a clean `https://` link; an invalid URL is rejected and an empty URL clears the value.
- **Printed on every PDF.** All PMS bills, invoices, receipts, advances, group bills, restaurant bills and booking documents print the website name and URL below the phone/email line.
- **No overlap.** Each header line uses its real wrapped height, so a long website name or link never overlaps the contact line, GSTIN or the item table.
- **Same data everywhere.** Every document builder reads the same hotel profile fields, so all print paths show the same website details.

### LAN firewall and room poster checks

- **Firewall port coverage.** A firewall rule for this PMS `node.exe` now counts as working only when it opens every app port (staff, guest and HTTPS). A partial program rule is reported with the missing ports and triggers repair.
- **Room poster layout.** Long room numbers shrink to fit the centre column and never run under the logo. Alternate network codes, Wi-Fi details, services and contact lines use real text heights, so they do not overlap or spill off the page.

### Central mail templates and welcome mails

- **Designed mails.** Central now sends every mail in a branded layout with the Nexuzy logo, heading, action button and company footer (`Nexuzy Lab`, Kolkata address, `info@nexuzy.in`, `nexuzy.in`, Udyam and D-U-N-S details).
- **Ready templates.** Seeded templates include PMS welcome, Booking welcome, critical alert, security advisory, hotel notification, festival wishes, maintenance notice, subscription reminder and password reset.
- **Automatic welcome mail.** The first PMS or Booking enrollment for a hotel sends the matching welcome mail to the hotel owner email. Re-enrollment does not send it again.
- **Logos and icon.** Central serves `logo.png` and `icon.ico`, uses the logo on the login page and sidebar, and shows the icon as favicon.
- **Hotel drop-down and full message before send.** SMTP Manager now has a hotel drop-down that fills the To address, subject and complete ready-to-send message for the chosen hotel. The admin can edit the complete message before sending. Every template shows its full message under "Complete ready-to-send messages".
- **Hotel drop-down on logs and diagnostics.** Delivery log, Diagnostics, Crash Reports, Security Centre, Security Intelligence and System Health can be filtered by hotel name and code. Delivery log rows also show the hotel name for a known owner email.
- **CodeQL test guard.** The bill header test now compares the printed website URL as a whole value, not as a URL substring.

### Version

- PMS version is 1.4.2. Booking website version is 1.4.1. Central diagnostics version is 1.0.2.

## [1.4.1] — 2026-12-24

### Central diagnostics

- **Built-in diagnostics agent.** Nexuzy PMS now sends sanitized crash reports, error events, security events and health snapshots to the central diagnostics dashboard. It stays offline-safe: data waits in a local queue and sends when the server is reachable. No guest data, passwords, tokens or raw requests are sent. New `docs/CENTRAL_DIAGNOSTICS.md` and `test/diagnostics-agent-tests.js`.
- **Crash capture.** The crash guard sends startup errors, uncaught exceptions and unhandled promise rejections to central.
- **Warnings with source file.** Node warnings, such as DEP0123 (TLS ServerName with an IP address), now go to the crash log and to central with a stack trace. Central shows the exact file and line under "Where".
- **No DEP0123 warning.** LAN HTTPS probes and safe outbound fetches no longer set the TLS server name to an IP address, so the DEP0123 warning does not appear.
- **Error events.** Unhandled server errors, staff login errors, guest session errors and every `console.error` error log are sent as diagnostic events. Repeated identical logs within one minute are skipped.
- **Security events.** Failed staff logins are sent to the Security Centre with a hashed IP address.
- **Health snapshots.** CPU, memory, disk, database status, app version and runtime are sent every 15 minutes.
- **Heartbeat and hotel contact.** The installation sends a heartbeat and the hotel contact details every 5 minutes. Central matches the hotel by owner email and name and reuses the existing hotel.
- **Queue fix.** The agent drops a batch rejected with HTTP 400, so one bad item does not block the rest of the queue.
- **One installation per host.** The central dashboard reuses the existing installation row when the same website or PMS computer enrolls again. It rotates the credential and merges old duplicate rows for that host into the active row. Opening the Installations page also cleans old duplicates.
- **Kept separate.** The `central-diagnostics` folder is in `.gitignore`, so a PMS or Booking push does not include the central dashboard code.

### Out-of-order rooms on the booking website

- **Sellable room count.** `roomtype.sync` now sends `sellable_rooms`, the number of rooms that are not out of order, out of service or blocked. The website hides a room category when this number is zero.
- **Instant website update.** A room status change, room edit, room add, room delete, or maintenance ticket change now pushes the room types and availability to the website at once. The polling loop still sends the regular updates.
- **Restored automatically.** When a room becomes available again, the category comes back on the website automatically. No manual setting is needed.

### Automatic hotel network address and QR

- **One hotel URL.** The app follows the live Wi-Fi or Ethernet address every 30 seconds. It updates the saved server IP, DNS records and guest portal URL by itself when the network changes.
- **Live adapter first.** The adapter that phones are actually using (seen in the ARP table) is chosen before a faster adapter with no clients. A single Wi-Fi or Ethernet adapter works even without a default gateway.
- **One QR for the hotel.** Staff and guest panels show one hotel URL and one QR set. Extra adapters show a note to set extra routers to Access Point (bridge) mode with DHCP off.
- **HTTPS staff links.** Staff QR codes and URLs use `https://` when HTTPS is enabled. The guest portal stays on HTTP.
- **Room QR** uses the live hotel address instead of a saved address from another adapter.

### Group booking payment buttons

- **Generate Bill on top.** On the group card, Generate Bill stays at the top only when the Generate Bill option is on in Settings. Collect Payment sits under More with the other group actions.
- **No duplicate payment.** The Collect Payment dialog uses one idempotency key per open dialog and disables the save button while the request runs, so a double click records one payment.

### Version

- PMS version is 1.4.1. Booking website version is 1.4.0.

## [1.4.0] — 2026-12-22

### Bill header layout

- Hotel name, address, phone/email and GSTIN on every PMS bill PDF now wrap and move down by their real text height. Long hotel details no longer overlap each other on guest bills, advance bills, tax invoices, group bills and receipts. New `test/bill-header-tests.js` checks the layout and is part of `npm test`.

### Website cancellations and refunds

- Cancelling a website booking in Nexuzy PMS with a refund now sends the refund amount, method, reference and cumulative refunded total to the booking website. A separate PMS refund on a website reservation also sends a `payment.refunded` event. The website marks the booking refunded or partially refunded, keeps the refund idempotent and shows it on the guest booking page.
- Booking website invoice PDF now prints without the verification QR code, and the cancellation policy and hotel signature share one row so the signature and Nexuzy PMS footer stay on page 1.
- Booking website sends security headers on every response, including frame protection, frame-ancestors policy, referrer policy, permissions policy and HSTS on HTTPS.

### Encryption at rest and CodeQL fixes

- SMTP password and Google Drive service-account private key are now encrypted at rest with AES-256-GCM using the installation secret. Existing plaintext rows still read and are encrypted on the next save.
- DNS timeout mapping uses fixed literal steps instead of `Math.min`/`Math.max`, clearing CodeQL resource-exhaustion alerts #344 and #345.
- Webhook and event signing secrets continue to be stored AES-256-GCM encrypted on both applications.
- Booking website version updated to 1.3.6; PMS version updated to 1.4.0.

## [1.3.9] — 2026-12-19

### Optional Guest GSTIN, post-checkout update and invoice reprint

- Optional Guest GSTIN and billing details at checkout (reservation, walk-in, same-day, hourly, group room). Checkout works normally when GSTIN is blank.
- GSTIN is validated on the server for format, state code and checksum. Validation shows that the number is format-validated only; GST registration status is not verified.
- Add or update GSTIN after checkout from Completed Folio, Reservation Details, Group Booking and individual group room records. Booking status, checkout and payment records are not changed.
- Issued invoices keep their invoice number, date, amount and payments. Billing changes on an issued invoice create an amendment reference (AMD-...) and an audit row in gstin_audit_log.
- Final invoice reprint and PDF download from completed folio, reservation and group billing, plus unified invoice history and reprint under Bills.
- Additive migration: invoice billing snapshot columns, group billing columns, gstin_audit_log and invoice_amendments tables.

### Advanced group checkout, balance transfer and advance allocation

- Individual group room checkout with partial payment amount and unpaid balance transfer to another group room folio or the group master folio.
- Balance transfer uses linked receivable debit/credit entries only. No new sale or payment. Source invoice number and amount stay unchanged, and source due becomes zero after a valid transfer. Transfers can be reversed with a reason and audit trail.
- Split group payment collection (cash, UPI, card, bank transfer, cheque, other) with idempotency, cashier shift totals, group payment history and receipt PDFs.
- Group Checkout now opens one checkout window like single room checkout: it shows all room bills, total due or refund, accepts Cash / UPI / Card / Bank transfer, checks out all checked-in rooms, collects the balance or records the refund, completes settlement and offers the PDF in one step. Reserved rooms that never arrived are released. One consolidated settlement document (GSS) is created at completion and reprints keep the same number.
- Consolidated group settlement PDF with room table, charges, payments, transfers and outstanding totals. Individual group room GST invoices and payment receipts can be viewed and reprinted.
- Group advance allocation: equal initial room planning, room-wise allocation for reserved rooms and applied shares on check-in, manual allocation and equal redistribution of eligible advance. Applied amounts and original receipts are preserved; history is audited.
- Remove Room action and Group Edit removal: only reserved rooms with no stay, folio, payment or invoice activity can be removed. The slot is cancelled, availability released, active room count updated, eligible advance redistributed, group status refreshed and the action audited. History is never deleted.
- New additive tables `folio_transfers`, `group_advance_allocations`, `group_settlement_snapshots` and migration `ensureGroupCheckoutSchema`.
- New tests `test/group-checkout-v139-tests.js` (included in `npm test`).

### GSTIN input simplification and group options visibility

- Guest GSTIN forms ask only for GSTIN. Billing name, email, address, city and state fields are removed from checkout, folio, reservation, group, group room and group checkout forms; existing guest, group and hotel details stay on the bill.
- GSTIN copy/paste normalization removes spaces, hyphens, dots and slashes, accepts lowercase input and rejects only a real format, state-code or check-digit problem. The check-digit error now shows the expected last character.
- Fixed example GSTIN placeholders to a valid check-digit example (`27AAPFU0939F1ZV`) and increased the input length to allow pasted values with separators.
- Group card GST panel and room row Reprint / Invoice / Guest GST options are hidden until the user clicks Group GST / Reprint or More. Group GST panel no longer opens by default.
- Simpler group card: only Collect Payment, Complete Checkout, Edit / Rooms and More stay visible. Billing, invoice, PDF, advance, refund and cancel actions sit in the More group actions panel. Summary shows four main numbers, with extra billing details and extra room actions behind toggles.
- Simpler group form: dates, guests, advance and rooms are first. Contact and address fields sit in one optional section.
- Groups page has three tabs to filter all group bookings: Reserved, Check In and Already Checked Out. Each tab shows its group count and group bookings in date order. Group rooms stay in one flat list inside each card.
- Group Checkout and PDF buttons stay visible on the group card. Before completion the button is named Preview PDF and does not lock the final settlement. The final settlement PDF shows full room charges, GST rate, correct taxable value and grand total. It no longer prints a Payment History list. The settlement document number follows the hotel invoice prefix from Settings (for example NEX-21122026-001), the same as tax invoices; GSS is used only when no custom prefix is set. The PDF heading now reads GROUP CHECKOUT INVOICE (GROUP CHECKOUT INVOICE PREVIEW before completion) instead of GROUP CHECKOUT SETTLEMENT STATEMENT.
- Front desk and cashier can complete group checkout, collect payment and record a refund at group checkout, the same as single room checkout. Group settlement room lines print the full room charge, not the internal balance transfer remainder.
- Group Checkout now has an optional group discount on room rent (amount or percent, with reason). If both are entered, amount is used. The discount is split across checked-in rooms in proportion to their open room rent, posted as a discount line on each room folio and tax invoice, and reduces the group invoice total. A discount larger than open room rent is rejected.
- One-window Group Checkout now runs as one server transaction through `POST /api/v1/groups/:id/checkout`: it posts remaining nights, applies the discount, checks out all checked-in rooms with invoices, releases reserved rooms, collects the balance or records the refund, issues the group invoice and completes the group. If any step fails, nothing is saved. A retry after completion returns the same invoice and records no extra payment or document.
- Group checkout invoice PDF now prints the group discount once as a Discount line in the totals (before Taxable Value) instead of inside each room line. Room lines show the full room rent before discount and the correct GST rate.
- Group payments recorded from a room or master folio now carry the group link, and the group bill/reprint counts every payment and refund on the group master and room folios. This fixes the reprint showing Remaining Due after full payment.
- When every active group room is checked out and the balance is settled, the group checkout PDF prints the final GROUP CHECKOUT INVOICE (not Preview), attaches the first settlement number and closes the group. After group GSTIN update, the Group GST / Reprint button, the group bill API/PDF and the Group Invoices reprint all return this final invoice with the new GSTIN and zero Remaining Due.

### Booking type and booking source UI fixes

- Booking Type field, Hourly and Same-Day shortcuts are hidden when both Hourly Stay and Same-Day Check-in & Checkout are disabled in Settings.
- OTC is an explicit booking source (`otc`). OTC Bookings tab shows only OTC bookings; Direct bookings no longer show as OTC.
- Added OTC Booking and Hotel Website options to the booking source list. OTA panel and OTA fields appear only for real OTA sources.
- OTA-only list and management filters exclude Direct, OTC and Hotel Website bookings.

## [1.3.8] — 2026-12-18

### Hourly Stay and Same-Day Check-in & Checkout

- **Independent property settings.** Two new toggles: Enable Hourly Stay and Enable Same-Day Check-in & Checkout. Both are OFF by default, saved per property, and do not affect overnight bookings.
- **Server-enforced booking types.** New types hourly and same_day with timestamps, hourly duration and server tariffs. Disabled types are rejected on reservations, walk-ins, groups and website sync.
- **Hourly pricing.** Base price for the first minimum hours, additional-hour price, minimum/maximum duration, grace, late checkout charge and custom duration.
- **Same-Day pricing.** Fixed or category rate, check-in and checkout times, grace and late checkout charge.
- **Time-based availability.** Overlap check uses timestamps inside transactions. Back-to-back slots are allowed. Overnight date logic is unchanged.
- **Billing and night audit.** Hourly and same-day stays post one charge and never receive nightly room rent. Night audit skips them. Extensions add extra hours or late-checkout charges.
- **UI and migration.** Dashboard shortcuts and booking forms show only enabled types. Additive columns added to properties, room_types, reservations, group_room_reservations and stays.
- **Tests.** New test/booking-types-tests.js added to npm test.

## [1.3.7] — 2026-12-17

### Generate Bill Without Checkout, Website / OTC tabs and setup window fix

- **Generate Bill Without Checkout.** New separate **Generate Bill** action in
  reservation details, instant / walk-in booking details, group booking
  details and guest folio / billing. It creates a pre-checkout invoice snapshot
  and PDF/print preview without checking out the guest, changing booking or
  room status, closing the folio or changing the actual checkout date.
- **Supported bookings.** Instant / walk-in, advance reservations, individual
  reservations, group bookings and multi-room bookings. Pre-check-in bills are
  proforma; checked-in bills use the existing tax invoice numbering.
- **Ledger and payment safety.** Bills read existing room, restaurant, laundry,
  room-service, additional charges, discounts, GST, advances and payments.
  Repeating the action with no changes returns the existing bill; later charges
  create a subsequent bill without duplicating payments. Checkout remains a
  separate operation and accounting posts only the difference.
- **Website and OTC tabs.** Reservations now has separate All Bookings,
  Website Bookings and OTC Bookings tabs. Website bookings show the name set
  in Website integration name for easy recognition.
- **First-time setup window.** The setup window fits small screens and scrolls,
  with responsive hotel, property code, address, tax and bank fields visible.
- **Payment option on Generate Bill.** After generating a bill from front desk,
  reservation, walk-in, group or folio, the bill window now shows a **Collect
  Payment** section when an outstanding balance exists. Staff can enter amount,
  choose Cash / UPI / Card / Bank Transfer and add a transaction reference.
- **Record payment and refresh the bill.** Recording payment saves it through
  the existing folio or reservation advance ledger with duplicate protection,
  then regenerates the bill. The bill shows updated paid amount and either the
  remaining **Outstanding** balance or **Bill clear — paid in full**.
- **Stay state stays safe.** Recording payment from the bill does not check out
  the guest, change room occupancy or close the folio.
- **Generated bill PDF layout.** The guest metadata block now reserves its full
  height before the charge table starts, so **BILLED TO**, stay, room, dates
  and place of supply no longer overlap the item rows. Wrapped metadata values
  also move the next row down instead of printing over it.
- **Visible payment panel on Generate Bill.** The **Collect Payment** panel now
  appears at the top of the bill window with a highlighted amber panel, large
  outstanding amount, bigger inputs and a bold **Record Payment** button, so it
  is visible without scrolling.
- **Generate Bill on/off switch.** New **Generate Bill option** in Settings
  (on by default). When off, the Generate Bill buttons are hidden and bill
  generation without checkout is blocked on the server. Normal checkout billing
  still works.

## [1.3.6] — 2026-12-16

### Group booking, revenue limit, checkout discount and vendor fixes

- **Occupied rooms in the reservation room list.** A room occupied right now
  is hidden for a booking starting today, unless the current guest is checking
  out today. Same-day turnover is still allowed.
- **Booking edit option.** New Settings switch for Admin and General Manager.
  When on, they can edit a reservation before check-in and a group booking
  before check-in: dates, room assignment, room category, guest name / phone
  and manual nightly rate. An instant walk-in booking can be edited after
  check-in with dates, room, guest name and manual rate; room rent is
  recalculated. The Edit button is hidden when the switch is off.

- **Group booking window.** The window is wider with clear column labels and
  a full Rate (₹) column so the nightly rate is visible. Direct is selected by default. Group list shows today's arrivals and in-house
  rooms first, then upcoming bookings by date, completed bookings, and
  cancelled bookings last.
- **Revenue management total limit.** High-demand price increase now uses
  total hotel occupancy for the date. When today's total booking occupancy
  crosses the set limit, the increase applies to every room category, not one
  category. Low-demand offers stay per category.
- **Group checkout, cancel refund and edit.** Each group room now has a
  checkout preview and checkout with room bill, discount, Cash / UPI / Card /
  Bank payment, master-folio transfer, refund and final tax invoice. Group
  cancel can record the advance refund with method and transaction reference
  as a credit note. Admin and General Manager can edit group details and room
  guest / rate through the Edit Group button.
- **Checkout bill payment summary.** The bill no longer shows "Total Paid" followed by "Less: Advance Received". It shows the advance received, the payment collected at checkout, and the remaining due without double subtraction.
- **Regular checkout discount.** Checkout bill has a discount amount or
  percent field with reason. The discount is not a bill item. One plain
  **Discount** line prints after Room Rent and before tax on the bill and
  final tax invoice, with no loyalty or checkout wording. Accounting posts it
  as a revenue reduction.
- **Room change releases the old room.** Changing an assigned or group room
  now closes the old allocation and updates the group room assignment, so the
  previous room is available again.
- **Vendor asset in git and build.** `public/vendor/tailwind.js` is no longer
  ignored by git and is now a required release file, so every build, installer,
  MSIX package and GitHub push includes it. Static asset cache version is
  bumped to reload checkout buttons on older devices.

### Loyalty discount fixing, system tiers and advance bill clarity

- **Loyalty discount now reaches the booking total.** If saved tier rows do
  not match a repeat guest, the fixed system slabs are used (2 stays = 3%,
  3–5 stays = 5%, 6–10 stays = 7%, more than 10 stays = 10%). The reservation
  form now shows room rent, loyalty discount, GST and the final total before
  saving. The saved booking and booking page show the discount breakdown.
- **Select from system options.** Loyalty settings use system slab options and
  channel checkboxes instead of typed rows or comma-separated text. The manual
  override on a booking is a select list of system discount percentages.
- **Advance bill clarity.** The advance bill prints the room rent, a separate
  loyalty discount line with tier, GST on the discounted room rent, additional
  charges and the final total. GST is now calculated on room rent after the
  discount, matching the quote.

### DNS timer guard, guest count on bills and repeat guest matching

- **DNS timeout guard.** DNS UDP/TCP lookup timers are now clamped to 0.1–10
  seconds, so a bad stored timeout cannot keep many long timers open. Fixes the
  CodeQL resource exhaustion alerts at `server/modules/dns/server.js`.
- **Number of guests on advance bills.** Reservation advance bills and group
  advance bills now print adults, children and rooms. Group bookings now ask
  for the number of adults and children when the group is created. The booking
  website already shows adults and children on its pages, emails and documents.
- **Repeat guest lookup.** Staff lookup candidates now show completed stays and
  last checkout. Profiles with real stay history are listed first, so a
  duplicate empty profile is not picked by mistake. “Not this guest” stays
  dismissed until the name, phone or email is changed.

### Demand pricing wiring, security and dashboard fixes

- **Demand pricing now reaches the room rate.** Reservation and walk-in
  forms load the server rate quote, including demand adjustment and rate
  rules. A rate typed by staff is still kept. The dashboard now shows today’s
  demand level, occupancy and selling rate for every room category.
- **HTML escaping in the staff app.** Guest, reservation, folio, group, room
  rack, night audit and restaurant booking text is escaped before it is added
  to a table or card. A guest name or phone from the public website can no
  longer run script in a staff browser.
- **Session list and revoke are property-scoped.** Admin and General Manager
  now see and revoke only device sessions of their own property.
- **Stuck loading cards fixed.** Notifications show an error message when the
  request fails instead of staying on “Loading notifications”. Settings cards
  load in parallel with timeouts, so one slow card no longer blocks health,
  staff, About, website or loyalty. Network status shows an error when it
  cannot be checked. Weather shows a clear message and uses a shorter wait.
- **Setup and logo layout.** Logo previews and headers have CSS size limits,
  and the setup file picker has its own styling, so they stay correct even
  when a utility stylesheet fails to load.

### Repeat guest recognition and smart loyalty pricing

### Repeat guest recognition and smart loyalty pricing

- **Loyalty settings.** New Settings → Loyalty card: enable switch, auto
  recognition, stacking, manual override permission, minimum nights, maximum
  discount percent and amount, minimum room price, offer dates, channels,
  weekdays and editable tiers. Loyalty is off by default. Default tiers are
  0 stays → 0%, 2 → 3%, 3–5 → 5%, 6–10 → 7%, more than 10 → 10%.
- **Guest search and history.** Reservation and walk-in forms look up repeat
  guests by name, phone and e-mail inside the property only. A full match
  links automatically. A shared phone or e-mail with a different name needs
  staff confirmation and never merges people. Name-only hits are suggestions.
- **Discount rules.** The discount applies to room rent only, never GST or
  add-ons. Caps, minimum room price, channels, weekdays, offer dates and
  minimum nights are checked on the server. Coupon and loyalty discounts do
  not stack unless the hotel allows it. Changes are audited.
- **Group bookings and website.** Group room slots accept guest phone for
  recognition. The PHP booking website uses synced settings for preview only,
  requires a verified guest identity, and the PMS recalculates the final price
  on reservation request.
- **Dashboard report.** New Loyalty & Repeat Guest report shows repeat share,
  discounts by channel and tier, and frequent guests.
- **Weather by address.** When city or state is empty, weather location now
  uses place names found inside the guest or property address.
- **Light theme.** Primary button text and the new loyalty cards now follow
  the light theme contrast variables.
- **Tests.** Added `test/loyalty-tests.js` for matching, tiers, caps, stacking,
  quote, report, property isolation, PHP parity files and weather fallback.

## [1.3.5] — 2026-12-15

### Startup — the logo can no longer be the last screen

- **Startup screen with real states.** The app now shows a startup gate with a
  status line: checking the server and database, checking setup, opening the
  saved session, then the dashboard. It has inline styles, so it still appears
  when a style file or script fails to load.
- **Root cause of the logo-only window.** The first screen request had no time
  limit. When the server accepted the connection but did not answer (busy or
  blocked database), the start-up code waited forever: no login, no setup and
  no error. Every startup request now stops after 15 seconds and shows a
  recovery screen.
- **Recovery screen with Retry.** A server, database, session or script failure
  now shows what failed, the technical detail and a **Retry** button. Retry
  repeats only safe start-up checks. It never resets hotel data or the saved
  session.
- **Login only for a real session problem.** A failed check no longer opens the
  login form. The login screen appears only when there is no saved session, or
  when the session is expired or revoked. A busy database or server error shows
  the recovery screen instead.
- **Window opens only after the server is ready.** The launcher now checks the
  health endpoint, the product name and the database before it opens a window.
  It also waits 45 seconds for readiness and reports a clear message instead of
  opening a broken window. An existing but unready server is not started a
  second time, so there are no duplicate servers or windows.
- **Setup status proves the database.** `GET /api/v1/setup/status` now runs a
  database query and returns `ready`, `database` and the version.
- **A locked database is never replaced.** Start-up recovery moves a database
  file aside only when SQLite reports that the file is not a readable database.
  A temporary lock, busy file or permission problem keeps the hotel database
  exactly where it is.

### Security

- **DNS blocklist fetch is SSRF-safe.** A blocklist source URL is now checked
  before any request: only http and https, no username or password, every
  resolved address must be a public address, and loopback, private networks,
  link-local and cloud metadata (`169.254.169.254`, `100.100.100.200`,
  `fd00:ec2::254`) are refused. Redirects are followed manually (at most 3) and
  each new address is checked again. Every request has a 20-second limit and a
  15 MB limit. New helper: `server/services/safe-fetch.js`.
- **Room QR probe is local only.** The guest route check in diagnostics now
  connects only to a private LAN address of this computer (never loopback in
  normal use), does not follow redirects, reads no body and stops at 1.5
  seconds.
- **Google Drive folder ID and file name are validated.** The folder ID must
  match a Drive ID (letters, numbers, `-`, `_`); anything else is refused before
  a request is built. The folder ID is no longer pasted into a Drive query by
  hand. Upload file names must be a plain `.nxp` name. A bad value returns a
  clear 400 error instead of being sent to Google.

### Dependencies

- `nodemailer` updated to 10.6.7 in the same major version.
- `npm audit fix` updated the transitive `tar` package and removed the high
  severity advisory. No production dependency changed in a breaking way.

### Tests

- New `test/v135-hardening-tests.js` covers URL blocking (loopback, private,
  metadata, IPv4-mapped IPv6, bad schemes, credentials), redirect blocking,
  time and size limits, Google Drive folder ID and filename validation, the
  setup readiness reply, launcher health states and the startup gate markup.
  It is part of `npm test`.

### Revenue calendar, Indian log time and purchase orders — 2026-12-15

- **Revenue Management calendar counted a Both room twice.** The calendar
  added the AC list and the Non-AC list together, so a hotel with 18 physical
  rooms showed 25. A room set to AC / Non-AC (Both) now counts as one room per
  day in the calendar, the daily trend and the occupancy percentage. A booked
  Both room is also counted once, not in both lists. The AC / Non-AC split
  still shows the room in both lists, because it can sell either way.
- **Audit ledger, stock log and system logs show Indian time.** Times are saved
  in UTC. The screen now converts them to the hotel time zone from Settings
  (Asia/Kolkata by default), so the audit ledger, stock movement log, report
  audit log and website sync log show the hotel clock, for example
  `15/12/2026, 10:34:05 am`.
- **Purchase orders show the products, quantity, price, paid and pending.**
  Each purchase order row now lists every item line (name, ordered and
  received quantity, unit cost, line total) and shows Total, Paid and Pending
  amount. The list API returns the lines and the paid amount from supplier
  payments linked to the order.
- **Supplier payment has a proper popup and is traceable.** The old browser
  prompt is replaced by a **Pay to Supplier** window with the supplier name,
  outstanding balance, purchase order choice, amount, payment method (cash,
  UPI, card, bank transfer), reference and notes. A payment can be linked to a
  purchase order; the server refuses an order that belongs to another supplier.
  Each received or approved order with a balance has its own **Pay** button
  that fills the pending amount.
- **Supplier payments show in Accounting → Payables.** A new **Payments to
  suppliers** table lists the time (hotel time zone), supplier, purchase order,
  method, reference and amount. A payment reduces the payable and cash or bank;
  the purchase cost stays on the goods-received date, so paying a bill is not
  counted as a second expense. The payment voucher date now uses the hotel's
  own date, not the UTC date.

### Dependency

- `tar` is overridden to 8.1.8 (the fixed release) through `package.json`
  `overrides`. `npm audit` now reports **0 vulnerabilities**. `tar` is only
  used by `sqlite3` install tooling, not by the running app. The fixed release
  asks for Node 22, so `npm install` prints an engine warning on Node 20; the
  bundled Node 20 runtime and SQLite were tested and work.

### Security alerts and code quality — 2026-12-15 (second build)

- **Dependency alerts (node-tar).** `package-lock.json` now contains only
  `tar@8.1.8` (through the `overrides` entry). The `npm audit` result is **0
  vulnerabilities**. GitHub alerts on the old lock file clear after this change
  is pushed to the repository; local files cannot update GitHub's report.
- **Uncontrolled command line (CodeQL #298, #299).** The DNS port lookup no
  longer runs a shell (`ss` or `lsof` are called with fixed arguments and a
  checked port number). Update installers are run only after the file name and
  path are validated: the file must sit inside the update folder and be a
  Nexuzy `Nexuzy-PMS-*.exe` or `.run` file.
- **Regular expression injection (#297).** The Windows `netstat` port match is
  a plain string check, not a regular expression built from input.
- **SSRF (#295, #296, #340).** The DNS over HTTPS upstream now goes through the
  safe-fetch helper (public address only, no redirect, time and size limit).
  The LAN health probe accepts only this computer or a private LAN address and
  drops the reply body. The Room QR probe already accepted only a private local
  address; it still reads no body and stops at 1.5 seconds.
- **Resource exhaustion (#292, #293, #294).** UDP and TCP DNS upstream replies
  are capped at a valid DNS message size (65,535 bytes); a larger or invalid
  reply closes the socket. DoH replies are capped at 65,535 bytes.
- **Polynomial regular expression (#301).** Room QR URL trailing-slash cleanup
  uses a bounded loop instead of a regular expression.
- **DOM text to HTML (#300).** The Accounting escape helper now also escapes
  single quotes, so every value placed in Accounting markup is escaped.
- **HTTPS test validation (#9).** The live-update test now trusts the app's own
  generated certificate as the CA and keeps certificate validation on.
- **Rate limiting (CodeQL #288–#339).** Added `express-rate-limit` and a new
  `server/middleware/rate-limit.js`: 5,000 requests per minute per client for
  the API, 100 failed sign-ins per 15 minutes, 100 setup/restore requests per
  15 minutes and 600 guest-portal requests per minute. A flood now gets HTTP
  429 before any database work.
- **Profit & Loss report screen.** The report renderer in `public/app.js` was
  renamed to `renderProfitLossReport`, so it no longer clashes with the
  Accounting screen function of the same name. The report opens instead of
  staying on "Loading profit summary".
- **Old `/docs.html` link.** It now redirects to the real field guide at
  `/website/docs.html` instead of showing the application shell.
- New tests cover these guards. All 22 test files pass, including the HTTPS
  test with certificate validation on.

### About the booking website, and Microsoft Store package — 2026-12-15 (third build)

- **About screen.** It now has a short description of Nexuzy PMS. It also has a
  Nexuzy Booking section with the booking logo (`public/logo_txt.png`), a short
  description of the booking website, a link to the code repository
  (`github.com/david0154/nexuzy-booking`) and the latest release (v1.2.6).
- **Microsoft Store MSIX.** New `npm run build:msix` builds
  `dist/msix/Nexuzy-PMS-1.3.5-x64.msix` for Store submission. Identity:
  Publisher `CN=E54B8D03-46C8-49AA-A112-DA02AE06EB8D`, publisher display name
  `Nexuzy Lab`, display name `Nexuzy PMS`, version `1.3.5.0`, x64, full trust.
  The package is unsigned because the Microsoft Store re-signs MSIX packages
  after certification. The package holds the same Windows payload as the
  setup installer and a small launcher (`NexuzyPMS.exe`) that starts the app
  without a console window.
- All v1.3.5 artifacts are rebuilt with these changes.

### Group booking search, today summary and security hardening — 2026-12-15 (fourth build)

- **Group Bookings screen.** Added a search box. It filters by group name,
  booking number, status, organizer, phone, email, planned dates, room number
  or guest name. Added summary cards at the top: **Today check-in (arrivals)**,
  **Today expected check-out**, **Overdue check-in** and **Active group
  bookings**, using the hotel time zone.
- **SSRF alerts #342, #343.** Outbound requests in `safe-fetch.js` and the LAN
  health probe now resolve the host name once, check every address, and open
  the socket directly to the checked IP (with the original Host header and TLS
  server name). A second DNS lookup can no longer move the request to a private
  address.
- **Resource exhaustion #341.** Safe-fetch reads replies with a hard byte cap
  (50 MB maximum), checks Content-Length first and stops the stream as soon as
  the limit is crossed.
- **Rate limiting #302, #10, #12–#15.** All page routes and APIs now pass a rate
  limiter first, before body parsers and before the restore upload route. The
  guest portal applies its own page and API limits.
- **DOM XSS #300.** The GST report in Accounting is built with DOM nodes and
  `textContent` instead of HTML strings.
- **Polynomial regular expressions #2, #3, #4, #5, #6, #8.** Hostname cleanup,
  SMTP host parsing, Google app-password cleanup and website URL trimming now
  use bounded string operations instead of regular expressions.
- **DNS resource limits #292, #293.** UDP, TCP and DoH replies stay capped at
  one DNS message (65,535 bytes).
- **CI workflow #1.** Added `permissions: contents: read`.
- MSIX rebuilt with these changes and all publisher details.

## [1.3.4] — 2026-12-14

### Rebuild fixes — 2026-12-15

- **Group booking Non-AC room list.** A room set to AC / Non-AC (Both) now
  appears in a Non-AC slot and in an AC slot, for any free date. Before this
  fix the group form matched only the room's old single AC type, so it said
  "No free room for this cooling type" while the room was free.
- **Revenue Management category list and price preview.** The Price preview
  category list now loads every room category. The preview sends the right
  field names to the server, so a quotation price is calculated instead of
  failing with "Room category not found". The AC type choice follows the
  selected category (AC, Non-AC or both) and the preview dates start at today.
- **Recalculate demand now.** The demand dashboard has a **Recalculate demand**
  button for Admin and General Manager. Saving settings with dynamic pricing on
  also recalculates at once, so the dashboard shows the new demand rates without
  waiting for the next scheduled run. The category filter keeps every category
  after a filter is applied.

### The rate typed at the desk is now used

- **Instant walk-in.** A rate typed in the Nightly Rate field is saved as it is.
  Before this fix, a category with separate AC and Non-AC rates always replaced
  the typed rate with the published rate. An empty field still uses the
  published rate, so the desk can leave it blank for the normal price.
- **Reservation.** A negotiated rate typed on the booking form is kept, also
  for a category with AC and Non-AC rates. The booking form and the edit form
  use the same rule.
- **Group room slot.** A rate typed for a room slot is kept; the category rate
  is only the fallback.
- **Protection.** A rate above ₹10,00,000 is refused on every one of these
  screens, so a typing mistake cannot create a wrong bill.

### Bills, windows and small fixes

- **Guest address on every bill.** The booking advance bill, the checkout tax
  invoice and the booking documents now print the guest address, city and state
  with the phone and GSTIN. The PDF and the on-screen preview show the same
  details.
- **Room number switch for advance bills.** Settings → Hotel & billing has two
  new switches: one for a reservation advance bill and one for a group advance
  bill. With a switch off, the bill hides the room number (and the room numbers
  on its lines). The final checkout tax invoice always prints the room number.
- **The invoice window always shows Print and Close.** A long bill now scrolls
  inside its window, with the title and the buttons fixed at the top and bottom.
  Every modal is limited to the screen height, so no button can be pushed off
  the screen on a small laptop or tablet. Printing shows the bill only.
- **Instant walk-in window.** The window is wider and scrolls on a small screen.
  The ID document fields are gone; only the details a desk needs at check-in
  remain. The AC / Non-AC choice already filters the free rooms, and a room set
  to AC / Non-AC can be sold either way.
- **A room QR request no longer looks like cleaning work.** A guest request now
  stays in the guest request inbox and the bell. It no longer creates a
  housekeeping task on the Rooms & HK board.
- **Separate About section.** Settings has its own **About app** section with the
  running version, the GitHub repository, the developer name, e-mail and the
  licence details.
- **Revenue Management calendar.** A new **Calendar** view shows a whole month:
  occupancy, free rooms, average selling rate and a colour for high, normal and
  low demand. Previous and Next move between months.

### Booking website room count

- **A Both room is counted once.** A room set to AC / Non-AC appeared in the AC
  list and in the Non-AC list. The booking website added the two lists, so a
  17-room hotel showed 25 rooms and offered more rooms than it has. The PMS now
  sends one physical count per category: `ac + non_ac - both`.
- **Website availability matches the PMS.** The daily availability snapshot now
  carries `physical_rooms` and `total_rooms` for each category, and its
  `available` number is a real room count. Sold rooms are subtracted from that
  one number, so a Both room can never be sold twice.
- **One shared count.** The same helper builds the category total, the AC and
  Non-AC lists and the availability snapshot, so the website and the PMS can not
  disagree again.

### Dynamic room pricing

- **Revenue Management screen.** A new **Revenue Management** tab shows demand
  and pricing. It has a demand dashboard, the pricing settings and the offer
  list. Only an Admin or General Manager can change the settings.
- **Demand from real rooms and bookings.** The engine counts sellable rooms and
  every active booking for each stay date, separately for each room category and
  for AC and Non-AC. Occupied rooms, confirmed bookings, tentative bookings,
  group slots, blocked, out-of-order and out-of-service rooms all count.
  A checked-in stay is counted once, so its reservation is not added twice.
- **High demand raises new quotations.** When occupancy crosses the high-demand
  threshold, a new quotation gets the configured increase: a percentage or a
  fixed amount. The increase is taken from the original base rate, capped by the
  maximum increase, and added once. It never compounds.
- **Prices return to normal.** Below the normal-demand threshold the adjustment
  is removed and the room sells at its base or seasonal rate again. A recovery
  buffer between the high and normal thresholds stops the price from switching
  back and forth.
- **Low-demand offers.** Below the low-demand threshold the app suggests a
  promotional rate for the date and explains why. The hotel can approve, edit or
  reject each offer. Approved offers change a quotation only when the hotel turns
  on automatic low-demand pricing; the default is off.
- **Price protection.** A minimum and maximum selling price, a maximum increase
  and a maximum daily change keep every automatic rate inside the hotel policy.
  A seasonal or weekend rule is applied first, then the demand adjustment.
- **Confirmed bookings never change.** The engine reads bookings and writes no
  reservation, stay, folio, invoice or receipt. Only new quotations use the
  demand rate. The booking form, walk-in, group slots and the booking website all
  use the same server price.
- **Off by default.** An existing hotel keeps its prices exactly as before until
  the owner enables dynamic pricing in Settings. Every switch is per property and
  every change is written to the audit trail.
- **Price preview.** The Revenue Management screen calculates a sample price for
  chosen dates and shows base rate, rule rate, demand adjustment and final rate.
- **Offline.** The evaluator runs inside the local Node.js process, once shortly
  after start and again on a timer. It needs no internet connection and never
  duplicates a stored snapshot or offer.
- New tables: `demand_pricing_settings`, `demand_pricing_snapshots` and
  `demand_pricing_recommendations`. They are added by an additive migration, so
  an upgraded database keeps all its rows.

## [1.3.3] — 2026-12-12

### Group bookings

- **Group advance bill.** A new group booking now offers its advance bill at
  once. The desk can download the PDF or send it to the guest on WhatsApp. The
  group card keeps an **Advance Bill** button, so the bill can be printed again
  at any time. The bill lists every room slot, its cooling type, its nightly
  rate and the advance received. It is not a tax invoice; the GST invoice is
  still issued at checkout.
- **Guest names are optional.** A group booking can be created with only the
  group name, the dates and the rooms. The contact name, the phone and every
  occupant name can be filled in later. A room with no name shows the group
  contact, so a bill or a check-in never fails for a missing name.
- **Group address.** The group form now has Address, City, State and Country
  fields. Country is India by default and other countries can be typed. The
  group advance bill prints the address under the organizer name.
- **No name for a direct group.** When the booking source is Direct, the
  Group / Event Name field is optional and the form explains why. Such a group
  is named "Direct group GRP-…" and the bill still prints it. Corporate,
  wedding and agent groups still need a name.
- **Bill number from Settings.** The group advance bill now prints the same
  invoice prefix, date format and sequence as a reservation bill, for example
  `INV-12122026-001`. The number is issued once per group, so a reprint or a
  WhatsApp share keeps the same number. The group booking number stays on the
  bill as the booking reference.
- **No group cancel once a room is in house.** The **Cancel Group** button is
  shown only while every room of the block is still reserved. When a room is
  already checked in, the button is gone and a small note says to cancel those
  rooms one by one. The server refuses the same request, so the rule holds even
  if the screen is out of date.
- **Cancel a whole group.** The group card has a **Cancel Group** button. It
  cancels every reserved room in the block and keeps the advance in the master
  folio for refund. A group with a room already checked in cannot be cancelled
  as a whole; those rooms are cancelled one by one, so an occupied room is
  never released by mistake.

### Restaurant and stock

- **A store option for every station.** The menu form now shows the store link
  for kitchen, bar and bakery items. A water bottle can take 1 bottle per sale,
  a fish thali can take 0.5 kg of rice, and a bun can take 0.25 kg of flour. The
  link stays optional. The stock cuts once when the item is served, and the same
  quantity goes back if the order is cleared.
- **Order number cannot repeat.** A new order number now comes from the hotel
  counter, not from the clock. The old number repeated every 16 minutes, so a
  direct order could clash with a room order. Two orders never share a number.
- **An open order can be cleared.** Table Management now has a **Clear order**
  button when a table shows an open order. No bill is made: the order is
  cancelled, the table becomes free and a served item puts its linked stock back
  in the store. A settled or posted order cannot be cleared. On the next
  start the app also frees any table that points at an order which is already
  closed, and cancels an active order that has no items at all.

### Fixes

- **Restaurant order crashed on a saved database.** The database upgrade kept
  only one of two changes to `order_items`, so `stock_deducted` was never added
  and a serve failed with SQLITE_ERROR. The upgrade now adds the column, and a
  database made by an older release gets it on the next start.
- **The bill prints the type the guest booked.** A Non-AC booking on a room set
  to Both printed "Deluxe Suite · AC" on the advance bill. The bill now reads
  the booked cooling type and the rate that was charged, so booking, group,
  walk-in and website bills all show AC or Non-AC correctly. A booking with no
  room assigned yet still prints the booked type.
- **Country has a list and defaults to India.** Setup, Hotel Profile, the
  reservation guest form and the walk-in form show a country choice with India
  already filled in. Any other country can still be typed.
- **Restaurant stock goes down when the bill is paid.** Stock used to drop only
  when the waiter marked the KOT served. Now settling the bill or posting it to
  a room also cuts the linked stock, and each sold line is marked so a serve
  plus a settle never deducts twice. The bill reply lists what was deducted.
- **Both rooms no longer fail a walk-in.** A room set to Both accepts an AC or
  a Non-AC walk-in. The old check compared only the room's own type, so a Both
  room showed "Room 112 is AC, not Non-AC". The check now uses the room
  capability, and the guest is charged the rate of the type they chose. A
  Non-AC check-in for a Both room also prints Non-AC on the first room charge.
- **Instant walk-in has an address.** The walk-in form now takes the guest
  address, city, state, ID type and ID number. The address is saved on the guest
  record, so it appears on the bill. The form also clears between guests.
- **Hotel logo never changes the app icon.** Uploading or changing the hotel
  logo in Settings or in first-time setup changes only the hotel logo. The
  browser tab icon, the desktop shortcut icon and the Nexuzy PMS mark stay
  Nexuzy. An earlier release removed most of the override; a leftover line in
  the logo upload changed the tab icon, and it is now removed.

### Inventory and restaurant stock

- **Every store item has a store code.** A new item gets `STK-0001`, `STK-0002`
  and so on (or the code the hotel types). The code is unique per hotel and
  prints in the stock list, the ledger and the menu screen.
- **A dish can take stock.** In Restaurant Menu Management a dish can point at
  one store item, with the quantity one portion uses: 1 bottle, 0.25 ltr of
  milk, 0.2 kg of rice. The menu screen shows the store code and the stock left.
- **Stock cuts itself when the dish is served.** When the waiter marks the KOT
  served, the linked stock is taken off the store and a ledger row is written
  with the KOT number. A second "served" tap never deducts twice. Service is
  never blocked by an empty shelf: the stock goes negative and the store sees it.
- **Stock adjustment is one step.** The new **Adjust** button asks for the
  counted quantity and posts the difference as one audited adjustment, so a
  stock count does not need a separate movement form.
- **A better stock list.** The list shows the store code, the number of dishes
  that use the item, and has a search box plus category, low-stock and
  restaurant filters.

### Booking website (v1.2.5)

- **Both rooms travel correctly to the website.** A room set to Both counts in
  the AC list and in the Non-AC list, so the website shows the real choice. It
  is still one room, so the same room is never counted twice as inventory.
- **Website bookings use the same rule.** A website booking for AC or Non-AC can
  use a Both room, and the PMS checks that room before it confirms.

## [1.3.2] — 2026-12-11 update

### Room cooling configuration
The owner complaint about the housekeeping note is fixed here: a guest request
now becomes a plain task note, for example "Fresh towels", not
"Guest request: Fresh towels when gust request via qr". The old prefix is gone
from the source, the API and the packaged build.

- **One room, three cooling choices.** A physical room is AC only, Non-AC only,
  or Both. A Both room sells as either type, but it is still one room and can
  never be booked twice for the same dates.
- **Safe migration.** Existing rooms keep the AC type they already had. The
  migration never promotes a room to Both by itself.
- **Price follows the guest choice.** A Both room uses the AC rate for an AC
  booking and the Non-AC rate for a Non-AC booking.
- **Capability change is guarded.** A room cannot be changed while it is
  occupied, or when a future booking or group slot needs the removed type. The
  screen explains why the change is blocked.
- **Application icon stays Nexuzy.** Uploading a hotel logo in Settings no
  longer changes the window or app icon. The hotel logo still shows in the
  header and on bills.

### Group bookings, weather, GST export and backup

- **Group AC and Non-AC.** Each room slot in a group booking now has a cooling
  choice. The room list shows only rooms with that cooling type, and the rate
  follows the category's AC or Non-AC price. The group card shows AC and Non-AC
  room counts.
- **Detailed weather.** The dashboard weather panel opens a detail view with a
  7-day forecast, air pressure at sea level, local pressure, wind and gusts,
  rain chance, sunrise and sunset, UV, marine sea level and wave data, and a
  local cyclone-potential estimate. The hotel address from Settings is used for
  the location, with an exact coordinate option.
- **GSTR-1 export.** The CSV now includes invoice date, document type, B2B/B2C
  supply type, company, guest address, city, state, HSN/SAC and the CGST, SGST
  and IGST rates and amounts for each tax line. It opens as UTF-8 in Excel.
- **Maintenance queue.** A completed ticket leaves the active list immediately.
- **Light mode.** Light colours now apply to every theme, so cards, labels,
  tables, badges and helper text are readable.
- **Google Drive.** The folder ID is shown for both backup methods. The folder
  method checks that the full file was written, and an optional switch uploads a
  complete backup within one minute after a data change.
- **Settings.** Backup and Drive cards have their own filter, and the section
  names match the cards they show.

### Independent AC and Non-AC room pricing

- **Two rates per category.** A room category can sell AC rooms only, Non-AC
  rooms only, or both. A mixed category keeps an AC rate and a Non-AC rate, and
  editing one never changes the other.
- **Real inventory.** The category screen shows the AC count, the Non-AC count
  and the total, counted from the actual rooms. It also shows the rate
  difference and a price preview.
- **Server-authoritative price.** One pricing service resolves the variant, the
  nightly rate, extra-guest charges, discount, taxable amount, GST and total.
  A price sent by a browser or the website is never trusted.
- **Allocation follows the price.** An AC booking can only receive an AC room,
  and a Non-AC booking can only receive a Non-AC room. A manual mismatch needs
  an authorised override. Multi-room bookings keep one variant per room.
- **Seasonal and weekend rules.** Rate rules can carry a cooling type, a date
  range, weekdays, a fixed price or a percentage or fixed adjustment, a priority
  and a stop-sell flag. Only the highest-priority matching rule applies, so two
  rules never stack into a price the hotel did not set.
- **Bills and reports.** Room-rent lines print AC or Non-AC, and a new
  `/reports/room-mix` report shows AC and Non-AC revenue, stays, bookings and
  occupancy separately.
- **Booking website.** The PMS publishes both rates and per-variant
  availability. The website shows distinct AC and Non-AC prices, sends the
  chosen type, and the PMS prices the booking again before it is saved.
- **Safe upgrade.** The migration only adds columns and one table. Existing
  categories keep `ac_pricing_enabled = 0` and continue to price every room
  from `base_rate`. Existing bookings keep their captured rate and total.

### Full backup, hotel profile and accounting trail

- **Address is in Settings.** The hotel profile form now shows and saves the
  registered address, city, state, country and email. These values print on tax
  invoices and bills.
- **A backup is now really complete.** The .nxp package carries every database
  table (settings, staff, website API credentials, accounting, audit logs),
  every uploaded image and the per-installation key. A restore puts all of them
  back, so the website link and images keep working on another computer. Restart
  the PMS once after such a restore.
- **Large restores no longer fail.** The restore route accepts a full package up
  to 512 MB instead of the 8 MB form limit.
- **Google Drive without a key.** The new default backup method writes the full
  .nxp file into the Google Drive folder on this computer. Google Drive for
  desktop uploads it. No Google Cloud project, API key or private key is needed.
  The service-account method remains available as an option.
- **Accounting audit trail.** A new Audit Trail view lists each PMS activity,
  its user, the source record and the posted voucher, for the chosen dates.

### Accounting, GST working papers and hotel analytics

- **Double-entry accounting.** A hotel chart of accounts, journal vouchers,
  ledgers, day book, trial balance, profit and loss, balance sheet and cash flow.
  Bills, guest payments, expenses, goods received and supplier payments post
  their own journals. A voucher that does not balance is refused, and the same
  hotel transaction cannot post twice. A posted voucher is corrected by a
  reversal, never by an edit.
- **GST working papers.** Output and input tax by rate, sales and purchase
  registers, HSN/SAC summary and downloadable GSTR-1 and GSTR-3B working papers.
  These are working papers for the accountant; they are not a government filing.
- **Receivables and payables.** Guest invoices are shown with an ageing bucket,
  and each supplier has a statement of goods received, payments and the balance.
- **Bank reconciliation.** Add a bank account, import the bank's CSV statement,
  match lines to posted vouchers by amount and reference, match by hand when
  needed, and confirm the reconciliation. A repeated file import is skipped, so
  the same line is never counted twice.
- **Hotel analytics.** Occupancy, ADR and RevPAR with a daily trend, revenue mix
  and bookings by source, for any date range.
- **Website AC data.** The room-type payload sent to the booking website now
  states which room types are AC, which are Non-AC, and how many rooms of each
  are free to sell.
- **One theme per property.** The administrator sets the screen theme, and every
  staff screen uses it. A guest or staff member cannot change the hotel theme.
- **Weather widget.** The dashboard shows the current weather and a three-day
  forecast for the hotel city. The location is cached for 30 minutes and an
  administrator can set the exact latitude and longitude. No internet means no
  weather; the rest of the dashboard keeps working.
- **Every new table is in the backup.** The .nxp backup reads the live schema,
  so the accounting, bank and weather tables travel with the hotel data.

### Room QR, Guest Portal and Local Network reliability

- **No modal opens by itself.** The shared modal backdrop now has an explicit
  hidden state, so the Room QR poster and every other dialog stay closed until
  a user action opens them, in light, dark and Concierge screens.
- **Each feature has its own real switch.** Room QR, Guest Portal, Local Network
  and each guest service (ordering, bill, requests, help) are enforced on the
  server, not only in the screen. A disabled feature refuses direct API calls
  and keeps its existing records for the day it is switched on again.
- **QR posters are print-ready.** PNG output is high resolution with a wide
  quiet zone and high error correction. The A4 poster adds guest services,
  reception and emergency contacts. A poster is never produced for a loopback,
  stale or malformed guest URL.
- **Clear diagnostics.** Room QR now has a diagnostics table for the feature
  switches, listener, port, adapter, private IP, guest URL, token, QR image,
  route and firewall, with a specific reason for each failure.
- **LAN off means LAN off.** Turning Local Network access off closes the guest
  listener and refuses remote guest and staff devices. The hotel computer keeps
  its normal PMS screens and data.
- **Multi-network room posters.** A hotel with more than one router or subnet can
  print a standard poster for the chosen network, a multi-network poster with a
  labelled QR code for every detected network, or a bulk PDF for every room and
  network. All codes reuse the same permanent room token, so no duplicate room
  QR records are created. Loopback, 169.254 link and non-private addresses are
  never printed.
- **Per-network LAN diagnostics.** LAN Manager lists each detected network with
  its staff URL, guest URL, gateway, listener, firewall, QR readiness and an
  explicit note that guest-phone reachability is not proven by the local check.
  A phone on that network must open the guest URL to verify it.
- **Google Drive backup is real.** The previous button only saved a timestamp.
  A Google service account key now uploads the complete .nxp package to the
  shared Drive folder, lists Drive backups and restores a chosen file through
  the same checksum-checked restore path as a local upload. A missing key or a
  refused request shows the real error and is never reported as synced.
- **Booking account shows PMS facts.** The guest account page shows the hotel's
  PMS booking reference and assigned room after the PMS confirms the booking,
  instead of website-only data. Nothing is shown before the PMS confirms it.

## [1.3.1] — 2026-12-10 update

### Follow-up fixes from the hotel owner

- **Two-room bill adds up.** The room rate on a booking bill is the rate for one
  room. A 2-room booking now bills 2 × rate, and GST is the room tax rate on
  that full room total. Before, the bill showed one room's rent and treated the
  rest of the booking total as GST (₹2200 taxable with ₹2376 GST on a ₹4576
  bill). Additional charges and discounts print as their own line.
- **Arrivals list shows every room.** The front desk arrivals row now lists all
  rooms of the booking (for example 103, 104), not only the first one.
- **Check-in reports every room.** The success message lists each room that was
  checked in, not only the first.
- **Custom invoice number on every PDF.** The prefix, date part, starting
  number and digits from Settings now print on the booking bill, advance
  receipt, payment receipt, tax invoice and credit note. Before, only the tax
  invoice used the custom prefix and the other bills kept ADV, RCP or the
  booking reference.
- **Booking bill keeps one number.** The booking bill takes its own custom
  number the first time it is printed, and every later print shows the same
  number. The booking reference (for example RES-820079) still prints as a
  separate Booking row.
- **Two rooms for four guests get two rooms.** A multi-room booking that the
  desk assigns by hand now fills every booked room, not only the first. A
  half-assigned booking stays on the Assign Room work list until every room is
  allocated.
- **Every room on an unassigned multi-room bill.** A booking with two or more
  rooms prints one line per room even before the rooms are assigned.
- **Note and terms on every bill.** The hotel note and the terms and conditions
  print on the PDF and on the on-screen bill preview.
- **Group booking saves again.** The master folio pointed to a group row that did
  not exist yet, so SQLite rejected the save with a foreign key error.
- **Walk-in takes AC / Non-AC.** The instant check-in form lists free rooms by
  category and AC type, and the server uses the same choice for auto assignment.
- **Advance payment method on the form.** The reservation and group forms now
  ask how the advance was paid: Cash, UPI, Card, Bank Transfer, Cheque or Other.
  The booking bill and the receipt print that method. Before, every advance
  printed as cash.
- **Advance split over every booked room.** A booking of two or more rooms gives
  each room folio the same share of the advance at check-in, so no room shows
  the full amount due. The group advance is split the same way, one room at a
  time, and the master folio keeps the rest.
- **Group room slot lists its own room type.** The room list in a group room
  slot now shows only rooms of the room type chosen for that slot. A Standard
  slot no longer offers Deluxe rooms.
- **Food order for one group room.** Each checked-in group room has a Food
  button that opens the restaurant POS with that room already selected.
- **Separate group checkout.** Each group room has its own Checkout button. The
  room can pay its own bill, or send the rest of the bill to the group master
  folio. Both ways work room by room.
- **Group rooms follow the group dates.** A group room slot lists only rooms
  that are free for the planning start and end dates. Before, it listed rooms
  that are free today, so a room already booked for those days still showed.
  The room list also refreshes when the group dates change, and the booking is
  refused if the room is taken for those dates.
- **Reservation room list follows the dates.** Changing the check-in or
  check-out date now reloads the free room list. A room held by the second or
  later room of a multi-room booking is no longer offered to another guest.
- **No repeated receipt number.** Every walk-in and group advance now takes its
  receipt number from the shared receipt series. A big group advance no longer
  hits `UNIQUE constraint failed: payments.receipt_number`, and the reservation
  advance retries with the next number if two clicks take the same one.
- **Startup survives a damaged database file.** If the database file is not a
  readable SQLite file, the PMS keeps it as a `.broken-<time>` copy and builds a
  fresh database, instead of failing to start. The existing fallback folder
  (user data folder) is still used when the install folder cannot be written.

### First batch — billing (2026-12-09)

- **AC / Non-AC on bills.** The room category is read from the assigned room and
  printed in the bill header and in each room line.
- **DD/MM/YYYY everywhere.** Every date on every bill PDF is printed as
  09/12/2026. Stored dates stay ISO.
- **Every room on a multi-room bill.** A booking with two or more rooms prints
  one line per room: room number, type, AC/Non-AC and that room's charge. The
  total stays the same as before.
- **New hotel timings.** Default check-in 10:00 and check-out 09:30, editable in
  Settings → Hotel Profile. A property still on the old defaults is moved once.
- **Cancelled bookings are not revenue.** Dashboard collections, unpaid folios,
  department revenue and profit and loss skip cancelled reservations. Cancelled
  records stay in booking history and reports.
- **Advance invoice offered at booking.** After a booking is created the desk
  gets Download advance invoice PDF and Share on WhatsApp at once.
- **Editable terms and conditions.** Settings → Hotel Profile has a terms box
  that prints on advance bills and checkout bills. One condition per line.
- **Advance shown on the bill.** Advance bills print Total, Amount Paid and
  Remaining Due. Checkout bills print Total Paid, Less: Advance Received and
  Remaining Due, taken from the payment records, never typed again.
- **Custom invoice reference numbers.** `PREFIX-DATE-SEQUENCE`, for example
  `RAJ-09122026-001`. Settings control the prefix, date part, start number,
  digits and a daily, monthly, yearly or never reset. A number is never reused
  inside its period and stays stored.
- **GST.** CGST/SGST or IGST print as they apply, and the new GST output report
  (`GET /api/v1/reports/tax-ledger`) lists taxable value, CGST, SGST and IGST
  per month and per invoice for reconciliation.

### Documents — guest email found at send time

- **Receipt and bill email.** When a document payload has no email, the send
  action reads the guest record. The message now says the guest has no email on
  record instead of "Guest email address is not available" for a guest that has
  one.

## [Unreleased]

### Bills — one optional note on every bill

- **A bill note in Settings.** Settings → Hotel Profile, Banking & Taxes now has
  an optional **Bill note** field (up to 1,000 characters). It prints as a NOTE
  block on every PDF bill: advance receipt, booking confirmation, booking bill,
  tax invoice, checkout bill, restaurant bill and refund note. Leave it blank
  and no NOTE block is printed.
- **Existing bills pick it up.** The note is read from Settings when a bill is
  rendered, so a bill printed from an older record shows the current note.

### Bookings — automatic confirmation mail and payment popups

- **The guest gets the confirmation mail by itself.** When staff confirm a
  booking, or record the advance that confirms it, and the guest has an email
  address, one confirmation mail is queued with the stay, the amount and the
  balance. It runs as a background job, so a slow mail server never delays the
  front desk, and one booking never gets two copies. A guest without an email
  address gets nothing, and the booking still succeeds.
- **Desktop alerts ask for permission at sign-in.** The browser's notification
  permission prompt now appears on the first login instead of waiting to be
  found in the notification panel.
- **A payment raises its popup at once.** A payment recorded on a folio writes
  one alert for the property, and the live event connection refreshes the bell
  within a second or two, so the popup appears quickly instead of after the
  45-second poll.

### Performance — faster screens, faster entry, fewer stops

- **Compressed responses.** JSON and text now leave the server gzipped. A room
  list drops from 5,553 to 692 bytes and the app script from about 180 KB to
  53 KB, so a screen opens faster on a phone or over hotel Wi-Fi.
- **More indexes for the busy screens.** Stays, reservations, folios, guests,
  restaurant orders, order items, housekeeping and maintenance tasks, menu,
  payments and the job queue now have the property/date/status indexes their
  queries use, so a list does not read the whole table as the hotel grows.
- **Faster start.** The packaged schema is applied once and again only when it
  changes, and the ~70 indexes are created in one database round trip instead
  of one per index. `PRAGMA optimize` runs after start so the query planner
  uses the new indexes at once.
- **Fewer round trips in the UI.** The dashboard, front desk and restaurant
  screens request their independent lists in parallel, and two screens asking
  for the same list at the same moment share one request.
- **Website status pushes are background work.** Confirming, paying or
  cancelling an online booking replies to reception at once; the push to the
  hotel's website runs as a retried background job, so a slow or offline
  website cannot delay the front desk.
- **A crash no longer closes the app.** An unexpected error is written to
  `data/logs/crash.log` and the server keeps running. If the server process
  still stops after the window opened, the desktop launcher starts it again
  (up to three times) instead of exiting.

## [1.3.0] — 2026-12-08

### Added — appearance themes and a better notification inbox

- **Five appearance themes for the PMS:** Classic, 2D Flat, Professional, 3D
  and Glass, chosen in **Settings → Appearance & theme**, applied to the whole
  app and remembered in that browser. Glass adds six colour pickers, a blur
  slider (0–40 px), panel opacity (5–60 %) and the Frost, Smoke, Sand, Ocean
  and Forest presets.
- **Every light theme is readable.** The legacy light-mode patch sheet no
  longer overrides the theme palette, sidebar and footer ink follow each theme
  (2D Flat's cyan sidebar gets near-black text and a yellow active item),
  muted greys were darkened to at least 4.5:1 on cards, borders were
  strengthened so panels no longer melt into the page, and Glass' secondary
  buttons and status tiles use dark tints instead of white-on-white. Verified
  per theme on the running app: every text pair at or above WCAG AA.
- **Settings is grouped:** All, General, Mail & website, Network, System and
  Staff access, with one consistent card header, label and button style, so the
  page no longer reads as a long pile of boxes.
- **The notification inbox is a real inbox.** Filters for All, Unread,
  Bookings and Alerts; Today/Yesterday/Earlier grouping; a booking/check/urgent
  tag on each row; three-line messages; a refresh button; an unread chip in the
  title and on the bell; a desktop-alert state line; and a “Checked at …”
  footer that shows when the list last refreshed (it still polls every 45 s).
- **The Nexuzy Booking website ships the same five themes** on its public pages
  and in its admin panel (Booking 1.2.1), and keeps selling from its last
  synced inventory while the PMS is closed — with a clear banner explaining
  that availability is being refreshed and requests are confirmed by the hotel.

### Added — owner/manager signature on every PDF

- **Settings → Owner / Manager Signature** stores the signatory name, the
  designation and a signature image (PNG, JPG or WebP, up to 1.5 MB). The image
  is kept beside the database, so a backup or a property move keeps it.
- The signature prints on every guest PDF: booking bills and advance receipts,
  tax invoices, restaurant bills and restaurant booking receipts. A missing or
  unreadable image never blocks a bill; only the name and designation print.

### Fixed — readability, first install and desktop alerts

- **Glass always uses dark mode.** Glass is a dark design with white ink, but
  picking it switched the app to light mode, so its text was white on a light
  page. Glass now turns dark mode on and the toggle keeps it there. This was the
  main cause of unreadable text after a theme change.
- **Small grey text is readable in both modes:** helper text and placeholders
  are darker on light pages and lighter on dark pages, and the active Settings
  section chip uses the theme's button ink.
- **The database is created on every computer.** When the application folder is
  not writable (a copy in Program Files, a OneDrive folder), the PMS now keeps
  its database in the user's own data folder instead of failing on first start.
  The chosen path is shown under Settings → System.
- **Desktop alerts cover booking requests and room QR.** The desktop popup now
  appears for a new website booking, a room QR order and a guest service request
  even when the PMS window is in front. Room QR orders and requests also appear
  in the notification bell (they were not recorded there before).
- **New CSS cache key:** style files are requested as `?v=1.3.0.1` so a browser
  that already opened the app loads the new styles instead of the old cached
  copy. The application version stays 1.3.0.

### Compatibility

- One additive database change: `properties` gains `signature_url`,
  `signatory_name` and `signatory_title`. Existing data is untouched.
- The booking website should be updated to 1.2.1 to show the same themes;
  older 1.2.x websites keep working unchanged.

## [1.2.9] — 2026-12-08

### Changed — Nexuzy Concierge UI

- **A new interface across every module.** The horizontal tab bar with emoji
  icons is replaced by a 248 px navy sidebar grouping the 15 modules as
  Overview, Front office, Restaurant, Finance and Administration, with a top bar
  carrying the business date, notifications, theme switch and signed-in user.
- **One design system, `public/ncui.css`:** navy `#0F1B2D`, ivory `#F6F4EF`,
  brass `#B8893B`, 8 px spacing, 10 px buttons, 14 px cards, status chips that
  pair a colour with a text label. The existing Tailwind utilities are mapped
  onto those tokens, so screens the JavaScript renders pick up the palette
  without rewriting their markup.
- **Typography:** Fraunces for screen titles and KPI figures, Inter for body and
  controls. Both latin subsets ship in `public/fonts/` (SIL OFL, see
  `public/fonts/OFL.txt`) so the interface stays offline-capable.
- **Light theme is now the default** and dark is opt-in and remembered; the
  switch sits in the top bar instead of the header tab strip.
- **Emoji removed from navigation and buttons**, controls are at least 44 px
  high, focus outlines are visible, and the sidebar collapses into an overlay
  menu below 960 px.
- `styles.css` is cache-busted to 1.2.9 and the new sheet is loaded after it.

### Changed — Settings page and appearance themes

- **Settings is grouped instead of one long pile.** A section bar (All, General,
  Mail & website, Network, System, Staff access) shows one group at a time, and
  every card shares one header, spacing, label style and button size. Emoji
  icons are replaced by a quiet accent tick, so the page reads as one system.
- **Five appearance themes:** Classic (blue on soft grey), 2D Flat (coral and
  yellow with hard ink borders), Professional (deep teal, serif headings, sharp
  corners), 3D (violet gradients and raised buttons) and Glass (frosted panels
  over a deep blue glow). The picker lives in **Settings → Appearance & theme**,
  applies to the whole app and is remembered in that browser.
- **Glass is adjustable:** six colour pickers (three glows, page gradient ends,
  text), blur 0–40 px, panel opacity 5–60 %, and Frost, Smoke, Sand, Ocean and
  Forest presets.
- **The Nexuzy Booking admin panel gains the same five themes** from a selector
  in its top bar, remembered per browser.
- `themes.css` is new, `app.js` and the asset cache-busters are updated.

### Fixed — mail delivery and automatic website start

- **The website connection starts by itself when the PMS opens.** The first sync
  pass now runs about a second after boot, re-verifies the saved credentials
  (the automatic equivalent of *Test connection*), pulls queued website
  bookings and republishes the hotel profile, room categories and availability.
  Restarting the app no longer leaves the integration idle until someone presses
  *Test connection* and *Sync now*.
- **A failed pull re-verifies the connection before retrying.** A restarted
  website, a rotated key or a dropped session therefore recovers on its own
  instead of waiting for manual intervention.
- **The synchronisation loop always reschedules**, so one unexpected error can
  no longer stop website sync until the next restart.
- **Gmail App Passwords work when pasted with their spaces.** Google shows the
  16-character password as four groups; the spaces are now removed for
  `smtp.gmail.com`/Google Workspace hosts, and the login error names the App
  Password requirement instead of blaming the normal password.
- **A wrong mail port is corrected instead of failing.** When the configured
  port cannot be reached or answers with a TLS protocol error, the test tries the
  other standard setting once (465 ↔ 587), then saves the setting that worked so
  document emails use it too.
- **Saving SMTP settings with an empty password field keeps the saved password**
  instead of wiping it, and a TLS protocol error now has its own explanation.
- **Test email and document email reach the recipient again.** The SMTP
  envelope was built with the sender only, so nodemailer answered "No
  recipients defined" even though a recipient was typed. The envelope is now
  derived from the message headers, so `To` is always carried.
- **The Integrations panel says whether automatic sync is really running**
  (last automatic check, interval) and no longer shows "last sync failed" for a
  stored error that a later successful sync already cleared. A slow pass can no
  longer switch the background scheduler off until the next restart.
- **A rejected sender or recipient names both addresses and quotes the mail
  server's own reply** (for example "550 5.1.1 User unknown"), instead of showing
  an empty address. The test screen prints that reply, so a mailbox that was
  deleted, is full, or hit a sending limit is visible at once. Addresses entered
  as `Name <mailbox>` are reduced to the bare mailbox for the SMTP envelope.
- The old `More ▾` dropdown and its per-section headings are gone; role-based
  access still hides modules a staff member cannot open.

## [1.2.8] — 2026-12-07

### Fixed — the guest's advance keeps its real payment method

- **A UPI/card/bank advance is no longer reported to the website as cash.** The
  sync now sends `advance_method` and `advance_reference` with the confirmation,
  reads any advance-style payment row (not only `advance_deposit`), falls back to
  the reservation's first posted payment, and the advance endpoint passes the
  method it just recorded. The website already stopped guessing "cash" for an
  unknown method and now corrects a placeholder row when the real method arrives.

### Added — GST working paper export (batch 2)

- **`GET /api/v1/reports/tax` accepts `from`, `to` and `format=csv`.** The CSV
  lists taxable value with the CGST/SGST split per GST rate plus a totals row,
  so the hotel can hand its accountant a period summary instead of retyping
  screen figures. Journal, ledger and GST e-invoicing integration remain
  separate work.

### Compatibility

- No schema change; the website must be on 1.2.0 or later to display the real
  advance method.

## [1.2.7] — 2026-12-05

### Fixed — one booking, one guest; one booking, all its rooms

- **A new website booking no longer renames an older one.** Guest records were
  matched on email (or phone) and rewritten with the newest booking's name, so a
  family sharing one email made an earlier reservation display the later
  guest's name. A guest record is now reused only when the name matches as well;
  the same email or phone under a different name gets its own record, so every
  booking keeps the name it was made with. Existing contact details are never
  overwritten by a website booking.
- **A re-sent website booking repairs its guest link.** When the website sends a
  booking again (Re-send to Nexuzy PMS, or an automatic sync), the PMS now moves
  the reservation to the guest record that matches that booking's name, which
  corrects reservations written by the old behaviour.
- **Booking Management shows every assigned room.** A 2- or 3-room website
  booking displayed only the primary room (`Room 103`) while the guests were in
  two rooms. The booking header, the website reference strip, the reservations
  list and the booking documents now list every assigned room (`103, 206`).

### Fixed — hotel email is actually delivered

- **Document email is sent from the mailbox that signs in to the mail server.**
  When the saved From address sat on a domain the SMTP account does not host,
  the server accepted the message (`250 OK`) and the recipient dropped it as
  spoofing — mail looked sent and never arrived. The PMS now sends as the
  authenticated mailbox, keeps the envelope sender on the same identity, and
  puts the hotel's own address in Reply-To so guest replies still reach it.
- **Port 465 always uses SSL.** A saved host such as `mail.hotel.com:465` was
  used with STARTTLS when the encryption select said “STARTTLS”, which looks like
  a connection that never greets; the port now decides.

### Fixed — first-time setup never freezes or looks dead

- **Creating the desktop shortcut no longer freezes the app.** The shortcut
  script ran inside the web request, so PowerShell blocked the API, the DNS
  server and the guest portal until it finished, with no timeout and an empty
  screen. It now runs in a separate process with a 20-second limit, and the
  Windows installer build does not offer a second shortcut because it already
  ships a desktop icon.
- **A server or database error shows “Nexuzy PMS is not ready”.** The setup
  check used to fall back to the login screen, which is a dead end on a brand-new
  installation where no account exists. It now shows the reason and retries
  every 3 seconds.
- **Setup shows progress and reports failures.** The button is disabled with
  “Setting up... please wait”, a slow save times out after 45 seconds with a
  clear message, and the dashboard opens before any shortcut prompt. Kitchen and
  notification polling start after setup, so a reload is no longer needed.
- **A saved setup whose reply is lost opens the login screen.** If the server
  stored the setup but the answer never reached the browser, the retry was
  refused as “System is already initialized” and the user stayed on the wizard
  with no way forward. The wizard now closes and the login screen opens with a
  message to sign in with the administrator account just created.
- **A double submit no longer shows a raw SQL error.** The “already initialized”
  check now runs inside the setup transaction, so the second save returns
  “System is already initialized. Please log in.” and the logo it uploaded is
  removed instead of being left behind.
- **The terms window no longer looks like a frozen form.** The terms check now
  starts as the page loads and the wizard waits for its answer, so a setup-status
  answer that arrives first can no longer reveal the wizard underneath the terms
  window. The form appears only after “I agree”.

### Added — updates that arrive on their own

- **A newer release is announced, then installed after 14 days.** GitHub is
  checked every 6 hours. An update that is still uninstalled 14 days after it
  first became available is downloaded (SHA-256 digest verified against the
  published asset), installed silently and the app restarts itself — only when
  GitHub can be reached at that moment. The countdown is shown on the update
  notice and in Settings › Release updates, where automatic installation can be
  switched off. Source checkouts are only ever notified, never replaced.
- **The terms now describe automatic updates** and ask for agreement once more.

### Fixed — an advance keeps the method it was paid with

- **A website booking confirmed in the PMS no longer records its advance as
  cash.** When the website learned that the PMS had received a deposit, it wrote
  the missing payment with a hard-coded `cash` method, so a UPI or card advance
  appeared in the guest's booking as cash. The PMS now sends the method and
  reference of the deposit it recorded, and the website maps it onto its own
  methods (UPI, card terminal, bank transfer, cheque) with cash only as the
  fallback when no method is reported.

### Added — screens that update themselves, HTTPS, jobs, exports and rollback

- **Other devices' work appears without a reload.** A Server-Sent Events stream
  (`/api/v1/system/events`, opened with a two-minute ticket from
  `POST /system/events/ticket`) carries one small "something changed" message per
  successful write. The browser re-reads the screen it is on, ignores events it
  caused itself (sent as `X-Client-Id`), never interrupts a field being typed
  into, and reconnects with a fresh ticket after a server restart.
- **LAN traffic can be encrypted.** Settings → Local Network → *Encrypt staff
  traffic* switches the staff listener between HTTP and HTTPS and back. The
  certificate is generated locally with Node's crypto (no OpenSSL, no internet),
  covers `localhost`, the computer name and the current LAN address, and is
  reissued when a new DHCP lease adds an address. Guest QR posters stay HTTP.
- **Background jobs with retry.** New `job_queue` table and
  `server/services/jobs.js`: jobs survive a restart, retry with exponential
  backoff (15 s doubling to an hour), keep their last error, and can be re-run
  from Settings → Release updates → *Background jobs*. The first registered
  handler sends mail with the SMTP settings current at run time.
- **Audit log export.** `GET /api/v1/system/audit/export?format=csv|json` with
  optional `from`, `to`, `action` and `limit`, scoped to the hotel; the Reports
  screen gained *Export CSV* and *JSON* buttons.
- **A data copy before every update, and a rollback.** The installer is now
  preceded by a `VACUUM INTO` copy of the database in `backups/` and the copy is
  named in the install message. *Restore selected copy on next start* queues a
  rollback; the swap happens in `database.js` before SQLite opens the file, with
  the old `-wal`/`-shm` sidecars removed so the discarded transactions cannot be
  replayed.

### Changed — Docker and the port defaults line up

- **5056 is the only default port.** The server fallback was 5000 while LAN
  settings, QR links and the docs used 5056, so a fresh checkout listened
  somewhere no guide mentioned and LRU/QR URLs were built for the wrong port.
  `server/index.js`, `.env.example`, `docker-compose.yml`, the Dockerfile,
  README and the LAN guide all use 5056 now.
- **The Docker image can host the room QR feature.** `docker-compose.yml`
  publishes 3030 (guest portal) as well as 5056, so printed QR codes resolve
  inside Docker, and port 53 for the optional DNS server.
- **The Dockerfile is a real multi-stage build.** A `deps` stage installs
  production dependencies only, the runtime stage copies them and runs as the
  unprivileged `node` user, and the base image is Debian slim (glibc) instead of
  Alpine, where the `sqlite3` native addon has no matching prebuilt binary.
  A new `.dockerignore` keeps the host's `node_modules`, `data`, `backups` and
  `dist` out of the image, so host binaries can no longer overwrite the Linux
  ones installed during the build.
- **The built-in DNS server no longer binds port 53 on its own.** It started at
  first launch, which on Windows and macOS needs administrator rights and on
  Ubuntu collides with systemd-resolved. It is now off until an administrator
  starts it in Settings → Local Network.

### Fixed — a restored backup explains the website link

- **Restoring on another computer says the Nexuzy Booking link must be
  reconnected.** A `.nxp` package carries the database only; the key that
  decrypts the stored website credentials stays on the computer that made the
  backup, so it cannot be read elsewhere. The restore result now says so, the
  Integrations panel shows “Reconnect required” with the step to take, the
  restore screen explains it beforehand, and the sync stops retrying with an
  unexplained failure until new credentials are generated.

### Security — setup and session hardening

- **Each installation signs sessions with its own random secret.** The server
  used a secret published in the repository whenever `JWT_SECRET` was unset,
  which the installer never set, so anyone on the LAN could sign an admin token.
  A 96-character secret is now generated once and stored beside the database as
  `jwt-secret.key` (mode 600), and `JWT_SECRET` is honoured only when it is at
  least 32 characters and not one of the published placeholders. Everyone signs
  in once after upgrading.
- **First-time setup only works on the PMS computer.** Until setup is finished,
  `/api/v1/setup/initialize` now returns 403 for other devices on the network,
  so a guest on the Wi-Fi can no longer create the administrator account.
- **Website credentials are encrypted with the installation's own key.** The
  integration key fell back to a string published in the source whenever
  `JWT_SECRET` was unset, which is the normal installer setup, so a copy of the
  database or a backup was enough to decrypt every stored website secret. The key
  is now derived from the generated installation secret; stored credentials are
  re-encrypted on startup, and the old key is kept only to read values written
  before this change.
- **Install scripts reject old Node.js.** `install.sh` and `install.bat` stop with
  a clear message when Node.js is older than 18, which the apt package on older
  Ubuntu releases is.

## [1.2.6] — 2026-12-04

### Fixed — matching a website booking to the PMS booking

- **Both references are shown together.** Booking Management now displays the
  website reference and the PMS reference side by side, with the assigned room
  or “Room unassigned”, so the desk can tie a website email to the PMS row at a
  glance. Website notifications carry both references too.
- **The guest record follows the website booking.** When a returning guest
  books with the same email but types a new name or phone, the PMS guest record
  is refreshed from the booking instead of showing the old name against the new
  reservation. A phone-only match is never used to overwrite another person's
  name.
- **A currently occupied room no longer blocks future dates.** Availability
  marked every `occupied` room unavailable for all dates, so a booking for next
  week could find no candidate and stay unassigned. Occupancy now blocks only
  tonight (or a real overlapping stay), and the same rule applies when a room is
  assigned.
- **Unassigned website bookings raise an alert.** When no room can be placed
  automatically, a “Assign room” notification lists the website reference,
  category, room count and dates.

### Added

- **Desktop notifications while the PMS is minimised.** The bell panel has an
  “Enable desktop alerts” action; new website bookings then raise a system
  notification (and the tab title shows the unread count) even when the window
  is in the background.

## [1.2.5] — 2026-12-04

### Fixed — multi-room website bookings, allocation and check-in

- **Website bookings are allocated automatically.** `reservation.request` now
  always runs the allocation engine instead of requiring
  `auto_assign_on_booking = 1`, so a 2- or 3-room online booking receives every
  requested room. When no suitable set exists the booking stays unassigned and
  reception is warned — it is never rejected because of allocation.
- **Guests are split across the booked rooms.** Suitability now checks
  `ceil(adults / rooms)` and `ceil(children / rooms)` per room, so a 4-guest,
  2-room booking is no longer filtered out because no single room sleeps 4. The
  same rule applies at check-in and in the allocation screen.
- **Multi-room sets are chosen sensibly.** The additional rooms prefer the same
  building and floor as the best match and are numbered close together.
- **Adding a room no longer releases the ones already taken.** Manual and
  automatic allocation append while a reservation has fewer rooms than it
  booked; a 2-room booking previously ended up with one room because the second
  assignment released the first.
- **Multi-room check-in checks in every room.** `POST /api/v1/stays/check-in-reservation`
  now creates a stay, folio and first-night charge per allocated room, occupies
  each room and marks each allocation checked in. A second press checks in the
  rooms that are still only assigned (staggered arrival), instead of leaving
  them un-checked-in or refusing because the reservation is already `checked_in`.

## [1.2.4] — 2026-12-04

### Added — API key history in the website integration panel

- Settings → Integrations → Nexuzy Booking Website now lists **every API key
  ever issued** for the property, not only the one in use. Each row shows the
  key id, the masked secret, its status and when it was created.
- A key can be **revoked** (it stops signing requests immediately; revoking the
  key in use disconnects the website) or **deleted** from the list entirely.
- Keys are recorded in a new `website_api_keys` table as they are generated or
  connected. Rotating a secret now retires the previous key in the history
  instead of overwriting it, and an existing installation gets its current key
  added on first read.
- `GET /api/v1/website` returns `keys`; `POST /api/v1/website/keys/:keyId/revoke`
  and `DELETE /api/v1/website/keys/:keyId` manage them.
- Version is now **1.2.4**. This file and `package.json` must stay in step.

### Fixed — Website integration settings no longer look lost

- Settings → Integrations → Nexuzy Booking Website now shows **where the
  settings are stored** (the database file in use) and **when they were last
  saved**. Anyone reopening the app can see the connection details really are on
  disk, and a `DB_PATH` or working-directory change between launches shows up as
  a different file instead of looking like the data vanished.
- `GET /api/v1/website` returns `database` with the resolved database path, and
  the integration record now includes `saved_at` and `created_at`.

## [1.2.3] — 2026-12-02

### Added — Booking notification inbox

- New per-property notification inbox with a 🔔 bell in the header: unread
  badge, latest 25 alerts, click-to-open the reservation and **Mark all read**.
  Polls every 60 seconds, so an online request is noticed without opening the
  reservations screen.
- **Every booking raises an alert**: `booking.new` for front-desk reservations,
  `booking.website` for Nexuzy Booking requests (a `warning` when the booking is
  unpaid, `success` when paid) and `booking.website_rejected` (critical) when the
  PMS refuses a website request for lack of availability.
- API: `GET /api/v1/notifications`, `POST /api/v1/notifications/:id/read`,
  `POST /api/v1/notifications/read-all`; always scoped to the session's property.
- New `notifications` table, additive migration, indexes on
  `(property_id, is_read, created_at)` and `(property_id, entity_type, entity_id)`.
  Notification failures never fail a booking.
- Confirming or cancelling a website reservation now pushes
  `booking.confirmed` / `booking.cancelled` back to the website, so the guest's
  tracking page leaves *pending hotel confirmation*.
- Documentation: `docs/NOTIFICATIONS.md` and `docs/WEBSITE_INTEGRATION.md`; the
  website repository gains `docs/PMS_INTEGRATION.md`.
- New acceptance suite `test/website-integration-tests.js`
  (`npm run test:website`): unpaid website booking becomes a tentative PMS
  reservation, raises an unread alert, replay is idempotent, read/read-all work,
  front-desk bookings alert too, overbooking is rejected and alerted, and
  notifications never leak between properties.

### Fixed — website bookings keep their own source label

- `normalizeBookingSource()` no longer collapses `booking_source = 'website'` to
  `direct`. Website reservations are now labelled **Hotel Website (Nexuzy
  Booking)** in the API, keep the **ONLINE WEBSITE BOOKING** badge in the
  reservations list, and are still excluded from OTA commission, prepayment and
  settlement logic (the hotel website is a direct channel, not an OTA).

### Added — Connect a hotel website with a pasted API key

- Settings → Integrations → Nexuzy Booking Website now accepts the **website
  URL, API key and secret generated in Nexuzy Booking** (Settings → API &
  Integrations → Add Nexuzy PMS). **Connect with API key** validates the URL,
  stores the secret encrypted, verifies the signed handshake and immediately
  pulls the hotel profile, room categories, rates and live availability into the
  website.
- The website URL field explains where the value comes from; the previous
  PMS-side "generate secret" button remains available for rotations.
- Version is now **1.2.3**. This file and `package.json` must stay in step.

## [1.2.2] — 2026-11-27

### Added — Automatic DNS port fallback and Wi-Fi/Ethernet selection

- The built-in DNS server always tries port 53 first, then the next free port
  from `54, 52, 51, 5053, 5354, 5355, 5356` (default). A second PMS copy or
  another DNS service no longer stops it; the panel shows which port is serving
  and that port 53 is busy. `auto_port` and `port_candidates` are editable in the
  DNS panel, and `/dns/retry` starts on an alternate port in one click.
- New **Network for staff & guest QR** selector in Local Network: choose Wi-Fi or
  Ethernet, press **Use this network & update QR**, and the staff URL, guest URL,
  DNS A records and new room QR codes all move to that adapter. The choice is
  saved as `preferred_interface`; an adapter without a private address, or an IP
  this computer does not own, is rejected.
- At startup the saved server/DNS address is synchronized with the live adapter,
  so a changed DHCP lease or an unplugged cable cannot leave a dead URL, DNS
  record or QR code behind.

### Fixed — QR codes follow the live network, not a dead adapter

- By default an adapter with a private address but **no default gateway**
  (Windows "Unidentified network", a spare switch port or a leftover static
  address) does not win over the adapter that carries the hotel LAN.
- An adapter without a gateway can also be a **second router or switch cabled to
  this computer**. Choosing it explicitly is honoured: staff URLs, guest URLs,
  DNS records and room QR codes use its address, the choice survives restarts,
  and the panel explains that only devices on that router reach it directly.
- **QR for every network** in Local Network draws a staff and a guest QR for
  every detected adapter, labelled with the interface, address and network, so
  wired and Wi-Fi phones each scan the card for their own router.
- `/api/v1/network/status` now reports `subnet`, `subnet_groups`, per-adapter
  `note` text and a `multi_router` guidance block when the computer sits on more
  than one subnet. Diagnostics probe every adapter, not only the advertised one.
- Every adapter now reports the neighbours seen on its network (`peers`,
  `peer_count`), so "0 devices seen" proves a cable is not attached to a live
  router while a non-zero count proves the address on the QR card is real.
- Local Network always lists one line per network with its address and the
  devices seen on it, and draws both QR cards automatically when the computer
  has two networks.
- The Windows firewall repair now also creates **port** rules for the live staff
  and guest ports. A program rule that points at a different `node.exe` (the
  system Node.js install, for example) silently blocks every phone while the
  same URL still works on the host computer.
- **LAN sharing is on by default.** A fresh install accepts private-network
  devices immediately; the guard still rejects every public internet client.
  The Windows installer now opens the staff port, the guest port and DNS 53
  while installing, so no manual firewall step is needed on a new computer.
- Room posters carry a second small QR when the computer answers on more than
  one network, so one printed poster still works in the wing behind another
  router.
- The firewall panel no longer claims a rule allows the app when that rule
  targets a **different** `node.exe`. It reports `matches_runtime`,
  `ports_covered` and `wrong_program_rules`, and explains exactly which rule
  applies.
- On first start the app now opens Windows Firewall itself: if no rule covers the
  running `node.exe` or its ports, it asks for Administrator once and creates the
  program, staff/guest port and DNS rules. The installer does the same, so a new
  computer needs no manual firewall step.

### Fixed — updates and uninstall

- Updating no longer shows "try again / skip / cancel" for `node.exe` and
  `node_sqlite3.node`. The installer stops every `node.exe` that belongs to this
  installation (not just the saved PID) before it copies files, and falls back to
  replacing a still-locked file after the next restart instead of prompting.
- Uninstalling no longer leaves those two binaries behind: the uninstaller stops
  the app before removing files and retries the runtime paths at the end.
- The Node.js archive is unpacked with the .NET zip API, so the GitHub Actions
  installer build no longer fails with `Cannot find an overload for
  "ExtractToDirectory"` under PowerShell 7.

### Added — Terms of use, license and developer information

- A **Terms of Use, License & Developer** screen is shown on first use, stored on
  the computer with its version, and can be reopened from **About, Support &
  Uninstall**. It states the MIT License, data ownership, the private-network-only
  rule, financial responsibility, updates and the liability limitation.
- The Windows installer shows the same terms before installing and the MIT
  license page during setup.
- Room QR's network selector marks adapters that have no gateway and states that
  they are a second router.
- The Windows Firewall check now matches the rule against the **running**
  `node.exe` (not the system Node.js install) and offers a one-click elevated
  repair. The bundled script rewrites the rule for the app's own runtime and
  adds the matching UDP rule, which fixes phones blocked by a stale rule.

### Fixed — LAN and room QR on hotels with two networks or a changed port

- Room QR codes encode the network chosen for the guest phones. A computer on
  two private networks (for example `192.168.1.x` and `192.168.0.x`) lists one
  staff and one guest URL per adapter, and `/api/v1/room-qr` accepts `?address=`.
- The LAN Manager QR buttons follow the address selected in the network list.
- `/api/v1/network/status` returns `connect_urls` and a `hostname_note`: the
  `hotel.nexuzy` names resolve only on devices that use this computer as DNS.
- A stale saved port is repaired and the live guest port is always used.

### Fixed — Uninstall leaves no program files behind

- The installer removes the previous version's `server`, `public`, `docs`,
  `scripts`, `node` and `node_modules` before copying, so an upgrade cannot leave
  renamed or deleted source files on disk.
- Uninstall deletes `.env`, runtime files, logs, temporary and update folders,
  and the empty app folder. The in-app uninstall asks separately whether to
  delete the database/uploads/backups (`/DELETEDATA=1` only when confirmed).

### Added — One-click DNS port owner detection

- **🔎 Find port 53 owner & retry** in the Built-in DNS panel: re-checks the DNS
  port, starts the server immediately when it is free, and otherwise reports the
  exact program, PID and executable path holding it, with copy-ready `netstat`,
  `tasklist` and `taskkill` commands.
- The DNS panel now shows the owning process line whenever the port is busy, and
  names a second Nexuzy installation specifically instead of blaming a generic
  "other program".
- New read-only `GET /api/v1/dns/port` and one-click `POST /api/v1/dns/retry`
  endpoints (admin/general manager, audited). Nothing is ever killed
  automatically.
- `docs/DNS_SERVER.md` documents manual detection and the common owners
  (second Nexuzy copy, Internet Connection Sharing, VPN, other DNS server) and
  explains why moving to port 5353 does not help clients.

### Improved — Network reliability, database speed, simpler OTA booking

- **Guest portal port is saved when it moves.** If the configured port is busy,
  the guest listener falls back to the next free port; that real port is now
  saved. Settings, the LAN Manager, DNS guidance and QR codes stop disagreeing
  (for example port 3030 configured but 3031 actually serving).
- **One network is chosen for every advertised URL.** The address already used
  for DNS/router settings is preferred over the default-route adapter, so a
  laptop on two Wi-Fi networks no longer prints `192.168.0.x` links while DNS
  answers on `192.168.1.x`. Multiple private networks produce a warning that
  names each subnet.
- **DNS port conflict now names the program.** When port 53 is taken, the
  diagnostics and panel report the holding process and PID, distinguish a second
  Nexuzy/Node instance from another DNS service, and explain what to do.
- **Saved guest portal address repairs itself when Settings is opened**, not only
  at startup, so the form never shows a dead staff-port URL.
- **Faster database**: 32 MB page cache, memory temp store, 256 MB mmap,
  `synchronous=NORMAL` under WAL and a 10-second busy timeout, so LAN clients
  queue instead of failing and list screens read from memory.
- **Simpler OTA booking**: the form now asks for the OTA reference and one
  payment choice (guest paid the OTA / pays at the hotel / partial / pending).
  Commission, OTA status, hotel receipt and notes moved into an optional
  *Advanced* section. Choosing **guest paid the OTA in full** records the
  booking as prepaid, fills the amount automatically, skips the advance policy
  and collects no money at the hotel; **pay at the hotel** keeps the normal
  advance and payment flow.
- Added `scripts/smoke-fresh-setup.js`: a clean database completes first-time
  setup, signs in and loads settings, rooms, network status and room QR.

### Fixed — Room QR and staff QR links

- **Room QR codes pointed at the staff port.** The detected guest address was
  built with the staff port, so Settings saved `http://<ip>:<staff port>` and
  posters opened `…/room/102?t=…` on a port that serves no room page. The guest
  address now always uses the live guest-portal port, a saved address with the
  wrong port is corrected before the QR is built, and startup repairs the saved
  value automatically.
- **QR codes now encode the private LAN address by default** (for example
  `http://192.168.0.106:3030/room/102?t=…` and `http://192.168.0.106:5056`), so
  they work on any router and on devices that use the router's DNS. The
  `pms.hotel.nexuzy` / `guest.hotel.nexuzy` URLs remain available as alternates
  and are used only when no private address can be detected.
- **Staff QR did not work when scanned.** It encoded `pms.hotel.nexuzy`, which a
  phone using the router's DNS cannot resolve. It now encodes the reachable LAN
  address and shows the exact encoded URL under the QR image in the LAN Manager.
- **Room links work even if the guest listener is down.** `/room/<number>` is
  also served by the staff application, so a printed poster opens the guest
  portal instead of the staff sign-in screen.
- LAN Manager and the QR API now report the guest listener state, the live guest
  port and a warning when LAN sharing is off or the guest portal is not running.

### Added — Built-in DNS server and management dashboard

- Nexuzy PMS now runs its **own DNS server** on UDP and TCP port 53. Technitium
  or any other DNS application is no longer required. The server starts with the
  PMS, detects port-53 conflicts, refuses non-private clients and never stops the
  PMS or guest portal when DNS is unavailable.
- Authoritative local zones with **A, AAAA, CNAME, MX, TXT, NS, PTR, SRV and SOA**
  records, zone/record TTLs, default zone `hotel.nexuzy` with
  `pms.hotel.nexuzy` and `guest.hotel.nexuzy` A records, and a
  “point hostnames at this LAN IP” action.
- Forwarder mode with multiple primary/fallback upstreams over UDP, TCP,
  DNS-over-HTTPS or DNS-over-TLS, timeout/retry handling, a TTL cache with hit
  counters and cache clearing, and local zones that are never forwarded.
- Filtering with custom block/allow rules, wildcard entries, bulk paste,
  allowlist-overrides-block, administrator-updated external blocklist sources,
  blocked-query statistics and query audit logs.
- LAN Manager DNS dashboard: running state, listener, LAN IP, interface list,
  query rate, totals, cache usage, blocked/failed counts, upstream status, zone
  and record editors, filters, sources, logs, validation, diagnostics and
  JSON backup/export/import.
- DNS API under `/api/v1/dns` (admin and general manager) with server-side
  validation and audit logging; new `dns_zones`, `dns_records`, `dns_filters`,
  `dns_blocklist_sources` and `dns_query_logs` tables with additive migrations.
- Windows firewall helper now also opens UDP/TCP 53. No Windows DNS client setting
  is changed automatically.
- New automated suite `test/dns-server-tests.js` covers UDP/TCP, every record
  type, local NXDOMAIN without forwarding, forwarding, cache, filtering, logs,
  export/import, port-conflict recovery and PMS operation with DNS stopped.

### Added — Universal hotel LAN Manager, staff/guest hostnames and guest portal

- Two canonical hostnames: **pms.hotel.nexuzy** for every staff screen (reception,
  KDS, room service, housekeeping, managers) on port **5056**, and
  **guest.hotel.nexuzy** for every room QR and the guest portal on port **3030**.
  Both are configurable in Settings → Local Network; no department or room gets
  its own hostname. Existing installs keep working through the LAN IP URL.
- The guest portal is now a **separate listener** with a whitelist app: it serves
  only the guest page, logo/uploads and guest APIs. Staff pages, staff APIs and
  admin screens return 404 on the guest port.
- **Nexuzy LAN Manager** in Settings: staff/guest hostnames, staff and guest
  ports, local DNS zone, DNS server IP, copyable staff/guest URLs with QR codes,
  live DNS resolution status, and a Technitium DNS plus router/access-point setup
  guide.
- **LAN devices**: devices are recorded when a staff member signs in from the
  network (never authorized by MAC address), and administrators can register,
  rename, revoke or disable a device. Revoking also ends its active sessions, and
  connection history is available per device.
- **Local DNS diagnostics** (`/api/v1/network/dns`): resolves both hostnames
  through the configured resolver, reports staff/guest port availability, and
  gives exact Technitium zone/A-record, DHCP DNS and Android Private DNS
  guidance. It reports hostname resolution as unavailable rather than pretending
  it works.
- **Stable room QR URLs**: posters use the detected private IP with the guest
  port by default (works on any router), and
  `http://guest.hotel.nexuzy:3030/room/<room>?t=<token>` is available when
  devices use the built-in DNS server. Old `?qr=` links keep working, and a
  poster link cannot open a different room.
- **Connection monitor**: staff screens keep their current view when Wi-Fi drops,
  show a clear reconnect banner and retry automatically without redirecting or
  exposing a token in the URL.
- Direct bookings hide and disable the OTA details block entirely; OTA fields
  appear only after an OTA source is selected.

### Changed — OTA bookings are edited in a real form

- **Reservations → OTA Booking Management → Edit OTA** now opens a single
  Nexuzy-style dialog instead of a chain of browser prompts. The dialog edits the
  OTA reference, booking status, booking date, payment status, amount paid by the
  guest to the OTA, amount received by the hotel, commission type and value,
  hotel collection status, payment method/reference/date, OTA notes and internal
  notes in one place.
- The dialog validates locally before saving: required reference, allowed status
  values, non-negative amounts, commission percentage within 100%, fixed
  commission not above the booking total, and a valid payment date. Server
  validation errors (duplicate OTA reference, closed booking) appear inside the
  dialog instead of an alert chain.
- A live line shows booking total, recalculated commission and the expected hotel
  settlement while typing, and the saved reservation is reloaded in the OTA list.
- Fixed a commission-type bug: percentage and fixed commission are stored in
  different columns, so the shared input previously left a stale value and a
  fixed commission could compute as zero. New reservations and edits now send
  the matching pair and reset the other column.

### Fixed — LAN and Room QR reachability on any router

- LAN mode now also accepts carrier-grade NAT addresses (100.64.0.0/10), which
  some ISP routers and phone hotspots hand out on the local network.
- The listener binds dual-stack where the operating system supports it, with an
  IPv4 fallback, so an IPv6-only router still reaches the PMS.
- The primary address is re-detected every few seconds, so switching Wi-Fi or
  plugging in Ethernet stops the app advertising an address the computer no
  longer has.
- Room QR posters and the guest portal keep using the detected private LAN
  address on any router as long as the phone is on the same network; public
  addresses remain blocked. Do not port-forward the router.

### Added — role-based access for every staff login

- Each role now opens only the screens it works in. Kitchen lands on the KDS;
  waiter and captain land on the restaurant; housekeeping and maintenance land
  on Rooms & HK; the storekeeper lands on Inventory. Dashboard, Night Audit,
  Instant Walk-In, New Reservation and New Group are no longer offered to those
  roles, and the server enforces the same limits on dashboard, reservation,
  group, folio, housekeeping, inventory, room-status, stays and night-audit APIs.
- Kitchen no longer sees Tables, Manage Menu, Advance Bookings or POS Order. The
  restaurant sub-tabs hide what a role cannot use and fall back to the KDS.
- Housekeeping sees the cleaning board and raises faults, but cannot resolve
  maintenance tickets. Maintenance raises, tracks and resolves its own tickets.
- Store/Inventory keeps its stock, movement and purchasing screens and no longer
  reads the restaurant KDS or guest data.

### Added — maintenance ticket workflow

- **Rooms & HK → Raise Maintenance Ticket** opens a working form (room, issue
  title, description, category, priority and whether the room is taken out of
  sale). Previously the button called a function that did not exist.
- Maintenance tickets can be moved between Open, In Progress, Waiting Parts and
  Completed, with optional resolution notes stored on the ticket.
- A blocking ticket marks the room out of order; completing it returns the room
  to sale with maintenance status OK.
- The ticket list shows category, priority, room and assignee.

### Changed — KDS handoff and waiter alert

- The kitchen marks a KOT Ready, and the waiter or captain marks it Served. The
  kitchen can no longer mark food served.
- Waiters and captains get the audible chime and an on-screen **Order ready to
  serve** banner when the kitchen readies a ticket, with a shortcut to the ready
  orders. Kitchen keeps the new-order chime.
- Polling only runs for roles that use the KDS, and the waiter flow no longer
  raises the new-order alarm.

### Added — local tax calculation upgrade

- Property Local Tax now supports six calculation types: fixed amount per day
  (per room), fixed amount per person per stay, amount per person per night,
  fixed amount per room per night, percentage of room tariff and fixed amount
  per booking.
- Three rounding methods: round final payable, round individual tax amount and
  no rounding. Rounding remains a single idempotent ledger line, never repeated.
- Eligible Guests (0 = all guests) is applied per room and capped at the actual
  occupancy; per-stay and per-booking types post once per reservation and are
  not reversed on an early check-out.
- Reservations store a local tax estimate and a financial snapshot for the
  quotation; the authoritative charge is still posted to the folio.
- The optional Local Tax start/end dates and their date-activation logic are
  removed. The columns are dropped by the migration where SQLite supports it
  and are never read again.
- Local tax remains separate from GST and is never applied to restaurant or
  room-service orders.

### Added — OTA booking management

- New **Booking Source** on Reservations → New Reservation with Direct Booking,
  MakeMyTrip, Goibibo, Booking.com, Agoda, Expedia and Other OTA.
- OTA reference, booking status, booking date, OTA payment status (Paid to OTA,
  Pay at Hotel, Partially Paid, Payment Pending), commission (percentage or
  fixed), hotel collection status and internal/OTA notes.
- Duplicate prevention on property + source + reference, ignoring case and
  surrounding whitespace, with Other OTA also keyed by platform name. Cancelled
  bookings keep their reference and can never be silently overwritten.
- A separate `ota_settlements` ledger records OTA remittances. OTA prepayments
  are never recorded as cash received at reception and never create a guest
  payment row.
- **OTA Booking Management** panel under Reservations with source tabs,
  filters (source, check-in, check-out, booking date, payment, settlement,
  reservation status, guest name, OTA reference), summary figures and a
  Record Settlement action.
- **OTA Booking Report** in the Reports module and `/api/v1/reports/ota` with
  gross booking value, OTA-collected, hotel-collected, commission, expected,
  actual and outstanding settlement, cancellations, modifications, prepaid vs
  pay-at-hotel counts and CSV export.

### Fixed — guest QR instructions in the kitchen

- Order-level guest instructions from the Room QR Guest Portal are stored in
  `restaurant_orders.guest_instructions`, snapshotted on every KOT round in
  `kitchen_tickets.guest_instructions`, and returned by the KDS API.
- Item-level notes stay in `order_items.notes` and are never overwritten by the
  order instructions.
- The KDS ticket shows each item's note under the item and a highlighted
  **GUEST INSTRUCTIONS** block. Empty instructions create no section and all
  guest text is HTML-escaped.
- The guest portal now has a separate order-instructions box and a per-item
  note box. Over-long or malformed notes are rejected with a clear message
  instead of being silently truncated.

### Database

- Additive SQLite migrations add the OTA fields, `ota_settlements`,
  `restaurant_orders.guest_instructions`, `kitchen_tickets.guest_instructions`,
  `local_tax_calculation_type` and `local_tax_rounding_mode`, plus indexes and
  a partial unique index for OTA references. Existing rows are untouched.
- New suite `test/feature-tests.js` covers KDS instructions, OTA references,
  settlement separation, reports and all six local tax types.

## [1.2.1] — 2026-11-25

### Added

- Guest QR bill now shows the guest name, total bill and total payable at the top; the split breakdown is collapsible.
- Room QR posters can print the hotel Wi-Fi network name and password, configured in Settings.
- Checkout **WhatsApp PDF Bill** action shares the actual invoice PDF through the device share sheet where supported, with a download-plus-WhatsApp fallback.
- Tax invoices print place of supply, HSN/SAC, GSTIN, CGST/SGST and the reverse-charge statement; GSTIN input is validated.

### Fixed

- The **More** navigation is now a compact dropdown outside the scrolling tab bar, so all finance and administration options are visible.
- Saving a `localhost`/`127.0.0.1` guest address now automatically replaces it with the detected Wi-Fi/LAN address and current port, and the backend rejects loopback guest URLs.
- Wi-Fi name, password and instructions now save with the guest-portal settings and reprint correctly on room QR posters.
- New QR/restaurant orders trigger a kitchen banner with a three-beep alert and refresh the KDS automatically.

## [Unreleased]

Billing, WhatsApp sharing, branding, expenses and restaurant advance-booking
release. The database upgrade is additive; existing rooms, menus, users and
financial records are preserved.

### Added — smart room allocation, live availability and UI themes

- **Allocation engine**: date-aware availability, capacity/bed/AC/floor/
  accessibility/smoking/amenity filtering, ranked recommendations with reasons,
  automatic or manual-confirmation assignment, and server-side revalidation of
  every assignment including concurrent reception users.
- **Allocation history**: a permanent `room_allocations` ledger records room,
  reservation, stay, guest, assigned/released staff, timestamps, reason,
  previous room and status. Assignments are never overwritten.
- **Room workflows**: unassign before arrival, reassign before arrival,
  in-house transfer with required reason and old-room housekeeping, checkout
  release, and assignment during reservation creation, check-in and walk-in.
- **Room Allocation screen**: dashboard counters, availability search and
  filters, unassigned reservations, recommendation cards, assign/auto-assign/
  unassign/change-room actions, and a 14-day occupancy timeline.
- **Guest preference fields**: adults, children, bed, AC, floor, smoking,
  accessibility and amenity preferences on reservations and walk-ins. Room
  management now stores bed, AC, occupancy, view, accessibility and smoking
  attributes.
- **UI**: light/dark theme with a saved preference, allocation navigation, and
  responsive allocation tables with no page-level horizontal overflow.
- **Fixes**: guest portal GET requests without a body no longer return 503;
  occupied rooms are never recommended; transfers revoke the old room's guest
  session; QR portal URLs reject stale or foreign configured IPs and prefer a
  real Wi-Fi/Ethernet address; QR posters remain one A4 page per room.
- **Tests**: `test/allocation-tests.js` covers auto/manual assignment, no-room
  failure, overlap, concurrent assignment, check-in assignment, unassign,
  reassign, transfer, checkout release, dirty-room gating, QR revocation,
  property isolation, history and date ranges.

### Added — property security, inventory, taxation and room QR

- **Property isolation**: settings, rooms, folios, payments, stays, restaurant
  orders, reports, housekeeping, maintenance and night audit are now scoped to
  the authenticated user's `property_id`. Cross-property reads return 404 and
  cross-property writes are rejected.
- **Inventory ledger**: purchase, issue, wastage, return, adjustment and
  transfer movements write before/after stock to a permanent ledger. Negative
  stock, invalid movement types and duplicate item names are blocked. Opening
  stock is recorded as an audited adjustment.
- **Suppliers and purchase orders**: supplier directory, payments and
  outstanding balances; draft → approved → received purchase orders. Goods
  receipt is the only event that increases stock.
- **Taxation**: restaurant GST is disabled by default and always computed on
  the server. Room GST, optional local tax per eligible guest-night and
  optional whole-rupee rounding are recorded in the folio with deterministic
  ledger keys.
- **Combined checkout**: one action collects a server-calculated amount,
  records the payment, issues the final invoice and receipt, closes the stay,
  starts housekeeping and revokes the guest session.
- **Room QR and guest portal**: permanent per-room QR posters (PNG/PDF),
  temporary hashed guest sessions, LAN-only mobile ordering with KOT tracking,
  guest bill, housekeeping and help requests, and a staff request inbox.
  Guest URLs reject loopback hosts. See [docs/GUEST_QR.md](docs/GUEST_QR.md).
- **Concurrency**: database transactions are serialized so two LAN devices
  cannot overlap a SQLite transaction or lose stock/financial updates.
- **Tests**: `npm test` now includes `test/security-tests.js`, covering
  property isolation, inventory, local tax, rounding, QR sessions and the guest
  ordering workflow.

### Fixed — installed shortcut and first-run startup

- The installed desktop shortcut no longer fails silently when port 5000 is
  already occupied. Startup now tries ports 5001–5009 and writes the actual
  port to `data/runtime.json`, so the first-run setup wizard opens correctly
  even when a source checkout is already running.

### Added — about, updates and uninstall

- **Settings → About, Support & Uninstall** shows the Nexuzy Lab developer,
  website, GitHub repository, licence, runtime, donation link and optional UPI ID.
- Installed builds check GitHub releases once a day and show an update banner.
  Administrators can download the platform-matched installer, verify its
  published SHA-256 sidecar when present, and start the update from Settings.
  Portable/source builds are directed to the downloaded installer instead of
  being replaced automatically.
- Administrator-only uninstall action with a typed `UNINSTALL` confirmation.
  Windows uses the Inno uninstaller; Linux and macOS packages now include an
  `uninstall.sh`. Program files and shortcuts are removed while hotel data is
  preserved.
- Optional `NEXUZY_DONATION_URL`, `NEXUZY_DONATION_UPI` and `GITHUB_TOKEN`
  environment variables for the support block and release API.
- `npm run package:installers` creates one upload-ready ZIP containing the
  Windows, Linux and macOS installers, checksums and install guide.
- Tagged `v*` releases now build the Windows Setup on Windows and the
  Linux/macOS packages on Ubuntu, then publish the combined ZIP and individual
  updater assets automatically.

### Added — native desktop app and first-run setup

- `scripts/launch.js` opens Nexuzy PMS in its own Chromium app-mode window
  (Chrome, Edge, Brave or Chromium) with no browser address bar. It reuses an
  already-running local server through `data/runtime.json` and `/api/health`,
  and falls back to the default browser only when no Chromium is found.
- `scripts/create-shortcut.js` creates a hidden-console Windows `.lnk` launcher
  (a generated VBS runs Node without a terminal window), a Linux `.desktop`
  file with `Terminal=false`, or a macOS `.app` bundle, using the real Windows
  Desktop folder even when OneDrive redirects it.
- First-time setup now accepts a hotel logo, creates the local database, hotel
  profile, GST settings and master admin account in one step, and saves the
  logo for immediate use in the header and on bills.
- Admin-uploaded logos support PNG, JPG and WebP up to 1.5 MB, and the saved
  file is removed when replaced.

### Fixed — first-run setup and offline launch

- Tailwind CSS is now bundled at `public/vendor/tailwind.js` instead of loading
  from the online CDN, and the Google Fonts request was removed. Setup, login
  and the dashboard render correctly on a hotel PC with no internet connection.
- Hotel logos are resized to at most 1024 px and re-encoded as PNG (or JPEG when
  needed) before upload, so phone photos no longer exceed the logo limit and
  WebP logos no longer fail when embedded in PDF bills.
- Raised the JSON body limit from 2 MB to 8 MB for base64 logo uploads, and
  body-parser errors now return JSON (`413` for oversized images) instead of an
  HTML page that the browser reported as `Unexpected token '<'`.
- The hidden-window launcher now writes `data\launcher.log` and shows a native
  Windows dialog if the server exits or does not start within 30 seconds.

### Added — cross-platform installers and branded icon

- `installer/assets/nexuzy.ico` (9 sizes up to 256×256) is now used for the
  Windows Setup icon, Desktop/Start Menu shortcuts, uninstall entry, web
  favicon, and Linux/macOS application icons.
- Linux x64 packages: a self-extracting `Nexuzy-PMS-<version>-linux-x64.run`
  and `.tar.gz`, carrying Node.js and the matching SQLite N-API binding.
  Installation creates an application-menu entry and desktop shortcut under
  `~/.local/share/nexuzy-pms`.
- macOS packages for Intel and Apple Silicon: `.app` bundles with bundled Node.js
  and SQLite, plus `Install Nexuzy PMS.command`; hotel data is stored in
  `~/Library/Application Support/Nexuzy PMS`.
- `npm run build:installers` builds Windows, Linux and macOS artifacts together.
  macOS `.dmg`/`.pkg` creation and signing still require macOS tooling.

### Added — Windows installer with bundled Node.js

- `npm run build:installer` produces a single per-user
  `dist/installer/Nexuzy-PMS-Setup-<version>.exe` plus a SHA-256 file. The
  payload contains the matching Node.js win-x64 runtime, production
  dependencies, the app icon and a hidden-window launcher, so the target PC
  needs no Node.js, npm, administrator rights or internet connection.
- The installer creates Desktop and Start Menu shortcuts, stops a verified
  running PMS process before upgrading, and never packages or deletes `data\`,
  uploaded logos, backups or `.env`.
- Builds verify the Node.js release checksum and confirm the bundled runtime can
  load `sqlite3`, `pdfkit` and `express` before compiling with Inno Setup.

### Changed — bill branding

- Every booking bill, checkout invoice and restaurant bill shows the hotel's
  own logo as the primary brand and a **“Generated by Nexuzy PMS · Nexuzy Lab”**
  footer. Server-side PDFs stamp this footer, with page numbers, on every page.

### Performance

- Dashboard now reads room counters in one aggregate query and the remaining
  figures in one scalar query instead of about a dozen sequential queries.
- Profit & Loss builds monthly revenue and expenses in one grouped `UNION ALL`
  query instead of three separate grouped scans.
- Added indexes covering folio dates, settled restaurant orders, posted expenses,
  payment timestamps, room status, expected check-out and arrival dates.
- Static assets are cached for one hour while HTML stays revalidated, so app
  updates are picked up immediately without re-downloading scripts each screen.

### Added — guest bills and WhatsApp

- `GET /api/v1/reservations/:id/bill/pdf` prints a booking bill (stay, taxes,
  advances and balance) using the same booking reference.
- `GET /api/v1/reservations/:id/whatsapp`, `GET /api/v1/stays/:id/whatsapp`,
  `GET /api/v1/restaurant/orders/:id/whatsapp` and
  `GET /api/v1/restaurant/bookings/:id/whatsapp` return pre-filled `wa.me`
  links for web WhatsApp with the booking/bill number, amounts and UPI details.
- Bills download as PDF first so staff can attach them in the WhatsApp chat.
- Hotel logo uploaded in Settings is embedded in every generated PDF.

### Added — hotel logo

- `POST /api/v1/settings/logo` stores an admin-uploaded PNG/JPG/WebP beside the
  database and updates the header, favicon and PDF branding.
  `DELETE /api/v1/settings/logo` restores the default mark.
- WhatsApp country code is configurable in Hotel Profile settings.

### Added — hotel expenses

- New **Hotel Expenses** screen and `/api/v1/expenses` API: categories, vendor,
  payment mode (cash, UPI, card, bank, net banking, credit), period totals and
  audit-safe voiding.
- Dashboard now shows **Expenses Today** and **Net Today** (collections minus
  expenses). `GET /api/v1/reports/profit-loss` adds revenue excluding GST,
  GST collected, expenses, net profit and margin, plus revenue/expense/profit
  by month. **Reports → Profit & Loss** exposes the period filter, summary,
  monthly table and expense-category breakdown.

### Added — restaurant advance bookings

- `/api/v1/restaurant/bookings`: take an advance with a payment mode, confirm
  the booking automatically, record later advances, seat/complete/cancel, refund
  with approval and print an advance receipt PDF.
- Restaurant settlement and advance receipts accept **net banking** alongside
  cash, UPI, card and bank transfer.

### Added — booking changes and shortcuts

- Extend a reservation (`POST /api/v1/reservations/:id/extend`) or an in-house
  stay (`POST /api/v1/stays/:id/extend`) with a revised confirmation and audit
  record. Cancel and date-change workflows remain available from Manage.
- Installers and first-time setup create a desktop launcher on Windows, Linux
  and macOS (`npm run shortcut`), also available from Settings.

## [1.2.0] — 2026-11-10

Management, printable-bill and LAN-diagnostics release. The database upgrade is
additive; existing rooms, menus, users and financial records are preserved.

### Added — management screens

- Rooms & HK → **Manage Rooms & Types**: create, edit and delete room types and
  rooms, set floors, buildings, occupancy, rates, GST and amenities, with
  duplicate guards and safe-delete checks for rooms with history.
- Restaurant POS → **Manage Menu**: categories, items, selling prices, GST,
  kitchen/bar/bakery station, veg/non-veg and availability. Archived items leave
  the POS but remain on historical bills.
- Settings → **Staff Users & Access**: create staff logins, assign roles, activate
  or deactivate users and reset passwords from the UI. New users can sign in
  immediately with per-device sessions.

### Added — downloadable PDFs

- `GET /api/v1/folios/:id/invoice/pdf` generates a real A4 PDF tax invoice with
  property details, GSTIN, guest, HSN/SAC, tax breakup, bank/UPI details and
  payment balance.
- `GET /api/v1/restaurant/orders/:id/bill/pdf` generates a PDF for a settled
  restaurant bill. The POS bill dialog provides the download button.
- The invoice modal now has a dedicated **Download PDF** button alongside print.

### Fixed / improved

- LAN diagnostics now test the listener and the actual LAN URL, report the
  Windows firewall state and provide `enable-lan-firewall.bat` to add the
  required Node.js inbound rule.
- The LAN panel lists every private adapter URL (Ethernet and Wi-Fi) and lets
  staff choose the one their phone can reach; QR codes follow the selection.
- The primary LAN URL follows the default route instead of whichever adapter is
  listed first.
- LAN device sign-in works even when Windows classifies the hotel LAN as a
  Public network; the app still rejects public IP client addresses.
- Room, room-type and menu queries are scoped to the active property.
- Staff creation now validates username, password length and role, and writes an
  audit entry.
- Restaurant bill JSON includes its order id so the downloaded PDF uses the
  correct bill.

### Verification

- Legacy acceptance suite, P0 financial/LAN suite and the new management/PDF
  suite all pass.
- New PDFs are generated server-side with PDFKit and returned as
  `application/pdf` attachments.

## [1.1.0] — 2026-11-10

Financial-correctness, LAN-sharing and release-engineering release. Existing
hotel, POS, group-stay and billing behaviour is preserved; the database upgrade
is additive and idempotent.

### Added — advance bookings and confirmation

- Advance payment ledger per reservation, with receipt numbers
  (`ADV-YYYY-YY-00001`), payment method, transaction reference and cashier.
- Configurable advance requirement and due date. A booking can remain
  `awaiting_advance` until the required amount is received, and confirmation
  documents are blocked until confirmation conditions are met.
- Versioned bookings: `booking_quotation`, `booking_confirmation`,
  `advance_receipt` and `proforma_invoice` documents. Regenerating a document
  creates a new version and keeps the old one.
- Delivery status tracking and resend support for booking documents.
- Price-change preview: old total, new total, difference, advance received and
  revised balance, with explicit staff confirmation before saving.
- Cancellation with reason/user/time, advance refund records and reinstatement.

### Added — guest folio and checkout

- Chronological folio ledger exposing source, date/time, tax breakdown and
  reference for every charge, payment, refund and adjustment.
- Idempotent charge posting and payment recording. Retrying with the same
  idempotency key returns the original receipt instead of double-posting.
- Traceable charge reversal by an approver; posted entries are never deleted.
- Authorised folio credit refunds.
- Checkout bill preview with room, tax, restaurant and payment breakdown, plus
  restaurant bills paid separately shown as informational references only.
- Staff confirmation of the bill preview creates an immutable snapshot.
- Final invoice generated from the confirmed snapshot, with a unique number,
  locked after issue, duplicate-safe and printable.
- Guarded checkout: confirmed bill, no unexplained unpaid balance, refund
  acknowledgement, dirty-room status, housekeeping task and folio closure.
- Reconfirmation is required if folio charges change after bill confirmation.

### Added — restaurant reconciliation

- Server-authoritative menu pricing; client-supplied prices are ignored.
- Kitchen order tickets are generated only for newly added items, with separate
  rounds, cancellation reasons and reprint markers.
- Idempotent settlement, split tender, refund/void records and bill numbers.
- Room posting validates the active stay, is exactly-once, records the posting
  staff member and appears once in the folio.
- `/api/v1/restaurant/reconciliation` compares separately settled bills with
  room-posted orders so paid bills cannot be charged again at checkout.

### Added — security, audit and LAN access

- Per-device sessions (`lan_sessions`) with JWT session IDs, immediate
  revocation, session listing and admin-triggered sign-out.
- Last-active-administrator protection and session revocation when a user is
  deactivated.
- Audit entries for financial actions now include before/after values and device
  information.
- Local Network settings: disabled by default, explicit enable/disable,
  configurable port (default target 5000), host LAN IPv4 display, full URL,
  copy button, QR code and active device sessions.
- LAN guard on every request: loopback is always allowed; non-private client
  addresses are rejected; remote clients are rejected while LAN mode is off.
- Plain HTTP is labelled as unencrypted demo transport. HTTPS certificate
  provisioning is not included in this build.
- Health endpoint checks database connectivity; system health reports storage,
  backups, SMTP, network mode and background-job status.
- Version and explicit administrator-initiated GitHub update check.

### Added — release engineering

- `npm run lint`, `npm test`, `npm run migrate`, `npm run verify` and
  `npm run release:package`.
- Release packaging from an allow-list, excluding `.env`, databases, uploads,
  backups, dependencies and developer-only data.
- SHA-256 checksum files next to release archives.
- GitHub Actions CI and tag-driven release workflow.
- Launcher (`scripts/launch.js`) used by `start.bat`/`start.sh`; existing
  installations are detected and upgraded in place.

### Database

- Additive migration runner (`server/db/migrate.js`, `server/config/migrations.js`)
  with idempotent columns, indexes and new tables. The migration runs on startup
  and via `npm run migrate`.
- New tables: `document_sequences`, `booking_documents`, `checkout_snapshots`,
  `payment_refunds`, `lan_sessions`.
- SQLite now uses `busy_timeout=5000` and `BEGIN IMMEDIATE` transactions for
  payment, checkout, folio and room-assignment critical sections.

### Known limitations

- Room/floor/room-type master CRUD screens, group rooming-list editing, table
  merge/split, housekeeping templates, inventory purchasing, bulk import/export,
  recycle bin, scheduled backups, HTTPS certificate setup and in-app update
  application are **not** included in 1.1.0. See `docs/GAP_ANALYSIS.md`.
- Live push updates use normal request refreshes, not WebSockets.
- SMTP delivery requires configured credentials; otherwise documents are stored
  and marked `not_sent`.
- GST labels and treatment must be validated by a qualified tax professional
  before production use.

## [1.0.1] and earlier

See the repository commit history and GitHub Releases for earlier changes.
