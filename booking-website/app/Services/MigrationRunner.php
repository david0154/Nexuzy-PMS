<?php

declare(strict_types=1);

namespace App\Services;

use App\Core\DB;
use App\Core\Logger;

/**
 * Applies database/migrations/*.sql in filename order and records each file in
 * the `migrations` table so upgrades are safe and repeatable.
 */
final class MigrationRunner
{
    /**
     * @return array{applied: array<int, string>, skipped: array<int, string>}
     */
    public static function run(): array
    {
        $dir = NXB_ROOT . '/database/migrations';
        $files = glob($dir . '/*.sql') ?: [];
        sort($files);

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

        $applied = DB::fetchAll('SELECT migration FROM migrations');
        $done = array_column($applied, 'migration');
        $batch = (int) DB::value('SELECT COALESCE(MAX(batch), 0) + 1 FROM migrations');

        $result = ['applied' => [], 'skipped' => []];
        foreach ($files as $file) {
            $name = basename($file);
            if (in_array($name, $done, true)) {
                $result['skipped'][] = $name;
                continue;
            }
            $sql = (string) file_get_contents($file);
            foreach (BackupService::splitStatements($sql) as $statement) {
                $statement = trim($statement);
                if ($statement === '' || strpos($statement, '--') === 0) {
                    continue;
                }
                DB::pdo()->exec($statement);
            }
            DB::insert('migrations', ['migration' => $name, 'batch' => $batch]);
            $result['applied'][] = $name;
            Logger::info('Migration applied', ['file' => $name]);
        }
        return $result;
    }
}
