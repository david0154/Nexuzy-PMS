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
            if (!Settings::bool('scheduler_enabled', true)) {
                return;
            }
            $last = (string) Settings::get('scheduler_last_run', '');
            if ($last !== '' && strtotime($last . ' UTC') > time() - self::INTERVAL) {
                return;
            }
            self::run();
        } catch (\Throwable $e) {
            Logger::warning('Automatic background job skipped: ' . $e->getMessage());
        }
    }

    /**
     * Runs the recurring jobs now and records the result.
     *
     * @return array<string, mixed>
     */
    public static function run(): array
    {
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
            Settings::setMany([
                'scheduler_last_run' => gmdate('Y-m-d H:i:s'),
                'scheduler_last_result' => json_encode($results, JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE),
            ]);
        } catch (\Throwable $e) {
            Logger::warning('Background job result could not be saved: ' . $e->getMessage());
        }

        DB::run('DELETE FROM job_locks WHERE lock_name = ?', [self::LOCK]);
        return $results;
    }

    /** @return array{last_run: ?string, last_result: array<string, mixed>, enabled: bool} */
    public static function status(): array
    {
        $decoded = json_decode((string) Settings::get('scheduler_last_result', ''), true);
        return [
            'last_run' => (string) Settings::get('scheduler_last_run', '') ?: null,
            'last_result' => is_array($decoded) ? $decoded : [],
            'enabled' => Settings::bool('scheduler_enabled', true),
        ];
    }
}
