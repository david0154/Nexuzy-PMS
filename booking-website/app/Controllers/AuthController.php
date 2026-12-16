<?php

declare(strict_types=1);

namespace App\Controllers;

use App\Core\App;
use App\Core\Auth;
use App\Core\Crypto;
use App\Core\DB;
use App\Core\Logger;
use App\Core\RateLimit;
use App\Core\Request;
use App\Core\Response;
use App\Core\Session;
use App\Core\Settings;
use App\Core\Validator;
use App\Services\GoogleService;
use App\Services\MailService;

final class AuthController extends Controller
{
    public function loginForm(Request $request): Response
    {
        return $this->view('auth/login', [
            'title' => 'Sign in — ' . App::hotel()['name'],
            'metaDescription' => 'Sign in to manage your bookings.',
            'robots' => 'noindex, nofollow',
            'next' => (string) $request->query('next', ''),
            'googleEnabled' => GoogleService::enabled(),
            'bodyClass' => 'page-auth',
        ]);
    }

    public function login(Request $request): Response
    {
        $email = strtolower(trim((string) $request->input('email', '')));
        $password = (string) $request->input('password', '');
        $next = (string) $request->input('next', '');

        $key = 'login:' . $request->ip() . ':' . $email;
        $emailKey = 'login-email:' . ($email !== '' ? $email : 'unknown');
        $ipLimited = RateLimit::tooManyAttempts($key, 6, 600);
        $emailLimited = RateLimit::tooManyAttempts($emailKey, 12, 600);
        if ($ipLimited || $emailLimited) {
            Logger::security('login_rate_limited', $email, $request->ip());
            Session::flash('error', 'Too many sign-in attempts. Please wait a few minutes and try again.');
            return Response::redirect('/login');
        }

        $user = Auth::validateCredentials($email, $password);
        if (!$user) {
            Logger::security('login_failed', $email, $request->ip());
            Session::flash('error', 'Those details do not match an active account.');
            return Response::redirect('/login' . ($next !== '' ? '?next=' . urlencode($next) : ''));
        }

        // Staff and admin accounts must never sign in through the public guest
        // form: the admin area enforces its own second factor. Sending them to
        // /admin/login keeps the 2FA challenge in the only flow that has one.
        if (in_array((string) ($user['role'] ?? 'customer'), ['admin', 'manager', 'staff'], true)) {
            Logger::security('login_staff_public_form', $email, $request->ip(), $user['role']);
            Session::flash('error', 'Staff accounts sign in from the hotel dashboard, where the second factor is required.');
            return Response::redirect('/admin/login');
        }

        Auth::login($user, $request->boolean('remember'));
        RateLimit::clear($key);
        RateLimit::clear($emailKey);
        Logger::security('login_success', $email, $request->ip(), $user['role']);

        return Response::redirect($this->safeNext($next, '/my-bookings'));
    }

    public function registerForm(Request $request): Response
    {
        return $this->view('auth/register', [
            'title' => 'Create an account — ' . App::hotel()['name'],
            'metaDescription' => 'Create an account to manage your bookings.',
            'robots' => 'noindex, nofollow',
            'googleEnabled' => GoogleService::enabled(),
            'bodyClass' => 'page-auth',
        ]);
    }

    public function register(Request $request): Response
    {
        $key = 'register:' . $request->ip();
        if (RateLimit::tooManyAttempts($key, 5, 3600)) {
            Session::flash('error', 'Too many sign-up attempts. Please try again later.');
            return Response::redirect('/register');
        }

        $validator = Validator::make($request->all(), [
            'name' => 'required|min:2|max:160',
            'email' => 'required|email|max:190',
            'phone' => 'nullable|phone',
            'password' => 'required|password|confirmed',
            'terms' => 'accepted',
        ], ['terms' => 'terms of use']);

        if ($validator->fails()) {
            Session::setOld($request->all());
            Session::flash('error', $validator->firstError() ?? 'Please check the form.');
            return Response::redirect('/register');
        }

        $email = strtolower(trim((string) $request->input('email')));
        if (DB::value('SELECT id FROM users WHERE email = ?', [$email])) {
            Session::flash('error', 'An account with that email already exists. Please sign in instead.');
            return Response::redirect('/login');
        }

        $id = DB::insert('users', [
            'name' => trim((string) $request->input('name')),
            'email' => $email,
            'phone' => trim((string) $request->input('phone', '')) ?: null,
            'password_hash' => Auth::hashPassword((string) $request->input('password')),
            'role' => 'customer',
            'is_active' => 1,
        ]);

        $user = DB::fetch('SELECT * FROM users WHERE id = ?', [$id]);
        if ($user) {
            Auth::login($user, false);
            MailService::queue('welcome', $email, []);
            MailService::queue('verify_email', $email, ['verify_url' => $this->verificationUrl($user)]);
        }
        Session::clearOld();
        Session::flash('success', 'Welcome! Your account is ready. We have emailed a verification link.');
        return Response::redirect('/my-bookings');
    }

