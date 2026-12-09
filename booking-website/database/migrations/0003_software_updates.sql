-- Nexuzy Booking — software update history and update job bookkeeping.
-- Additive only: no existing table, row or column is dropped or altered.

CREATE TABLE IF NOT EXISTS update_history (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  channel VARCHAR(20) NOT NULL DEFAULT 'stable',
  from_version VARCHAR(40) NULL,
  to_version VARCHAR(40) NULL,
  from_commit VARCHAR(64) NULL,
  to_commit VARCHAR(64) NULL,
  package_sha256 CHAR(64) NULL,
  asset_name VARCHAR(255) NULL,
  status VARCHAR(40) NOT NULL DEFAULT 'running',
  step VARCHAR(60) NULL,
  migration_status VARCHAR(40) NULL,
  migration_log LONGTEXT NULL,
  backup_ref VARCHAR(255) NULL,
  rollback_status VARCHAR(40) NULL,
  rollback_reason VARCHAR(500) NULL,
  failure_reason VARCHAR(500) NULL,
  maintenance_active TINYINT(1) NOT NULL DEFAULT 0,
  initiated_by INT UNSIGNED NULL,
  initiated_by_email VARCHAR(190) NULL,
  started_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  completed_at DATETIME NULL,
  PRIMARY KEY (id),
  KEY idx_update_history_started (started_at),
  KEY idx_update_history_status (status)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
