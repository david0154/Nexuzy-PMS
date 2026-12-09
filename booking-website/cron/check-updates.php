<?php
/**
 * Checks the official GitHub repository for a newer Nexuzy Booking release and
 * notifies the hotel administrator. It never downloads or installs anything:
 * installation always requires an administrator's explicit action in the panel.
 *
 * cPanel: every 6 hours — php /path/to/cron/check-updates.php
 * Web:    /cron/check-updates.php?token=YOUR_CRON_TOKEN
 */

declare(strict_types=1);

require __DIR__ . '/_bootstrap.php';

use App\Core\DB;
use App\Core\Logger;
use App\Core\Settings;
use App\Services\MailService;
use App\Services\UpdateService;

nxb_cron_begin('check-updates', 180);

try {
    $result = UpdateService::check();
    nxb_cron_line($result['message']);

    if (!$result['ok']) {
        nxb_cron_fail('Update check failed: ' . $result['message']);
    }

    if (!empty($result['available'])) {
        $detail = (array) ($result['detail'] ?? []);
        nxb_cron_line(sprintf(
            'Update %s available on the %s channel (installed %s, %s commit(s) behind).',
            (string) ($detail['latest_version'] ?? ''),
            (string) ($detail['channel'] ?? 'stable'),
            (string) ($detail['installed_version'] ?? ''),
            (string) ($detail['commits_behind'] ?? 0)
        ));

        Logger::activity('update.available', 'update', null, [
            'version' => (string) ($detail['latest_version'] ?? ''),
            'channel' => (string) ($detail['channel'] ?? 'stable'),
        ]);

        // Notify at most once every 12 hours, and never fail the cron run
        // because SMTP is unavailable on this host.
        $notifiedAt = (string) Settings::get('update_notified_at', '');
        $shouldNotify = $notifiedAt === '' || (time() - (int) strtotime($notifiedAt . ' UTC')) > 43200;
        if ($shouldNotify) {
            $recipient = (string) Settings::get('hotel_email', '');
            if ($recipient === '') {
                try {
                    $recipient = (string) DB::value(
                        "SELECT email FROM users WHERE role = 'admin' AND is_active = 1 ORDER BY id ASC LIMIT 1"
                    );
                } catch (\Throwable $e) {
                    $recipient = '';
                }
            }
            if ($recipient !== '' && filter_var($recipient, FILTER_VALIDATE_EMAIL)) {
                try {
                    $hotel = (string) Settings::get('hotel_name', 'your hotel');
                    $html = '<p>A newer version of Nexuzy Booking is available for <strong>' . htmlspecialchars($hotel, ENT_QUOTES) . '</strong>.</p>'
                        . '<p><strong>Installed:</strong> ' . htmlspecialchars((string) ($detail['installed_version'] ?? ''), ENT_QUOTES) . '<br>'
                        . '<strong>Available:</strong> ' . htmlspecialchars((string) ($detail['latest_version'] ?? ''), ENT_QUOTES) . '</p>'
                        . '<p>Sign in to the admin panel and open <strong>System → Software updates</strong> to review the release notes and install it.</p>'
                        . '<p>Nothing is installed automatically.</p>';
                    $send = MailService::deliver($recipient, 'Nexuzy Booking update available (v' . (string) ($detail['latest_version'] ?? '') . ')', $html);
                    nxb_cron_line('Notification email: ' . (!empty($send['ok']) ? 'sent' : 'not sent (' . (string) ($send['error'] ?? 'unknown') . ')'));
                } catch (\Throwable $e) {
                    nxb_cron_line('Notification email failed: ' . $e->getMessage());
                }
            }
            Settings::set('update_notified_at', gmdate('Y-m-d H:i:s'));
        }
    }

    nxb_cron_end();
} catch (\Throwable $e) {
    nxb_cron_fail('Update check failed: ' . $e->getMessage());
}
