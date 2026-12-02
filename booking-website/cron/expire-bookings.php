<?php
/**
 * Expires unpaid, unconfirmed booking requests after the configured window
 * (72 hours by default), releases temporary holds and notifies guest and hotel.
 *
 * Confirmed full-payment and advance-paid bookings are protected. Paid but
 * unconfirmed bookings are moved to reconciliation instead of expiring.
 *
 * cPanel: every 5 minutes — php /path/to/cron/expire-bookings.php
 * Web:   /cron/expire-bookings.php?token=YOUR_CRON_TOKEN
 */

declare(strict_types=1);

require __DIR__ . '/_bootstrap.php';

use App\Services\BookingService;

nxb_cron_begin('expire-bookings', 300);

try {
    $result = BookingService::expireDue(200);
    nxb_cron_line(sprintf(
        'Expired %d unpaid request(s); %d paid-but-unconfirmed booking(s) moved to reconciliation.',
        (int) ($result['expired'] ?? 0),
        (int) ($result['reconciliation'] ?? 0)
    ));
} catch (\Throwable $e) {
    nxb_cron_fail('Expiry worker failed: ' . $e->getMessage());
}

nxb_cron_end();
