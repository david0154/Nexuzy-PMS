<?php

declare(strict_types=1);

namespace App\Core;

/**
 * Application helpers shared by controllers, views and services.
 */
final class App
{
    private static ?array $hotel = null;

    /** @return array<string, mixed> */
    public static function hotel(): array
    {
        if (self::$hotel !== null) {
            return self::$hotel;
        }
        try {
            $row = DB::fetch('SELECT * FROM hotels ORDER BY id ASC LIMIT 1');
        } catch (\Throwable $e) {
            $row = null;
        }
        self::$hotel = $row ?: [
            'name' => (string) Config::get('app.name', 'Nexuzy Booking'),
            'tagline' => 'A calm, comfortable stay — book direct with us.',
            'city' => '',
            'phone' => '',
            'email' => '',
            'currency_code' => 'INR',
            'currency_symbol' => '₹',
            'timezone' => (string) Config::get('app.timezone', 'Asia/Kolkata'),
            'checkin_time' => '14:00',
            'checkout_time' => '11:00',
        ];
        return self::$hotel;
    }

    public static function forgetHotel(): void
    {
        self::$hotel = null;
    }

    public static function timezone(): \DateTimeZone
    {
        $tz = (string) (self::hotel()['timezone'] ?? Config::get('app.timezone', 'Asia/Kolkata'));
        try {
            return new \DateTimeZone($tz);
        } catch (\Throwable $e) {
            return new \DateTimeZone('Asia/Kolkata');
        }
    }

    public static function today(): string
    {
        return (new \DateTimeImmutable('now', self::timezone()))->format('Y-m-d');
    }

    public static function utcNow(): string
    {
        return gmdate('Y-m-d H:i:s');
    }

    /**
     * Converts a hotel-local date/time string to UTC for storage.
     */
    public static function toUtc(string $localDateTime): string
    {
        try {
            $date = new \DateTimeImmutable($localDateTime, self::timezone());
            return $date->setTimezone(new \DateTimeZone('UTC'))->format('Y-m-d H:i:s');
        } catch (\Throwable $e) {
            return gmdate('Y-m-d H:i:s');
        }
    }

    public static function nights(string $checkIn, string $checkOut): int
    {
        try {
            $in = new \DateTimeImmutable($checkIn);
            $out = new \DateTimeImmutable($checkOut);
            $nights = (int) $in->diff($out)->days;
            return max(0, $nights);
        } catch (\Throwable $e) {
            return 0;
        }
    }

    public static function image(?string $path, string $fallback = 'assets/img/room-deluxe.jpg'): string
    {
        $path = trim((string) $path);
        if ($path === '') {
            return asset($fallback);
        }
        if (preg_match('#^https?://#i', $path)) {
            return $path;
        }
        if (strpos($path, 'uploads/') === 0) {
            return url($path);
        }
        return asset(ltrim($path, '/'));
    }

    public static function isInstalled(): bool
    {
        return is_file(NXB_ROOT . '/config/config.php')
            && is_file(NXB_STORAGE . '/installed.lock');
    }

    public static function maintenanceMode(): bool
    {
        try {
            return Settings::bool('maintenance_mode', false);
        } catch (\Throwable $e) {
            return false;
        }
    }

    public static function baseUrl(): string
    {
        $configured = rtrim((string) Config::get('app.url', ''), '/');
        if ($configured !== '') {
            return $configured;
        }
        return self::detectedBaseUrl();
    }

    /**
     * The URL the request actually arrived on, so the admin API screen can show
     * the hotel's real website address without hard-coding it. Honours the
     * X-Forwarded-* headers used by cPanel, Cloudflare and shared proxies.
     */
    public static function detectedBaseUrl(): string
    {
        $scheme = (!empty($_SERVER['HTTPS']) && $_SERVER['HTTPS'] !== 'off') ? 'https' : 'http';
        $forwardedProto = strtolower(trim((string) strtok((string) ($_SERVER['HTTP_X_FORWARDED_PROTO'] ?? ''), ',')));
        if (in_array($forwardedProto, ['http', 'https'], true)) {
            $scheme = $forwardedProto;
        }

        $host = trim((string) strtok((string) ($_SERVER['HTTP_X_FORWARDED_HOST'] ?? ($_SERVER['HTTP_HOST'] ?? 'localhost')), ','));
        if (!preg_match('/^[A-Za-z0-9.\-]+(:\d{1,5})?$/', $host)) {
            $host = 'localhost';
        }
        return $scheme . '://' . $host;
    }
}
