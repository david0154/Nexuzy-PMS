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
 */
final class MigrationRunner
{
    /** Tables required before the installer may create hotel data. */
    private const REQUIRED_TABLES = [
        'hotels', 'users', 'settings', 'pages', 'faqs', 'amenities', 'galleries',
    ];

    /**
     * @return array{applied: array<int, string>, skipped: array<int, string>}
     */
    public static function run(): array
    {
        $dir = NXB_ROOT . '/database/migrations';
        if (!is_dir($dir)) {
            throw new \RuntimeException(
                'The database/migrations folder is missing from this installation. '
                . 'Upload the complete release package (including the database folder) and retry.'
            );
        }
        $files = glob($dir . '/*.sql') ?: [];
        if ($files === []) {
            throw new \RuntimeException(
                'No migration files were found in database/migrations. '
                . 'The release package is incomplete; re-upload it and retry.'
            );
        }
        sort($files, SORT_STRING);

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

        foreach ($files as $file) {
            $name = basename($file);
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
                $sql = (string) file_get_contents($file);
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

    /** Throws a clear error if the installer-critical schema is incomplete. */
    public static function verifyRequiredTables(): void
    {
        $missing = self::missingRequiredTables();
        if ($missing) {
            throw new \RuntimeException(
                'Database schema is incomplete. Missing table(s): ' . implode(', ', $missing)
                . '. Retry the installation to repair the database.'
            );
        }
    }

    private static function needsRepair(string $migration): bool
    {
        // 0001 owns the installer-critical tables. Re-run it whenever any of
        // those tables is absent, even if a previous attempt recorded 0001.
        return $migration === '0001_initial.sql' && self::missingRequiredTables() !== [];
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
}
