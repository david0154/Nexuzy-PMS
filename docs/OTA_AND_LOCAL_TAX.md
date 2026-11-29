# OTA Booking Management & Local Tax

This guide covers two property-level features added in Nexuzy PMS 1.2.2.
Both extend existing modules; there are no parallel booking or tax systems.

## OTA Booking Management

OTA Booking Management records reservations that arrive from external booking
platforms. It is **manual bookkeeping**: Nexuzy PMS never contacts an OTA, needs
no API key, and is not a channel manager. Staff still confirm, modify or cancel
the booking on the OTA itself.

### Booking sources

| Value | Label |
| --- | --- |
| `direct` | Direct Booking |
| `makemytrip` | MakeMyTrip |
| `goibibo` | Goibibo |
| `booking_com` | Booking.com |
| `agoda` | Agoda |
| `expedia` | Expedia |
| `other_ota` | Other OTA |

Selecting **Direct Booking** hides OTA fields. Any OTA shows them, and
**Other OTA** additionally requires the OTA Platform Name.

### Fields

OTA identification: reference number (required for OTA bookings), OTA booking
status (Confirmed / Pending / Modified / Cancelled) and OTA booking date.

Guest and reservation details reuse the normal reservation fields, with the
number of rooms, nightly rate, additional charges, discount and the
server-calculated booking total.

OTA payment status is independent of the PMS payment ledger:

- **Paid to OTA** — the guest paid the platform. The hotel has not received it.
- **Pay at Hotel** — the guest pays the hotel directly.
- **Partially Paid** — part of the money reached the OTA.
- **Payment Pending** — payment has not been verified.

Collection and commission fields: amount paid by the guest to the OTA, amount
received by the hotel, hotel collection status, payment method/reference/date,
commission type (percentage or fixed), commission rate/amount, expected hotel
settlement and settlement status.

### Financial rules

- OTA money is recorded on the reservation (`ota_paid_amount`) and remittances
  in the separate `ota_settlements` ledger. It is never written to `payments`,
  so an OTA prepayment can never look like cash received at reception.
- `expected_settlement = booking total − OTA commission`.
- `actual_settlement` is the sum of the settlement ledger; the status becomes
  Not Settled → Partially Settled → Fully Settled.
- A pay-at-hotel guest pays through the normal PMS payment and checkout flow.
- Commission and settlement never create a second revenue or payment row.

### Duplicate protection

A reference is unique per property, platform and (for Other OTA) platform name,
ignoring case and surrounding whitespace. Cancelled bookings keep their row and
reference, so a new booking cannot silently reuse it. A partial unique index
backs the API check on new databases.

### Workflows

1. **Receive** — New Reservation → Booking Source → reference → guest, dates,
   room type, optional room → amount → OTA payment status → commission → save.
   The reservation is created, inventory blocked and audit recorded as usual.
2. **Prepaid** — Booking.com ₹5,000 with ₹750 commission: booking total ₹5,000,
   OTA-collected ₹5,000, hotel cash ₹0, expected settlement ₹4,250. Record the
   ₹4,250 later through **Settle** in the OTA panel.
3. **Pay at hotel** — Goibibo booking with OTA payment status Pay at Hotel; the
   guest pays reception through the normal payment screen.
4. **Partially paid** — the OTA-collected part stays on the reservation; the
   remainder stays a guest obligation.
5. **Modification** — manage the booking, update dates/rooms/amount, confirm the
   price difference. Availability is rechecked and the OTA reference preserved.
6. **Cancellation** — cancel with a reason and refund details through the normal
   cancellation workflow. The OTA reference, amounts, commission and settlement
   history stay intact. Cancel on the OTA platform separately.

### Screens and API

- Reservations → **OTA Booking Management**: source filter, check-in/check-out
  and booking-date ranges, payment/settlement/reservation status, guest name and
  OTA reference filters, summary figures and a settlement action.
- Reports → **OTA Booking Report**: per-platform booking count, cancellations,
  modifications, gross booking value, OTA-collected, hotel-collected,
  commission, expected/actual/outstanding settlement, prepaid vs pay-at-hotel
  counts, settlement list and CSV export.

| Method | Path | Purpose |
| --- | --- | --- |
| GET | `/api/v1/reservations?ota_only=1` | Filtered OTA booking list |
| GET | `/api/v1/reservations/ota/summary` | Totals by platform |
| GET | `/api/v1/reservations/ota/meta` | Source list and labels |
| POST | `/api/v1/reservations/:id/ota-settlements` | Record an OTA remittance |
| GET | `/api/v1/reports/ota` | OTA report (`format=csv` for export) |

## Local Tax

Local Tax is a property-level accommodation levy, separate from GST and never
applied to restaurant or room-service orders. Configure it in
**Settings → Tax Configuration**.

### Calculation types

`local_tax_calculation_type` is one of:

| Type | Formula |
| --- | --- |
| `fixed_per_room_per_day` | Amount × Rooms × Nights |
| `fixed_per_person_per_stay` | Amount × Eligible guests |
| `per_person_per_night` | Amount × Eligible guests × Nights |
| `fixed_per_room_per_night` | Amount × Rooms × Nights |
| `percent_of_room_tariff` | Taxable room tariff × Percentage ÷ 100 |
| `fixed_per_booking` | Amount |

The percentage base is room rent only — never restaurant charges or unrelated
additional charges.

### Eligible guests

`0` means every guest is chargeable. A positive number is the maximum charged
per room, never more than the actual occupancy, applied separately to each room.
Guest limits do not change room counts or a fixed per-booking amount.

Example: 4 guests, limit 2 per room, 2 rooms, 3 nights, ₹50 per person per night
→ ₹50 × 4 × 3 = ₹600.

### Rounding

`local_tax_rounding_mode`:

- `round_final` — individual charges stay precise; the final payable is rounded
  once and recorded as a `rounding` ledger line.
- `round_individual` — each calculated local tax line is rounded to the rupee.
- `none` — monetary precision is kept.

Rounding is idempotent per stay and is never applied twice.

### Posting and history

- Per-night types post one `local_tax` folio line per chargeable night with the
  key `local-tax:<stayId>:<date>`; an early check-out reverses only the nights
  not stayed.
- Per-stay and per-booking types post once with `local-tax:<stayId>:stay` and are
  not reversed on an early check-out.
- Existing ledger rows are never edited or deleted. Changing the current tax
  settings does not rewrite historical invoices.
- Reservations store `local_tax_estimate` and a `tax_snapshot` JSON for the
  quotation. The authoritative charge is posted to the folio at check-in, night
  audit and checkout.

### Removed fields

The optional Local Tax start/end dates and their activation logic are gone. The
migration drops those columns where SQLite supports `DROP COLUMN`; nothing reads
them any more. Existing financial snapshots are untouched.

### Tests

`test/feature-tests.js` verifies all six calculation types, eligible-guest caps,
rounding modes, settings persistence, the removed date fields, OTA references,
duplicate prevention, settlement separation from guest payments and the OTA
report. Run it with `npm run test:features` or as part of `npm test`.
