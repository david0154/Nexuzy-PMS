<?php

declare(strict_types=1);

namespace App\Core;

use App\Services\MailService;

/**
 * Customer and administrator authentication.
 *
 * Staff roles are admin, manager and staff. Customers are role=customer and
 * can never inherit staff permissions, whatever the login method.
 */
final class Auth
{
    private static ?array $user = null;
    private static bool $resolved = false;

    public const REMEMBER_COOKIE = 'nxb_remember';

    /** @return array<string, mixed>|null */
    public static function user(): ?array
    {
        if (self::$resolved) {
            return self::$user;
        }
        self::$resolved = true;

        $id = Session::get('user_id');
        if (!$id) {
            self::$user = self::fromRememberCookie();
            return self::$user;
        }

        $row = DB::fetch('SELECT * FROM users WHERE id = ? AND is_active = 1', [(int) $id]);
        if (!$row) {
            Session::forget('user_id');
            Session::forget('session_version');
            self::$user = null;
            return null;
        }
        $sessionVersion = (int) Session::get('session_version', 0);
        if ($sessionVersion !== (int) ($row['session_version'] ?? 1)) {
            Session::forget('user_id');
            Session::forget('session_version');
            self::clearRememberCookie();
            self::$user = null;
            return null;
        }
        self::$user = $row;
        return self::$user;
    }

    public static function check(): bool
    {
        return self::user() !== null;
    }

    public static function id(): ?int
    {
        $user = self::user();
        return $user ? (int) $user['id'] : null;
    }

    public static function role(): string
    {
        $user = self::user();
        return $user ? (string) $user['role'] : 'guest';
    }

    public static function isStaff(): bool
    {
        return in_array(self::role(), ['admin', 'manager', 'staff'], true);
    }

    public static function isAdmin(): bool
    {
        return self::role() === 'admin';
    }

    public static function canManage(): bool
    {
        return in_array(self::role(), ['admin', 'manager'], true);
    }

    /**
     * Verifies credentials without starting a session.
     */
    public static function validateCredentials(string $email, string $password): ?array
    {
        $user = DB::fetch('SELECT * FROM users WHERE email = ? AND is_active = 1', [strtolower(trim($email))]);
        if (!$user || empty($user['password_hash'])) {
            return null;
        }
        if (!password_verify($password, (string) $user['password_hash'])) {
            return null;
        }
        if (password_needs_rehash((string) $user['password_hash'], PASSWORD_DEFAULT)) {
            DB::run('UPDATE users SET password_hash = ? WHERE id = ?', [
                password_hash($password, PASSWORD_DEFAULT),
                $user['id'],
            ]);
        }
        return $user;
    }

    public static function login(array $user, bool $remember = false): void
    {
        Session::regenerate();
        Session::put('user_id', (int) $user['id']);
        Session::put('session_version', (int) ($user['session_version'] ?? 1));
        Session::put('auth_time', time());
        self::$user = $user;
        self::$resolved = true;
        DB::run('UPDATE users SET last_login_at = UTC_TIMESTAMP() WHERE id = ?', [$user['id']]);

        // Remember-me restores a session without a second factor, so it is
        // never issued for staff or admin accounts.
        if ($remember && !in_array((string) ($user['role'] ?? 'customer'), ['admin', 'manager', 'staff'], true)) {
            self::issueRememberToken((int) $user['id']);
        }
    }

    public static function logout(): void
    {
        if (self::id()) {
            DB::run('DELETE FROM sessions WHERE user_id = ? AND ip_address = ?', [self::id(), (new Request())->ip()]);
        }
        self::clearRememberCookie();
        Session::destroy();
        self::$user = null;
        self::$resolved = true;
    }

    public static function hashPassword(string $password): string
    {
        return password_hash($password, PASSWORD_DEFAULT);
    }

    private static function issueRememberToken(int $userId): void
    {
        $token = bin2hex(random_bytes(32));
        $id = bin2hex(random_bytes(16));
        $expires = (new \DateTimeImmutable('+30 days', new \DateTimeZone('UTC')))->format('Y-m-d H:i:s');
        $request = new Request();
        DB::insert('sessions', [
            'id' => substr($id, 0, 64),
            'user_id' => $userId,
            'token_hash' => hash('sha256', $token),
            'ip_address' => $request->ip(),
            'user_agent' => $request->userAgent(),
            'expires_at' => $expires,
        ]);
        $secure = $request->isSecure();
        setcookie(self::REMEMBER_COOKIE, $id . ':' . $token, [
            'expires' => time() + 30 * 86400,
            'path' => '/',
            'secure' => $secure,
            'httponly' => true,
            'samesite' => 'Lax',
        ]);
    }

