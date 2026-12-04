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
use App\Core\Totp;
use App\Services\TwoFactorService;

/**
 * Per-account sign-in security: authenticator-app second factor.
 */
final class SecurityController extends Controller
{
    private const SETUP_TTL = 900;

    public function index(Request $request): Response
    {
        $user = Auth::user();
        if (!$user) {
            return Response::redirect('/admin/login');
        }

        $pending = (string) Session::get('2fa_setup_secret', '');
        if ($pending !== '' && (time() - (int) Session::get('2fa_setup_at', 0)) > self::SETUP_TTL) {
            Session::forget('2fa_setup_secret');
            Session::forget('2fa_setup_at');
            $pending = '';
        }

        // Recovery codes are shown exactly once, right after they are created.
        $codes = Session::get('2fa_recovery_plain');
        $codes = is_array($codes) ? array_values(array_map('strval', $codes)) : [];
        Session::forget('2fa_recovery_plain');

        $setupUri = '';
        $qrUri = '';
        if ($pending !== '') {
            $setupUri = Totp::provisioningUri('Nexuzy', (string) $user['email'], $pending);
            // Keep the QR inside the small, well-tested size range. Most email
            // addresses fit; a very long one falls back to a compact link (the
            // account is still shown on screen and in the manual key).
            $qrUri = strlen($setupUri) <= 84
                ? $setupUri
                : 'otpauth://totp/' . rawurlencode('Nexuzy') . '?secret=' . rawurlencode($pending);
        }

        return $this->adminView('admin/security', [
            'title' => 'Sign-in security — ' . App::hotel()['name'],
            'metaDescription' => '',
            'enabled' => TwoFactorService::isEnabled($user),
            'enabledAt' => $user['two_factor_enabled_at'] ?? null,
            'pendingSecret' => $pending,
            'otpauthUri' => $setupUri,
            'qrUri' => $qrUri,
            'groupedSecret' => $pending !== '' ? Totp::groupSecret($pending) : '',
            'recoveryCodes' => $codes,
            'recoveryLeft' => TwoFactorService::recoveryCodesLeft($user),
            'active' => 'security',
        ]);
    }

    public function beginSetup(Request $request): Response
    {
        $user = Auth::user();
        if (!$user) {
            return Response::redirect('/admin/login');
        }
        if (TwoFactorService::isEnabled($user)) {
            Session::flash('error', 'Two-factor sign-in is already enabled for this account.');
            return Response::redirect('/admin/security');
        }
        Session::put('2fa_setup_secret', Totp::generateSecret());
        Session::put('2fa_setup_at', time());
        Logger::activity('security.2fa.setup_started', 'user', (int) $user['id']);
        return Response::redirect('/admin/security');
    }

    public function enable(Request $request): Response
    {
        $user = Auth::user();
        if (!$user) {
            return Response::redirect('/admin/login');
        }
        $secret = (string) Session::get('2fa_setup_secret', '');
        $startedAt = (int) Session::get('2fa_setup_at', 0);
        if ($secret === '' || (time() - $startedAt) > self::SETUP_TTL) {
            Session::forget('2fa_setup_secret');
            Session::forget('2fa_setup_at');
            Session::flash('error', 'The setup expired. Start again to get a new key.');
            return Response::redirect('/admin/security');
        }

        $code = (string) $request->input('code', '');
        if (!Totp::verify($secret, $code)) {
            Session::flash('error', 'That code did not match. Check your phone clock and try the current code.');
            return Response::redirect('/admin/security');
        }

        $codes = TwoFactorService::enable((int) $user['id'], $secret);
        Session::forget('2fa_setup_secret');
        Session::forget('2fa_setup_at');
        Session::put('2fa_recovery_plain', $codes);
        Logger::activity('security.2fa.enabled', 'user', (int) $user['id']);
        Session::flash('success', 'Two-factor sign-in is on. Save the recovery codes below — they are shown only once.');
        return Response::redirect('/admin/security');
    }

    public function disable(Request $request): Response
    {
        $user = Auth::user();
        if (!$user) {
            return Response::redirect('/admin/login');
        }
        if (!TwoFactorService::isEnabled($user)) {
            Session::flash('error', 'Two-factor sign-in is not enabled for this account.');
            return Response::redirect('/admin/security');
        }

        $key = '2fa-disable:' . (int) $user['id'];
        if (RateLimit::tooManyAttempts($key, 6, 900)) {
            Session::flash('error', 'Too many attempts. Please wait 15 minutes.');
            return Response::redirect('/admin/security');
        }

        $password = (string) $request->input('password', '');
        $code = (string) $request->input('code', '');
        $validPassword = !empty($user['password_hash']) && password_verify($password, (string) $user['password_hash']);
        if (!$validPassword || !TwoFactorService::verify($user, $code)) {
            RateLimit::hit($key, 6, 900);
            Logger::security('2fa_disable_failed', (string) $user['email'], $request->ip());
            Session::flash('error', 'Enter your password and a current authenticator code to turn two-factor sign-in off.');
            return Response::redirect('/admin/security');
        }

        RateLimit::clear($key);
        TwoFactorService::disable((int) $user['id']);
        Logger::activity('security.2fa.disabled', 'user', (int) $user['id']);
        Session::flash('success', 'Two-factor sign-in has been turned off for this account.');
        return Response::redirect('/admin/security');
    }

    public function regenerateRecovery(Request $request): Response
    {
        $user = Auth::user();
        if (!$user) {
            return Response::redirect('/admin/login');
        }
        if (!TwoFactorService::isEnabled($user)) {
            Session::flash('error', 'Enable two-factor sign-in first.');
            return Response::redirect('/admin/security');
        }

        $key = '2fa-recovery:' . (int) $user['id'];
        if (RateLimit::tooManyAttempts($key, 6, 900)) {
            Session::flash('error', 'Too many attempts. Please wait 15 minutes.');
            return Response::redirect('/admin/security');
        }
        if (!TwoFactorService::verifyAuthenticator($user, (string) $request->input('code', ''))) {
            RateLimit::hit($key, 6, 900);
            Session::flash('error', 'Enter the current code from your authenticator app.');
            return Response::redirect('/admin/security');
        }

        RateLimit::clear($key);
        Session::put('2fa_recovery_plain', TwoFactorService::regenerateRecoveryCodes((int) $user['id']));
        Logger::activity('security.2fa.recovery_regenerated', 'user', (int) $user['id']);
        Session::flash('success', 'New recovery codes created. The previous codes no longer work.');
        return Response::redirect('/admin/security');
    }
}
