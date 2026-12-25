-- Website-only date-wise price adjustments (Booking 1.4.1).
-- A rate rule can add or subtract a fixed amount per night from the PMS rate.
-- The PMS room rate is never changed; the adjustment lives only in the website
-- pricing layer and is stored on new website bookings for clear invoices.

ALTER TABLE rate_rules
  ADD COLUMN adjustment_amount DECIMAL(12,2) NULL AFTER adjustment_percent;

ALTER TABLE bookings
  ADD COLUMN original_room_total DECIMAL(12,2) NULL AFTER room_total,
  ADD COLUMN website_price_adjustment DECIMAL(12,2) NULL AFTER original_room_total;
