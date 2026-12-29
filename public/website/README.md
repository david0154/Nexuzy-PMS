# Nexuzy PMS — website & field guide

A static, dependency-free website that is served by the existing Nexuzy PMS Express server.

Current version: **1.4.5**.

## Routes

With the PMS running:

- **Homepage:** `https://pms.nexuzy.in`
- **Illustrated field guide:** `http://pms.nexuzy.in/docs.html`

The homepage and guide are also ordinary static files, so they can be opened from a local file server or deployed to any static host. Relative asset paths are used throughout.

## Files

```text
public/website/
├── index.html                 Marketing homepage
├── docs.html                  Complete illustrated guide (29 sections)
├── README.md
└── assets/
    ├── logo.png               Actual Nexuzy PMS logo
    ├── booking-logo.png       Nexuzy Booking logo
    ├── favicon.png
    ├── css/site.css           Shared visual system + print styles
    ├── js/site.js             Homepage gallery, filters, lightbox, nav
    ├── js/docs.js             Guide search, TOC, progress, copy, lightbox
    └── screenshots/           38 PMS screenshots + 5 booking website screenshots
```

## Screenshot inventory

The 37 landscape gallery images and the mobile room review form come from the running app with demo data. Add the 5 booking website screenshots to get 43 files in total.

| File | Screen |
|---|---|
| `dashboard.png` | Operations dashboard |
| `front-desk.png` | Front desk and in-house stays |
| `group-bookings.png` | Group master booking with staggered stays |
| `reservation-app.png` | Reservations workspace |
| `reservation-booking.png` | Create a reservation |
| `rooms-and-rates.png` | Rooms, types and rates |
| `room-allocation.png` | Smart room allocation |
| `room-qr.png` | Guest room QR portal |
| `review-qr.png` | Review QR and guest reviews |
| `room-qr-review.png` | Room QR guest review form with default 5 stars |
| `without-gst-checkout.png` | Checkout bill type: With GST / Without GST |
| `group-checkout.png` | Group checkout bill type: With GST / Without GST |
| `settings-tax-review.png` | Settings: Without GST switch, Room QR and Review QR |
| `cashier-shifts.png` | Cashier shifts and day end |
| `night-audit.png` | Night audit and business date |
| `revenue-demand.png` | Revenue management: demand and pricing |
| `revenue-calendar.png` | Revenue calendar |
| `revenue-offers.png` | Low-demand offers |
| `revenue-settings.png` | Pricing policy and price guard |
| `restaurant-menu.png` | Menu management and stock link |
| `restaurant-tables.png` | Table bookings and advances |
| `restaurant-pos.png` | Restaurant POS |
| `restaurant-kds.png` | Kitchen display system |
| `billing-gst-folio.png` | Guest folio and payments |
| `gst-invoice.png` | India GST tax invoice |
| `accounting-dashboard.png` | Accounting dashboard |
| `accounting-accounts.png` | Chart of accounts |
| `accounting-vouchers.png` | Vouchers: JV, PV, RV and CV |
| `accounting-trial-balance.png` | Trial balance |
| `accounting-gst.png` | GST working papers |
| `accounting-receivables.png` | Receivables and ageing |
| `accounting-bank.png` | Bank reconciliation |
| `inventory.png` | Store items, suppliers and purchase orders |
| `expenses.png` | Hotel expense ledger |
| `reports.png` | Occupancy, ADR and RevPAR |
| `settings.png` | Settings, backups and integrations |
| `setup-step-1.png` | First-run setup: hotel and bank |
| `setup-step-2.png` | First-run setup: banking, tax and master admin |

### Nexuzy Booking website screenshots

These five screens show the separate Nexuzy Booking website (v1.4.5) with demo
data. They are rendered from the real booking-site templates and styles. The booking site
source lives at [github.com/david0154/nexuzy-booking](https://github.com/david0154/nexuzy-booking).

| File | Screen |
|---|---|
| `booking-home.png` | Booking website homepage with search and hotel details |
| `booking-rooms.png` | Rooms page with live availability |
| `booking-checkout.png` | Reserve-only checkout: room charges, GST, total and full amount payable at hotel |
| `booking-confirmation.png` | Pending booking request confirmation (not confirmed yet) |
| `booking-reviews.png` | Public guest reviews with graphical stars and default 5-star review form |

## Editing notes

- There is no build step. Edit the HTML, CSS, or JS directly.
- The homepage gallery data lives in `assets/js/site.js`; the guide content lives in `docs.html`.
- The guide search indexes every section automatically; no separate index needs maintaining.
- Use `Ctrl+P` / the guide's **Print / save as PDF** action for a printable manual.
- Keep the screenshot filenames stable so the gallery and guide lightboxes continue to resolve.
- The site has no external font or JavaScript dependency and works offline on the same machine as the PMS.
- To refresh the screenshots, sign in as an admin on a demo database and capture each module at
  1600 × 1000. Keep the seeded demo property so the numbers stay realistic.
