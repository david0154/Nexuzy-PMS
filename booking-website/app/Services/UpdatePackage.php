<?php

declare(strict_types=1);

namespace App\Services;

use App\Core\Logger;
use App\Core\Version;

/**
 * Update package validation and staging.
 *
 * Nothing from a package is written into the live application until every entry
 * has been checked: no absolute paths, no "..", no backslashes, no symlinks, no
 * oversized or bomb-like archives, and no entry that targets a protected path.
 */
final class UpdatePackage
{
    /** Never replaced by an update, whatever the package contains. */
    public const PROTECTED_PREFIXES = [
        'config/',
        'storage/',
        'public/uploads/',
    ];

    /** Directories an update may replace. */
    public const INSTALLABLE_PREFIXES = [
        'app/',
        'resources/',
        'routes/',
        'vendor/',
        'cron/',
        'database/migrations/',
        'installer/',
        'tools/',
        'public/',
        'docs/',
    ];

    /** Single files at the project root an update may replace. */
    public const INSTALLABLE_ROOT_FILES = [
        '.htaccess',
        'version.json',
        'composer.json',
        'icon.ico',
        'logo.png',
        'logo_txt.png',
        'CHANGELOG.md',
        'README.md',
        'LICENSE',
        'SECURITY.md',
        'INSTALLATION.md',
        'API_DOCUMENTATION.md',
    ];

    /** Files the application cannot boot without. */
    public const REQUIRED_FILES = [
        'app/bootstrap.php',
        'app/Core/View.php',
        'app/Core/Config.php',
        'app/Core/Router.php',
        'public/index.php',
        'routes/web.php',
        'routes/admin.php',
        'version.json',
        'resources/views/home/index.php',
        'resources/views/admin/login.php',
        'resources/views/errors/404.php',
        'resources/views/errors/500.php',
        'resources/views/layouts/public.php',
    ];

    public const MAX_ENTRIES = 20000;
    public const MAX_UNCOMPRESSED_BYTES = 314572800; // 300 MB
    public const MAX_ENTRY_BYTES = 67108864;         // 64 MB per file

    /**
     * Opens and validates the archive without extracting anything.
     *
     * @return array{
     *   ok: bool,
     *   error?: string,
     *   meta?: array<string, mixed>,
     *   files?: array<int, string>,
     *   skipped?: array<int, string>,
     *   entries?: int,
     *   uncompressed?: int
     * }
     */
    public static function inspect(string $zipPath): array
    {
        if (!is_file($zipPath)) {
            return ['ok' => false, 'error' => 'The downloaded package is missing.'];
        }
        if (!class_exists('ZipArchive')) {
            return ['ok' => false, 'error' => 'The PHP zip extension is required to install updates. Ask your host to enable it.'];
        }

        $zip = new \ZipArchive();
        if ($zip->open($zipPath) !== true) {
            return ['ok' => false, 'error' => 'The update package is not a readable ZIP archive.'];
        }

        try {
            if ($zip->numFiles === 0) {
                return ['ok' => false, 'error' => 'The update package is empty.'];
            }
            if ($zip->numFiles > self::MAX_ENTRIES) {
                return ['ok' => false, 'error' => 'The update package contains too many files (' . $zip->numFiles . ').'];
            }

            $files = [];
            $skipped = [];
            $total = 0;

            // A release archive may store files at the root or wrap the project
            // in a single top-level folder (GitHub source archives do). Resolve
            // the wrapper once, from version.json, so a path is never guessed.
            $rawNames = [];
            for ($i = 0; $i < $zip->numFiles; $i++) {
                $stat = $zip->statIndex($i);
                if (is_array($stat)) {
                    $rawNames[] = (string) $stat['name'];
                }
            }
            $prefix = self::detectRootPrefix($rawNames);
            if ($prefix === null) {
                return ['ok' => false, 'error' => 'The update package has an ambiguous top-level folder structure.'];
            }

            for ($i = 0; $i < $zip->numFiles; $i++) {
                $stat = $zip->statIndex($i);
                if (!is_array($stat)) {
                    return ['ok' => false, 'error' => 'The update package contains a corrupt entry.'];
                }
                $name = str_replace('\\', '/', (string) $stat['name']);

                if ($name === '' || substr($name, -1) === '/') {
                    continue; // directory marker
                }

                $problem = self::pathProblem($name);
                if ($problem !== null) {
                    return ['ok' => false, 'error' => $problem . ' (' . $name . ')'];
                }

                if (self::isSymlink($zip, $i)) {
                    return ['ok' => false, 'error' => 'The update package contains a symlink: ' . $name];
                }

                $size = (int) ($stat['size'] ?? 0);
                if ($size > self::MAX_ENTRY_BYTES) {
                    return ['ok' => false, 'error' => 'The update package contains an oversized file: ' . $name];
                }
                $total += $size;
                if ($total > self::MAX_UNCOMPRESSED_BYTES) {
                    return ['ok' => false, 'error' => 'The update package expands to more than the allowed size.'];
                }

                $relative = self::relativeName($name, $prefix);
                if ($relative === null) {
                    return ['ok' => false, 'error' => 'The update package contains an entry outside its top-level folder: ' . $name];
                }
                if ($relative === '') {
                    continue;
                }

                if (self::isProtected($relative)) {
                    $skipped[] = $relative;
                    continue;
                }
                if (!self::isInstallable($relative)) {
                    $skipped[] = $relative;
                    continue;
                }
                $files[] = $relative;
            }

            $meta = self::readManifest($zip, $prefix);
            if ($meta === null) {
                return ['ok' => false, 'error' => 'The package has no valid version.json manifest.'];
            }

            $missing = [];
            $fileSet = array_flip($files);
            foreach (self::REQUIRED_FILES as $required) {
                if (!isset($fileSet[$required])) {
                    $missing[] = $required;
                }
            }
            if ($missing !== []) {
                return ['ok' => false, 'error' => 'The package is incomplete. Missing: ' . implode(', ', array_slice($missing, 0, 6)) . (count($missing) > 6 ? '…' : '')];
            }

            return [
                'ok' => true,
                'meta' => $meta,
                'files' => $files,
                'skipped' => array_values(array_unique($skipped)),
                'entries' => $zip->numFiles,
                'uncompressed' => $total,
                'top_folder' => $prefix,
            ];
        } finally {
            $zip->close();
        }
    }

