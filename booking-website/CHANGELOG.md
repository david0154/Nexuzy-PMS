# Changelog

## [1.4.8] — 2026-12-31

### Fixed — Nexuzy Sea scroll and check availability

- **Scroll works on desktop, laptop and mobile again.** Removed the external GSAP, ScrollTrigger, Lenis and Three.js downloads that blocked smooth scrolling and slowed the page. The Sea theme now uses fast native browser scrolling and lightweight CSS effects.
- **Page scroll is no longer clipped.** Removed `overflow-x: clip` from the root and body for the Sea theme. Horizontal decoration is clipped inside each section instead, so the header, form and page wheel/touch scroll work normally.
- **Check availability works on mobile.** The checkout date now adds one calendar day with UTC date logic. In positive time zones such as India, the old local-date code set checkout minimum to the same day as check-in, so mobile searches could submit invalid dates. The form also repairs an invalid checkout date when a date changes and before submit.
- **Search fields stay inside the form.** Sea theme search fields use `min-width: 0` and `max-width: 100%`, so the date inputs and Check availability button do not overflow narrow screens.

### Added — WhatsApp number on guest-facing pages

- **Footer shows the hotel WhatsApp number.** When Admin → Settings → Hotel profile has a WhatsApp number, the public site footer shows a clickable WhatsApp number and link.
- **Home contact section shows WhatsApp.** The homepage Location & contact list now shows WhatsApp next to phone and email.
- **Quick contact uses WhatsApp.** The floating contact bar finds the visible WhatsApp link, even when the support chat is disabled.

### Improved — faster website rendering

- **One font request.** The Sea theme Jost font is now in the same Google Fonts request as the base fonts, removing a second render-blocking request.
- **No third-party animation scripts.** The theme no longer downloads or runs GSAP, ScrollTrigger, Lenis or Three.js/WebGL from a CDN.
- **Lighter mobile decorations.** Sea animals, bubbles and reef items are reduced on small screens, and SVG nodes are reused from a cache. The sea animation stays visible on mobile with a smaller boat, swimmer, bubbles, reef and waves instead of stopping completely.
- **Booking website version is 1.4.8.**

### Fixed — Nexuzy Sea identity, logo and tagline clarity

- **Sea animation kept and clearly visible.** The Sea theme keeps its lightweight inline SVG/CSS sea life with no external animation libraries. Added a soft sun glow and water shimmer in the hero, and enabled the sea wave, boat, swimmer, bubbles and reef motion on mobile.
- **Transparent logo stays readable.** The hotel logo in the Sea header and footer now sits on a deep sea-blue and gold sea-glass backplate with padding, so transparent logos remain clear on dark hero photos, light pages and the dark footer.
- **Clearer hero tagline.** The hero now shows a plain-language tagline with a short direct-booking benefits row (best direct rate, no booking fee, secure booking), plus clearer defaults in the installer and admin settings.
- **Clearer intro heading.** The homepage introduction now says “A comfortable stay in …” instead of the unclear “A calm base for your time in …”.

## [1.4.7] — 2026-12-30

### Fixed — Admin settings screen error

- **Admin → Settings opens again.** The settings page called a Paytm gateway check that did not exist, so the whole settings screen returned the “Something went wrong” page after the v1.4.6 update. The missing Paytm mode check is added, and the payments save action uses it safely.

### Fixed — advance paid at the hotel now shows on guest pages and PDF voucher

- **Guest booking page shows the advance and the real balance due.** When online payment is off and the hotel records the advance or confirms the booking, the guest page now shows the recorded Paid amount, the correct Balance due and a note that the balance is payable at the hotel. It no longer shows the full booking total as the amount payable.
- **Confirmed voucher and invoice PDF use the payment ledger.** Paid-to-date and balance-due totals are recalculated from all paid payment rows, including hotel-recorded UPI/Cash advances, so the PDF always matches the admin Payments panel. Admin pages and email content keep their existing layout.
- **Repeat PMS payment sync refreshes booking totals.** An already recorded PMS advance updates the booking paid/balance values instead of leaving a stale balance.

### Security — Nexuzy Sea theme script

- **Removed unsafe HTML insertion.** `theme-luxe.js` builds icons, social links, quick-contact buttons and sea decorations with DOM APIs instead of `innerHTML` / `insertAdjacentHTML`, closing the CodeQL “DOM text reinterpreted as HTML” alerts.

### Notes

- Booking website version is 1.4.7.

## [1.4.6] — 2026-12-29

### Fixed — Nexuzy Sea check availability dropdown text

- **Room cooling options are readable.** The Room cooling dropdown (AC or Non-AC, AC, Non-AC) and the other check availability dropdowns on the Nexuzy Sea theme now use white text on a deep sea-blue list, with a gold highlight for the selected item. Before, the option text was black on a dark list and looked invisible.

### Changed — guest login page

- **Staff sign-in link removed from the public login page.** Hotel staff open the admin area directly by typing the hotel domain followed by `/admin` (for example `https://hotel.example/admin`). The admin route keeps its own sign-in, rate limiting, audit logging and two-factor check.
- **Google sign-in is now the first and largest option.** The login and register pages show a wide **Continue with Google** button above the email form, with the four-colour Google G logo, clearer wording and an “or continue with email” divider.

### Added — Nexuzy Sea theme

- **New "Nexuzy Sea" website theme.** The theme is built from the supplied Nexuzy Sea design: sea glass colours, gold accents, Jost type, wave dividers, animated sea life, beach footer, reveal animations, gallery lightbox, testimonial slider and back-to-top button. It is selected under Admin → Settings → Branding → Website theme.
- **Optimised and mobile safe.** The stylesheet and script load only when the theme is selected, motion respects `prefers-reduced-motion`, animations reduce on small screens, and the heavy animation library loads late from a CDN so the site and booking form work without it. Only the used theme assets (CSS, JS, icon sprite and licence) are shipped.
- **Default look matches the supplied preview.** Nexuzy Sea is now the default theme when no theme is saved. A hotel without an uploaded logo shows the text hotel name like the theme preview instead of the placeholder logo image. The sea header theme toggle is visible with a light border and gold icon on the dark header.

### Added — homepage AC / Non-AC room prices

- **Admin choice for homepage room prices.** Admin → Settings → Website display has a new **Homepage room price** setting: show **AC and Non-AC prices**, **AC price only** or **Non-AC price only**. Default shows both.
- **Room cards follow the choice.** Homepage room cards compute the date-adjusted website quote for each cooling type the category sells. Both mode shows an AC row and a Non-AC row; single mode shows the chosen price and falls back to the regular price when the category has no such option. Prices still use PMS availability rates and website date adjustments.

### Fixed — central diagnostics from the PHP website

