-- Room QR guest reviews pushed from Nexuzy PMS (Booking 1.4.5).
-- pms_review_key keeps one website row per PMS room QR stay review, so an
-- edited rating updates the same review instead of adding a duplicate.

ALTER TABLE guest_reviews
  ADD COLUMN pms_review_key VARCHAR(100) NULL AFTER source,
  ADD UNIQUE KEY uq_guest_reviews_pms_key (pms_review_key);
