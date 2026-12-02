<?php
/**
 * Delivers queued transactional email through the hotel's own SMTP account.
 * Documents (voucher, receipts) are attached by MailService when applicable.
 *
 * cPanel: every 1–5 minutes — php /path/to/cron/send-booking-emails.php
 */

declare(strict_types=1);

require __DIR__ . '/_bootstrap.php';

use App\Core\DB;
use App\Services\MailService;

nxb_cron_begin('send-booking-emails', 240);

try {
    $sent = MailService::sendQueued(40);
    nxb_cron_line($sent . ' email(s) processed.');
    $queued = (int) DB::value("SELECT COUNT(*) FROM email_logs WHERE status = 'queued'");
    $failed = (int) DB::value("SELECT COUNT(*) FROM email_logs WHERE status = 'failed' AND created_at >= DATE_SUB(UTC_TIMESTAMP(), INTERVAL 1 DAY)");
    nxb_cron_line($queued . ' still queued, ' . $failed . ' failed in the last 24 hours.');
} catch (\Throwable $e) {
    nxb_cron_fail('Email worker failed: ' . $e->getMessage());
}

nxb_cron_end();
