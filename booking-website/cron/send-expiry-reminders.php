<?php
/**
 * Sends a reminder to guests whose unpaid request is close to expiring, then
 * hands the queued messages to the email worker on its next run.
 *
 * cPanel: every 30 minutes — php /path/to/cron/send-expiry-reminders.php
 */

declare(strict_types=1);

require __DIR__ . '/_bootstrap.php';

use App\Services\BookingService;

nxb_cron_begin('send-expiry-reminders', 240);

try {
    $count = BookingService::sendExpiryReminders();
    nxb_cron_line($count . ' expiry reminder(s) queued.');
} catch (\Throwable $e) {
    nxb_cron_fail('Reminder worker failed: ' . $e->getMessage());
}

nxb_cron_end();