- **HTTPS transport fix.** The Booking diagnostics agent now finds a system CA bundle when `curl.cainfo` / `openssl.cafile` is missing and falls back to the stream transport when cURL fails. This targets hosts where local HTTP tests pass but requests to `https://ncds.nexuzy.in` fail at TLS setup, so enrollment never completes and no signal reaches central.
- **Confirmed PHP agent path.** Booking sends diagnostics from PHP (`app/Services/DiagnosticsAgent.php`) through enrollment, signed heartbeat, health snapshots and queued event flush; there is no browser-only diagnostics code. The integration test against the central server passes for Booking PHP enrollment, signed events, redaction and offline recovery.

### Fixed — website backup and update installation on large sites

- **Backups no longer time out or run out of memory.** The database dump is streamed to disk row by row with an unbuffered query, compressed in chunks and encrypted in chunks. A large site database no longer has to fit in PHP memory. Full backups also add the dump file straight into the ZIP instead of holding it in memory.
- **Backups work without OpenSSL.** When the PHP OpenSSL extension is missing, the encrypted option is skipped and a normal gzip backup is written instead of failing. A saved backup password still requires OpenSSL and says so clearly.
- **Update install no longer leaves history stuck on "Running".** The install shutdown guard now writes the failure reason and completed time to the `update_history` row, and stale running rows older than 10 minutes are closed automatically when no install holds the lock. A previous running row is also closed when a new attempt starts.
- **Faster update install.** Files that did not change are skipped, the file backup uses hard links when the host supports them, and rollback replaces files safely so a backup keeps the old bytes.
- **Stale maintenance lock.** A maintenance lock older than 15 minutes with no running install is ignored, as the site already said.

### Added — remote backup destinations in Admin → Backups

- **FTP / FTPS** (plain FTP, explicit TLS and implicit TLS) with automatic folder creation.
- **Amazon S3**, **DigitalOcean Spaces**, **Oracle Cloud (OCI) Object Storage**, **Google Cloud Storage** and any **other S3-compatible storage** using signed requests (AWS Signature V4) with automatic region and endpoint defaults.
- **Google Drive** with OAuth refresh-token upload to My Drive or a chosen folder.
- **Automatic copy after each backup** switch, a **Test connection** button, and an **Upload to …** button on each backup row.
- Credentials are stored encrypted and never shown back in the browser. Remote upload results are shown in a separate history table.
- Migration `0013_backup_remote_logs.sql` adds the remote copy history table; the page also creates it on demand.
- Backup status and failure reason now show in the backup history table, and failed rows no longer show a broken Download link.

### Improved — all online payment gateways work the same way

- **Automatic refunds for Cashfree and Paytm**, like Razorpay, when a paid booking is cancelled or rejected. Cashfree uses the Refunds API; Paytm uses the Refund Apply API with the same checksum signing.
- **Admin Payments and Refunds** can filter and label Razorpay, Cashfree and Paytm, and the reconcile button covers all enabled gateways.
- **Checkout wording** now says the payment gateway's secure checkout instead of naming only Razorpay.

### Fixed — website updates no longer fail on retry

- **The updater picks the correct package.** Only a `Nexuzy-Booking-*-cpanel.zip` asset is ever selected. PMS packages and source zips from a mixed release list are ignored.
- **Releases still uploading are skipped.** The check and download look through the release list for the newest published release that actually carries a Booking package, instead of failing on the newest release while its assets are still uploading.
- **Fresh download metadata.** Download reads GitHub fresh instead of a cached answer, so a package that finished uploading a few seconds ago is found at once. The normal check cache is longer, to avoid the unauthenticated GitHub rate limit after repeated clicks.
- **Clear messages.** If no Booking package is published yet, the update screen says so and tells you to wait for the assets and try again.

### Added — Cashfree and Paytm payment gateways

- **Cashfree** (sandbox and live) with server-created orders, hosted checkout, server-side order status and amount check, and an HMAC-SHA256 verified webhook at `/webhooks/cashfree`.
- **Paytm** (staging and live) with checksum-signed transaction init, Paytm JS Checkout, server-side Transaction Status API check, and callback checksum verification.
- **Gateway choice at checkout.** Guests pick any gateway the hotel has switched on. Cashfree and Paytm secrets are stored encrypted and never sent to the browser.
- **Admin switches.** Settings → Payments has separate Razorpay, Cashfree and Paytm on/off switches, mode (test/live), keys and webhook URL. A key/mode mismatch (for example live keys in test mode) is flagged.
- **Migration `0012_payment_gateways.sql`** widens `payments.gateway` to text so Cashfree and Paytm rows can be saved. Reconciliation and the payment cron cover all three gateways.

### Improved — website UI and support

- Payment page has a gateway picker, test-mode notice and trust points.
- Support chat has quick-question chips (check-in, rooms and prices, cancellation, payment help) and the support bot understands Cashfree and Paytm questions.

### Notes

- Booking website version is 1.4.6.

## [1.4.5] — 2026-12-28

### Room QR reviews on the website, clean public review cards

- **Room QR reviews reach the website.** When a guest rates the stay in the Room QR guest portal, the PMS sends the review to the connected website. New and edited reviews update the same website review. Reviews with a star rating and no text are still published with the star rating.
- **PMS retries room reviews.** The PMS review sync also pushes stored Room QR reviews, so an earlier review that missed the website is sent on the next sync.
- **Public review cards show only the review.** Internal review labels stay out of the public Reviews page and home page. Public cards show only stars, title, review text and guest name.
- **Clean public wording.** The public review page and form show no sign-in, account or OTP instructions.
- **Graphical star rating.** Review cards show five graphical stars with filled and empty stars. The review form uses a clickable five-star picker with 5 stars selected by default.
- **Version.** Booking website version is 1.4.5.

## [1.4.4] — 2026-12-28

### Added — Review QR from PMS, guest photos and review testimonials

- **Direct guest review page.** The review QR page and poster open the review form directly so guests can scan and write their review.
- **PMS Settings can disable the review QR.** When the PMS turns Review QR off in Settings, the website deactivates the printed token. Turning it on in the PMS syncs the active token again.
- **Review QR landing.** A review QR created by the connected Nexuzy PMS opens this website at `/reviews?qr=TOKEN`. The token works only when the hotel name and hotel email match this website's hotel profile. A disabled, unknown or replaced token shows a clear message and the normal review form.
- **Automatic review QR sync.** The PMS sends a signed `review.qr.sync` event. The website stores the active token and shows the guest review form first on a QR scan.
- **Simple guest review form.** Name and review are required. Email, rating, title, city and photo are optional. The photo accepts one JPG, PNG or WebP image up to 4 MB.
- **Verified reviews publish straight away.** Reviews from a valid PMS review QR or a verified website booking (matching booking reference and email) publish immediately. Other public form submissions stay pending for hotel approval.
- **Reviews in testimonials.** Approved reviews appear on the public Reviews page and in the home page testimonials. Cards show rating when given and guest photo when uploaded; internal source labels stay in the admin table.
- **Admin moderation.** Admin → Guest reviews shows the source, optional email, photo and rating, and can approve, hide or delete a review. Deleting a review removes its photo. Status changes sync back to the connected PMS.
- **Booking page review form.** The confirmed booking page form now supports optional email, optional rating and optional photo, and publishes straight away when the booking email matches.
- **Not on booking documents.** The review QR is a front-desk poster only. Booking PDFs and invoices keep their existing layout and do not print it.
- **Version.** Booking website version is 1.4.4.

