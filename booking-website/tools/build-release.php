<?php
/**
 * Nexuzy Booking — cross-platform release packager.
 *
 * Usage:
 *   php tools/build-release.php [--version=<version.json>] [--channel=stable] [--commit=SHA] [--output=releases]
 *
 * Produces:
 *   releases/Nexuzy-Booking-v<version>-cpanel.zip   drop-in package for cPanel
 *   releases/Nexuzy-Booking-v<version>-source.zip   complete source archive
 *   releases/SHA256SUMS.txt                         checksums published with the release
 *
 * Archives are written with forward-slash entry names (PKWARE APPNOTE 4.4.17.1).
 * The script then re-opens each archive and asserts that no entry uses a
 * backslash and that every required deployment path is present, because a
 * backslash archive extracts as flat files on Linux and the application then
 * fails with "View not found".
 *
 * CLI only: this must never be reachable over HTTP.
 */

declare(strict_types=1);

if (PHP_SAPI !== 'cli') {
    http_response_code(403);
    header('Content-Type: text/plain; charset=UTF-8');
    exit('Forbidden');
}

if (!class_exists('ZipArchive')) {
    fwrite(STDERR, "The PHP zip extension is required.\n");
    exit(2);
}

$root = dirname(__DIR__);

// The version comes from version.json unless one is given, so a build can
// never silently ship an older number than the manifest advertises.
$manifestVersion = '1.1.0';
$manifestRaw = @file_get_contents($root . '/version.json');
if (is_string($manifestRaw) && $manifestRaw !== '') {
    $manifestData = json_decode($manifestRaw, true);
    if (is_array($manifestData) && isset($manifestData['version']) && is_scalar($manifestData['version'])) {
        $manifestVersion = (string) $manifestData['version'];
    }
}

$options = ['version' => $manifestVersion, 'channel' => 'stable', 'commit' => '', 'output' => $root . '/releases'];
foreach (array_slice($argv, 1) as $argument) {
    if (preg_match('/^--([a-z]+)=(.*)$/', $argument, $m) !== 1) {
        fwrite(STDERR, "Unknown argument: $argument\n");
        exit(2);
    }
    $options[$m[1]] = $m[2];
}
$version = ltrim(trim((string) $options['version']), 'vV');
if (preg_match('/^[0-9]+(\.[0-9]+){1,3}([-+][A-Za-z0-9.\-]+)?$/', $version) !== 1) {
    fwrite(STDERR, "Invalid version: $version\n");
    exit(2);
}
$channel = $options['channel'] === 'latest' ? 'latest' : 'stable';

$commit = trim((string) $options['commit']);
if ($commit === '') {
    $detected = @shell_exec('git -C ' . escapeshellarg($root) . ' rev-parse HEAD 2>/dev/null');
    $commit = is_string($detected) ? trim($detected) : '';
}
if ($commit === '' || preg_match('/^[0-9a-f]{7,40}$/i', $commit) !== 1) {
    $commit = 'dev';
}

$output = (string) $options['output'];
if (!is_dir($output) && !@mkdir($output, 0755, true) && !is_dir($output)) {
    fwrite(STDERR, "Cannot create output directory: $output\n");
    exit(2);
}

/** Paths (without the wrapper folder) that must ship. */
$requiredViews = [
    'resources/views/home/index.php',
    'resources/views/admin/login.php',
    'resources/views/errors/404.php',
    'resources/views/errors/500.php',
    'resources/views/errors/maintenance.php',
    'resources/views/layouts/public.php',
    'resources/views/layouts/admin.php',
    'resources/views/layouts/blank.php',
    'resources/views/admin/updates/index.php',
    'resources/views/admin/updates/history.php',
    'resources/views/admin/updates/release-notes.php',
];
$requiredFiles = array_merge($requiredViews, [
    'app/bootstrap.php',
    'app/Core/View.php',
    'app/Core/Config.php',
    'app/Core/Version.php',
    'app/Services/MigrationRunner.php',
    'app/Services/UpdateService.php',
    'app/Services/UpdatePackage.php',
    'app/Services/GitHubClient.php',
    'app/Controllers/Admin/UpdateController.php',
    'cron/check-updates.php',
    'config/config.sample.php',
    'database/migrations/0001_initial.sql',
    'database/migrations/0003_software_updates.sql',
    'database/migrations/0010_review_qr_and_guest_reviews.sql',
    'app/Services/ReviewQrService.php',
    'installer/index.php',
    'public/index.php',
    'public/install/index.php',
    'routes/web.php',
    'routes/admin.php',
    'version.json',
]);

$excluded = ['.git', 'node_modules', 'releases', 'dist', '.idea', '.vscode', 'tests'];

