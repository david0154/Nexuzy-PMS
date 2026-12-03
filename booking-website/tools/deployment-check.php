<?php
/**
 * Nexuzy Booking — cPanel deployment diagnostic.
 *
 * Usage (SSH or cPanel → Terminal, from the project root):
 *   php tools/deployment-check.php
 *
 * Command line only, so it can never be reached from the browser. It resolves
 * nothing through the application's bootstrapping: it reports the filesystem
 * exactly as PHP sees it, which is what a "View not found" error is about.
 *
 * Safe to keep: it reads paths only, writes nothing and exposes no secrets.
 * Delete it after use if you prefer.
 */

declare(strict_types=1);

if (PHP_SAPI !== 'cli') {
    http_response_code(403);
    header('Content-Type: text/plain; charset=UTF-8');
    exit('Forbidden');
}

$root = dirname(__DIR__);
$views = $root . '/resources/views';

$line = static function (string $label, string $value): void {
    printf("%-34s %s\n", $label, $value);
};
$yesNo = static fn (bool $ok): string => $ok ? 'YES' : 'NO';

echo "NEXUZY BOOKING — DEPLOYMENT CHECK\n";
echo "=================================\n\n";

$line('PHP version', PHP_VERSION);
$line('PHP SAPI', PHP_SAPI);
$line('Project root', $root);
$line('Root exists', $yesNo(is_dir($root)));
$line('Views directory', $views);
$line('Views directory exists', $yesNo(is_dir($views)));
$line('Views directory readable', $yesNo(is_readable($views)));
$line('resources beside app/', $yesNo(is_dir($root . '/resources') && is_dir($root . '/app')));
$line('Wrong nesting (public/resources)', $yesNo(is_dir($root . '/public/resources')));
$line('Wrong nesting (app/resources)', $yesNo(is_dir($root . '/app/resources')));

echo "\nBootstrap root definition\n";
$bootstrap = $root . '/app/bootstrap.php';
if (is_file($bootstrap)) {
    $code = (string) file_get_contents($bootstrap);
    if (preg_match("/define\(\s*'NXB_ROOT'\s*,\s*(.+?)\s*\)\s*;/", $code, $m) === 1) {
        $line('define NXB_ROOT', trim($m[1]));
    } else {
        $line('define NXB_ROOT', 'NOT FOUND — bootstrap may be outdated');
    }
} else {
    $line('app/bootstrap.php', 'MISSING');
}

echo "\nTemplates\n";
$required = [
    'admin/login.php',
    'home/index.php',
    'errors/404.php',
    'errors/500.php',
    'layouts/public.php',
    'layouts/admin.php',
    'layouts/blank.php',
];
$missing = 0;
foreach ($required as $file) {
    $path = $views . '/' . $file;
    $ok = is_file($path) && is_readable($path);
    if (!$ok) {
        $missing++;
    }
    printf("  %-28s %s%s\n", $file, $ok ? 'FOUND' : 'MISSING', $ok ? '  (' . filesize($path) . ' bytes)' : '');
}

$total = 0;
if (is_dir($views)) {
    $it = new RecursiveIteratorIterator(new RecursiveDirectoryIterator($views, FilesystemIterator::SKIP_DOTS));
    foreach ($it as $f) {
        if ($f->isFile() && strtolower($f->getExtension()) === 'php') {
            $total++;
        }
    }
}
$line('Total template files', (string) $total);

echo "\nEnvironment\n";
$line('config/config.php', is_file($root . '/config/config.php') ? 'present' : 'MISSING (site will redirect to /install/)');
$line('storage/installed.lock', is_file($root . '/storage/installed.lock') ? 'present' : 'absent');
$line('storage/logs writable', $yesNo(is_dir($root . '/storage/logs') && is_writable($root . '/storage/logs')));
$line('vendor/autoload.php', is_file($root . '/vendor/autoload.php') ? 'present' : 'absent (optional)');

echo "\nPermissions (expected: dirs 755, files 644)\n";
foreach ([$root, $root . '/app', $views] as $dir) {
    if (is_dir($dir)) {
        printf("  %-46s %s\n", $dir, substr(sprintf('%o', fileperms($dir)), -4));
    }
}

echo "\nVerdict\n";
if ($missing > 0 || !is_dir($views)) {
    echo "  FAIL — the deployment is missing templates. Re-upload the whole resources/\n";
    echo "  directory to the PROJECT ROOT (the folder that contains app/ and public/).\n";
    exit(1);
}
echo "  OK — every required template is present and readable.\n";
exit(0);
