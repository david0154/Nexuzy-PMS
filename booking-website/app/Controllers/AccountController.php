<?php

declare(strict_types=1);

namespace App\Controllers;

use App\Core\App;
use App\Core\Auth;
use App\Core\DB;
use App\Core\Request;
use App\Core\Response;
use App\Core\Session;
use App\Core\Validator;

final class AccountController extends Controller
{
    public function index(Request $request): Response
    {
        $user = Auth::user();
        if (!$user) {
            return Response::redirect('/login');
        }

        $verified = !empty($user['email_verified_at']);
        $bookings = DB::fetchAll(
            'SELECT b.*, rt.name AS room_type_name, rt.cover_image
             FROM bookings b JOIN room_types rt ON rt.id = b.room_type_id
             WHERE b.customer_id = ?' . ($verified ? ' OR b.guest_email = ?' : '') . '
             ORDER BY b.created_at DESC LIMIT 100',
            $verified ? [(int) $user['id'], strtolower((string) $user['email'])] : [(int) $user['id']]
        );

        // Attach a signed guest token so the customer can open documents without
        // relying on a session-only check.
        foreach ($bookings as &$booking) {
            $booking['access_token'] = $this->bookingToken($booking);
        }
        unset($booking);

        $stats = [
            'total' => count($bookings),
            'upcoming' => 0,
            'completed' => 0,
            'cancelled' => 0,
        ];
        $today = App::today();
        foreach ($bookings as $booking) {
            if (in_array($booking['status'], ['CONFIRMED', 'PARTIALLY_PAID', 'BALANCE_DUE', 'PAID'], true) && $booking['check_in'] >= $today) {
                $stats['upcoming']++;
            } elseif (in_array($booking['status'], ['CANCELLED', 'EXPIRED', 'REJECTED', 'REFUNDED'], true)) {
                $stats['cancelled']++;
            } elseif ($booking['check_out'] < $today && $booking['status'] !== 'EXPIRED') {
                $stats['completed']++;
            }
        }

        return $this->view('account/index', [
            'title' => 'My bookings — ' . App::hotel()['name'],
            'metaDescription' => '',
            'robots' => 'noindex, nofollow',
            'bookings' => $bookings,
            'stats' => $stats,
            'bodyClass' => 'page-account',
        ]);
    }

    public function profile(Request $request): Response
    {
        $user = Auth::user();
        if (!$user) {
            return Response::redirect('/login');
        }
        $verified = !empty($user['email_verified_at']);
        return $this->view('account/profile', [
            'title' => 'My profile — ' . App::hotel()['name'],
            'metaDescription' => '',
            'robots' => 'noindex, nofollow',
            'verified' => $verified,
            'bodyClass' => 'page-account',
        ]);
    }

    public function updateProfile(Request $request): Response
    {
        $user = Auth::user();
        if (!$user) {
            return Response::redirect('/login');
        }
        $validator = Validator::make($request->all(), [
            'name' => 'required|min:2|max:160',
            'phone' => 'nullable|phone',
        ]);
        if ($validator->fails()) {
            Session::flash('error', $validator->firstError() ?? 'Check your details.');
            return Response::redirect('/my-bookings/profile');
        }
        DB::run('UPDATE users SET name = ?, phone = ?, updated_at = UTC_TIMESTAMP() WHERE id = ?', [
            trim((string) $request->input('name')),
            trim((string) $request->input('phone', '')) ?: null,
            (int) $user['id'],
        ]);
        Session::flash('success', 'Your profile has been updated.');
        return Response::redirect('/my-bookings/profile');
    }

    public function changePassword(Request $request): Response
    {
        $user = Auth::user();
        if (!$user) {
            return Response::redirect('/login');
        }
        $current = (string) $request->input('current_password', '');
        if (!password_verify($current, (string) $user['password_hash'])) {
            Session::flash('error', 'Your current password is not correct.');
            return Response::redirect('/my-bookings/profile');
        }
        $validator = Validator::make($request->all(), ['password' => 'required|password|confirmed']);
        if ($validator->fails()) {
            Session::flash('error', $validator->firstError() ?? 'Choose a stronger password.');
            return Response::redirect('/my-bookings/profile');
        }
        DB::run('UPDATE users SET password_hash = ?, updated_at = UTC_TIMESTAMP() WHERE id = ?', [
            Auth::hashPassword((string) $request->input('password')),
            (int) $user['id'],
        ]);
        Auth::invalidateSessions((int) $user['id'], true);
        Session::flash('success', 'Your password has been changed.');
        return Response::redirect('/my-bookings/profile');
    }
}