## [1.4.3] — 2026-12-26

### Fixed — payment-mode checkout and reserve financial fields

- **Razorpay off means reserve only.** Checkout offers only Reserve now, pay at the hotel when Razorpay is disabled. Full and advance submissions are rejected on the server, even if the POST request is changed.
- **No misleading advance split.** When Razorpay is disabled, checkout shows total booking amount, online payment required ₹0.00, and amount payable at hotel. It hides the optional advance and balance split and online payment instructions.
- **Guest notice.** Checkout clearly states that no advance payment is required online and that the hotel will confirm room availability.
- **Correct reserve booking fields.** New reserve bookings store advance amount 0, paid amount 0, balance equal to total, and payment status UNPAID.
- **Confirmation page.** Unpaid reserve bookings do not show online payment buttons when Razorpay is disabled, and show the full amount payable at the hotel.
- **Pricing unchanged.** Room pricing, GST, discounts, date adjustments and PMS accounting are unchanged.
- **Tests.** The test runner now checks for the `mbstring` and `zip` PHP extensions first and stops with a clear message if either is off. All 53 tests pass.
- **Version.** Booking website version is 1.4.3.

## [1.4.2] — 2026-12-25

### Fixed — website date price adjustment and PDF totals

- **Each night uses its own price.** A stay that covers a hike date and a normal date now shows one row per night: the hike date uses the standard rate plus the date adjustment, and the normal date keeps the standard rate. Room charges are the sum of those nightly rates. The hotel PMS room rate is still unchanged.
- **Clear price display.** Room cards, room details and checkout no longer show an averaged "+₹250 / night" as if every night changed. They show the average for the stay and list every night with its own rate. Adjusted nights show the standard rate struck through next to the website rate.
- **PDF totals match the booking page.** Booking request, voucher, invoice and receipt PDFs now show Room charges at standard rate, Website date price adjustment, Room charges, GST, Total booking value, Paid to date and Balance due. The total no longer uses the standard room charges, and Paid to date no longer uses the adjustment amount.
- **PMS keeps the website price.** The reservation request and payment events now send the room rent, date adjustment, discount, GST and total to Nexuzy PMS. PMS confirms the room but no longer replaces the saved website total with its own standard-rate total. Both sides show the same amount, and a re-sync repairs an older reservation.
- **Version.** Booking website version is 1.4.2.

## [1.4.1] — 2026-12-24

### Website-only date-wise price adjustments

- **Add or subtract a fixed amount per night on selected dates.** In Admin → Rates & seasonal pricing, a rate rule can now use a fixed amount adjustment (for example ₹1,500 standard rate + ₹500 on 24 December 2026 = ₹2,000 on the website). Percentage and fixed nightly price rules still work.
- **Website only.** The adjustment is applied in the website pricing layer. It does not change the PMS room rate, PMS reservations or any historical invoice. Normal PMS bookings and walk-in bookings keep the hotel rate.
- **Shown clearly.** Room cards, room details, checkout, booking summary and payment page show the standard rate and the adjusted website price, including a per-night breakdown on adjusted dates.
- **Server-side price.** The final price is recalculated on the server when the booking is saved, so a browser-supplied amount is never trusted.
- **Enable or disable.** A rate rule can be switched off and on without deleting it. Duplicate events and rules are handled one per category/date.
- **Version.** Booking website version is 1.4.1.

### Confirmed voucher and payment receipt PDF

- **One page every time.** Every booking document keeps the verification code, check-in instructions, cancellation policy and hotel signature in one compact row. The old forced page breaks are removed, so the signature stays on page 1.
- **No QR on booking PDFs.** Booking documents no longer print a QR code. The verification code stays on the document. The QR encoder remains for admin login setup.
- **Faster auto-registration.** A failed booking enrollment now retries after 60 seconds instead of 300 seconds.

## [1.4.0] — 2026-12-24

### Central diagnostics

- **Built-in diagnostics agent.** Nexuzy Booking sends sanitized error events, crash reports, security events and health snapshots to the central diagnostics dashboard. The site works fully offline: data waits in a local queue and sends when the server is reachable. No guest data, passwords, tokens or raw requests are sent.
- **Error logs.** Every `Logger::error` call is sent as a diagnostic event, with the module and reference. Security logs from `Logger::security` (failed logins, CSRF rejections, invalid webhook signatures and others) are sent as security events with a hashed IP address.
- **Crash reports.** Uncaught exceptions are sent as crash reports.
- **Health snapshots.** PHP version, OS, CPU, memory, disk and database status are sent every 15 minutes.
- **Heartbeat and hotel contact.** The installation sends a heartbeat and the hotel contact details every 5 minutes. Central matches the hotel by owner email and name and reuses the existing hotel.
- **Cron worker.** New `cron/diagnostics.php` sends the local queue from cPanel cron or the site URL with the cron token.
- **Queue fix.** A batch rejected with HTTP 400 is dropped, and a failed queue no longer stops the other queues from sending.
- **One installation per host.** When the website enrolls again on the central server, the existing installation row is reused with a new credential. Old duplicate rows for the same host are merged, so the central Installations page shows one row.

### Hide rooms out of order

- **Out-of-order rooms are hidden.** The website reads the new `sellable_rooms` count from the PMS room sync. When every room in a category is out of order, out of service or blocked, the category is hidden from the public site and cannot be booked.
- **Automatic restore.** When the PMS sends sellable rooms again, the category comes back. A category hidden by the hotel administrator stays hidden.
- **No database change.** The hidden state is saved in settings, so uploading the new files over an older installation works without running a migration.
- **Version.** Booking website version is 1.4.0.

## [1.3.9] — 2026-12-24

### Central diagnostics agent

- **First release of the diagnostics agent.** The website can enroll with the central diagnostics server and keep a local queue of sanitized technical data. New `app/Services/DiagnosticsAgent.php` and the settings to choose the central URL.
- **Dining details updates.** Small fixes to the editable dining details on the Restaurant page.
- **Version.** Booking website version is 1.3.9.

## [1.3.8] — 2026-12-22

### Added — Dining details controlled from admin

- **The “Dining details” section on the public Restaurant page is editable.**
  Open Admin → Pages → Restaurant & Bar. A new **Dining details section**
  block controls the small label, the section heading, the four detail items
  (icon, title and text) and a switch to show or hide the whole section.
- **Defaults are kept for existing sites.** Until the page is saved, the
  section shows the same four items as before: Breakfast, Hours, Dietary needs
  and Room service. A blank item is skipped on the website.
- **Safe input.** Values are trimmed, length-limited and escaped on output.

### Fixed — Nexuzy v2.0 contrast and phone layout

- **Readable colours in Nexuzy v2.0.** Primary buttons use blue `#2563eb`
  with white text, status colours are darker (`#047857`, `#92400e`,
  `#b91c1c`, `#1d4ed8`) and the dark-mode primary button has enough contrast.
