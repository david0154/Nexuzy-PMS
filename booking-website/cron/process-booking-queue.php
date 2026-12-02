<?php
/**
 * Housekeeping for the outbound PMS queue.
 *
 * The website never calls the PMS: the PMS pulls events. This worker makes sure
 * a delivered-but-unacknowledged event is offered again after a network drop,
 * and releases temporary holds whose window has passed.
 *
 * cPanel: every 1–5 minutes — php /path/to/cron/process-booking-queue.php
 */

declare(strict_types=1);

require __DIR__ . '/_bootstrap.php';

use App\Core\DB;
use App\Core\Logger;
use App\Services\AvailabilityService;
use App\Services\PmsService;

nxb_cron_begin('process-booking-queue', 240);

try {
    $hours = max(1, (int) \App\Core\Settings::int('pms_redeliver_hours', 6));
    $requeued = DB::run(
        "UPDATE sync_events
         SET status = 'pending', available_at = UTC_TIMESTAMP()
         WHERE direction = 'to_pms' AND status = 'delivered'
           AND delivered_at < DATE_SUB(UTC_TIMESTAMP(), INTERVAL ? HOUR)",
        [$hours]
    )->rowCount();
    nxb_cron_line('Re-queued ' . $requeued . ' unacknowledged PMS event(s) older than ' . $hours . ' hour(s).');

    $failed = (int) DB::value(
        "SELECT COUNT(*) FROM sync_events WHERE status = 'failed' AND created_at >= DATE_SUB(UTC_TIMESTAMP(), INTERVAL 1 DAY)"
    );
    if ($failed > 0) {
        nxb_cron_line('Warning: ' . $failed . ' event(s) failed in the last 24 hours. Review Admin → Logs.');
    }

    $released = AvailabilityService::expireHolds();
    nxb_cron_line('Released ' . $released . ' expired temporary hold(s).');

    $pending = (int) DB::value("SELECT COUNT(*) FROM sync_events WHERE direction = 'to_pms' AND status = 'pending'");
    nxb_cron_line($pending . ' event(s) waiting for the next PMS poll.');
} catch (\Throwable $e) {
    Logger::error('Queue worker failed: ' . $e->getMessage());
    nxb_cron_fail('Queue worker failed: ' . $e->getMessage());
}

nxb_cron_end();
