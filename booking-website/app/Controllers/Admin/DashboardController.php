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

        if (RateLimit::tooManyAttempts($key, 6, 900)) {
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

        Auth::login($user, false);
        RateLimit::clear($key);
        Logger::security('admin_login_success', $email, $request->ip(), $user['role']);
        Session::flash('success', 'Welcome back, ' . $user['name'] . '.');

        $next = (string) $request->input('next', '');
        return Response::redirect($next !== '' && strpos($next, '/admin') === 0 ? $next : '/admin');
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
