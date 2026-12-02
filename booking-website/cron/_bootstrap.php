<?php
/**
 * Shared bootstrap for every Nexuzy Booking cron worker.
 *
 * Run from cPanel either with the PHP CLI binary or over HTTPS with the cron
 * token from Admin → Settings. Each job takes a named lock in `job_locks`, so a
 * slow run can never overlap with the next scheduled run.
 *
 * Developed by Nexuzy Lab · Powered by Nexuzy PMS · https://nexuzy.in
 */

declare(strict_types=1);

require dirname(__DIR__) . '/app/bootstrap.php';

use App\Core\App;
use App\Core\DB;
use App\Core\Logger;
use App\Core\Settings;

if (PHP_SAPI !== 'cli') {
    header('Content-Type: text/plain; charset=utf-8');
    header('X-Robots-Tag: noindex, nofollow');
}

$GLOBALS['nxb_cron_job'] = null;

function nxb_cron_line(string $message): void
{
    $stamp = gmdate('Y-m-d H:i:s');
    $line = '[' . $stamp . ' UTC] ' . $message;
    if (PHP_SAPI === 'cli') {
        fwrite(STDOUT, $line . PHP_EOL);
    } else {
        echo $line . "\n";
    }
}

function nxb_cron_fail(string $message, int $status = 1): void
{
    nxb_cron_line('ERROR ' . $message);
    Logger::error('Cron failed: ' . $message, ['job' => $GLOBALS['nxb_cron_job'] ?? null]);
    if (PHP_SAPI === 'cli') {
        exit($status);
    }
    http_response_code($status === 1 ? 500 : $status);
    exit;
}

/**
 * Verifies the caller, ensures the site is installed and acquires the job lock.
 */
function nxb_cron_begin(string $job, int $ttlSeconds = 300): void
{
    $GLOBALS['nxb_cron_job'] = $job;

    if (!App::isInstalled()) {
        nxb_cron_fail('Nexuzy Booking is not installed yet.', 503);
    }

    if (PHP_SAPI !== 'cli') {
        $expected = (string) Settings::get('cron_token', '');
        $provided = (string) ($_GET['token'] ?? $_SERVER['HTTP_X_NXB_CRON_TOKEN'] ?? '');
        if ($expected === '' || $provided === '' || !hash_equals($expected, $provided)) {
            Logger::security('cron_unauthorized', null, (string) ($_SERVER['REMOTE_ADDR'] ?? ''), $job);
            http_response_code(403);
            echo "Forbidden\n";
            exit;
        }
    }

    // Remove an expired lock left behind by a crashed run.
    DB::run('DELETE FROM job_locks WHERE lock_name = ? AND locked_until < UTC_TIMESTAMP()', [$job]);
    try {
        DB::insert('job_locks', [
            'lock_name' => $job,
            'locked_until' => gmdate('Y-m-d H:i:s', time() + max(30, $ttlSeconds)),
            'locked_by' => (PHP_SAPI === 'cli' ? 'cli' : 'web') . ':' . (gethostname() ?: 'host') . ':' . getmypid(),
        ]);
    } catch (\PDOException $e) {
        nxb_cron_line('Skipped: another ' . $job . ' run is still active.');
        if (PHP_SAPI === 'cli') {
            exit(0);
        }
        exit;
    }

    nxb_cron_line('Starting ' . $job . '.');
}

function nxb_cron_end(): void
{
    $job = (string) ($GLOBALS['nxb_cron_job'] ?? '');
    if ($job !== '') {
        DB::run('DELETE FROM job_locks WHERE lock_name = ?', [$job]);
    }
    nxb_cron_line('Finished ' . $job . '.');
    if (PHP_SAPI === 'cli') {
        exit(0);
    }
}
