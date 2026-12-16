<?php

declare(strict_types=1);

namespace App\Controllers;

use App\Core\App;
use App\Core\Auth;
use App\Core\Config;
use App\Core\Crypto;
use App\Core\DB;
use App\Core\Request;
use App\Core\Response;
use App\Core\Session;
use App\Core\Settings;
use App\Core\View;
use App\Models\Booking;

/**
 * Shared controller helpers: view rendering, booking access control and small
 * JSON helpers. Controllers stay thin; business rules live in services.
 */
abstract class Controller
{
    /**
     * @param array<string, mixed> $data
     */
    protected function view(string $view, array $data = [], int $status = 200): Response
    {
        $response = View::render($view, array_merge($this->shared(), $data), 'layouts/public');
        return new Response($response->body(), $status, ['Content-Type' => 'text/html; charset=UTF-8']);
    }

    /**
     * @param array<string, mixed> $data
     */
    protected function adminView(string $view, array $data = [], int $status = 200): Response
    {
        $response = View::render($view, array_merge($this->shared(), $data), 'layouts/admin');
        return new Response($response->body(), $status, ['Content-Type' => 'text/html; charset=UTF-8']);
    }

    /** @return array<string, mixed> */
    protected function shared(): array
    {
        return [
            'hotel' => App::hotel(),
            'user' => Auth::user(),
            'flash' => Session::pullFlash(),
            'old' => Session::allOld(),
            'csrf' => \App\Core\Csrf::token(),
            'currentPath' => (new Request())->path(),
            'pmsStatus' => (function () {
                try {
                    return \App\Services\PmsService::connectionStatus();
                } catch (\Throwable $e) {
                    \App\Core\Logger::warning('PMS status check failed: ' . $e->getMessage());
                    return ['connected' => false, 'online' => false, 'label' => 'Unavailable', 'detail' => 'Integration status could not be loaded.', 'last_sync' => null];
                }
            })(),
            'settings' => Settings::all(),
            'isStaff' => Auth::isStaff(),
            'isAdmin' => Auth::isAdmin(),
        ];
    }

    protected function requireCustomer(string $redirect = '/login'): ?Response
    {
        if (!Auth::check()) {
            Session::setOld((new Request())->all());
            Session::flash('error', 'Please sign in to continue.');
            $next = (new Request())->path();
            return Response::redirect($redirect . ($redirect === '/login' ? '?next=' . urlencode($next) : ''));
        }
        return null;
    }

    protected function requireStaff(): ?Response
    {
        if (!Auth::isStaff()) {
            return Response::redirect('/admin/login');
        }
        return null;
    }

    protected function requireAdmin(): ?Response
    {
        if (!Auth::isAdmin()) {
            return new Response('<!doctype html><html><body style="font-family:system-ui;padding:40px"><h1>403 — Administrator access required</h1><p><a href="/admin">Back to dashboard</a></p></body></html>', 403, ['Content-Type' => 'text/html; charset=UTF-8']);
        }
        return null;
    }

    protected function json(array $data, int $status = 200): Response
    {
        return Response::json($data, $status);
    }

    protected function csrfToken(): string
    {
        return \App\Core\Csrf::token();
    }

    /**
     * A short-lived signed token that grants a guest access to one booking
     * without signing in. Used for emailed links and secure WhatsApp sharing.
     */
    protected function bookingToken(array $booking, int $ttl = 2592000): string
    {
        $payload = (int) $booking['id'] . '|' . $booking['request_reference'] . '|' . (time() + $ttl);
        $signature = substr(hash_hmac('sha256', $payload, Crypto::key()), 0, 24);
        return rtrim(strtr(base64_encode($payload . '|' . $signature), '+/', '-_'), '=');
    }

    protected function verifyBookingToken(string $token, array $booking): bool
    {
        $padded = strtr($token, '-_', '+/');
        $padded .= str_repeat('=', (4 - strlen($padded) % 4) % 4);
        $raw = base64_decode($padded, true);
        if ($raw === false) {
            return false;
        }
        $parts = explode('|', $raw);
        if (count($parts) !== 4) {
            return false;
        }
        [$id, $reference, $expires, $signature] = $parts;
        if ((int) $id !== (int) $booking['id'] || $reference !== $booking['request_reference']) {
            return false;
        }
        if ((int) $expires < time()) {
            return false;
        }
        $expected = substr(hash_hmac('sha256', $id . '|' . $reference . '|' . $expires, Crypto::key()), 0, 24);
        return hash_equals($expected, $signature);
    }

    /**
     * Authorises access to a booking for the signed-in customer, hotel staff, or
     * the holder of a valid signed guest token.
     */
    protected function canAccessBooking(array $booking, ?string $token = null): bool
    {
        if (Auth::isStaff()) {
            return true;
        }
        $user = Auth::user();
        $verifiedEmail = $user && !empty($user['email_verified_at']);
        if ($user && ((int) ($booking['customer_id'] ?? 0) === (int) $user['id']
            || ($verifiedEmail && strcasecmp((string) $booking['guest_email'], (string) $user['email']) === 0))) {
            return true;
        }
        if ($token !== null && $token !== '' && $this->verifyBookingToken($token, $booking)) {
            return true;
        }
        // A guest who has just created the booking keeps access for this session.
        $recent = Session::get('guest_bookings', []);
        if (is_array($recent) && in_array((int) $booking['id'], array_map('intval', $recent), true)) {
            return true;
        }
        return false;
    }

    /** @return array<string, mixed>|null */
    protected function bookingByReference(string $reference): ?array
    {
        return DB::fetch(
            'SELECT b.*, rt.name AS room_type_name, rt.slug AS room_type_slug, rt.cover_image, rt.tax_rate, rt.pms_room_type_id
             FROM bookings b JOIN room_types rt ON rt.id = b.room_type_id
             WHERE b.request_reference = ? OR b.booking_number = ? LIMIT 1',
            [$reference, $reference]
        );
    }

    /**
     * @return array<string, mixed>
     */
    protected function commonData(): array
    {
        $navRooms = [];
        $footerPages = [];
        try {
            // One menu entry per category: repeated PMS imports can leave
            // historical duplicate rows behind, which used to show every room
            // twice in the navigation.
            $navRooms = DB::fetchAll(
                'SELECT rt.name, rt.slug FROM room_types rt
                 WHERE rt.is_active = 1
                   AND (rt.pms_room_type_id IS NULL OR rt.id = (
                       SELECT MIN(duplicate.id) FROM room_types duplicate
                       WHERE duplicate.is_active = 1 AND duplicate.pms_room_type_id = rt.pms_room_type_id
                   ))
                 ORDER BY rt.sort_order ASC LIMIT 6'
            );
        } catch (\Throwable $e) {
            \App\Core\Logger::warning('navRooms query failed: ' . $e->getMessage());
        }
        try {
            $footerPages = DB::fetchAll('SELECT slug, title FROM pages WHERE is_published = 1 AND show_in_footer = 1 ORDER BY sort_order ASC');
        } catch (\Throwable $e) {
            \App\Core\Logger::warning('footerPages query failed: ' . $e->getMessage());
        }
        return [
            'hotel' => App::hotel(),
            'navRooms' => $navRooms,
            'footerPages' => $footerPages,
            'pmsConnected' => (bool) Settings::get('app_url', '') || false,
        ];
    }
}
