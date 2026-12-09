<?php
/**
 * Reconciles payments that were created but never verified — for example when a
 * guest closed the browser after paying, or a webhook was lost.
 *
 * cPanel: every 5–15 minutes — php /path/to/cron/reconcile-payments.php
 */

declare(strict_types=1);

require __DIR__ . '/_bootstrap.php';

use App\Core\Logger;
use App\Services\PaymentService;
use App\Services\RazorpayService;

nxb_cron_begin('reconcile-payments', 300);

if (!RazorpayService::enabled()) {
    nxb_cron_line('Razorpay is not configured; nothing to reconcile.');
    nxb_cron_end();
}

try {
    $count = PaymentService::reconcile();
    nxb_cron_line($count . ' payment(s) reconciled with Razorpay.');
} catch (\Throwable $e) {
    Logger::error('Reconciliation failed: ' . $e->getMessage());
    nxb_cron_fail('Reconciliation failed: ' . $e->getMessage());
}

nxb_cron_end();
