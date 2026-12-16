<?php

declare(strict_types=1);

namespace App\Controllers\Admin;

use App\Controllers\Controller;
use App\Core\App;
use App\Core\Auth;
use App\Core\DB;
use App\Core\Logger;
use App\Core\RateLimit;
use App\Core\Request;
use App\Core\Response;
use App\Core\Session;
use App\Models\Booking;
use App\Services\PmsService;
use App\Services\TwoFactorService;

final class DashboardController extends Controller
{
    public function loginForm(Request $request): Response
    {
        if (Auth::isStaff()) {
            return Response::redirect('/admin');
        }
        return $this->view('admin/login', [
            'title' => 'Staff sign in — ' . App::hotel()['name'],
            'metaDescription' => '',
            'robots' => 'noindex, nofollow',
            'bodyClass' => 'page-admin-login',
        ]);
    }

    public function login(Request $request): Response
    {
        $email = strtolower(trim((string) $request->input('email', '')));
        $password = (string) $request->input('password', '');
        $key = 'admin-login:' . $request->ip() . ':' . $email;
        $emailKey = 'admin-login-email:' . ($email !== '' ? $email : 'unknown');
        $ipLimited = RateLimit::tooManyAttempts($key, 6, 900);
        $emailLimited = RateLimit::tooManyAttempts($emailKey, 10, 900);

        if ($ipLimited || $emailLimited) {
            Logger::security('admin_login_rate_limited', $email, $request->ip());
            Session::flash('error', 'Too many attempts. Please wait 15 minutes.');
            return Response::redirect('/admin/login');
        }

        $user = Auth::validateCredentials($email, $password);
        if (!$user || !in_array($user['role'], ['admin', 'manager', 'staff'], true)) {
            Logger::security('admin_login_failed', $email, $request->ip());
            Session::flash('error', 'Those credentials do not match an active staff account.');
            return Response::redirect('/admin/login');
        }

        $next = $this->safeAdminNext((string) $request->input('next', ''));

        if (TwoFactorService::isEnabled($user)) {
            // The password is correct, but no session is started until the
            // authenticator code is verified.
            Session::regenerate();
            Session::put('2fa_user', (int) $user['id']);
            Session::put('2fa_at', time());
            Session::put('2fa_next', $next);
            Logger::security('admin_login_2fa_challenge', $email, $request->ip());
            return Response::redirect('/admin/login/2fa');
        }

        Auth::login($user, false);
        RateLimit::clear($key);
        RateLimit::clear($emailKey);
        Logger::security('admin_login_success', $email, $request->ip(), $user['role']);
        Session::flash('success', 'Welcome back, ' . $user['name'] . '.');

        return Response::redirect($next);
    }

    public function twoFactorForm(Request $request): Response
    {
        if (Auth::isStaff()) {
            return Response::redirect('/admin');
        }
        $userId = TwoFactorService::pendingUserId();
        if ($userId === null) {
            return Response::redirect('/admin/login');
        }
        $account = DB::fetch('SELECT email FROM users WHERE id = ?', [$userId]);
        return $this->view('admin/login-2fa', [
            'title' => 'Two-step verification — ' . App::hotel()['name'],
            'metaDescription' => '',
            'robots' => 'noindex, nofollow',
            'bodyClass' => 'page-admin-login',
            'account' => $account ? (string) $account['email'] : '',
        ]);
    }