    public function logout(Request $request): Response
    {
        Auth::logout();
        Session::flash('success', 'You have been signed out.');
        return Response::redirect('/');
    }

    public function forgotForm(Request $request): Response
    {
        return $this->view('auth/forgot', [
            'title' => 'Reset your password — ' . App::hotel()['name'],
            'metaDescription' => '',
            'robots' => 'noindex, nofollow',
            'bodyClass' => 'page-auth',
        ]);
    }

    public function forgot(Request $request): Response
    {
        $email = strtolower(trim((string) $request->input('email', '')));
        $key = 'forgot:' . $request->ip();
        if (RateLimit::tooManyAttempts($key, 5, 900)) {
            Session::flash('error', 'Too many reset requests. Please try again later.');
            return Response::redirect('/forgot-password');
        }
        if (filter_var($email, FILTER_VALIDATE_EMAIL)) {
            $user = DB::fetch('SELECT * FROM users WHERE email = ? AND is_active = 1', [$email]);
            if ($user) {
                $token = bin2hex(random_bytes(32));
                DB::insert('password_resets', [
                    'email' => $email,
                    'token_hash' => hash('sha256', $token),
                    'expires_at' => gmdate('Y-m-d H:i:s', time() + 3600),
                ]);
                MailService::queue('password_reset', $email, [
                    'reset_url' => url('reset-password/' . $token),
                ]);
                Logger::security('password_reset_requested', $email, $request->ip());
            }
        }
        Session::flash('success', 'If an account exists for that email, a reset link is on its way.');
        return Response::redirect('/forgot-password');
    }

    public function resetForm(Request $request, string $token): Response
    {
        $reset = $this->validReset($token);
        if (!$reset) {
            Session::flash('error', 'That reset link is invalid or has expired.');
            return Response::redirect('/forgot-password');
        }
        return $this->view('auth/reset', [
            'title' => 'Choose a new password — ' . App::hotel()['name'],
            'metaDescription' => '',
            'robots' => 'noindex, nofollow',
            'token' => $token,
            'email' => $reset['email'],
            'bodyClass' => 'page-auth',
        ]);
    }

    public function reset(Request $request): Response
    {
        $token = (string) $request->input('token', '');
        $reset = $this->validReset($token);
        if (!$reset) {
            Session::flash('error', 'That reset link is invalid or has expired.');
            return Response::redirect('/forgot-password');
        }
        $validator = Validator::make($request->all(), [
            'password' => 'required|password|confirmed',
        ]);
        if ($validator->fails()) {
            Session::flash('error', $validator->firstError() ?? 'Choose a stronger password.');
            return Response::redirect('/reset-password/' . urlencode($token));
        }

        DB::run('UPDATE users SET password_hash = ?, updated_at = UTC_TIMESTAMP() WHERE email = ?', [
            Auth::hashPassword((string) $request->input('password')),
            $reset['email'],
        ]);
        DB::run('UPDATE password_resets SET used_at = UTC_TIMESTAMP() WHERE id = ?', [$reset['id']]);
        Auth::invalidateSessionsByEmail((string) $reset['email']);
        Logger::security('password_reset_completed', $reset['email'], $request->ip());
        Session::flash('success', 'Your password has been changed. Please sign in.');
        return Response::redirect('/login');
    }

