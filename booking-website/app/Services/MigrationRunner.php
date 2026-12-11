<?php

declare(strict_types=1);

namespace App\Services;

use App\Core\DB;
use App\Core\Logger;

/**
 * Applies database/migrations/*.sql in filename order and records each file in
 * the `migrations` table. DDL is deliberately retryable because MySQL commits
 * CREATE/ALTER statements independently and shared-host installs can fail part
 * way through a migration.
 *
 * The migration SQL is also embedded below so an installation can still create
 * its full schema even if the database/ folder was stripped from the upload
 * (a common cPanel extraction/upload problem).
 */
final class MigrationRunner
{
    /** Tables required for the application to boot and serve traffic. */
    private const REQUIRED_TABLES = [
        'migrations', 'settings', 'hotels', 'users', 'oauth_accounts', 'sessions',
        'password_resets', 'room_types', 'room_media', 'room_availability',
        'rate_rules', 'coupons', 'bookings', 'booking_guests', 'booking_holds',
        'booking_status_history', 'payments', 'refunds', 'pms_connections',
        'pms_nonces', 'sync_events', 'sync_queue', 'email_logs',
        'admin_activity_logs', 'security_logs', 'backup_logs', 'pages',
        'galleries', 'faqs', 'testimonials', 'amenities', 'webhook_events',
        'idempotency_records', 'number_sequences', 'job_locks',
    ];

    /** Critical columns that must exist for the application to function. */
    private const REQUIRED_COLUMNS = [
        'hotels' => ['id', 'name', 'currency_code', 'timezone'],
        'users' => ['id', 'email', 'password_hash', 'role', 'is_active'],
        'settings' => ['setting_key', 'setting_value'],
        'pages' => ['slug', 'title', 'is_published'],
        'room_types' => ['id', 'name', 'slug', 'base_rate', 'is_active'],
        'bookings' => ['id', 'request_reference', 'room_type_id', 'check_in', 'check_out', 'status'],
        'payments' => ['id', 'booking_id', 'amount', 'status'],
        'pms_connections' => ['id', 'key_id', 'secret_enc', 'is_active'],
        'sync_events' => ['id', 'event_id', 'direction', 'event_type', 'status'],
    ];

    /**
     * @return array{applied: array<int, string>, skipped: array<int, string>}
     */
    public static function run(): array
    {
        $migrations = self::loadMigrations();
        if ($migrations === []) {
            throw new \RuntimeException(
                'No migration files were found and no embedded schema is available. '
                . 'Re-upload the complete release package and retry.'
            );
        }

        DB::pdo()->exec(
            'CREATE TABLE IF NOT EXISTS migrations (
                id INT UNSIGNED NOT NULL AUTO_INCREMENT,
                migration VARCHAR(190) NOT NULL,
                batch INT UNSIGNED NOT NULL DEFAULT 1,
                applied_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
                PRIMARY KEY (id),
                UNIQUE KEY uq_migrations_name (migration)
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci'
        );

        $done = array_column(DB::fetchAll('SELECT migration FROM migrations'), 'migration');
        $batch = (int) DB::value('SELECT COALESCE(MAX(batch), 0) + 1 FROM migrations');
        $result = ['applied' => [], 'skipped' => []];

        foreach ($migrations as $name => $sql) {
            $recorded = in_array($name, $done, true);
            $repair = $recorded && self::needsRepair($name);

            // A migration can be skipped only when it is recorded and its
            // schema is present. If a recorded migration's tables are missing,
            // run it again; CREATE IF NOT EXISTS makes this safe.
            if ($recorded && !$repair) {
                $result['skipped'][] = $name;
                continue;
            }

            try {
                foreach (\App\Services\BackupService::splitStatements($sql) as $statement) {
                    $statement = trim($statement);
                    if ($statement === '' || strpos($statement, '--') === 0) {
                        continue;
                    }
                    try {
                        DB::pdo()->exec($statement);
                    } catch (\Throwable $e) {
                        // ALTER TABLE is not uniformly IF NOT EXISTS across
                        // MySQL 5.7/MariaDB. A retry after a partial failure
                        // may encounter an already-created column/index.
                        if (self::isAlreadyAppliedSchemaChange($e->getMessage(), $statement)) {
                            Logger::info('Migration statement already applied; continuing', [
                                'file' => $name,
                                'sql' => self::logSql($statement),
                            ]);
                            continue;
                        }
                        throw $e;
                    }
                }

                if (!$recorded) {
                    DB::insert('migrations', ['migration' => $name, 'batch' => $batch]);
                    $done[] = $name;
                    $result['applied'][] = $name;
                } else {
                    $result['applied'][] = $name . ' (repaired)';
                }
                Logger::info('Migration applied', ['file' => $name, 'repair' => $repair]);
            } catch (\Throwable $e) {
                Logger::error('Migration failed', [
                    'file' => $name,
                    'sql_error' => $e->getMessage(),
                ]);
                throw new \RuntimeException(
                    'Migration ' . $name . ' failed: ' . $e->getMessage(),
                    0,
                    $e
                );
            }
        }

        return $result;
    }

