<?php
/**
 * Nexuzy Booking — deployment validation.
 *
 * Usage:
 *   php tools/validate-deployment.php [extracted_dir] [zip_path]
 *
 * With no arguments it validates the current project tree. When an extracted
 * directory is given it validates that tree (case-sensitive paths). When a ZIP
 * path is given it first extracts it to a temp folder and validates that.
 */

declare(strict_types=1);

$root = dirname(__DIR__);

$extracted = $argv[1] ?? null;
$zipPath = $argv[2] ?? null;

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

$errors = [];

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
];
foreach ($views as $v) {
    $check($v);
}

// 2. Required layouts already in the list above.

// 3. Installer files.
foreach (['installer/index.php', 'public/install/index.php'] as $f) {
    $check($f);
}

// 4. Case-sensitive path check: verify the canonical casing exists on disk.
$caseChecks = [
    'resources/views/home/index.php',
    'resources/views/admin/login.php',
    'resources/views/errors/404.php',
    'resources/views/errors/500.php',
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

// 5. Project directory structure preserved.
$requiredDirs = ['app', 'config', 'database', 'public', 'resources', 'routes', 'storage', 'installer'];
foreach ($requiredDirs as $d) {
    if (!is_dir($base . '/' . $d)) {
        $errors[] = "MISSING DIR: $d";
    }
}

// 6. Extracted ZIP can resolve homepage, admin login, error templates.
foreach ([
    'resources/views/home/index.php',
    'resources/views/admin/login.php',
    'resources/views/errors/404.php',
    'resources/views/errors/500.php',
] as $v) {
    $check($v);
}

// PHP syntax checks on key files.
$syntaxFiles = [
    'public/index.php',
    'installer/index.php',
    'public/install/index.php',
    'app/bootstrap.php',
    'app/Core/View.php',
    'app/Core/Request.php',
    'app/Services/InstallerService.php',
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
