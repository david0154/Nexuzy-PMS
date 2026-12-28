-- Guest review QR, optional review fields and guest photos (Booking 1.4.4).
-- The review QR is created by the connected Nexuzy PMS and opens this website.
-- Only a token whose hotel name and hotel email match this website is active.

ALTER TABLE guest_reviews
  ADD COLUMN source VARCHAR(30) NOT NULL DEFAULT 'website' AFTER booking_id,
  ADD COLUMN photo_path VARCHAR(255) NULL AFTER message,
  ADD COLUMN qr_token VARCHAR(80) NULL AFTER photo_path,
  MODIFY COLUMN rating TINYINT UNSIGNED NULL DEFAULT NULL;

CREATE TABLE IF NOT EXISTS review_qr_codes (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  pms_connection_id BIGINT UNSIGNED NULL,
  token VARCHAR(80) NOT NULL,
  pms_property_id VARCHAR(80) NULL,
  hotel_name VARCHAR(160) NOT NULL,
  hotel_email VARCHAR(190) NOT NULL,
  is_active TINYINT(1) NOT NULL DEFAULT 1,
  last_synced_at DATETIME NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_review_qr_token (token),
  KEY idx_review_qr_connection (pms_connection_id, is_active)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