    /** @return array<int, string> */
    public static function requiredTables(): array
    {
        return self::REQUIRED_TABLES;
    }

    /**
     * @return array<int, string> Missing table names.
     */
    public static function missingRequiredTables(): array
    {
        $missing = [];
        // information_schema is the most reliable source, but some shared
        // hosts restrict it. Fall back to SHOW TABLES so a restriction never
        // makes us believe a table is missing (or present) incorrectly.
        $present = [];
        try {
            foreach (self::REQUIRED_TABLES as $table) {
                $exists = DB::value(
                    'SELECT COUNT(*) FROM information_schema.tables WHERE table_schema = DATABASE() AND table_name = ?',
                    [$table]
                );
                if ((int) $exists === 0) {
                    $missing[] = $table;
                } else {
                    $present[] = $table;
                }
            }
        } catch (\Throwable $e) {
            Logger::warning('information_schema lookup failed; falling back to SHOW TABLES', [
                'error' => $e->getMessage(),
            ]);
            $rows = DB::fetchAll('SHOW TABLES');
            $tables = [];
            foreach ($rows as $row) {
                $tables[] = (string) array_values($row)[0];
            }
            foreach (self::REQUIRED_TABLES as $table) {
                if (!in_array($table, $tables, true)) {
                    $missing[] = $table;
                }
            }
        }
        return $missing;
    }

    /**
     * @return array<int, string> Missing column descriptions (table.column).
     */
    public static function missingRequiredColumns(): array
    {
        $missing = [];
        foreach (self::REQUIRED_COLUMNS as $table => $columns) {
            // Only check columns when the table itself exists.
            if (in_array($table, self::missingRequiredTables(), true)) {
                continue;
            }
            foreach ($columns as $column) {
                try {
                    $exists = DB::value(
                        'SELECT COUNT(*) FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = ? AND column_name = ?',
                        [$table, $column]
                    );
                } catch (\Throwable $e) {
                    // Fall back to SHOW COLUMNS.
                    $exists = 0;
                    try {
                        foreach (DB::fetchAll('SHOW COLUMNS FROM `' . str_replace('`', '', $table) . '`') as $row) {
                            if (($row['Field'] ?? '') === $column) {
                                $exists = 1;
                                break;
                            }
                        }
                    } catch (\Throwable $e2) {
                        $exists = 1; // Do not block on introspection failure.
                    }
                }
                if ((int) $exists === 0) {
                    $missing[] = $table . '.' . $column;
                }
            }
        }
        return $missing;
    }

    /** Throws a clear error if the database schema is incomplete. */
    public static function verifyRequiredTables(): void
    {
        self::verifySchema();
    }

    /** Throws a clear error if the database schema is incomplete. */
    public static function verifySchema(): void
    {
        $missingTables = self::missingRequiredTables();
        $missingColumns = self::missingRequiredColumns();
        if ($missingTables || $missingColumns) {
            $parts = [];
            if ($missingTables) {
                $parts[] = 'Missing table(s): ' . implode(', ', $missingTables);
            }
            if ($missingColumns) {
                $parts[] = 'Missing column(s): ' . implode(', ', $missingColumns);
            }
            throw new \RuntimeException(
                'Database schema is incomplete. ' . implode(' ', $parts)
                . '. Retry the installation to repair the database.'
            );
        }
    }