    public function verifyEmail(Request $request, string $token): Response
    {
        $padded = strtr($token, '-_', '+/');
        $padded .= str_repeat('=', (4 - strlen($padded) % 4) % 4);
        $raw = base64_decode($padded, true);
        if ($raw === false) {
            Session::flash('error', 'That verification link is invalid.');
            return Response::redirect('/');
        }
        $parts = explode('|', $raw);
        if (count($parts) !== 4) {
            Session::flash('error', 'That verification link is invalid.');
            return Response::redirect('/');
        }
        [$id, $email, $expires, $signature] = $parts;
        $expected = substr(hash_hmac('sha256', $id . '|' . $email . '|' . $expires, Crypto::key()), 0, 32);
        if (!hash_equals($expected, $signature) || (int) $expires < time()) {
            Session::flash('error', 'That verification link has expired. Sign in and request a new one.');
            return Response::redirect('/');
        }
        DB::run('UPDATE users SET email_verified_at = UTC_TIMESTAMP() WHERE id = ? AND email = ?', [(int) $id, $email]);
        Session::flash('success', 'Your email address is verified. Thank you.');
        return Response::redirect(Auth::check() ? '/my-bookings' : '/login');
    }

    public function googleRedirect(Request $request): Response
    {
        if (!GoogleService::enabled()) {
            Session::flash('error', 'Google sign-in is not enabled for this hotel.');
            return Response::redirect('/login');
        }
        $state = bin2hex(random_bytes(24));
        Session::put('google_state', $state);
        Session::put('google_next', $this->safeNext((string) $request->query('next', '/my-bookings'), '/my-bookings'));
        return Response::redirect(GoogleService::authorizationUrl($state));
    }

    public function googleCallback(Request $request): Response
    {
        $state = (string) $request->query('state', '');
        $expected = (string) Session::get('google_state', '');
        Session::forget('google_state');
        if ($expected === '' || !hash_equals($expected, $state)) {
            Session::flash('error', 'The Google sign-in request could not be verified. Please try again.');
            return Response::redirect('/login');
        }
        $error = (string) $request->query('error', '');
        if ($error !== '') {
            Session::flash('error', 'Google sign-in was cancelled.');
            return Response::redirect('/login');
        }
        $code = (string) $request->query('code', '');
        if ($code === '') {
            Session::flash('error', 'Google did not return an authorisation code.');
            return Response::redirect('/login');
        }

        $result = GoogleService::exchangeCode($code);
        if (!$result['ok']) {
            Logger::warning('Google login failed: ' . ($result['error'] ?? ''));
            Session::flash('error', 'Google sign-in failed. ' . ($result['error'] ?? ''));
            return Response::redirect('/login');
        }
        $profile = $result['profile'];
        $user = Auth::findOrCreateOauthUser('google', (string) $profile['sub'], (string) $profile['email'], (string) $profile['name']);
        if (in_array((string) ($user['role'] ?? 'customer'), ['admin', 'manager', 'staff'], true)) {
            // Google can never grant a staff role to a customer account, and a
            // staff account linked to Google must still use the admin login so
            // the second factor is enforced.
            Logger::security('google_login_staff_denied', (string) $profile['email'], $request->ip(), $user['role']);
            Session::flash('error', 'Staff accounts sign in from the hotel dashboard, where the second factor is required.');
            return Response::redirect('/admin/login');
        }
        Auth::login($user, false);
        Session::flash('success', 'Signed in with Google.');
        $next = (string) Session::get('google_next', '/my-bookings');
        Session::forget('google_next');
        return Response::redirect($this->safeNext($next, '/my-bookings'));
    }

    /**
     * Only local paths are allowed after sign-in. A path with a second slash,
     * a backslash, control characters or a scheme is rejected.
     */
    private function safeNext(string $target, string $fallback): string
    {
        $target = trim($target);
        if ($target === '' || $target[0] !== '/') {
            return $fallback;
        }
        if (str_starts_with($target, '//') || strpos($target, '\\\\') !== false
            || preg_match('/[\x00-\x1F\x7F]/', $target) === 1
            || preg_match('#^/[a-zA-Z][a-zA-Z0-9+.-]*:#', $target) === 1) {
            return $fallback;
        }
        return $target;
    }

    private function verificationUrl(array $user): string
    {
        $payload = (int) $user['id'] . '|' . $user['email'] . '|' . (time() + 86400);
        $signature = substr(hash_hmac('sha256', $payload, Crypto::key()), 0, 32);
        $token = rtrim(strtr(base64_encode($payload . '|' . $signature), '+/', '-_'), '=');
        return url('verify-email/' . $token);
    }

    /** @return array<string, mixed>|null */
    private function validReset(string $token): ?array
    {
        if ($token === '') {
            return null;
        }
        return DB::fetch(
            'SELECT * FROM password_resets WHERE token_hash = ? AND used_at IS NULL AND expires_at > UTC_TIMESTAMP() ORDER BY id DESC LIMIT 1',
            [hash('sha256', $token)]
        );
    }
}
