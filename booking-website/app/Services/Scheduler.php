<?php

declare(strict_types=1);

namespace App\Services;

use App\Core\App;
use App\Core\DB;
use App\Core\Logger;
use App\Core\Settings;

/**
 * Background jobs without a cron entry.
 *
 * Shared hosting often has no scheduled task, which left queued email and
 * expired booking requests untouched forever. After a web request has been
 * answered this scheduler runs the cheap recurring jobs at most once a minute.
 * The cron scripts stay available: when the host has a real cron, both paths
 * share the same `job_locks` row, so work never runs twice.
 */
final class Scheduler
{
    /** Seconds between two automatic runs. */
    public const INTERVAL = 60;

    private const LOCK = 'scheduler';

    /** Called after the response has been sent. Never lets a failure reach a guest. */
    public static function tick(): void
    {
        try {
            if (PHP_SAPI === 'cli' || !App::isInstalled()) {
                return;
            }
            // Always on. Nothing has to be enabled in the panel: as long as the
            // site is being visited, queued mail and expired requests are handled.
            $last = (string) Settings::get('scheduler_last_run', '');
            if ($last !== '' && strtotime($last . ' UTC') > time() - self::INTERVAL) {
                return;
            }
            self::run();
        } catch (\Throwable $e) {
            self::recordError($e->getMessage());
            Logger::warning('Automatic background job skipped: ' . $e->getMessage());
        }
    }

    /**
     * A site updated by copying a ZIP over an older install can lack the lock
     * table; without it every automatic run aborted silently, which looked like
     * "the cron never started".
     */
    private static function ensureSchema(): void
    {
        try {
            DB::run('CREATE TABLE IF NOT EXISTS job_locks (
                lock_name VARCHAR(80) NOT NULL,
                locked_until DATETIME NOT NULL,
                locked_by VARCHAR(80) NOT NULL,
                acquired_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
                PRIMARY KEY (lock_name)
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci');
        } catch (\Throwable $e) {
            Logger::warning('Background job lock table unavailable: ' . $e->getMessage());
        }
    }

    /** Remembers why an automatic run did nothing, so the panel can show it. */
    private static function recordError(string $message): void
    {
        try {
            Settings::setMany([
                'scheduler_last_attempt' => gmdate('Y-m-d H:i:s'),
                'scheduler_last_error' => mb_substr($message, 0, 500),
            ]);
        } catch (\Throwable $e) {
            // Settings itself is unavailable; the log line is all that is left.
        }
    }

    /**
     * Runs the recurring jobs now and records the result.
     *
     * @return array<string, mixed>
     */
    public static function run(): array
    {
        self::ensureSchema();
        Settings::set('scheduler_last_attempt', gmdate('Y-m-d H:i:s'));
        DB::run('DELETE FROM job_locks WHERE lock_name = ? AND locked_until < UTC_TIMESTAMP()', [self::LOCK]);
        try {
            DB::insert('job_locks', [
                'lock_name' => self::LOCK,
                'locked_until' => gmdate('Y-m-d H:i:s', time() + 180),
                'locked_by' => 'scheduler:' . (gethostname() ?: 'host') . ':' . getmypid(),
            ]);
        } catch (\PDOException $e) {
            // Another request is already running the jobs.
            return [];
        }

        $results = [];
        try {
            $results['emails_sent'] = MailService::sendQueued(10);
        } catch (\Throwable $e) {
            $results['emails_error'] = $e->getMessage();
            Logger::warning('Queued email job failed: ' . $e->getMessage());
        }
        try {
            $results['holds_released'] = AvailabilityService::expireHolds();
        } catch (\Throwable $e) {
            $results['holds_error'] = $e->getMessage();
            Logger::warning('Hold cleanup failed: ' . $e->getMessage());
        }
        try {
            $results['bookings_expired'] = BookingService::expireDue(50);
        } catch (\Throwable $e) {
            $results['expiry_error'] = $e->getMessage();
            Logger::warning('Booking expiry job failed: ' . $e->getMessage());
        }
        try {
            $results['ratelimit_files_removed'] = \App\Core\RateLimit::cleanup();
        } catch (\Throwable $e) {
            Logger::warning('Rate-limit cleanup failed: ' . $e->getMessage());
        }
        try {
            // Replay protection only needs recent nonces; older rows are dead
            // weight that would eventually slow every signed PMS request.
            $results['pms_nonces_removed'] = DB::run(
                'DELETE FROM pms_nonces WHERE created_at < DATE_SUB(UTC_TIMESTAMP(), INTERVAL 2 DAY)'
            )->rowCount();
        } catch (\Throwable $e) {
            Logger::warning('PMS nonce cleanup failed: ' . $e->getMessage());
        }

        try {
            Settings::setMany([
                'scheduler_last_run' => gmdate('Y-m-d H:i:s'),
                'scheduler_last_result' => json_encode($results, JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE),
                'scheduler_last_error' => isset($results['emails_error']) ? (string) $results['emails_error'] : '',
            ]);
        } catch (\Throwable $e) {
            Logger::warning('Background job result could not be saved: ' . $e->getMessage());
        }

        DB::run('DELETE FROM job_locks WHERE lock_name = ?', [self::LOCK]);

        try {
            DiagnosticsAgent::tick();
        } catch (\Throwable $e) {
            Logger::warning('Diagnostics tick skipped: ' . $e->getMessage());
        }

        return $results;
    }

    /** @return array{last_run: ?string, last_attempt: ?string, last_result: array<string, mixed>, last_error: ?string, enabled: bool} */
    public static function status(): array
    {
        $decoded = json_decode((string) Settings::get('scheduler_last_result', ''), true);
        return [
            'last_run' => (string) Settings::get('scheduler_last_run', '') ?: null,
            'last_attempt' => (string) Settings::get('scheduler_last_attempt', '') ?: null,
            'last_result' => is_array($decoded) ? $decoded : [],
            'last_error' => (string) Settings::get('scheduler_last_error', '') ?: null,
            'enabled' => true,
        ];
    }
}