/**
 * @return array<int, string> relative file paths
 */
$collect = static function (string $base, array $excluded): array {
    $files = [];
    $iterator = new RecursiveIteratorIterator(
        new RecursiveCallbackFilterIterator(
            new RecursiveDirectoryIterator($base, FilesystemIterator::SKIP_DOTS),
            static function (SplFileInfo $file) use ($excluded): bool {
                if ($file->isDir()) {
                    return !in_array($file->getFilename(), $excluded, true);
                }
                return true;
            }
        )
    );
    foreach ($iterator as $file) {
        /** @var SplFileInfo $file */
        if (!$file->isFile()) {
            continue;
        }
        $relative = str_replace('\\', '/', substr($file->getPathname(), strlen($base) + 1));
        $files[] = $relative;
    }
    sort($files, SORT_STRING);
    return $files;
};

/**
 * @param array<int, string> $files
 */
$writeZip = static function (string $base, array $files, string $zipPath, string $prefix): void {
    if (is_file($zipPath)) {
        unlink($zipPath);
    }
    $zip = new ZipArchive();
    if ($zip->open($zipPath, ZipArchive::CREATE | ZipArchive::OVERWRITE) !== true) {
        throw new RuntimeException('Cannot create archive: ' . $zipPath);
    }
    try {
        foreach ($files as $relative) {
            $entry = $prefix . '/' . $relative;
            if ($zip->addFile($base . '/' . $relative, $entry) !== true) {
                throw new RuntimeException('Cannot add to archive: ' . $relative);
            }
        }
    } finally {
        $zip->close();
    }
};

/**
 * @param array<int, string> $required
 */
$verifyZip = static function (string $zipPath, string $prefix, array $required): void {
    $zip = new ZipArchive();
    if ($zip->open($zipPath) !== true) {
        throw new RuntimeException('Cannot reopen archive for verification: ' . $zipPath);
    }
    try {
        $names = [];
        for ($i = 0; $i < $zip->numFiles; $i++) {
            $names[] = (string) $zip->getNameIndex($i);
        }
        if ($names === []) {
            throw new RuntimeException('Archive is empty: ' . $zipPath);
        }
        $bad = array_values(array_filter($names, static fn (string $n): bool => strpos($n, '\\') !== false));
        if ($bad !== []) {
            throw new RuntimeException('Archive uses backslash entry separators (Linux would extract flat files): ' . $bad[0]);
        }
        $lookup = array_flip($names);
        foreach ($required as $relative) {
            if (!isset($lookup[$prefix . '/' . $relative])) {
                throw new RuntimeException('Archive is missing required entry: ' . $prefix . '/' . $relative);
            }
        }
    } finally {
        $zip->close();
    }
};

$staging = sys_get_temp_dir() . '/nxb-build-' . bin2hex(random_bytes(4));
$stage = $staging . '/Nexuzy-Booking';
$sourceStageName = 'Nexuzy-Booking-' . $version . '-source';
$sourceStage = $staging . '/' . $sourceStageName;

$prepare = static function (string $destination) use ($root, $excluded, $collect, $version, $channel, $commit): void {
    if (!is_dir($destination) && !mkdir($destination, 0755, true) && !is_dir($destination)) {
        throw new RuntimeException('Cannot create staging directory: ' . $destination);
    }
    foreach ($collect($root, $excluded) as $relative) {
        $target = $destination . '/' . $relative;
        $dir = dirname($target);
        if (!is_dir($dir) && !mkdir($dir, 0755, true) && !is_dir($dir)) {
            throw new RuntimeException('Cannot create: ' . $dir);
        }
        if (!copy($root . '/' . $relative, $target)) {
            throw new RuntimeException('Cannot copy: ' . $relative);
        }
    }

    // Never ship live configuration, installation locks or logs.
    foreach (['config/config.php', 'storage/installed.lock', 'storage/maintenance.lock'] as $sensitive) {
        if (is_file($destination . '/' . $sensitive)) {
            unlink($destination . '/' . $sensitive);
        }
    }
    foreach (glob($destination . '/storage/logs/*.log') ?: [] as $log) {
        @unlink($log);
    }
    foreach (glob($destination . '/storage/updates/*') ?: [] as $leftover) {
        if (is_file($leftover)) {
            @unlink($leftover);
        }
    }

    // Runtime folders exist but stay empty.
    foreach (['logs', 'cache', 'backups', 'private', 'sessions', 'uploads', 'updates'] as $folder) {
        $path = $destination . '/storage/' . $folder;
        if (!is_dir($path)) {
            mkdir($path, 0755, true);
        }
        foreach (glob($path . '/*') ?: [] as $entry) {
            is_dir($entry) ? @rmdir($entry) : @unlink($entry);
        }
        if (is_dir($destination . '/storage')) {
            file_put_contents($path . '/.gitignore', "*\n!.gitignore\n");
        }
    }
    $uploads = $destination . '/public/uploads';
    if (!is_dir($uploads)) {
        mkdir($uploads, 0755, true);
    }
    foreach (glob($uploads . '/*') ?: [] as $entry) {
        if (basename($entry) !== '.htaccess') {
            is_dir($entry) ? @rmdir($entry) : @unlink($entry);
        }
    }

    foreach (['docs/INSTALLATION.md' => 'INSTALLATION.md', 'docs/API_DOCUMENTATION.md' => 'API_DOCUMENTATION.md'] as $from => $to) {
        if (is_file($destination . '/' . $from)) {
            copy($destination . '/' . $from, $destination . '/' . $to);
        }
    }

    // Record the exact build in the manifest the updater reads.
    $manifest = [
        'product' => 'Nexuzy Booking',
        'version' => $version,
        'channel' => $channel,
        'commit' => $commit,
        'minimum_php' => '8.2',
        'repository' => 'david0154/nexuzy-booking',
        'built_at' => gmdate('c'),
    ];
    file_put_contents(
        $destination . '/version.json',
        json_encode($manifest, JSON_PRETTY_PRINT | JSON_UNESCAPED_SLASHES) . "\n"
    );
};

