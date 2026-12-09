<?php
/**
 * Releases temporary inventory holds whose window has passed without blocking
 * the main expiry worker. Holds are never deleted, only marked expired, so the
 * audit trail survives.
 *
 * cPanel: every 10 minutes — php /path/to/cron/cleanup-expired-holds.php
 */

declare(strict_types=1);

require __DIR__ . '/_bootstrap.php';

use App\Core\DB;
use App\Services\AvailabilityService;

nxb_cron_begin('cleanup-expired-holds', 180);

try {
    $released = AvailabilityService::expireHolds();
    nxb_cron_line('Released ' . $released . ' expired hold(s).');
    $active = (int) DB::value("SELECT COUNT(*) FROM booking_holds WHERE status = 'active'");
    nxb_cron_line($active . ' hold(s) still active.');
} catch (\Throwable $e) {
    nxb_cron_fail('Hold cleanup failed: ' . $e->getMessage());
}

nxb_cron_end();
