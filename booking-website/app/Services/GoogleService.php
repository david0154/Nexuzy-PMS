<?php

declare(strict_types=1);

namespace App\Services;

use App\Core\Crypto;
use App\Core\Logger;
use App\Core\Settings;

/**
 * Google OAuth 2.0 for customer sign-in. Each hotel configures its own Google
 * Cloud project; no Nexuzy-operated client is involved.
 */
final class GoogleService
{
    private const AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
    private const TOKEN_URL = 'https://oauth2.googleapis.com/token';
    private const USERINFO_URL = 'https://openidconnect.googleapis.com/v1/userinfo';

    public static function enabled(): bool
    {
        return Settings::bool('google_login_enabled', false)
            && self::clientId() !== ''
            && self::clientSecret() !== '';
    }

    public static function clientId(): string
    {
        return trim((string) Settings::get('google_client_id', ''));
    }

    public static function clientSecret(): string
    {
        $encrypted = (string) Settings::get('google_client_secret', '');
        return $encrypted !== '' ? (Crypto::decrypt($encrypted) ?? '') : '';
    }

    public static function hasSecret(): bool
    {
        return (string) Settings::get('google_client_secret', '') !== '';
    }

    public static function redirectUri(): string
    {
        $configured = trim((string) Settings::get('google_redirect_uri', ''));
        return $configured !== '' ? $configured : url('auth/google/callback');
    }

    public static function authorizationUrl(string $state): string
    {
        $params = [
            'client_id' => self::clientId(),
            'redirect_uri' => self::redirectUri(),
            'response_type' => 'code',
            'scope' => 'openid email profile',
            'state' => $state,
            'access_type' => 'online',
            'prompt' => 'select_account',
            'include_granted_scopes' => 'true',
        ];
        return self::AUTH_URL . '?' . http_build_query($params, '', '&', PHP_QUERY_RFC3986);
    }

    /**
     * Exchanges the authorization code and returns the verified identity.
     *
     * @return array{ok: bool, profile?: array<string, mixed>, error?: string}
     */
    public static function exchangeCode(string $code): array
    {
        $response = self::post(self::TOKEN_URL, [
            'code' => $code,
            'client_id' => self::clientId(),
            'client_secret' => self::clientSecret(),
            'redirect_uri' => self::redirectUri(),
            'grant_type' => 'authorization_code',
        ]);
        if (!$response['ok']) {
            return ['ok' => false, 'error' => $response['error']];
        }
        $token = $response['data']['access_token'] ?? null;
        if (!$token) {
            return ['ok' => false, 'error' => 'Google did not return an access token.'];
        }

        $userInfo = self::get(self::USERINFO_URL, (string) $token);
        if (!$userInfo['ok']) {
            return ['ok' => false, 'error' => $userInfo['error']];
        }
        $data = $userInfo['data'];
        if (empty($data['sub']) || empty($data['email'])) {
            return ['ok' => false, 'error' => 'Google did not return a verified email address.'];
        }
        if (isset($data['email_verified']) && $data['email_verified'] !== true && $data['email_verified'] !== 'true') {
            return ['ok' => false, 'error' => 'Your Google email address is not verified.'];
        }
        return ['ok' => true, 'profile' => [
            'sub' => (string) $data['sub'],
            'email' => strtolower((string) $data['email']),
            'name' => (string) ($data['name'] ?? ''),
            'picture' => (string) ($data['picture'] ?? ''),
        ]];
    }

    public static function testCredentials(): array
    {
        if (self::clientId() === '' || self::clientSecret() === '') {
            return ['ok' => false, 'error' => 'Enter the Client ID and Client Secret first.'];
        }
        // A token request with an intentionally invalid code proves the client
        // credentials format and network reachability without needing a user.
        $response = self::post(self::TOKEN_URL, [
            'code' => 'nexuzy-connection-test',
            'client_id' => self::clientId(),
            'client_secret' => self::clientSecret(),
            'redirect_uri' => self::redirectUri(),
            'grant_type' => 'authorization_code',
        ]);
        if ($response['ok']) {
            return ['ok' => true, 'message' => 'Google OAuth endpoint reachable.'];
        }
        if (strpos(strtolower($response['error']), 'invalid_grant') !== false
            || strpos(strtolower($response['error']), 'invalid_request') !== false) {
            return ['ok' => true, 'message' => 'Google accepted the client credentials; the test code was rejected as expected.'];
        }
        return ['ok' => false, 'error' => $response['error']];
    }

    /**
     * @return array{ok: bool, data?: array<string, mixed>, error?: string}
     */
    private static function post(string $url, array $fields): array
    {
        $ch = curl_init($url);
        curl_setopt_array($ch, [
            CURLOPT_RETURNTRANSFER => true,
            CURLOPT_POST => true,
            CURLOPT_POSTFIELDS => http_build_query($fields),
            CURLOPT_HTTPHEADER => ['Content-Type: application/x-www-form-urlencoded', 'Accept: application/json'],
            CURLOPT_CONNECTTIMEOUT => 10,
            CURLOPT_TIMEOUT => 20,
            CURLOPT_SSL_VERIFYPEER => true,
            CURLOPT_SSL_VERIFYHOST => 2,
        ]);
        $body = curl_exec($ch);
        $status = (int) curl_getinfo($ch, CURLINFO_HTTP_CODE);
        $error = curl_error($ch);
        curl_close($ch);

        if ($body === false) {
            Logger::error('Google token request failed', ['error' => $error]);
            return ['ok' => false, 'error' => 'Could not reach Google. Check the server internet connection.'];
        }
        $data = json_decode((string) $body, true) ?: [];
        if ($status >= 400) {
            $message = $data['error_description'] ?? $data['error'] ?? 'Google rejected the request.';
            return ['ok' => false, 'error' => (string) $message];
        }
        return ['ok' => true, 'data' => $data];
    }

    /** @return array{ok: bool, data?: array<string, mixed>, error?: string} */
    private static function get(string $url, string $accessToken): array
    {
        $ch = curl_init($url);
        curl_setopt_array($ch, [
            CURLOPT_RETURNTRANSFER => true,
            CURLOPT_HTTPHEADER => ['Authorization: Bearer ' . $accessToken, 'Accept: application/json'],
            CURLOPT_CONNECTTIMEOUT => 10,
            CURLOPT_TIMEOUT => 20,
            CURLOPT_SSL_VERIFYPEER => true,
            CURLOPT_SSL_VERIFYHOST => 2,
        ]);
        $body = curl_exec($ch);
        $status = (int) curl_getinfo($ch, CURLINFO_HTTP_CODE);
        curl_close($ch);
        if ($body === false || $status >= 400) {
            return ['ok' => false, 'error' => 'Could not read your Google profile.'];
        }
        return ['ok' => true, 'data' => json_decode((string) $body, true) ?: []];
    }
}