try {
    echo "Packaging Nexuzy Booking {$version} ({$channel}, commit " . substr($commit, 0, 12) . ")\n";
    $prepare($stage);
    $prepare($sourceStage);

    $required = $requiredFiles;
    foreach ($required as $relative) {
        if (!is_file($stage . '/' . $relative)) {
            throw new RuntimeException('Required file is missing from the package: ' . $relative);
        }
    }
    foreach (['app', 'config', 'database', 'installer', 'public', 'resources', 'resources/views', 'routes', 'storage', 'vendor', 'cron'] as $dir) {
        if (!is_dir($stage . '/' . $dir)) {
            throw new RuntimeException('Required directory is missing from the package: ' . $dir);
        }
    }
    if (is_file($stage . '/config/config.php')) {
        throw new RuntimeException('A live config/config.php must never be shipped.');
    }

    $cpanelZip = $output . '/Nexuzy-Booking-v' . $version . '-cpanel.zip';
    $sourceZip = $output . '/Nexuzy-Booking-v' . $version . '-source.zip';

    $writeZip($stage, $collect($stage, []), $cpanelZip, 'Nexuzy-Booking');
    $writeZip($sourceStage, $collect($sourceStage, []), $sourceZip, $sourceStageName);

    $verifyZip($cpanelZip, 'Nexuzy-Booking', $required);
    $verifyZip($sourceZip, $sourceStageName, $required);

    // Prove the archive extracts into real directories (the cPanel failure mode).
    $probe = $staging . '/verify';
    $probeZip = new ZipArchive();
    if ($probeZip->open($cpanelZip) !== true) {
        throw new RuntimeException('Cannot open the package for the extraction check.');
    }
    $probeZip->extractTo($probe);
    $probeZip->close();
    foreach ($required as $relative) {
        if (!is_file($probe . '/Nexuzy-Booking/' . $relative)) {
            throw new RuntimeException('Extracted archive cannot resolve: ' . $relative);
        }
    }

    $cpanelHash = (string) hash_file('sha256', $cpanelZip);
    $sourceHash = (string) hash_file('sha256', $sourceZip);
    $sums = $cpanelHash . '  ' . basename($cpanelZip) . "\n"
        . $sourceHash . '  ' . basename($sourceZip) . "\n";
    file_put_contents($output . '/SHA256SUMS.txt', $sums);

    printf("\n  %s  %.2f MB  %s\n", basename($cpanelZip), filesize($cpanelZip) / 1048576, $cpanelHash);
    printf("  %s  %.2f MB  %s\n", basename($sourceZip), filesize($sourceZip) / 1048576, $sourceHash);
    printf("  SHA256SUMS.txt\n");
} catch (Throwable $e) {
    fwrite(STDERR, 'Release build FAILED: ' . $e->getMessage() . "\n");
    exit(1);
} finally {
    if (is_dir($staging)) {
        $it = new RecursiveIteratorIterator(
            new RecursiveDirectoryIterator($staging, FilesystemIterator::SKIP_DOTS),
            RecursiveIteratorIterator::CHILD_FIRST
        );
        foreach ($it as $entry) {
            $entry->isDir() ? @rmdir($entry->getPathname()) : @unlink($entry->getPathname());
        }
        @rmdir($staging);
    }
}

exit(0);
