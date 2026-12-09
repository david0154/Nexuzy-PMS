<?php
/**
 * Nexuzy Booking — deployment validation.
 *
 * Usage:
 *   php tools/validate-deployment.php [extracted_dir] [zip_path]
 *
 * With no arguments it validates the current project tree. When a ZIP path is
 * given it inspects the archive's RAW entry names first and then extracts it to
 * a temp folder and validates the extracted tree (case-sensitive paths).
 *
 * Command line only: this script must never be reachable over HTTP.
 */

declare(strict_types=1);

if (PHP_SAPI !== 'cli') {
    http_response_code(403);
    header('Content-Type: text/plain; charset=UTF-8');
    exit('Forbidden');
}

$root = dirname(__DIR__);

$extracted = $argv[1] ?? null;
$zipPath = $argv[2] ?? null;

$errors = [];

if ($zipPath !== null) {
    if (!class_exists('ZipArchive')) {
        fwrite(STDERR, "ZipArchive extension is required to validate a ZIP.\n");
        exit(2);
    }
    $zip = new ZipArchive();
    if ($zip->open($zipPath) !== true) {
        fwrite(STDERR, "Cannot open ZIP: $zipPath\n");
        exit(2);
    }

    // ---------------------------------------------------------------------
    // RAW entry-name validation, before any extraction.
    //
    // ZIP entry names must use forward slashes (PKWARE APPNOTE 4.4.17.1).
    // Windows PowerShell's Compress-Archive writes backslashes; Linux unzip
    // and cPanel's extractor then treat the whole string as one filename, so
    // no app/, resources/ or config/ directories are created and the
    // application dies with "View not found".
    // ---------------------------------------------------------------------
    $rawNames = [];
    for ($i = 0; $i < $zip->numFiles; $i++) {
        $rawNames[] = (string) $zip->getNameIndex($i);
    }
    if ($rawNames === []) {
        $errors[] = 'ZIP ARCHIVE IS EMPTY';
    }
    $backslashes = array_values(array_filter($rawNames, static fn (string $n): bool => strpos($n, '\\') !== false));
    if ($backslashes !== []) {
        $errors[] = sprintf(
            'ZIP ENTRY SEPARATOR: %d entries use backslashes instead of forward slashes; '
            . 'Linux/cPanel extracts them as flat filenames and no directories are created. First offender: %s',
            count($backslashes),
            $backslashes[0]
        );
    }
    $absolute = array_values(array_filter($rawNames, static fn (string $n): bool => str_starts_with($n, '/') || preg_match('#^[A-Za-z]:#', $n) === 1 || strpos($n, '../') !== false));
    if ($absolute !== []) {
        $errors[] = 'ZIP ENTRY PATH: unsafe absolute or parent-traversing entry: ' . $absolute[0];
    }

    $tmp = sys_get_temp_dir() . '/nxb-validate-' . uniqid();
    mkdir($tmp, 0777, true);
    $zip->extractTo($tmp);
    $zip->close();
    // The archive contains a single top-level folder.
    $entries = array_values(array_filter(scandir($tmp), static fn ($e) => $e !== '.' && $e !== '..'));
    $extracted = count($entries) === 1 && is_dir($tmp . '/' . $entries[0])
        ? $tmp . '/' . $entries[0]
        : $tmp;
    register_shutdown_function(static function () use ($tmp) {
        // best-effort cleanup
        $it = new RecursiveIteratorIterator(
            new RecursiveDirectoryIterator($tmp, RecursiveDirectoryIterator::SKIP_DOTS),
            RecursiveIteratorIterator::CHILD_FIRST
        );
        foreach ($it as $f) {
            $f->isDir() ? @rmdir($f->getPathname()) : @unlink($f->getPathname());
        }
        @rmdir($tmp);
    });
}

$base = $extracted !== null ? rtrim($extracted, '/\\') : $root;

$check = static function (string $relative) use ($base, &$errors): void {
    $path = $base . '/' . str_replace('/', DIRECTORY_SEPARATOR, $relative);
    if (!is_file($path)) {
        $errors[] = "MISSING FILE: $relative";
    }
};

// 1. Controller-referenced view files (exact casing).
$views = [
    'resources/views/home/index.php',
    'resources/views/admin/login.php',
    'resources/views/errors/404.php',
    'resources/views/errors/500.php',
    'resources/views/errors/maintenance.php',
    'resources/views/layouts/public.php',
    'resources/views/layouts/admin.php',
    'resources/views/layouts/blank.php',
    'resources/views/account/index.php',
    'resources/views/account/profile.php',
    'resources/views/auth/login.php',
    'resources/views/auth/register.php',
    'resources/views/auth/forgot.php',
    'resources/views/auth/reset.php',
    'resources/views/rooms/index.php',
    'resources/views/rooms/show.php',
    'resources/views/payment/show.php',
    'resources/views/booking/checkout.php',
    'resources/views/booking/show.php',
    'resources/views/content/page.php',
    'resources/views/content/gallery.php',
    'resources/views/content/facilities.php',
    'resources/views/content/restaurant.php',
    'resources/views/content/about.php',
    'resources/views/content/faq.php',
    'resources/views/content/contact.php',
    'resources/views/content/track.php',
    'resources/views/emails/layout.php',
    'resources/views/admin/updates/index.php',
    'resources/views/admin/updates/history.php',
    'resources/views/admin/updates/release-notes.php',
    'resources/views/partials/flash.php',
    'resources/views/partials/room-card.php',
    'resources/views/partials/search-form.php',
];
foreach ($views as $v) {
    $check($v);
}

// 2. Installer files.
foreach (['installer/index.php', 'public/install/index.php'] as $f) {
    $check($f);
}