    private static function needsRepair(string $migration): bool
    {
        // 0001 owns the installer-critical tables. Re-run it whenever any of
        // those tables is absent, even if a previous attempt recorded 0001.
        if ($migration === '0001_initial.sql') {
            return self::missingRequiredTables() !== [] || self::missingRequiredColumns() !== [];
        }
        if ($migration === '0002_multiple_pms_connections.sql') {
            // Re-run ALTER migrations if their columns are missing.
            foreach (['pms_connections' => ['label', 'hotel_name', 'hotel_email'], 'room_types' => ['pms_connection_id'], 'bookings' => ['pms_connection_id'], 'sync_events' => ['connection_id']] as $table => $cols) {
                if (in_array($table, self::missingRequiredTables(), true)) {
                    return true;
                }
                foreach ($cols as $col) {
                    // Reuse column introspection via a quick check.
                    try {
                        $exists = DB::value(
                            'SELECT COUNT(*) FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = ? AND column_name = ?',
                            [$table, $col]
                        );
                    } catch (\Throwable $e) {
                        $exists = 1;
                    }
                    if ((int) $exists === 0) {
                        return true;
                    }
                }
            }
        }
        return false;
    }

    private static function isAlreadyAppliedSchemaChange(string $error, string $sql): bool
    {
        $alter = stripos(ltrim($sql), 'ALTER TABLE') === 0;
        if (!$alter) {
            return false;
        }
        return stripos($error, 'Duplicate column') !== false
            || stripos($error, 'Duplicate key') !== false
            || stripos($error, 'already exists') !== false
            || stripos($error, '1060') !== false
            || stripos($error, '1061') !== false;
    }

    private static function logSql(string $sql): string
    {
        $sql = preg_replace('/\s+/', ' ', trim($sql)) ?? trim($sql);
        return strlen($sql) > 500 ? substr($sql, 0, 497) . '...' : $sql;
    }

    /**
     * Load migrations from disk when present, falling back to the embedded
     * copies so an install survives a missing/stripped database/ folder.
     *
     * @return array<string, string> filename => SQL
     */
    private static function loadMigrations(): array
    {
        $files = [];
        $dir = NXB_ROOT . '/database/migrations';
        if (is_dir($dir)) {
            foreach (glob($dir . '/*.sql') ?: [] as $file) {
                $files[basename($file)] = (string) file_get_contents($file);
            }
        }
        // Also check an alternate location shipped inside the app folder, in
        // case only part of the package was uploaded.
        if ($files === []) {
            $alt = NXB_ROOT . '/app/database/migrations';
            if (is_dir($alt)) {
                foreach (glob($alt . '/*.sql') ?: [] as $file) {
                    $files[basename($file)] = (string) file_get_contents($file);
                }
            }
        }
        if ($files === []) {
            $files = self::embeddedMigrations();
        }
        ksort($files, SORT_STRING);
        return $files;
    }

