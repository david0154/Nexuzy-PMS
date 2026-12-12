# AC and Non-AC room pricing

Nexuzy PMS 1.3.3 lets one room category sell AC rooms, Non-AC rooms, or both,
each with its own nightly rate.

## Room category screen

Manage Rooms & Types → Room Types has a **Cooling type and rates** block:

- **Both AC and Non-AC rooms** — shows both rate fields.
- **AC rooms only** — shows only the AC rate.
- **Non-AC rooms only** — shows only the Non-AC rate.
- **Separate AC / Non-AC rates** — switches variant pricing on for this
  category. When it is off, the single legacy base rate applies to every room.

The screen also shows the AC room count, the Non-AC room count, the total room
count, the AC rate difference and a live price preview. Counts come from the
actual `rooms` records, not from a number typed by staff.

## Database

The migration adds these columns to `room_types`:

| Column | Type | Meaning |
| --- | --- | --- |
| `ac_pricing_enabled` | INTEGER, default 0 | 1 = use the two variant rates |
| `ac_sale_mode` | TEXT, default `both` | `ac`, `non_ac` or `both` |
| `ac_base_rate` | REAL, nullable | AC nightly rate |
| `non_ac_base_rate` | REAL, nullable | Non-AC nightly rate |

`base_rate` is kept unchanged as the legacy reference. One additive table,
`rate_rules`, stores seasonal, weekend and custom rules. `reservations` already
had `ac_preference`; `group_room_reservations` gains `ac_type` and
`rate_breakdown`.

No existing table is dropped, rebuilt or reset. No rate is changed by the
migration.

## Room cooling capability

A physical room now has `rooms.cooling_capability` with one of three values:

| Value | Meaning |
| --- | --- |
| `ac` | AC only |
| `non_ac` | Non-AC only |
| `both` | Can be sold as AC or Non-AC |

The migration copies each existing room's `ac_type` into the new column. It
never sets a room to `both`. `ac_type` stays as the legacy default.

One Both room is still one physical room:

- Inventory counts it once, in its own `both` bucket.
- The rate follows the guest choice: AC rate for an AC booking, Non-AC rate for
  a Non-AC booking.
- Two overlapping bookings on it are rejected by the same physical-room
  conflict check, whatever cooling type each booking picked.
- A capability change is blocked while the room is occupied, or when a future
  reservation or group slot needs the type that would be removed.

## Legacy fallback

When `ac_pricing_enabled = 0`, both variants use `base_rate`. This keeps every
installed hotel on its current price after the upgrade.

When variant pricing is enabled but a variant rate is empty, that variant also
falls back to `base_rate`. The screen asks for the missing rate instead of
guessing a discount or an increase.

## Calculation

`server/services/pricing.js` is the only pricing resolver.

1. Choose the cooling type: a single-variant category forces its type; a mixed
   category uses the guest choice; automatic allocation uses the property
   `default_ac_preference` (`ac` by default).
2. Start from `ac_base_rate` or `non_ac_base_rate`.
3. Apply the highest-priority matching rate rule for each night. Rules can be
   limited by date, weekday, minimum stay and cooling type.
4. Multiply by rooms and nights.
5. Add extra-adult charges.
6. Subtract the discount.
7. Apply GST on the taxable room amount.
8. Round money to two decimals at each money step.

The reservation stores the average nightly rate plus a `tax_snapshot` with the
per-night rates, the chosen variant and the total. Existing reservations are
never repriced.

## Allocation

`server/services/allocation.js` re-reads the reservation variant inside the
write transaction. A room of the wrong cooling type is refused with HTTP 409:
"Room X is Non-AC but this booking is priced for AC". A manager can pass
`ac_override` with the change to record an authorised exception.

## Booking website

The room-type sync sends `ac_pricing_enabled`, `ac_base_rate` and
`non_ac_base_rate`. The availability sync sends `ac_available`,
`non_ac_available`, `ac_rate` and `non_ac_rate` for each date.

The website checkout shows both prices and posts `ac_preference`. When the
request reaches the PMS, the PMS checks the variant and prices the stay again.
A different total from the website does not become the hotel's price.

Website installations older than migration `0007_room_variant_pricing.sql`
ignore the extra keys and keep using `base_rate`.

## Limits

- The PMS stores one average nightly rate on the reservation; the per-night
  breakdown is kept in `tax_snapshot`. The folio posts rent at the average rate.
- Website rate rules are separate from PMS rate rules. The PMS rules are
  authoritative when a website booking is accepted.
- The automatic allocation policy column has no Settings screen field yet. The
  default is AC, and it can be changed through `PATCH /api/v1/settings/property`
  with `{"default_ac_preference":"ac"}` or `"non_ac"`.