    /**
     * Extracts the validated archive into a private staging directory.
     *
     * @return array{ok: bool, error?: string, files?: array<int, string>}
     */
    public static function extract(string $zipPath, string $destination, array $allowedFiles, string $prefix = ''): array
    {
        if (!class_exists('ZipArchive')) {
            return ['ok' => false, 'error' => 'The PHP zip extension is required to install updates.'];
        }
        if (!is_dir($destination) && !@mkdir($destination, 0755, true) && !is_dir($destination)) {
            return ['ok' => false, 'error' => 'Unable to create the update staging directory.'];
        }

        $zip = new \ZipArchive();
        if ($zip->open($zipPath) !== true) {
            return ['ok' => false, 'error' => 'The update package could not be opened.'];
        }

        $allowed = array_flip($allowedFiles);
        $written = [];
        try {
            for ($i = 0; $i < $zip->numFiles; $i++) {
                $stat = $zip->statIndex($i);
                if (!is_array($stat)) {
                    continue;
                }
                $name = str_replace('\\', '/', (string) $stat['name']);
                if ($name === '' || substr($name, -1) === '/') {
                    continue;
                }
                $relative = self::relativeName($name, $prefix);
                if ($relative === null || $relative === '' || !isset($allowed[$relative])) {
                    continue; // protected or not installable: never extracted
                }

                $target = $destination . '/' . $relative;
                $dir = dirname($target);
                if (!is_dir($dir) && !@mkdir($dir, 0755, true) && !is_dir($dir)) {
                    return ['ok' => false, 'error' => 'Unable to create a directory while extracting: ' . $relative];
                }

                // Stream the entry so a large file never has to sit in memory.
                $in = $zip->getStream($name);
                if ($in === false) {
                    return ['ok' => false, 'error' => 'Unable to read an entry from the package: ' . $relative];
                }
                $out = fopen($target, 'wb');
                if ($out === false) {
                    fclose($in);
                    return ['ok' => false, 'error' => 'Unable to write an extracted file: ' . $relative];
                }
                $copied = stream_copy_to_stream($in, $out);
                fclose($in);
                fclose($out);
                if ($copied === false) {
                    return ['ok' => false, 'error' => 'Extraction failed for: ' . $relative];
                }
                @chmod($target, 0644);
                $written[] = $relative;
            }
        } finally {
            $zip->close();
        }

        if ($written === []) {
            return ['ok' => false, 'error' => 'The package contained no installable files.'];
        }

        return ['ok' => true, 'files' => $written];
    }

    /**
     * Reads and validates version.json from inside the archive.
     *
     * @return array<string, mixed>|null
     */
    private static function readManifest(\ZipArchive $zip, ?string $prefix): ?array
    {
        $candidates = [];
        if ($prefix !== null && $prefix !== '') {
            $candidates[] = $prefix . '/version.json';
        }
        $candidates[] = 'version.json';

        foreach ($candidates as $candidate) {
            $raw = $zip->getFromName($candidate);
            if ($raw === false || $raw === '') {
                continue;
            }
            $decoded = json_decode($raw, true);
            if (!is_array($decoded)) {
                return null;
            }
            if (($decoded['product'] ?? '') !== Version::PRODUCT) {
                return null;
            }
            $version = (string) ($decoded['version'] ?? '');
            if (preg_match('/^[0-9]+(\.[0-9]+){1,3}([-+][A-Za-z0-9.\-]+)?$/', $version) !== 1) {
                return null;
            }
            $commit = (string) ($decoded['commit'] ?? '');
            if ($commit !== '' && $commit !== 'dev' && preg_match('/^[0-9a-f]{7,40}$/i', $commit) !== 1) {
                return null;
            }
            return $decoded;
        }

        return null;
    }

