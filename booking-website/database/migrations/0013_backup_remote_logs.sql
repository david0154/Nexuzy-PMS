-- Remote backup destinations (Booking 1.4.6).
-- Records copies of website backups uploaded to the hotel's own remote storage
-- (FTP/FTPS, Amazon S3, DigitalOcean Spaces, Oracle Cloud, Google Cloud Storage,
-- Google Drive or another S3-compatible endpoint).

CREATE TABLE IF NOT EXISTS backup_remote_logs (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  backup_file VARCHAR(255) NULL,
  provider VARCHAR(40) NOT NULL DEFAULT '',
  remote_path VARCHAR(500) NULL,
  status ENUM('uploaded','failed') NOT NULL DEFAULT 'uploaded',
  error VARCHAR(500) NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  KEY idx_backup_remote_created (created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
