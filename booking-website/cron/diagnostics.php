<?php
/**
 * Nexuzy Booking diagnostics worker.
 *
 * Sends queued sanitized diagnostics to the central Nexuzy diagnostics server.
 * The site works fully offline; when the server is unreachable the worker only
 * updates its backoff timer and exits.
 *
 * Run from cPanel with the PHP CLI binary or over HTTPS with the cron token:
 *   php cron/diagnostics.php
 *   https://your-site/cron/diagnostics.php?token=CRON_TOKEN
 */

declare(strict_types=1);

require __DIR__ . '/_bootstrap.php';

nxb_cron_begin('diagnostics', 120);
try {
    App\Services\DiagnosticsAgent::tick();
} catch (Throwable $e) {
    nxb_cron_line('Diagnostics skipped: ' . $e->getMessage());
}
nxb_cron_end();
