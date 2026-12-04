<?php

declare(strict_types=1);

namespace App\Core;

/**
 * Time-based one-time passwords (RFC 6238), compatible with Google
 * Authenticator, Microsoft Authenticator, Authy, 1Password and any other
 * standard authenticator app.
 *
 * The shared secret is stored base32 encoded, exactly as the app expects it,
 * and codes are checked with a one-step window on either side to tolerate a
 * slightly wrong phone clock.
 */
final class Totp
{
    private const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
    public const PERIOD = 30;
    public const DIGITS = 6;
    public const WINDOW = 1;

    public static function generateSecret(int $bytes = 20): string
    {
        return self::base32Encode(random_bytes($bytes));
    }

    public static function base32Encode(string $raw): string
    {
        if ($raw === '') {
            return '';
        }
        $bits = '';
        foreach (str_split($raw) as $char) {
            $bits .= str_pad(decbin(ord($char)), 8, '0', STR_PAD_LEFT);
        }
        $encoded = '';
        foreach (str_split($bits, 5) as $chunk) {
            $encoded .= self::ALPHABET[bindec(str_pad($chunk, 5, '0', STR_PAD_RIGHT))];
        }
        return $encoded;
    }

    public static function base32Decode(string $encoded): string
    {
        $clean = strtoupper(preg_replace('/[^A-Za-z2-7]/', '', $encoded) ?? '');
        if ($clean === '') {
            return '';
        }
        $bits = '';
        foreach (str_split($clean) as $char) {
            $index = strpos(self::ALPHABET, $char);
            if ($index === false) {
                return '';
            }
            $bits .= str_pad(decbin($index), 5, '0', STR_PAD_LEFT);
        }
        $raw = '';
        foreach (str_split($bits, 8) as $byte) {
            if (strlen($byte) < 8) {
                break;
            }
            $raw .= chr(bindec($byte));
        }
        return $raw;
    }

    /** Strips spaces and dashes so a code can be pasted the way apps show it. */
    public static function normalize(string $code): string
    {
        return preg_replace('/[^0-9]/', '', $code) ?? '';
    }

    public static function code(string $secret, ?int $timeSlice = null, int $digits = self::DIGITS): string
    {
        $key = self::base32Decode($secret);
        if ($key === '') {
            return '';
        }
        $slice = $timeSlice ?? intdiv(time(), self::PERIOD);
        $binary = pack('N2', ($slice >> 32) & 0xFFFFFFFF, $slice & 0xFFFFFFFF);
        $hash = hash_hmac('sha1', $binary, $key, true);
        $offset = ord(substr($hash, -1)) & 0x0F;
        $value = ((ord($hash[$offset]) & 0x7F) << 24)
            | ((ord($hash[$offset + 1]) & 0xFF) << 16)
            | ((ord($hash[$offset + 2]) & 0xFF) << 8)
            | (ord($hash[$offset + 3]) & 0xFF);
        return str_pad((string) ($value % (10 ** $digits)), $digits, '0', STR_PAD_LEFT);
    }

    public static function verify(string $secret, string $code, ?int $time = null, int $window = self::WINDOW, int $digits = self::DIGITS): bool
    {
        $code = self::normalize($code);
        if (strlen($code) !== $digits || $secret === '') {
            return false;
        }
        $slice = intdiv($time ?? time(), self::PERIOD);
        for ($offset = -$window; $offset <= $window; $offset++) {
            $expected = self::code($secret, $slice + $offset, $digits);
            if ($expected !== '' && hash_equals($expected, $code)) {
                return true;
            }
        }
        return false;
    }

    /** The otpauth:// URI an authenticator app reads from a QR code or link. */
    public static function provisioningUri(string $issuer, string $account, string $secret): string
    {
        $label = rawurlencode($issuer) . ':' . rawurlencode($account);
        // Only the two parameters an app cannot infer are written. SHA1, 6
        // digits and a 30-second period are the documented defaults, and
        // leaving them out keeps the URI short enough to fit in a QR code.
        return 'otpauth://totp/' . $label . '?' . http_build_query([
            'secret' => $secret,
            'issuer' => $issuer,
        ], '', '&', PHP_QUERY_RFC3986);
    }

    /** Groups the secret in fours so it can be typed into an app by hand. */
    public static function groupSecret(string $secret): string
    {
        return implode(' ', str_split(strtoupper($secret), 4));
    }

    /** @return array<int, string> */
    public static function recoveryCodes(int $count = 8): array
    {
        $codes = [];
        for ($i = 0; $i < $count; $i++) {
            $codes[] = implode('-', str_split(strtoupper(bin2hex(random_bytes(8))), 4));
        }
        return $codes;
    }

    public static function hashRecoveryCode(string $code): string
    {
        $clean = strtoupper(preg_replace('/[^A-Za-z0-9]/', '', $code) ?? '');
        return hash('sha256', $clean);
    }
}