    public static function pathProblem(string $name): ?string
    {
        if (strpos($name, "\0") !== false) {
            return 'The update package contains an invalid path.';
        }
        if (str_starts_with($name, '/') || preg_match('#^[A-Za-z]:#', $name) === 1) {
            return 'The update package contains an absolute path.';
        }
        if (strpos($name, '\\') !== false) {
            return 'The update package uses backslash path separators; it was not built for Linux.';
        }
        foreach (explode('/', $name) as $segment) {
            if ($segment === '..') {
                return 'The update package attempts directory traversal.';
            }
            if ($segment === '' && $name !== '') {
                // "a//b" is harmless but unusual; collapse below.
                continue;
            }
        }
        if (preg_match('#(^|/)\.\.(/|$)#', $name) === 1) {
            return 'The update package attempts directory traversal.';
        }
        return null;
    }

    public static function isProtected(string $relative): bool
    {
        $relative = ltrim($relative, '/');
        if ($relative === 'config/config.php' || $relative === 'config/config.sample.php') {
            return true;
        }
        if ($relative === 'storage/installed.lock') {
            return true;
        }
        foreach (self::PROTECTED_PREFIXES as $prefix) {
            if (str_starts_with($relative, $prefix)) {
                return true;
            }
        }
        return false;
    }

    public static function isInstallable(string $relative): bool
    {
        $relative = ltrim($relative, '/');
        if (self::isProtected($relative)) {
            return false;
        }
        // A release ZIP may nest the project one level deeper; stripTopFolder
        // already removed exactly one folder, so anything still dotted is odd.
        if (strpos($relative, '/') === false) {
            return in_array($relative, self::INSTALLABLE_ROOT_FILES, true);
        }
        foreach (self::INSTALLABLE_PREFIXES as $prefix) {
            if (str_starts_with($relative, $prefix)) {
                return true;
            }
        }
        return false;
    }

    private static function isSymlink(\ZipArchive $zip, int $index): bool
    {
        if (!method_exists($zip, 'getExternalAttributesIndex')) {
            return false;
        }
        $opsys = 0;
        $attributes = 0;
        if ($zip->getExternalAttributesIndex($index, $opsys, $attributes) !== true) {
            return false;
        }
        // Unix mode lives in the high 16 bits; 0120000 is S_IFLNK.
        if ($opsys === \ZipArchive::OPSYS_UNIX) {
            $mode = ($attributes >> 16) & 0xF000;
            return $mode === 0120000;
        }
        return false;
    }

    public static function topFolder(string $name): ?string
    {
        $name = ltrim(str_replace('\\', '/', $name), '/');
        $pos = strpos($name, '/');
        if ($pos === false) {
            return '';
        }
        return substr($name, 0, $pos);
    }

    /**
     * Resolves the archive's wrapper folder from its version.json location.
     * Returns '' for a root-level archive, the folder name for a wrapped one,
     * and null when the layout is ambiguous.
     *
     * @param array<int, string> $names
     */
    public static function detectRootPrefix(array $names): ?string
    {
        $hasRootManifest = false;
        $wrapper = null;
        foreach ($names as $name) {
            $normalized = ltrim(str_replace('\\', '/', $name), '/');
            if ($normalized === 'version.json') {
                $hasRootManifest = true;
                continue;
            }
            if (preg_match('#^([^/]+)/version\.json$#', $normalized, $m) === 1) {
                if ($wrapper !== null && $wrapper !== $m[1]) {
                    return null;
                }
                $wrapper = $m[1];
            }
        }
        if ($hasRootManifest) {
            return '';
        }
        if ($wrapper !== null) {
            return $wrapper;
        }

        // No manifest at all: treat a single shared top folder as the wrapper so
        // inspect() can report the missing manifest clearly.
        $tops = [];
        foreach ($names as $name) {
            $normalized = ltrim(str_replace('\\', '/', $name), '/');
            $pos = strpos($normalized, '/');
            if ($pos === false) {
                return '';
            }
            $tops[substr($normalized, 0, $pos)] = true;
        }
        return count($tops) === 1 ? (string) array_key_first($tops) : null;
    }

    /**
     * Converts an archive entry name to a project-relative path for the resolved
     * wrapper. Returns null when the entry escapes the wrapper.
     */
    public static function relativeName(string $name, string $prefix): ?string
    {
        $name = ltrim(str_replace('\\', '/', $name), '/');
        if ($name === '') {
            return null;
        }
        if ($prefix === '') {
            return strpos($name, '..') === false ? $name : null;
        }
        if (!str_starts_with($name, $prefix . '/')) {
            return null;
        }
        $relative = substr($name, strlen($prefix) + 1);
        if ($relative === '' || strpos($relative, '..') !== false) {
            return null;
        }
        return $relative;
    }

    /** @return array<int, string> */
    public static function protectedPaths(): array
    {
        return ['config/config.php', 'storage/', 'storage/backups/', 'storage/private/', 'storage/logs/', 'storage/sessions/', 'storage/installed.lock', 'public/uploads/'];
    }

    public static function log(string $message, array $context = []): void
    {
        try {
            Logger::info('[updater] ' . $message, $context);
        } catch (\Throwable $e) {
            error_log('[updater] ' . $message);
        }
    }
}