    public function verifyTwoFactor(Request $request): Response
    {
        if (Auth::isStaff()) {
            return Response::redirect('/admin');
        }
        $userId = TwoFactorService::pendingUserId();
        if ($userId === null) {
            Session::flash('error', 'Your sign-in expired. Please enter your password again.');
            return Response::redirect('/admin/login');
        }

        $key = 'admin-2fa:' . $request->ip() . ':' . $userId;
        if (RateLimit::tooManyAttempts($key, 6, 900)) {
            Logger::security('admin_2fa_rate_limited', (string) $userId, $request->ip());
            Session::flash('error', 'Too many codes entered. Please wait 15 minutes.');
            return Response::redirect('/admin/login/2fa');
        }

        $user = DB::fetch('SELECT * FROM users WHERE id = ? AND is_active = 1', [$userId]);
        $validRole = $user && in_array($user['role'], ['admin', 'manager', 'staff'], true);
        if (!$user || !$validRole || !TwoFactorService::verify($user, (string) $request->input('code', ''))) {
            RateLimit::hit($key, 6, 900);
            Logger::security('admin_2fa_failed', (string) $userId, $request->ip());
            Session::flash('error', 'That code is not valid. Enter the current code, or one of your recovery codes.');
            return Response::redirect('/admin/login/2fa');
        }

        $next = (string) Session::get('2fa_next', '/admin');
        TwoFactorService::clearPendingSignIn();
        RateLimit::clear($key);
        RateLimit::clear('admin-login:' . $request->ip() . ':' . strtolower((string) $user['email']));
        RateLimit::clear('admin-login-email:' . strtolower((string) $user['email']));
        Auth::login($user, false);
        Logger::security('admin_login_success', (string) $user['email'], $request->ip(), $user['role'] . '+2fa');
        Session::flash('success', 'Welcome back, ' . $user['name'] . '.');

        return Response::redirect($this->safeAdminNext($next));
    }

    private function safeAdminNext(string $target): string
    {
        $target = trim($target);
        if ($target === '/admin' || str_starts_with($target, '/admin/')) {
            if (strpos($target, '\\\\') === false && preg_match('/[\x00-\x1F\x7F]/', $target) !== 1) {
                return $target;
            }
        }
        return '/admin';
    }

    public function logout(Request $request): Response
    {
        Auth::logout();
        Session::flash('success', 'You have been signed out.');
        return Response::redirect('/admin/login');
    }

    public function index(Request $request): Response
    {
        if (!Auth::isStaff()) {
            return Response::redirect('/admin/login');
        }
        $stats = Booking::dashboardStats();
        $today = App::today();

        $arrivals = DB::fetchAll(
            "SELECT b.*, rt.name AS room_type_name FROM bookings b JOIN room_types rt ON rt.id = b.room_type_id
             WHERE b.check_in = ? AND b.status IN ('CONFIRMED','PARTIALLY_PAID','BALANCE_DUE','PAID')
             ORDER BY b.guest_name ASC LIMIT 12",
            [$today]
        );
        $recent = DB::fetchAll(
            'SELECT b.*, rt.name AS room_type_name FROM bookings b JOIN room_types rt ON rt.id = b.room_type_id
             ORDER BY b.created_at DESC LIMIT 10'
        );
        $needsAction = DB::fetchAll(
            "SELECT b.*, rt.name AS room_type_name FROM bookings b JOIN room_types rt ON rt.id = b.room_type_id
             WHERE b.status IN ('PENDING_HOTEL_CONFIRMATION','RECONCILIATION_REQUIRED','REFUND_PENDING','CANCEL_REQUESTED')
             ORDER BY b.created_at ASC LIMIT 10"
        );

        $weekRevenue = (float) DB::value(
            "SELECT COALESCE(SUM(amount),0) FROM payments WHERE status = 'paid' AND paid_at >= DATE_SUB(UTC_TIMESTAMP(), INTERVAL 7 DAY)"
        );

        return $this->adminView('admin/dashboard', [
            'title' => 'Dashboard — ' . App::hotel()['name'],
            'metaDescription' => '',
            'stats' => $stats,
            'arrivals' => $arrivals,
            'recent' => $recent,
            'needsAction' => $needsAction,
            'weekRevenue' => $weekRevenue,
            'pms' => PmsService::connectionStatus(),
            'queue' => PmsService::queueSummary(),
            'active' => 'dashboard',
        ]);
    }
}
