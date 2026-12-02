<?php

declare(strict_types=1);

namespace App\Core;

/**
 * Symmetric encryption (AES-256-GCM) for credentials that must be replayed to
 * a third party, plus token and HMAC helpers.
 *
 * The application master key lives only in config/config.php (outside the public
 * document root on a proper cPanel layout) and never in the database or in any
 * frontend asset.
 */
final class Crypto
{
    public static function key(): string
    {
        $key = (string) Config::get('app.key', '');
        if ($key === '') {
            throw new \RuntimeException('Application key is missing. Re-run the installer.');
        }
        $raw = base64_decode($key, true);
        if ($raw === false) {
            $raw = $key;
        }
        return hash('sha256', $raw, true);
    }

    public static function encrypt(string $plaintext): string
    {
        $iv = random_bytes(12);
        $tag = '';
        $ciphertext = openssl_encrypt($plaintext, 'aes-256-gcm', self::key(), OPENSSL_RAW_DATA, $iv, $tag, '', 16);
        if ($ciphertext === false) {
            throw new \RuntimeException('Unable to encrypt value.');
        }
        return base64_encode($iv . $tag . $ciphertext);
    }

    public static function decrypt(string $payload): ?string
    {
        $raw = base64_decode($payload, true);
        if ($raw === false || strlen($raw) < 29) {
            return null;
        }
        $iv = substr($raw, 0, 12);
        $tag = substr($raw, 12, 16);
        $ciphertext = substr($raw, 28);
        $plaintext = openssl_decrypt($ciphertext, 'aes-256-gcm', self::key(), OPENSSL_RAW_DATA, $iv, $tag);
        return $plaintext === false ? null : $plaintext;
    }

    public static function randomToken(int $bytes = 32): string
    {
        return rtrim(strtr(base64_encode(random_bytes($bytes)), '+/', '-_'), '=');
    }

    public static function randomHex(int $bytes = 32): string
    {
        return bin2hex(random_bytes($bytes));
    }

    public static function hash(string $value): string
    {
        return hash('sha256', $value);
    }

    public static function uuid(): string
    {
        $data = random_bytes(16);
        $data[6] = chr((ord($data[6]) & 0x0f) | 0x40);
        $data[8] = chr((ord($data[8]) & 0x3f) | 0x80);
        return vsprintf('%s%s-%s-%s-%s-%s%s%s', str_split(bin2hex($data), 4));
    }

    public static function hmac(string $data, string $secret): string
    {
        return hash_hmac('sha256', $data, $secret);
    }

    public static function safeEquals(string $known, string $given): bool
    {
        return hash_equals($known, $given);
    }

    /**
     * Generates a fresh application master key for the installer.
     */
    public static function generateAppKey(): string
    {
        return base64_encode(random_bytes(32));
    }
}
