-- Cashfree and Paytm payment gateways (Booking 1.4.6).
-- The payments.gateway column was an ENUM limited to razorpay/manual/none.
-- Store the gateway name as text so Cashfree and Paytm payments can be saved
-- and reported in the admin Payments list. Existing rows are unchanged.

ALTER TABLE payments MODIFY COLUMN gateway VARCHAR(40) NOT NULL DEFAULT 'manual';