- **Phone layout fixes.** Booking cards, the account bookings list and the
  profile page now stack cleanly on phones, and long words no longer push
  cards wider than the screen.
- **SCSS source updated** to match the runtime CSS.

### Tests

- Added a test for the admin dining detail fields, controller save, input
  cleaning and restaurant page rendering. Updated the version check to 1.3.8.

## [1.3.7] — 2026-12-22

### Added — new website theme "Nexuzy v2.0"

- **A clean, modern SaaS theme for the public website.** The design takes
  inspiration from the Aether room-booking dashboard: blue accents (#3B82F6 /
  #2563EB), white cards on a soft grey page, rounded 12px corners, the Inter
  typeface, a blue-gradient hero, pill labels and a dark navy footer. It is
  built with plain PHP, CSS and vanilla JavaScript — no framework.
- **Choose it in Admin → Settings → Branding → Website theme.** The new option
  *Nexuzy v2.0* sits beside House style, Classic, 2D Flat, Professional, 3D
  and Glass. The chosen theme applies to the public website and the admin
  panel.
- **Works on every screen.** The theme has phone, tablet and desktop layouts
  for the header menu, hero, search form, cards, booking steps, forms and
  footer, including 16px inputs and 44px tap targets on small phones.
- **Separate stylesheet and SCSS source.** The runtime styles are in
  `public/assets/css/theme-v2.css` (loaded only when Nexuzy v2.0 is chosen)
  and the `resources/scss/nexuzy-v2.scss` file keeps the editable SCSS source.

### Tests

- Added a theme test that checks the option, controller allow-list, stylesheet
  load, SCSS source, admin support and responsive rules.

## [1.3.6] — 2026-12-22

### Fixed — booking invoice PDF

- **Booking invoice is one page and has no QR code.** The invoice no longer
  prints the verification QR. The cancellation policy and the hotel signature
  share one row, so the signature and the Nexuzy PMS footer always stay on
  page 1.
- **Cancellation and refund from Nexuzy PMS show on the website.** When the
  hotel cancels a website booking and records a refund in Nexuzy PMS, the
  website now receives the refund, marks the booking refunded or partially
  refunded, and shows the refunded amount and refund row on the guest booking
  page and status feed. The old cancel event still works without a refund.

### Improved — security

- **Security headers on every response.** The website now sends frame,
  referrer, permissions, content-type, opener and frame-ancestors headers on
  every response, including hosts that do not read `.htaccess`. HTTPS replies
  also send HSTS.

## [1.3.5] — 2026-12-21

### Fixed — guest address on PDF documents

- **Guest address now prints on every PDF.** The booking request, voucher,
  invoice, payment receipt, cancellation and refund documents now show the
  guest's address and city in the guest block. Long addresses wrap inside the
  guest column so they do not overlap the stay details.

### Added — AC / Non-AC choice at the first step

- **Room cooling choice in the search form.** The home and rooms search form
  now has an "AC or Non-AC" selector. Choose AC or Non-AC to see only the
  room categories that sell that type (categories without cooling data stay
  visible) and to show that type's rate on the room cards.
- **Room cooling choice on the room page.** When a category has AC and
  Non-AC rooms, the booking box now shows a cooling selector with the nightly
  rate for each type. The choice carries into checkout.
- **Room cooling choice on checkout step 1.** The guest count box now also has
  the room cooling selector with rates. Changing it reloads the checkout and
  recalculates the total. The chosen value is kept if the form shows a
  validation error.

## [1.3.4] — 2026-12-21

### Fixed — booking save error

- **Booking no longer stops on "We hit an unexpected problem".** The save
  code did not pass the new guest address (and availability note) into the
  database transaction, so PHP threw an undefined-variable error on submit.
  Both values are now passed in, and a test checks that the transaction
  captures every variable it uses.

## [1.3.3] — 2026-12-21

### Fixed — booking with children

- **Families can now book with children.** The guest count check counted
  adults and children together against the adult bed count, so 2 adults and
  1 child were rejected in a standard 2-adult + 1-child room and the checkout
  stopped with an error. The check now uses the room's adult capacity,
  child capacity and total sleeping capacity separately, in both the room
  search and the booking save. A clear message is shown when a category is
  too small for the chosen guests.

### Added — guest details at checkout

- **Address, adults and children at checkout.** The checkout page now asks
  for full name, email, mobile number, address and city, and shows an adult /
  child / room selector in the summary card. Changing the guest count
  recalculates availability and the total before the guest confirms.
- **Booking progress steps.** The checkout shows a simple three-step bar:
  choose stay, guest details and confirm booking.
- **Address on the booking page.** The guest's address and city now appear
  on the booking details page.
- **Double-submit guard.** The confirm button disables after it is pressed so
  a slow connection cannot create two bookings.

### Added — custom CSS design from the admin panel

- **Admin → Settings → Custom CSS.** Administrators can add their own CSS to
  restyle the public website (colours, fonts, spacing, layout) without editing
  files. The CSS is added after the hotel theme on every public page. Closing
  style tags, PHP tags, `@import`, `expression()` and `javascript:` links are
  removed, and the field is limited to 30,000 characters.

### Improved — mobile and design

- **Better phone and tablet layout.** Fixed the header, hero, search form,
  summary card, tables, buttons, footer, support chat and booking pages on
  small screens. Inputs use a larger text size on phones so the browser does
  not zoom when a guest types, and tap targets are bigger.
- **Design polish.** Refined cards, shadows, badges, focus rings, spacing and
  motion for a cleaner look in every theme.

### Tests

- Added tests for the child capacity check, the checkout guest fields, the
  booking step bar and the custom CSS setting and sanitizer.

## [1.3.2] — 2026-12-18

### Fixed — Public pages crash without the PHP DOM extension

- **About, Restaurant and policy pages no longer show "Something went wrong".**
  `HtmlSanitizer` checked `class_exists(\DOMDocument)` with an unquoted class
  name. On servers without the DOM extension PHP raised
  `Undefined constant "DOMDocument"`, so `/about`, `/restaurant` and every
  policy page returned HTTP 500. The check now uses string class names and falls
  back to the plain-text sanitizer when DOM is missing.
- **Google reviews cache throttle.** After a failed Google refresh, the last
  saved reviews stay on the website for the 30-minute retry window instead of
  hitting Google on every page load.

## [1.3.1] — 2026-12-18

### Added — Policies, Google reviews, admin images, settings tabs and SEO

- **Policy pages fixed.** `/booking-policy`, `/cancellation`, `/refund`,
  `/terms`, `/privacy`, `/cookie` and `/payment-policy` now open normally. The
  route closure captured the wrong slug argument and stopped with a type error.
- **Indian hotel legal policies.** Fresh Indian-law templates for Terms,
  Privacy (DPDP Act, 2023, IT Act, 2000, Grievance Officer), Cookie (technical
  details and control steps), Booking, Cancellation, Refund and Payment policy.
  They use placeholders such as `{{hotel_name}}`, `{{hotel_address}}`,
  `{{hotel_phone}}`, `{{hotel_email}}`, `{{hotel_gstin}}` and `{{jurisdiction}}`,
  so the hotel name and details change automatically on every page. Admin →
  Settings → Policies has a **Refresh legal pages** button and now edits the
  Booking policy too. Existing policy pages get the new default when missing.
- **Editable section images.** Admin → Settings → Branding can upload the
  lobby/About image and the restaurant image (defaults `img/lobby.jpg` and
  `img/restaurant.jpg`). The homepage, About page and Restaurant page use these
  images. All gallery and room images remain managed in Admin.
- **Google Maps reviews.** New Admin → Settings → Google reviews card with
  Place ID and Places API (New) key (stored encrypted), an on/off switch, a
  test button and a 6-hour cache with stale fallback. Google reviews (up to 5,
  the API limit) show on the homepage and Reviews page with rating summary,
  Google badge and a link to all Google Maps reviews. The Reviews page still
  accepts guest reviews.
- **Settings tabs fixed.** Admin → Settings now shows only the selected
  section. Tabs support keyboard arrows, `#section` links and remember the last
  open section after saving. Styling of the tab bar is improved for desktop and
  mobile.
- **SEO improved.** Added SEO keywords field with city/state fallback, OG/Twitter
  tags, geo meta, richer Hotel JSON-LD (amenities, map, social links, image,
  aggregateRating from Google or approved guest reviews), better default title
  and description, and an updated sitemap (reviews, page lastmod, changefreq)
  and robots.txt (private pages blocked).

### Added — Support chat on/off switch

- **Support chat can be switched off.** Settings → AI support now has a
  **Show the support chat on the website** checkbox. When it is off, the chat
  button and panel are hidden on every public page, and `POST /ai/chat`
  returns 403. The switch is separate from external AI, so the hotel can keep
  the free local support bot on while AI is off, or hide the chat completely.
- The switch is on by default, so existing websites keep the chat after update.

## [1.3.0] — 2026-12-17

### Fixed — Booking website AI and support chat

- **AI support now works with OpenAI-compatible providers.** Settings → AI
  support now uses the OpenAI-compatible Chat Completions API
  (`POST {base URL}/chat/completions`, `Authorization: Bearer <key>`) instead of
  the old Gemini Interactions endpoint and the invalid `gemini-4-carbon` model.
  Choose Google Gemini, OpenAI, OpenRouter, Groq, Together AI, or a Custom base
  URL (for example a local Ollama server). Google Gemini is the default with
  model `gemini-2.5-flash`.
- **New small on-site PHP support bot.** The support chat always works, even
  when AI is switched off or the AI provider fails. It answers common guest
  questions from hotel details, room types, amenities, policies and FAQ entries,
  then points to Call, WhatsApp, Email or the Contact form when unsure.
- **Support chat form always visible.** Guests can type a question on every
  public page. External AI is used only when switched on and reachable.

## [1.2.9] — 2026-12-17

### Fixed — Continue to booking error

- **Checkout page no longer shows “Something went wrong”.** The booking
  controller used the loyalty pricing service without importing it, so opening
  the checkout page after clicking **Continue to booking** stopped with a 500
  error. The service is now imported and the checkout form opens normally.
- **Regression test added** for the checkout controller import so this error
  cannot return silently.

## [1.2.8] — 2026-12-17

### Fixed — Software updates on active websites

- **Install Update link / refresh no longer shows a 405 error.** Opening or
  refreshing `/admin/updates/install` directly now returns to the Software
  updates page with a clear message. Updates still install only from the
  Update button with CSRF protection.
- **Faster install on large active websites.** The database snapshot is now
  taken only when the update package contains new migrations. Database dumps
  are streamed directly to disk instead of being held in memory, reducing
  install time and memory use on shared hosting.
- **Shorter maintenance recovery.** An abandoned maintenance lock from a
  killed install request is ignored after 15 minutes instead of one hour.
- **Clear install progress and recovery.** The Install Update button disables
  and shows progress while installing. A failed or staged package can be
  discarded from the Software updates page before downloading again.

All notable changes to Nexuzy Booking are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project uses
[Semantic Versioning](https://semver.org/).

## [1.2.7] — 2026-12-16

### Security

- **Unverified email no longer reveals bookings.** Guest booking lists and the
  shared booking-access check match an email address only when the account has
  verified that email (`email_verified_at` is set).
- **Stored XSS in website pages closed.** Page create, edit and delete routes are
  administrator-only, and all page, hotel content and map embed HTML is cleaned
  with a strict allow-list sanitizer (`HtmlSanitizer`) on save and on output.
- **Google sign-in account linking hardened.** If Google signs in with an email
  that belongs to an unverified password account, the old password is removed,
  sessions and remember tokens are ended, and the email is marked verified
  before the Google account is linked.
- **Session version check.** Every user has a `session_version`; password
  change, password reset, staff password change, role change or deactivation
  invalidates all older sessions and remember-me cookies.
- **Open redirects closed** on customer login, Google callback and admin login.
  Only local paths are accepted; `//`, backslashes, control characters and
  schemes are rejected.
- **Per-email sign-in rate limits** added to customer and admin login in
  addition to the per-IP limits, so guessing from many IPs is throttled too.
- **Payment verification fixed.** The Razorpay payment ID is set on the payment
  row before verification, and only payments with status `captured` are
  accepted. Authorized-but-uncaptured payments no longer pass.
- **File protection rule fixed** in `public/.htaccess` (single backslashes in
  the `FilesMatch` pattern).
- **PMS re-send is POST with CSRF.** `/admin/reservations/{id}/sync` is no
  longer a GET state-changing request.
- **Role limits.** Manual cash entry, rates and coupons require manager or
  administrator. Staff navigation hides links they cannot use.

### Added

- **Room number on/off switch** under Settings → Website display. Room numbers
  are hidden on the website, guest account and PDF documents by default and can
  be turned on by an administrator.
- **Authorised signature on PDF documents** under Settings → Documents &
  signature: upload signature image (JPG/PNG/WebP, up to 2 MB), signatory name
  and title. Applied to booking requests, advance bills, invoices, vouchers and
  receipts. PDF image embedding now works on later pages too.
- **Clear unconfirmed booking panel.** After "Reserve now, pay at the hotel",
  the booking page says clearly that the room is **NOT confirmed** and shows
  hotel phone, email and WhatsApp. The WhatsApp button opens WhatsApp to the
  hotel number with booking number, guest name, dates, room and room count
  pre-filled so the guest only presses send.
- **Coupon auto-code and public promotions.** Coupon codes auto-generate when
  left blank or with the New code button (e.g. `STAY-XXXXXX`). Coupons have a
  promotion title, public details and a Show on website switch; active public
  offers appear on the homepage and checkout.
- **Gemini AI support and offer writer.** Settings → Gemini AI stores the API
  key encrypted, switches AI on/off, sets model (`gemini-4-carbon` default) and
  per-visitor hourly limit, and tests the connection. Uses the Gemini
  Interactions API (`POST /v1beta/interactions`, `x-goog-api-key`). Guest
  support widget and coupon AI writer are documented in `docs/GEMINI_AI.md`.
- **Guest reviews and feedback.** Public `/reviews` page with review form,
  moderation in Admin → Guest reviews, approved reviews on homepage, and a
  feedback form on the Contact page that lands in Admin → Guest messages.
  Human contact options (call, email, WhatsApp) stay visible even when AI is off.
- **Website display settings** grouped with existing tabs, plus a new
  home-page review visibility switch.

### Removed

- Public technical outage banner ("You can still book right now…") and offline
  notices on the homepage, room page and checkout. Guests see plain booking
  options without internal system messages.

### Notes

- Database migration `0008_security_website_features.sql` is required and runs
  automatically on upgrade. It adds `users.session_version`, coupon promotion
  columns and the `guest_reviews` table.
- Compatible with Nexuzy PMS 1.3.6. No PMS code change was needed for this
  release.

## [1.2.6] — 2026-12-14

### Fixed — room counts match the PMS

- **A Both room is one room.** The website now reads the physical room count
  from the PMS sync. A category with rooms set to AC / Non-AC no longer shows a
  room twice, so a 17-room hotel shows 17 rooms, not 25.
- **Availability is capped at the real inventory.** The available count sent by
  the PMS can never be larger than the physical rooms of that category, even
  with a payload from an older release.
- **New fields are optional.** A payload without `physical_rooms` or
  `total_rooms` behaves exactly as before, so an older PMS still syncs.

### Notes

- Install over 1.2.5. No database change is needed. This release matches Nexuzy
  PMS 1.3.4.

## [1.2.5] — 2026-12-12

### Fixed — the Both cooling type from Nexuzy PMS

- **A Both room shows the guest choice.** When the PMS marks a room as Both,
  the website offers AC and Non-AC for that category. One Both room counts in
  each list for display, but the room is still one unit of inventory, so the
  same room is never sold twice.
- **Older sync payloads still work.** A payload that sends a single `both` or
  `mixed` value now shows the AC and Non-AC choice instead of no choice. A
  category with no cooling data keeps its current behaviour.

### Notes

- Install over 1.2.4. No database change is needed. This release matches Nexuzy
  PMS 1.3.3.

## [1.2.4] — 2026-12-11

### Fixed — room variant data stays correct after an update

- **The PMS room sync keeps the AC and Non-AC choice.** The website stores the
  cooling type and both rates in the same room category row, and an update does
  not replace them with a single price. The guest sees the same choice after a
  deploy as before it.
- **A missing optional value no longer breaks the room list.** A category with
  no extra amenities, no description or only one cooling type still renders on
  the rooms page and the room page.

### Notes

- This release keeps the 1.2.3 AC and Non-AC booking flow. Install it over
  1.2.3; the database migration adds columns only and keeps existing bookings.

## [1.2.3] — 2026-12-10

### Added — the real AC and Non-AC choice from Nexuzy PMS

- **The website now reads the AC data the PMS pushes.** Each room category
  stores `ac_type`, `ac_options` and `ac_room_counts`. When a category sells
  both, the rooms page, the room page and the checkout show the choice, and the
  guest picks AC or Non-AC. A category that sells only one type says so.
- **The choice reaches the hotel.** The booking saves the guest's preference
  and sends it to the PMS as `ac_preference` with the reservation request, so
  the front desk knows which room to hold.

### Changed — one website theme, set by the administrator

- **Guests can no longer restyle the hotel website.** The appearance picker is
  removed from the public header and the browser no longer overrides the saved
  theme. Every visitor sees the theme the hotel saved under
  Admin → Settings → Branding, and only an administrator can change it there.
- **Staff see the same theme in the admin panel.** The per-browser admin theme
  picker is removed. The panel uses the hotel's saved theme, so a manager or
  cashier cannot change the look, and only an administrator can edit it.

## [1.2.2] — 2026-12-09

### Fixed — Install Update no longer fails when MySQL drops the connection

- **The real cause of “Something went wrong” on Install Update.** The install
  copies every application file, then writes its result to the database. On a
  shared host that takes longer than MySQL's idle timeout, so the connection
  was closed and the last write failed with `MySQL server has gone away`. The
  files were already replaced, the rollback could not record itself, and the
  page showed a generic error. A lost connection is now re-opened and the
  statement is retried once, the connection is refreshed before the long steps,
  and a status write that still fails can no longer fail the install.
- **A connection that drops mid-request is no longer fatal.** Every query goes
  through one place, so a re-opened connection also covers a long cron run, a
  large export and the PMS push handler.

### Fixed — an install that stops now says why

- **No more bare “Something went wrong” on Install Update.** A host that runs
  out of memory, hits its request time limit or kills the process used to leave
  the administrator on a generic error page with maintenance mode still on and
  the history stuck on “running”. The install now raises its memory limit, and
  a guard records the real reason (fatal error text, or “the server stopped the
  install request”) in the update history, in the log and in **Last attempt** on
  the Software updates screen, and it clears maintenance mode.
- **Every install failure reaches the updates screen.** Any error raised while
  the install is starting is now returned as a message on that screen instead
  of the generic error page.

## [1.2.1] — 2026-12-08

### Added — the same five looks as Nexuzy PMS

- **Appearance themes on the public website and in the admin panel:** House
  style (the existing teal and ivory), Classic, 2D Flat, Professional, 3D and
  Glass. The public header gains a compact theme selector and the admin panel
  gains the same one in its top bar; both are remembered per browser and never
  change prices, availability or booking data.
- **Booking keeps working while Nexuzy PMS is closed.** The public pages sell
  from the last availability snapshot the PMS published, the banner now shows
  when that snapshot was received, and a reservation request is confirmed by
  the hotel by hand until the PMS reconnects. Nothing on the public site waits
  for the PMS to answer.
- **Readable in every theme:** muted text and hairline borders were darkened
  to clear WCAG AA, gold buttons and badges take a per-theme ink colour, and
  the footer uses theme-aware ink instead of the house grey, so Classic's blue
  and 2D Flat's coral footers no longer swallow their own text.
- **The hotel sets the website theme:** Admin → Settings → Branding now has a
  *Website theme* select (House style, Classic, 2D Flat, Professional, 3D,
  Glass). The choice is rendered server-side, so every visitor sees it on first
  paint; the header picker still lets a guest change the look for their own
  browser only.
- **Clearer status:** the website version is reported as 1.2.1 in the admin
  footer and the updater, so a site can be checked against the PMS release.

### Fixed — a rebuilt package can now be installed

- **A re-published package for the same version is offered again.** The updater
  compared version numbers only, so a site already on 1.2.1 was told “up to date”
  after the 1.2.1 package was rebuilt with fixes, and the update could not be
  installed. The check now compares the published package SHA-256 with the hash
  recorded for the installed package and offers a newer build of the same
  version, with a message that says so.
- **The installed package hash is recorded** after every successful install, so
  the next check knows exactly which build this site runs.

### Compatibility

- No database change. Themes are browser-side CSS tokens; the dark-mode toggle
  keeps working and is turned off when a light theme is picked.

## [1.2.0] — 2026-12-07

### Fixed — the guest can always match a document to the hotel's record

- **PDF vouchers and invoices now lead with the reference the PMS also uses.**
  The website printed its own booking number (`NXB-2026-000020`) while the PMS
  reservation showed the shared request reference (`NXB-REQ-…`), so a guest and
  the hotel quoted different numbers — impossible to reconcile when two guests
  share a name. Documents now print the request reference first and add
  `Hotel booking no. …` on the same line only when the hotel number differs.

### Fixed — the payment method the hotel took is the method the guest sees

- **An unknown PMS method is no longer turned into cash.** `methodFromPms()` now
  recognises GPay/PhonePe/Paytm/NEFT/IMPS/RTGS and card variants, and maps
  anything unrecognised to `other` instead of inventing a cash payment.
- **A placeholder payment row is repaired.** When a later sync carries the real
  method for an existing PMS payment row, the row is corrected in place.

### Fixed — security review items

- **Staff and admin accounts cannot bypass two-factor sign-in.** The public
  `/login` form (and Google sign-in) now refuses staff roles and sends them to
  `/admin/login`; remember-me tokens are never issued for staff, and an existing
  cookie for a staff account is deleted instead of restoring a session.
- **Failed Razorpay webhooks are retried.** Only events with status `processed`
  or `ignored` are duplicates; a `failed`/`received` event is reset and
  reprocessed, so a paid booking no longer waits for the reconciliation job.
- **Webhooks require a dedicated secret.** Verification no longer falls back to
  the API key secret, which is not what Razorpay signs with.
- **Coupon limits hold under concurrency.** Redemption is a single conditional
  `UPDATE`; if it cannot claim the last use the booking is refused instead of
  silently exceeding the limit.
- **The last room cannot be booked twice.** The room category row is locked and
  availability is re-checked inside the booking transaction.
- **Update packages can be authenticated.** A detached Ed25519 signature
  (`<package>.zip.sig`) is required when `app.update_public_key` is set; a
  checksum alone proves integrity, not authorship.
- **PHP execution in uploads is blocked on every SAPI.** A dedicated
  `public/uploads/.htaccess` is written by the installer, plus `public/.htaccess`
  hardening and documented nginx rules.
- **Rate limiting is no longer spoofable or leaky.** The right-most
  `X-Forwarded-For` entry is used, an unopenable limiter file fails closed, and
  the scheduler removes expired limiter files and old PMS nonces.
- **Backups no longer contain `config.php`.** The master key is not stored
  beside the encrypted data; re-enter configuration when restoring elsewhere.
- **Smaller hardening.** The exact version is gone from `/api/health`, the root
  and public `.htaccess` block `docs/`, `tests/`, `tools/`, `routes/`,
  `version.json`, `CHANGELOG.md` and `composer.json`, `Referrer-Policy` is
  `no-referrer` for tokenised booking URLs, and the dead
  `FAILED_REFUND_PLACEHOLDER` transition was removed.

### Not changed

- Money still uses PHP floats; moving to integer paise is a schema migration and
  is not part of this release.
- PHPMailer is still the vendored 6.x build (prebuilt `vendor/`); upgrading it
  needs a Composer run on a machine with Composer.

## [1.1.9] — 2026-12-05

### Fixed — booking email was logged as Sent but never arrived
* **Mail is sent from the mailbox that signs in to the SMTP server.** The queue only recorded "sent" when the server accepted the message, yet nothing reached the guest or the hotel: the saved From address sat on a domain the SMTP account does not host, so the message was accepted and then dropped as spoofing. Email now goes out as the authenticated mailbox, the envelope sender stays on the same identity (SPF is checked on the envelope, DMARC on the From header), and the hotel's own address is kept in **Reply-To**, so replies still reach the hotel.
* **Settings → Email now says which address mail is sent as** and, when the configured From had to be replaced, explains why and where guest replies go.
* **Check mail server now reports SPF and DMARC** for the sending domain, so a mailbox that accepts mail but is never trusted can be fixed at the DNS level instead of guessed at.
* **Port 465 always uses SSL.** A host saved as `mail.hotel.com:465` with "STARTTLS" selected looked like a connection that never greets, and the port inside the host field was ignored; the port now decides the encryption and a pasted port is used.

## [1.1.8] — 2026-12-04

### Added — the hotel system reference is shown on the booking
* The booking page now lists **every reference for the same booking**: website request, website booking number, the PMS booking reference / reservation id, and the room(s) the hotel system assigned. The reference also appears under the page title and in the timeline, so a guest can quote either one.
* The hotel admin view shows both the website request and the PMS reference on one line instead of “no permanent booking number yet”, and the assigned-room row no longer says “Assigned by PMS at check-in” when nothing is assigned.

### Fixed
* The assigned room on the guest booking page read a column that does not exist (`assigned_room_number`), so a room allocated by the PMS never appeared. It now reads `pms_assigned_room`.

## [1.1.7] — 2026-12-04

### Fixed — Razorpay checkout
* **A new Razorpay order is created for every payment attempt.** A failed or cancelled attempt keeps its order id in Razorpay, and reusing it makes Razorpay refuse the next checkout — the website now closes any older pending row and creates a fresh order each time the guest presses Pay.
* The order payload follows the current Razorpay Orders API (amount, currency, receipt, notes). The deprecated `payment_capture` field is no longer sent, the currency is upper-cased, and the API error code is written to the log for support.
* The signed guest link is sent with the order and verification requests, so paying from an emailed booking link works without being signed in.
* A network failure while confirming the payment with Razorpay no longer marks it failed — the row stays open for the webhook to settle, and the guest is told not to pay twice. A non-JSON or 5xx reply now shows a real error instead of “wrong something”.

## [1.1.6] — 2026-12-04

### Improved
* **Bookings keep working while Nexuzy PMS is offline.** The website now sells from the last inventory the PMS published instead of pausing online payment: full payment, advance payment and reservation requests all stay open, and each booking confirms itself when the PMS reconnects (a payment it cannot honour is refunded in full).
* The checkout says when availability comes from the last sync and when no inventory has ever arrived, so guests are not told rooms are “paused” for no reason.
* **Sign-in is required before booking.** Guests are sent to sign in (or create an account) with their room and dates kept, and the booking is saved to their account.
* Staff can confirm a booking at the desk while the PMS is offline (“Confirm without PMS”) instead of being blocked by a connected-but-silent hotel system.

### Added
* **Razorpay ON/OFF switch** at the top of Settings → Payments. One press stops or restarts online payments without touching the stored keys; the website keeps taking reservations either way.

### Fixed
* Background jobs no longer depend on any setting: queued email, expired requests and released holds run automatically after any page visit unless a real cron already did the work.

## [1.1.5] — 2026-12-04

### Fixed
* Nothing waiting in the email queue is marked failed any more while SMTP is unset. Delivery now stops before touching the rows, so messages stay queued and go out as soon as the mailbox is configured instead of piling up as failures with “SMTP is not configured”.
* Email settings say plainly when email is not set up: the panel names the missing fields, says the waiting messages are safe, and the failure notice either explains it predates the SMTP settings or points at **Send queued emails** to retry them.
* Background jobs (queued email, expired requests, released holds) now create their lock table if a site updated by copying a ZIP over an older install is missing it — before, every automatic run aborted before sending anything, which looked like the scheduler had never started.
* A failed automatic run is recorded and shown on Settings → Email, so “nothing runs” can be told apart from “it runs and fails”.

### Added
* **Run background jobs now** on Settings → Email: runs queued mail, expired requests and released holds immediately and reports how many of each it handled, with the error when email fails.
* Settings → Email shows the last run time, what it did and the last error, next to the cron alternative.

### Improved
* The PMS sync warning is now a diagnosis: the availability page lists the last contact from Nexuzy PMS, the connection key, waiting and failed events, the last error and a one-line explanation of what to fix in the PMS (never contacted / stale for N hours / events rejected), with links to the sync log and the connection settings. The admin banner shows the last contact time and links to that page.

## [1.1.4] — 2026-12-04

### Added
* **Guest messages inbox** (Admin → Guest messages). Every enquiry from the website contact form is stored in the database before it is emailed, so it is never lost when SMTP or the hotel mailbox is unavailable. Staff open the message, reply from the panel and the reply is emailed to the guest from the hotel's SMTP account, with who replied and when kept on the record. Messages can be filtered by New / Replied / Closed and closed when handled.
* **Background jobs run automatically.** Queued email, expired booking requests and released holds now run after a page is served, at most once a minute, so shared hosting works without any cron entry. The `cron/` scripts still work and share the same job lock, so nothing runs twice. Settings → Email shows when the jobs last ran.

### Improved
* Authenticator setup: the QR code now fits the setup link (the default TOTP parameters are no longer written into the URI, and an over-long account name falls back to a scannable compact link), so scanning works instead of showing “this setup link is too long”. Added a clearer “can’t scan?” step, an app list and a larger, higher-contrast code.
* Admin scrolling: wide tables scroll inside their card instead of pushing the page sideways, the sidebar keeps its own scroll and highlights the current section, and the mobile drawer locks the page behind it and closes when a link is followed.

### Fixed
* PMS availability snapshots were all rejected with `Undefined variable $connectionId` — the availability write ran inside a database transaction whose closure never received the connection id, so the exception aborted every snapshot before any inventory was saved. The website therefore kept reporting that the hotel system was reconnecting and paused online payment. Snapshots now apply normally, which also lets the duplicate-category cleanup run.
* Settings → Email gained **Send queued emails**, which delivers the waiting queue immediately and shows the SMTP error, so a hotel without the cron entry scheduled is not left with silent, unsent mail.
* Admin → Availability listed the same category three times. Each PMS re-pairing stored a fresh copy of every room category under the new connection id, and the duplicate cleanup only compared rows inside a single connection, so earlier copies were never merged. Sync now matches a category stored by any previous pairing (rows of another *active* PMS installation are still treated as a separate hotel's inventory), re-owns it for the connection that pushed, and merges leftover copies on both category and availability syncs, moving bookings, holds, rate rules, inventory and media to the surviving row first. The availability table and every catalogue list keep one row per PMS room type as a safety net.

## [1.1.3] — 2026-12-04

### Fixed
* Duplicate room categories: repeated PMS imports could store the same PMS room type twice, so each room appeared twice in the navigation, homepage, listings, room page, sitemap and admin lists. Room-type sync now updates the existing row for the connection instead of inserting another copy, and historical duplicates are merged into one row on sync (bookings, holds, rate rules and media are moved to the surviving row first). Every catalogue query also keeps one row per PMS room type as a safety net.
* Multi-room website bookings now keep their room count when Nexuzy PMS confirms the reservation, so a booking for 2 rooms arrives as 2 rooms in the PMS instead of 1.
* Availability search no longer offers the same room type twice when duplicate catalogue rows exist.

## [1.1.2] — 2026-12-03

### Fixed
* PMS-confirmed website bookings now apply the cumulative advance payment reported by Nexuzy PMS to the website payment ledger, so the advance appears in the booking balance and receipts.

## [1.0.0] — 2026-12-01

First public release. Developed by Nexuzy Lab, powered by Nexuzy PMS.

### Added

**Website**
* Premium responsive public site: homepage with search, rooms, room detail, gallery, facilities, restaurant,
  about, contact, FAQ, tracking and policy pages.
* Light and dark themes, hotel structured data, Open Graph metadata, `sitemap.xml` and `robots.txt`.
* Room cards with photographs, amenities, occupancy and live availability.

**Booking**
* Three booking methods: full payment, advance payment (percentage, custom or fixed) and
  reserve-without-payment ("pay at hotel").
* Full status model with validated transitions and per-booking status history.
* `NXB-YYYY-000001` booking numbers plus a separate request reference before confirmation.
* Configurable expiry of unpaid, unconfirmed requests (24/48/72/96 hours or custom) with temporary hold release.
* Paid-but-unconfirmed bookings move to `RECONCILIATION_REQUIRED`; confirmed advance/full bookings are protected.
* Coupons, seasonal/weekend rate rules and GST handling.

**Payments**
* Razorpay per-hotel keys, server-side orders, signature verification, amount/currency checks and idempotent
  webhooks.
* Direct hotel payments (cash, UPI, bank transfer, card terminal, cheque) with duplicate reference detection.
* Refund workflow for online and direct payments, with reconciliation.

**Admin**
* Dashboard, reservations, customers, rooms and media, rates, coupons, payments, refunds, staff and roles,
  content (pages, FAQ, gallery, testimonials, amenities), settings, backups and logs.
* Hotel branding, booking rules, payment, SMTP, Google, SEO, appearance and policy settings.
* PMS integration panel with credential generation, rotation, revocation and sync status.

**Documents and email**
* Branded PDFs with QR verification: request acknowledgement (NOT CONFIRMED), confirmed voucher, payment
  receipts, cancellation and refund receipts.
* PHPMailer over the hotel's SMTP with 27 transactional templates and PDF attachments.

**Platform**
* One-click `/install/` wizard for cPanel without SSH or Composer.
* Eight locked cron workers for expiry, reminders, sync, reconciliation, email, backups and holds.
* Encrypted, SHA-256 verified database and full backups with restore.
* Customer accounts, email verification, password reset and Google sign-in.
* HMAC-secured, outbound-only Nexuzy PMS integration with replay protection and a durable queue.
* Nexuzy PMS: Settings → Integrations → Nexuzy Booking Website, website synchronisation worker, and
  `ONLINE WEBSITE BOOKING` identification on reservations.

### Security
* Argon2id/bcrypt passwords, CSRF protection, prepared statements, rate limiting, secure cookies, audit logs and
  encrypted secrets at rest.

[1.0.0]: https://github.com/david0154/Nexuzy-PMS/releases/tag/booking-v1.0.0