    /**
     * Embedded copies of the migration files, used as a last resort.
     *
     * @return array<string, string>
     */
    private static function embeddedMigrations(): array
    {
        return [
            '0001_initial.sql' => <<<'SQL'
-- Nexuzy Booking — initial MySQL/MariaDB schema
-- Engine: InnoDB, charset utf8mb4. All monetary values use DECIMAL.
-- Timestamps are stored in UTC; the hotel timezone is applied on display.

SET NAMES utf8mb4;

CREATE TABLE IF NOT EXISTS settings (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT,
  setting_key VARCHAR(120) NOT NULL,
  setting_value LONGTEXT NULL,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_settings_key (setting_key)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS hotels (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT,
  name VARCHAR(160) NOT NULL,
  legal_name VARCHAR(200) NULL,
  tagline VARCHAR(240) NULL,
  description TEXT NULL,
  address_line1 VARCHAR(200) NULL,
  address_line2 VARCHAR(200) NULL,
  city VARCHAR(120) NULL,
  state VARCHAR(120) NULL,
  pincode VARCHAR(20) NULL,
  country VARCHAR(80) NOT NULL DEFAULT 'India',
  phone VARCHAR(40) NULL,
  alternate_phone VARCHAR(40) NULL,
  email VARCHAR(160) NULL,
  website VARCHAR(255) NULL,
  gstin VARCHAR(20) NULL,
  logo_path VARCHAR(255) NULL,
  favicon_path VARCHAR(255) NULL,
  hero_image VARCHAR(255) NULL,
  checkin_time VARCHAR(10) NOT NULL DEFAULT '14:00',
  checkout_time VARCHAR(10) NOT NULL DEFAULT '11:00',
  latitude DECIMAL(10,7) NULL,
  longitude DECIMAL(10,7) NULL,
  map_embed TEXT NULL,
  facebook_url VARCHAR(255) NULL,
  instagram_url VARCHAR(255) NULL,
  twitter_url VARCHAR(255) NULL,
  whatsapp_number VARCHAR(40) NULL,
  currency_code CHAR(3) NOT NULL DEFAULT 'INR',
  currency_symbol VARCHAR(6) NOT NULL DEFAULT '₹',
  timezone VARCHAR(64) NOT NULL DEFAULT 'Asia/Kolkata',
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS users (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT,
  name VARCHAR(160) NOT NULL,
  email VARCHAR(190) NOT NULL,
  phone VARCHAR(40) NULL,
  password_hash VARCHAR(255) NULL,
  role ENUM('admin','manager','staff','customer') NOT NULL DEFAULT 'customer',
  is_active TINYINT(1) NOT NULL DEFAULT 1,
  email_verified_at DATETIME NULL,
  last_login_at DATETIME NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_users_email (email),
  KEY idx_users_role (role)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS oauth_accounts (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT,
  user_id INT UNSIGNED NOT NULL,
  provider VARCHAR(40) NOT NULL,
  provider_user_id VARCHAR(190) NOT NULL,
  email VARCHAR(190) NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_oauth_provider (provider, provider_user_id),
  KEY idx_oauth_user (user_id),
  CONSTRAINT fk_oauth_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS sessions (
  id CHAR(64) NOT NULL,
  user_id INT UNSIGNED NOT NULL,
  token_hash CHAR(64) NOT NULL,
  ip_address VARCHAR(45) NULL,
  user_agent VARCHAR(255) NULL,
  expires_at DATETIME NOT NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  KEY idx_sessions_token (token_hash),
  KEY idx_sessions_user (user_id),
  CONSTRAINT fk_sessions_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS password_resets (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT,
  email VARCHAR(190) NOT NULL,
  token_hash CHAR(64) NOT NULL,
  expires_at DATETIME NOT NULL,
  used_at DATETIME NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  KEY idx_password_resets_email (email),
  KEY idx_password_resets_token (token_hash)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS room_types (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT,
  pms_room_type_id VARCHAR(120) NULL,
  name VARCHAR(160) NOT NULL,
  slug VARCHAR(190) NOT NULL,
  code VARCHAR(40) NULL,
  short_description VARCHAR(400) NULL,
  description TEXT NULL,
  max_occupancy TINYINT UNSIGNED NOT NULL DEFAULT 2,
  adult_capacity TINYINT UNSIGNED NOT NULL DEFAULT 2,
  child_capacity TINYINT UNSIGNED NOT NULL DEFAULT 1,
  base_rate DECIMAL(12,2) NOT NULL DEFAULT 0.00,
  ac_pricing_enabled TINYINT(1) NOT NULL DEFAULT 0,
  ac_base_rate DECIMAL(12,2) NULL,
  non_ac_base_rate DECIMAL(12,2) NULL,
  extra_adult_rate DECIMAL(12,2) NOT NULL DEFAULT 0.00,
  tax_rate DECIMAL(5,2) NOT NULL DEFAULT 12.00,
  amenities TEXT NULL,
  bed_type VARCHAR(60) NULL,
  room_size VARCHAR(60) NULL,
  view_type VARCHAR(60) NULL,
  total_rooms SMALLINT UNSIGNED NOT NULL DEFAULT 0,
  cover_image VARCHAR(255) NULL,
  is_featured TINYINT(1) NOT NULL DEFAULT 0,
  is_active TINYINT(1) NOT NULL DEFAULT 1,
  sort_order INT NOT NULL DEFAULT 0,
  seo_title VARCHAR(190) NULL,
  seo_description VARCHAR(400) NULL,
  synced_at DATETIME NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_room_types_slug (slug),
  KEY idx_room_types_pms (pms_room_type_id),
  KEY idx_room_types_active (is_active, sort_order)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS room_media (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT,
  room_type_id INT UNSIGNED NOT NULL,
  file_path VARCHAR(255) NOT NULL,
  caption VARCHAR(190) NULL,
  sort_order INT NOT NULL DEFAULT 0,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  KEY idx_room_media_type (room_type_id),
  CONSTRAINT fk_room_media_type FOREIGN KEY (room_type_id) REFERENCES room_types(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS room_availability (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  room_type_id INT UNSIGNED NOT NULL,
  stay_date DATE NOT NULL,
  available_count SMALLINT NOT NULL DEFAULT 0,
  rate DECIMAL(12,2) NULL,
  ac_available_count SMALLINT NULL,
  non_ac_available_count SMALLINT NULL,
  ac_rate DECIMAL(12,2) NULL,
  non_ac_rate DECIMAL(12,2) NULL,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_room_availability (room_type_id, stay_date),
  KEY idx_room_availability_date (stay_date),
  CONSTRAINT fk_room_availability_type FOREIGN KEY (room_type_id) REFERENCES room_types(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS rate_rules (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT,
  room_type_id INT UNSIGNED NULL,
  name VARCHAR(160) NOT NULL,
  rule_type ENUM('seasonal','weekend','length_of_stay') NOT NULL DEFAULT 'seasonal',
  start_date DATE NULL,
  end_date DATE NULL,
  days_of_week VARCHAR(20) NULL,
  price DECIMAL(12,2) NULL,
  adjustment_percent DECIMAL(6,2) NULL,
  min_nights TINYINT UNSIGNED NOT NULL DEFAULT 1,
  is_active TINYINT(1) NOT NULL DEFAULT 1,
  priority INT NOT NULL DEFAULT 0,
  ac_type VARCHAR(10) NULL DEFAULT 'any',
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  KEY idx_rate_rules_type (room_type_id),
  CONSTRAINT fk_rate_rules_type FOREIGN KEY (room_type_id) REFERENCES room_types(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS coupons (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT,
  code VARCHAR(40) NOT NULL,
  description VARCHAR(190) NULL,
  discount_type ENUM('percent','fixed') NOT NULL DEFAULT 'percent',
  discount_value DECIMAL(12,2) NOT NULL DEFAULT 0.00,
  max_discount DECIMAL(12,2) NULL,
  min_amount DECIMAL(12,2) NOT NULL DEFAULT 0.00,
  valid_from DATE NULL,
  valid_to DATE NULL,
  usage_limit INT UNSIGNED NULL,
  used_count INT UNSIGNED NOT NULL DEFAULT 0,
  is_active TINYINT(1) NOT NULL DEFAULT 1,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_coupons_code (code)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS bookings (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  booking_number VARCHAR(40) NULL,
  request_reference VARCHAR(40) NOT NULL,
  pms_reservation_id VARCHAR(120) NULL,
  pms_booking_reference VARCHAR(120) NULL,
  pms_assigned_room VARCHAR(40) NULL,
  customer_id INT UNSIGNED NULL,
  guest_name VARCHAR(160) NOT NULL,
  guest_email VARCHAR(190) NOT NULL,
  guest_phone VARCHAR(40) NOT NULL,
  guest_address VARCHAR(255) NULL,
  guest_city VARCHAR(120) NULL,
  guest_country VARCHAR(80) NULL,
  guest_gstin VARCHAR(20) NULL,
  room_type_id INT UNSIGNED NOT NULL,
  check_in DATE NOT NULL,
  check_out DATE NOT NULL,
  nights SMALLINT UNSIGNED NOT NULL DEFAULT 1,
  adults TINYINT UNSIGNED NOT NULL DEFAULT 1,
  children TINYINT UNSIGNED NOT NULL DEFAULT 0,
  rooms TINYINT UNSIGNED NOT NULL DEFAULT 1,
  rate_per_night DECIMAL(12,2) NOT NULL DEFAULT 0.00,
  room_total DECIMAL(12,2) NOT NULL DEFAULT 0.00,
  discount_total DECIMAL(12,2) NOT NULL DEFAULT 0.00,
  tax_total DECIMAL(12,2) NOT NULL DEFAULT 0.00,
  total_amount DECIMAL(12,2) NOT NULL DEFAULT 0.00,
  advance_amount DECIMAL(12,2) NOT NULL DEFAULT 0.00,
  paid_amount DECIMAL(12,2) NOT NULL DEFAULT 0.00,
  balance_amount DECIMAL(12,2) NOT NULL DEFAULT 0.00,
  refunded_amount DECIMAL(12,2) NOT NULL DEFAULT 0.00,
  currency CHAR(3) NOT NULL DEFAULT 'INR',
  booking_method ENUM('full','advance','reserve') NOT NULL DEFAULT 'reserve',
  advance_rule VARCHAR(40) NULL,
  balance_payment_mode ENUM('online','at_hotel','staff','before_checkin') NULL,
  coupon_id INT UNSIGNED NULL,
  coupon_code VARCHAR(40) NULL,
  status VARCHAR(40) NOT NULL DEFAULT 'DRAFT',
  payment_status VARCHAR(40) NOT NULL DEFAULT 'UNPAID',
  pms_sync_status VARCHAR(40) NOT NULL DEFAULT 'NOT_SENT',
  pms_last_error VARCHAR(500) NULL,
  special_requests TEXT NULL,
  internal_notes TEXT NULL,
  source VARCHAR(40) NOT NULL DEFAULT 'website',
  expires_at DATETIME NULL,
  hold_until DATETIME NULL,
  confirmed_at DATETIME NULL,
  cancelled_at DATETIME NULL,
  cancellation_reason VARCHAR(500) NULL,
  ip_address VARCHAR(45) NULL,
  user_agent VARCHAR(255) NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_bookings_request (request_reference),
  UNIQUE KEY uq_bookings_number (booking_number),
  KEY idx_bookings_status (status, expires_at),
  KEY idx_bookings_dates (check_in, check_out),
  KEY idx_bookings_customer (customer_id),
  KEY idx_bookings_email (guest_email),
  KEY idx_bookings_phone (guest_phone),
  KEY idx_bookings_pms (pms_reservation_id),
  CONSTRAINT fk_bookings_room_type FOREIGN KEY (room_type_id) REFERENCES room_types(id),
  CONSTRAINT fk_bookings_customer FOREIGN KEY (customer_id) REFERENCES users(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS booking_guests (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  booking_id BIGINT UNSIGNED NOT NULL,
  name VARCHAR(160) NOT NULL,
  is_primary TINYINT(1) NOT NULL DEFAULT 0,
  age TINYINT UNSIGNED NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  KEY idx_booking_guests_booking (booking_id),
  CONSTRAINT fk_booking_guests_booking FOREIGN KEY (booking_id) REFERENCES bookings(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS booking_holds (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  booking_id BIGINT UNSIGNED NOT NULL,
  room_type_id INT UNSIGNED NOT NULL,
  check_in DATE NOT NULL,
  check_out DATE NOT NULL,
  quantity TINYINT UNSIGNED NOT NULL DEFAULT 1,
  pms_hold_reference VARCHAR(120) NULL,
  status ENUM('active','released','converted','expired') NOT NULL DEFAULT 'active',
  expires_at DATETIME NOT NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  released_at DATETIME NULL,
  PRIMARY KEY (id),
  KEY idx_holds_booking (booking_id),
  KEY idx_holds_status (status, expires_at),
  CONSTRAINT fk_holds_booking FOREIGN KEY (booking_id) REFERENCES bookings(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS booking_status_history (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  booking_id BIGINT UNSIGNED NOT NULL,
  from_status VARCHAR(40) NULL,
  to_status VARCHAR(40) NOT NULL,
  actor_type VARCHAR(40) NOT NULL DEFAULT 'system',
  actor_id VARCHAR(120) NULL,
  reason VARCHAR(500) NULL,
  payment_reference VARCHAR(190) NULL,
  pms_reference VARCHAR(190) NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  KEY idx_status_history_booking (booking_id, created_at),
  CONSTRAINT fk_status_history_booking FOREIGN KEY (booking_id) REFERENCES bookings(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS payments (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  booking_id BIGINT UNSIGNED NOT NULL,
  receipt_number VARCHAR(40) NULL,
  gateway ENUM('razorpay','manual','none') NOT NULL DEFAULT 'manual',
  method VARCHAR(40) NULL,
  amount DECIMAL(12,2) NOT NULL,
  currency CHAR(3) NOT NULL DEFAULT 'INR',
  status ENUM('created','paid','failed','refunded','partially_refunded') NOT NULL DEFAULT 'created',
  razorpay_order_id VARCHAR(120) NULL,
  razorpay_payment_id VARCHAR(120) NULL,
  razorpay_signature VARCHAR(190) NULL,
  transaction_ref VARCHAR(190) NULL,
  payment_kind ENUM('full','advance','balance','additional') NOT NULL DEFAULT 'full',
  notes VARCHAR(500) NULL,
  recorded_by VARCHAR(120) NULL,
  paid_at DATETIME NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_payments_receipt (receipt_number),
  KEY idx_payments_booking (booking_id),
  KEY idx_payments_status (status),
  KEY idx_payments_razorpay (razorpay_payment_id),
  CONSTRAINT fk_payments_booking FOREIGN KEY (booking_id) REFERENCES bookings(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS refunds (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  booking_id BIGINT UNSIGNED NOT NULL,
  payment_id BIGINT UNSIGNED NULL,
  amount DECIMAL(12,2) NOT NULL,
  status ENUM('pending','processing','processed','failed') NOT NULL DEFAULT 'pending',
  gateway_refund_id VARCHAR(120) NULL,
  reason VARCHAR(500) NULL,
  created_by VARCHAR(120) NULL,
  processed_at DATETIME NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  KEY idx_refunds_booking (booking_id),
  CONSTRAINT fk_refunds_booking FOREIGN KEY (booking_id) REFERENCES bookings(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS pms_connections (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT,
  key_id VARCHAR(64) NOT NULL,
  secret_enc TEXT NOT NULL,
  secret_hint VARCHAR(12) NULL,
  is_active TINYINT(1) NOT NULL DEFAULT 1,
  permissions TEXT NULL,
  settings TEXT NULL,
  last_heartbeat_at DATETIME NULL,
  last_sync_at DATETIME NULL,
  last_error VARCHAR(500) NULL,
  last_availability_at DATETIME NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  revoked_at DATETIME NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_pms_key (key_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS pms_nonces (
  nonce VARCHAR(80) NOT NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (nonce),
  KEY idx_pms_nonces_created (created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS sync_events (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  event_id VARCHAR(64) NOT NULL,
  direction ENUM('to_pms','from_pms') NOT NULL,
  event_type VARCHAR(60) NOT NULL,
  aggregate_type VARCHAR(40) NULL,
  aggregate_id VARCHAR(64) NULL,
  idempotency_key VARCHAR(190) NULL,
  payload LONGTEXT NOT NULL,
  status ENUM('pending','delivered','processed','failed') NOT NULL DEFAULT 'pending',
  attempts SMALLINT UNSIGNED NOT NULL DEFAULT 0,
  available_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  last_error VARCHAR(500) NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  delivered_at DATETIME NULL,
  processed_at DATETIME NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_sync_event (event_id),
  UNIQUE KEY uq_sync_idempotency (idempotency_key),
  KEY idx_sync_direction (direction, status, available_at),
  KEY idx_sync_aggregate (aggregate_type, aggregate_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS sync_queue (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  job_type VARCHAR(60) NOT NULL,
  payload LONGTEXT NULL,
  status ENUM('pending','running','done','failed') NOT NULL DEFAULT 'pending',
  attempts SMALLINT UNSIGNED NOT NULL DEFAULT 0,
  run_after DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  locked_at DATETIME NULL,
  locked_by VARCHAR(80) NULL,
  last_error VARCHAR(500) NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  KEY idx_queue_status (status, run_after)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS email_logs (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  to_email VARCHAR(190) NOT NULL,
  subject VARCHAR(255) NOT NULL,
  template VARCHAR(60) NULL,
  payload LONGTEXT NULL,
  booking_id BIGINT UNSIGNED NULL,
  status ENUM('queued','sent','failed') NOT NULL DEFAULT 'queued',
  error VARCHAR(500) NULL,
  sent_at DATETIME NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  KEY idx_email_logs_status (status),
  KEY idx_email_logs_booking (booking_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS admin_activity_logs (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  user_id INT UNSIGNED NULL,
  action VARCHAR(80) NOT NULL,
  entity_type VARCHAR(60) NULL,
  entity_id VARCHAR(64) NULL,
  details TEXT NULL,
  ip_address VARCHAR(45) NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  KEY idx_activity_user (user_id, created_at),
  KEY idx_activity_entity (entity_type, entity_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS security_logs (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  event VARCHAR(80) NOT NULL,
  email VARCHAR(190) NULL,
  ip_address VARCHAR(45) NULL,
  detail VARCHAR(500) NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  KEY idx_security_created (created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS backup_logs (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  backup_type ENUM('database','files','full') NOT NULL DEFAULT 'database',
  filename VARCHAR(255) NULL,
  size_bytes BIGINT UNSIGNED NOT NULL DEFAULT 0,
  sha256 CHAR(64) NULL,
  status ENUM('running','completed','failed') NOT NULL DEFAULT 'running',
  error VARCHAR(500) NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  completed_at DATETIME NULL,
  PRIMARY KEY (id),
  KEY idx_backup_created (created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS pages (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT,
  slug VARCHAR(120) NOT NULL,
  title VARCHAR(190) NOT NULL,
  content LONGTEXT NULL,
  meta_title VARCHAR(190) NULL,
  meta_description VARCHAR(400) NULL,
  is_system TINYINT(1) NOT NULL DEFAULT 0,
  is_published TINYINT(1) NOT NULL DEFAULT 1,
  show_in_footer TINYINT(1) NOT NULL DEFAULT 1,
  sort_order INT NOT NULL DEFAULT 0,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_pages_slug (slug)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS galleries (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT,
  title VARCHAR(190) NULL,
  caption VARCHAR(255) NULL,
  image_path VARCHAR(255) NOT NULL,
  category VARCHAR(60) NOT NULL DEFAULT 'hotel',
  sort_order INT NOT NULL DEFAULT 0,
  is_active TINYINT(1) NOT NULL DEFAULT 1,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  KEY idx_galleries_active (is_active, sort_order)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS faqs (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT,
  question VARCHAR(255) NOT NULL,
  answer TEXT NOT NULL,
  sort_order INT NOT NULL DEFAULT 0,
  is_active TINYINT(1) NOT NULL DEFAULT 1,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS testimonials (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT,
  guest_name VARCHAR(120) NOT NULL,
  location VARCHAR(120) NULL,
  rating TINYINT UNSIGNED NOT NULL DEFAULT 5,
  message TEXT NOT NULL,
  stay_date VARCHAR(40) NULL,
  is_active TINYINT(1) NOT NULL DEFAULT 1,
  sort_order INT NOT NULL DEFAULT 0,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS amenities (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT,
  name VARCHAR(120) NOT NULL,
  icon VARCHAR(40) NOT NULL DEFAULT 'star',
  description VARCHAR(255) NULL,
  sort_order INT NOT NULL DEFAULT 0,
  is_active TINYINT(1) NOT NULL DEFAULT 1,
  PRIMARY KEY (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS webhook_events (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  gateway VARCHAR(40) NOT NULL,
  event_id VARCHAR(190) NOT NULL,
  event_type VARCHAR(80) NULL,
  payload LONGTEXT NULL,
  status ENUM('received','processed','failed','ignored') NOT NULL DEFAULT 'received',
  error VARCHAR(500) NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  processed_at DATETIME NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_webhook_event (gateway, event_id),
  KEY idx_webhook_status (status)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS idempotency_records (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  scope VARCHAR(80) NOT NULL,
  idempotency_key VARCHAR(190) NOT NULL,
  response TEXT NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_idempotency (scope, idempotency_key)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS number_sequences (
  scope VARCHAR(60) NOT NULL,
  period VARCHAR(10) NOT NULL,
  last_number INT UNSIGNED NOT NULL DEFAULT 0,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (scope, period)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS job_locks (
  lock_name VARCHAR(80) NOT NULL,
  locked_until DATETIME NOT NULL,
  locked_by VARCHAR(80) NOT NULL,
  acquired_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (lock_name)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS migrations (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT,
  migration VARCHAR(190) NOT NULL,
  batch INT UNSIGNED NOT NULL DEFAULT 1,
  applied_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_migrations_name (migration)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
SQL
,
            '0002_multiple_pms_connections.sql' => <<<'SQL'
-- Multiple Nexuzy PMS / hotel connections.

ALTER TABLE pms_connections
  ADD COLUMN label VARCHAR(120) NULL AFTER id,
  ADD COLUMN hotel_name VARCHAR(160) NULL AFTER label,
  ADD COLUMN hotel_email VARCHAR(160) NULL AFTER hotel_name;

ALTER TABLE room_types
  ADD COLUMN pms_connection_id INT UNSIGNED NULL,
  ADD KEY idx_room_types_connection (pms_connection_id);

ALTER TABLE bookings
  ADD COLUMN pms_connection_id INT UNSIGNED NULL,
  ADD KEY idx_bookings_connection (pms_connection_id);

ALTER TABLE sync_events
  ADD COLUMN connection_id INT UNSIGNED NULL,
  ADD KEY idx_sync_events_connection (connection_id);
SQL
,
        ];
    }
}