// 2b. Application core files, including the software update subsystem.
foreach ([
    'app/bootstrap.php',
    'app/Core/View.php',
    'app/Core/Version.php',
    'app/Core/Config.php',
    'app/Services/UpdateService.php',
    'app/Services/UpdatePackage.php',
    'app/Services/GitHubClient.php',
    'app/Controllers/Admin/UpdateController.php',
    'cron/check-updates.php',
    'database/migrations/0003_software_updates.sql',
    'tools/build-release.php',
    'tools/run-tests.php',
    'version.json',
] as $f) {
    $check($f);
}

// 2c. version.json must describe this product with a usable version.
$manifestPath = $base . '/version.json';
if (is_file($manifestPath)) {
    $manifest = json_decode((string) file_get_contents($manifestPath), true);
    if (!is_array($manifest)) {
        $errors[] = 'version.json is not valid JSON';
    } else {
        if (($manifest['product'] ?? '') !== 'Nexuzy Booking') {
            $errors[] = 'version.json does not name the product Nexuzy Booking';
        }
        if (preg_match('/^[0-9]+(\.[0-9]+)+$/', (string) ($manifest['version'] ?? '')) !== 1) {
            $errors[] = 'version.json has no usable version number';
        }
    }
}

// 3. Case-sensitive path check: verify the canonical casing exists on disk.
$caseChecks = [
    'resources/views/home/index.php',
    'resources/views/admin/login.php',
    'resources/views/errors/404.php',
    'resources/views/errors/500.php',
    'resources/views/layouts/public.php',
];
foreach ($caseChecks as $rel) {
    $dir = dirname($base . '/' . $rel);
    $file = basename($rel);
    if (is_dir($dir)) {
        $found = false;
        foreach (scandir($dir) as $entry) {
            if ($entry === $file) {
                $found = true;
                break;
            }
        }
        if (!$found) {
            $errors[] = "CASE MISMATCH: $rel";
        }
    }
}

// 4. Project directory structure preserved (resources/ must sit beside app/).
$requiredDirs = ['app', 'config', 'database', 'public', 'resources', 'resources/views', 'routes', 'storage', 'installer'];
foreach ($requiredDirs as $d) {
    if (!is_dir($base . '/' . $d)) {
        $errors[] = "MISSING DIR: $d";
    }
}
foreach (['resources/views', 'public'] as $nested) {
    // A template folder inside public/ or app/ is a deployment mistake.
    foreach (['public/resources', 'app/resources', 'public/app', 'public/config'] as $wrong) {
        if (is_dir($base . '/' . $wrong)) {
            $errors[] = "WRONG NESTING: $wrong must not exist (resources belongs at the project root)";
        }
    }
    break;
}

// 5. Static audit of every view name referenced by the application code.
$viewNames = [];
$scanDirs = ['app/Controllers', 'app/Services', 'app/Core', 'public', 'installer', 'routes', 'cron'];
$pattern = '/\b(?:View::(?:render|capture|partial|exists)|(?:adminView|view|partial|render))\s*\(\s*[\'"]([a-z0-9_\/\-\.]+)[\'"]/i';
foreach ($scanDirs as $dir) {
    $dirPath = $base . '/' . str_replace('/', DIRECTORY_SEPARATOR, $dir);
    if (!is_dir($dirPath)) {
        continue;
    }
    $it = new RecursiveIteratorIterator(new RecursiveDirectoryIterator($dirPath, FilesystemIterator::SKIP_DOTS));
    foreach ($it as $file) {
        if (!$file->isFile() || strtolower($file->getExtension()) !== 'php') {
            continue;
        }
        $code = (string) @file_get_contents($file->getPathname());
        if (preg_match_all($pattern, $code, $m) === false) {
            continue;
        }
        foreach ($m[1] as $candidate) {
            // Skip dynamic/URL-looking matches such as '/admin/login'.
            if (str_contains($candidate, '//') || str_starts_with($candidate, '/')) {
                continue;
            }
            $viewNames[$candidate] = true;
        }
    }
}
foreach (array_keys($viewNames) as $name) {
    $relative = 'resources/views/' . str_replace('.', '/', (string) $name) . '.php';
    if (!is_file($base . '/' . $relative)) {
        $errors[] = "REFERENCED VIEW NOT FOUND: $name (expected $relative)";
    }
}

// 6. PHP syntax checks on the files that boot the application.
$syntaxFiles = [
    'public/index.php',
    'installer/index.php',
    'public/install/index.php',
    'app/bootstrap.php',
    'app/Core/View.php',
    'app/Core/Request.php',
    'app/Core/Router.php',
    'app/Core/Version.php',
    'app/Services/InstallerService.php',
    'app/Services/MigrationRunner.php',
    'app/Services/UpdateService.php',
    'app/Services/UpdatePackage.php',
    'app/Services/GitHubClient.php',
    'app/Controllers/Admin/UpdateController.php',
    'cron/check-updates.php',
];
foreach ($syntaxFiles as $f) {
    $path = $base . '/' . str_replace('/', DIRECTORY_SEPARATOR, $f);
    if (!is_file($path)) {
        continue;
    }
    $out = [];
    $rc = 0;
    $phpBin = PHP_BINARY ?: 'php';
    exec(escapeshellarg($phpBin) . ' -l ' . escapeshellarg($path) . ' 2>&1', $out, $rc);
    if ($rc !== 0) {
        $errors[] = "PHP SYNTAX ERROR in $f: " . implode(' ', $out);
    }
}

if ($errors) {
    fwrite(STDERR, "Deployment validation FAILED:\n");
    foreach ($errors as $e) {
        fwrite(STDERR, "  - $e\n");
    }
    exit(1);
}

echo "Deployment validation PASSED for: $base\n";
exit(0);
