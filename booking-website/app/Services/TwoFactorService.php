<?php

declare(strict_types=1);

namespace App\Services;

use App\Core\DB;
use App\Core\Totp;

/**
 * Two-factor sign-in for staff accounts.
 *
 * The authenticator app holds the secret; the website only stores the base32
 * key so it can verify a code. Recovery codes are single-use and stored hashed.
 */
final class TwoFactorService
{
    /** How long a half-finished sign-in or an unconfirmed setup stays usable. */
    public const PENDING_TTL = 600;

    /** @param array<string, mixed> $user */
    public static function isEnabled(array $user): bool
    {
        return !empty($user['two_factor_enabled_at'])
            && trim((string) ($user['two_factor_secret'] ?? '')) !== '';
    }

    /**
     * Accepts an authenticator code or a recovery code. A recovery code is
     * removed the moment it is used.
     *
     * @param array<string, mixed> $user
     */
    public static function verify(array $user, string $code): bool
    {
        $secret = trim((string) ($user['two_factor_secret'] ?? ''));
        if ($secret !== '' && Totp::verify($secret, $code)) {
            return true;
        }
        return self::consumeRecoveryCode($user, $code);
    }

    /** @param array<string, mixed> $user */
    public static function verifyAuthenticator(array $user, string $code): bool
    {
        $secret = trim((string) ($user['two_factor_secret'] ?? ''));
        return $secret !== '' && Totp::verify($secret, $code);
    }

    /**
     * Turns 2FA on and returns the recovery codes that must be shown once.
     *
     * @return array<int, string>
     */
    public static function enable(int $userId, string $secret): array
    {
        $codes = Totp::recoveryCodes(8);
        DB::run(
            'UPDATE users SET two_factor_secret = ?, two_factor_enabled_at = UTC_TIMESTAMP(), two_factor_recovery = ? WHERE id = ?',
            [$secret, json_encode(array_map([Totp::class, 'hashRecoveryCode'], $codes)), $userId]
        );
        return $codes;
    }

    public static function disable(int $userId): void
    {
        DB::run(
            'UPDATE users SET two_factor_secret = NULL, two_factor_enabled_at = NULL, two_factor_recovery = NULL WHERE id = ?',
            [$userId]
        );
    }

    /** @return array<int, string> */
    public static function regenerateRecoveryCodes(int $userId): array
    {
        $codes = Totp::recoveryCodes(8);
        DB::run(
            'UPDATE users SET two_factor_recovery = ? WHERE id = ?',
            [json_encode(array_map([Totp::class, 'hashRecoveryCode'], $codes)), $userId]
        );
        return $codes;
    }

    /** @param array<string, mixed> $user */
    public static function recoveryCodesLeft(array $user): int
    {
        $decoded = json_decode((string) ($user['two_factor_recovery'] ?? ''), true);
        return is_array($decoded) ? count($decoded) : 0;
    }

    /** @param array<string, mixed> $user */
    private static function consumeRecoveryCode(array $user, string $code): bool
    {
        $clean = preg_replace('/[^A-Za-z0-9]/', '', $code) ?? '';
        if (strlen($clean) < 8) {
            return false;
        }
        $decoded = json_decode((string) ($user['two_factor_recovery'] ?? ''), true);
        if (!is_array($decoded) || !$decoded) {
            return false;
        }
        $input = Totp::hashRecoveryCode($clean);
        $index = null;
        foreach ($decoded as $position => $hash) {
            if (is_string($hash) && hash_equals($hash, $input)) {
                $index = $position;
                break;
            }
        }
        if ($index === null) {
            return false;
        }
        unset($decoded[$index]);
        DB::run(
            'UPDATE users SET two_factor_recovery = ? WHERE id = ?',
            [json_encode(array_values($decoded)), (int) $user['id']]
        );
        return true;
    }

    /** Id of the account that passed the password step and awaits its code. */
    public static function pendingUserId(): ?int
    {
        $id = (int) \App\Core\Session::get('2fa_user', 0);
        $at = (int) \App\Core\Session::get('2fa_at', 0);
        if ($id <= 0 || $at <= 0 || (time() - $at) > self::PENDING_TTL) {
            self::clearPendingSignIn();
            return null;
        }
        return $id;
    }

    public static function clearPendingSignIn(): void
    {
        \App\Core\Session::forget('2fa_user');
        \App\Core\Session::forget('2fa_at');
        \App\Core\Session::forget('2fa_next');
    }
}
