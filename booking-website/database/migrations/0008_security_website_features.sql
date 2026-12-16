-- Website security hardening and guest experience features (1.2.7).
-- Additive only: existing sessions are signed out once so the new session
-- version check applies, and existing coupons keep their current behaviour.

ALTER TABLE users
  ADD COLUMN session_version INT UNSIGNED NOT NULL DEFAULT 1;

ALTER TABLE coupons
  ADD COLUMN title VARCHAR(160) NULL,
  ADD COLUMN offer_details TEXT NULL,
  ADD COLUMN show_on_website TINYINT(1) NOT NULL DEFAULT 0;

CREATE TABLE IF NOT EXISTS guest_reviews (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  booking_id BIGINT UNSIGNED NULL,
  guest_name VARCHAR(120) NOT NULL,
  guest_location VARCHAR(120) NULL,
  guest_email VARCHAR(190) NULL,
  rating TINYINT UNSIGNED NOT NULL DEFAULT 5,
  title VARCHAR(160) NULL,
  message TEXT NOT NULL,
  status ENUM('pending','approved','rejected') NOT NULL DEFAULT 'pending',
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  KEY idx_guest_reviews_status (status, created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
