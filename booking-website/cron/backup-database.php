<?php
/**
 * Creates an encrypted, SHA-256 verified MySQL dump in storage/backups and
 * prunes backups beyond the configured retention window.
 *
 * cPanel: every 6 hours — php /path/to/cron/backup-database.php
 */

declare(strict_types=1);

require __DIR__ . '/_bootstrap.php';

use App\Services\BackupService;

nxb_cron_begin('backup-database', 900);

try {
    $result = BackupService::backupDatabase();
    if (!empty($result['ok'])) {
        nxb_cron_line(sprintf(
            'Database backup written: %s (%s KB, sha256 %s).',
            (string) ($result['file'] ?? ''),
            number_format(((float) ($result['size'] ?? 0)) / 1024, 1),
            substr((string) ($result['sha256'] ?? ''), 0, 16)
        ));
    } else {
        nxb_cron_fail('Backup failed: ' . (string) ($result['error'] ?? 'unknown error'));
    }
    BackupService::prune();
    nxb_cron_line('Retention cleanup complete.');
} catch (\Throwable $e) {
    nxb_cron_fail('Backup worker failed: ' . $e->getMessage());
}

nxb_cron_end();
