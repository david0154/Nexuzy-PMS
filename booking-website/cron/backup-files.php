<?php
/**
 * Creates a full backup of uploaded photographs, configuration and the database.
 *
 * cPanel: daily — php /path/to/cron/backup-files.php
 */

declare(strict_types=1);

require __DIR__ . '/_bootstrap.php';

use App\Services\BackupService;

nxb_cron_begin('backup-files', 1800);

try {
    $result = BackupService::backupFiles();
    if (!empty($result['ok'])) {
        nxb_cron_line('Full backup written: ' . (string) ($result['file'] ?? '') . ' (' . number_format(((float) ($result['size'] ?? 0)) / 1048576, 2) . ' MB).');
    } else {
        nxb_cron_fail('Full backup failed: ' . (string) ($result['error'] ?? 'unknown error'));
    }
    BackupService::prune();
    nxb_cron_line('Retention cleanup complete.');
} catch (\Throwable $e) {
    nxb_cron_fail('Backup worker failed: ' . $e->getMessage());
}

nxb_cron_end();