    /** @return array<string, mixed>|null */
    private static function fromRememberCookie(): ?array
    {
        $cookie = $_COOKIE[self::REMEMBER_COOKIE] ?? '';
        if (!is_string($cookie) || strpos($cookie, ':') === false) {
            return null;
        }
        [$id, $token] = explode(':', $cookie, 2);
        $session = DB::fetch(
            'SELECT * FROM sessions WHERE id = ? AND expires_at > UTC_TIMESTAMP()',
            [substr($id, 0, 64)]
        );
        if (!$session || !hash_equals($session['token_hash'], hash('sha256', $token))) {
            return null;
        }
        $user = DB::fetch('SELECT * FROM users WHERE id = ? AND is_active = 1', [(int) $session['user_id']]);
        if (!$user) {
            return null;
        }
        // A remember-me cookie can never restore a staff session: that would
        // skip the admin second factor. Drop the token and stay signed out.
        if (in_array((string) ($user['role'] ?? 'customer'), ['admin', 'manager', 'staff'], true)) {
            DB::run('DELETE FROM sessions WHERE id = ?', [substr($id, 0, 64)]);
            self::clearRememberCookie();
            return null;
        }
        Session::put('user_id', (int) $user['id']);
        Session::put('session_version', (int) ($user['session_version'] ?? 1));
        return $user;
    }

    public static function clearRememberCookie(): void
    {
        if (isset($_COOKIE[self::REMEMBER_COOKIE])) {
            setcookie(self::REMEMBER_COOKIE, '', [
                'expires' => time() - 3600,
                'path' => '/',
                'httponly' => true,
                'samesite' => 'Lax',
            ]);
        }
    }

    /**
     * Ends every session and remember-me token for a user. Bumping the session
     * version invalidates all existing logins even when a session row survives.
     */
    public static function invalidateSessions(int $userId, bool $keepCurrent = false): void
    {
        DB::run('UPDATE users SET session_version = session_version + 1, updated_at = UTC_TIMESTAMP() WHERE id = ?', [$userId]);
        DB::run('DELETE FROM sessions WHERE user_id = ?', [$userId]);
        if ($keepCurrent && self::id() === $userId) {
            $version = (int) DB::value('SELECT session_version FROM users WHERE id = ?', [$userId]);
            Session::put('session_version', $version > 0 ? $version : 1);
        } elseif (self::id() === $userId) {
            self::clearRememberCookie();
        }
    }

    public static function invalidateSessionsByEmail(string $email): void
    {
        $id = DB::value('SELECT id FROM users WHERE email = ?', [strtolower(trim($email))]);
        if ($id) {
            self::invalidateSessions((int) $id);
        }
    }

    /**
     * Finds or creates a customer account for a Google identity.
     */
    public static function findOrCreateOauthUser(string $provider, string $providerId, string $email, string $name): array
    {
        $email = strtolower(trim($email));
        $account = DB::fetch(
            'SELECT user_id FROM oauth_accounts WHERE provider = ? AND provider_user_id = ?',
            [$provider, $providerId]
        );
        if ($account) {
            $user = DB::fetch('SELECT * FROM users WHERE id = ? AND is_active = 1', [(int) $account['user_id']]);
            if ($user) {
                return $user;
            }
        }

        $user = DB::fetch('SELECT * FROM users WHERE email = ?', [$email]);
        if (!$user) {
            $id = DB::insert('users', [
                'name' => $name !== '' ? $name : explode('@', $email)[0],
                'email' => $email,
                'role' => 'customer',
                'is_active' => 1,
                'email_verified_at' => gmdate('Y-m-d H:i:s'),
            ]);
            $user = DB::fetch('SELECT * FROM users WHERE id = ?', [$id]);
        } elseif (empty($user['email_verified_at'])) {
            // An unverified password account must not keep a password or an
            // active session when Google proves ownership of the same email.
            DB::run(
                'UPDATE users SET password_hash = NULL, email_verified_at = UTC_TIMESTAMP(),
                 session_version = session_version + 1, updated_at = UTC_TIMESTAMP() WHERE id = ?',
                [(int) $user['id']]
            );
            DB::run('DELETE FROM sessions WHERE user_id = ?', [(int) $user['id']]);
            self::clearRememberCookie();
            $user = DB::fetch('SELECT * FROM users WHERE id = ?', [(int) $user['id']]);
        }

        $exists = DB::value(
            'SELECT id FROM oauth_accounts WHERE provider = ? AND provider_user_id = ?',
            [$provider, $providerId]
        );
        if (!$exists) {
            DB::insert('oauth_accounts', [
                'user_id' => (int) $user['id'],
                'provider' => $provider,
                'provider_user_id' => $providerId,
                'email' => $email,
            ]);
        }
        return $user;
    }

    public static function requireStaffOrRedirect(): ?Response
    {
        if (!self::isStaff()) {
            Session::flash('error', 'Please sign in to the staff area.');
            return Response::redirect('/admin/login');
        }
        return null;
    }
}
