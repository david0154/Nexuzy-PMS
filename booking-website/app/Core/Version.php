<?php

declare(strict_types=1);

namespace App\Core;

/**
 * Build/version manifest (version.json at the project root).
 *
 * The manifest is written by tools/build-release.ps1 (and by the GitHub Actions
 * release workflow) so the packaged commit is recorded. Nothing here trusts a
 * hardcoded string alone: the constant is only a fallback for a stripped tree.
 */
final class Version
{
    public const PRODUCT = 'Nexuzy Booking';
    public const DEFAULT_REPOSITORY = 'david0154/nexuzy-booking';

    /** @var array<string, mixed>|null */
    private static ?array $manifest = null;

    /** @return array<string, mixed> */
    public static function all(): array
    {
        if (self::$manifest !== null) {
            return self::$manifest;
        }
        self::$manifest = [
            'product' => self::PRODUCT,
            'version' => defined('NXB_VERSION') ? (string) NXB_VERSION : '0.0.0',
            'channel' => 'stable',
            'commit' => defined('NXB_COMMIT') ? (string) NXB_COMMIT : '',
            'minimum_php' => '8.2',
            'repository' => self::DEFAULT_REPOSITORY,
        ];

        $file = self::file();
        if (!is_file($file)) {
            return self::$manifest;
        }
        $raw = @file_get_contents($file);
        if ($raw === false || $raw === '') {
            return self::$manifest;
        }
        $decoded = json_decode($raw, true);
        if (!is_array($decoded)) {
            Log::warnManifest('version.json is not valid JSON');
            return self::$manifest;
        }
        foreach (['product', 'version', 'channel', 'commit', 'minimum_php', 'repository'] as $key) {
            if (isset($decoded[$key]) && is_scalar($decoded[$key]) && (string) $decoded[$key] !== '') {
                self::$manifest[$key] = (string) $decoded[$key];
            }
        }
        if (isset($decoded['built_at'])) {
            self::$manifest['built_at'] = $decoded['built_at'];
        }

        return self::$manifest;
    }

    public static function file(): string
    {
        return NXB_ROOT . '/version.json';
    }

    public static function current(): string
    {
        return (string) (self::all()['version'] ?? '0.0.0');
    }

    public static function commit(): string
    {
        return trim((string) (self::all()['commit'] ?? ''));
    }

    public static function minimumPhp(): string
    {
        return (string) (self::all()['minimum_php'] ?? '8.2');
    }

    public static function repository(): string
    {
        $repo = trim((string) (self::all()['repository'] ?? ''));
        // Only a plain owner/name pair is accepted; the updater never takes a
        // repository from a request.
        if (preg_match('#^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$#', $repo) === 1) {
            return $repo;
        }
        return self::DEFAULT_REPOSITORY;
    }

    /** Re-reads version.json, e.g. immediately after an update is installed. */
    public static function refresh(): void
    {
        self::$manifest = null;
    }

    /**
     * True when $candidate is a newer release than the installed version.
     * Tags may carry a leading "v".
     */
    public static function isNewer(string $candidate, ?string $installed = null): bool
    {
        $candidate = ltrim(trim($candidate), 'vV');
        $installed = ltrim(trim($installed ?? self::current()), 'vV');
        if ($candidate === '') {
            return false;
        }
        if ($installed === '') {
            return true;
        }
        if (preg_match('/^[0-9]+(\.[0-9]+)*/', $candidate, $a) !== 1
            || preg_match('/^[0-9]+(\.[0-9]+)*/', $installed, $b) !== 1) {
            return $candidate !== $installed;
        }
        return version_compare($a[0], $b[0], '>');
    }
}

/**
 * Tiny helper so the manifest loader can warn without depending on the DB-backed
 * Logger during very early boot.
 */
final class Log
{
    public static function warnManifest(string $message): void
    {
        error_log('[VERSION] ' . $message);
    }
}
