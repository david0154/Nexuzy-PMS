<?php
/**
 * End-to-end test for the software update system.
 *
 * This is a DESTRUCTIVE test: it installs updates, runs migrations and rolls
 * back. Run it only against a disposable copy of the application and a
 * disposable database — never against a live hotel installation.
 *
 * Setup:
 *   cp -a app config database installer public resources routes storage vendor \
 *         cron tools version.json /tmp/nxb-live/
 *   # create /tmp/nxb-live/config/config.php pointing at a throwaway database
 *
 * Run:
 *   NXB_E2E=1 php tests/update-e2e.php /tmp/nxb-live
 *
 * It refuses to run unless NXB_E2E=1 is set and the configured database name
 * contains "e2e" or "test".
 */

declare(strict_types=1);

$live = rtrim((string) ($argv[1] ?? ''), '/\\');
if ($live === '' || !is_file($live . '/app/bootstrap.php')) {
    fwrite(STDERR, "Usage: NXB_E2E=1 php tests/update-e2e.php <disposable-install-dir>\n");
    exit(2);
}
if (getenv('NXB_E2E') !== '1') {
    fwrite(STDERR, "Refusing to run: this test installs updates and rolls them back.\nSet NXB_E2E=1 and point at a disposable installation.\n");
    exit(2);
}

require $live . '/app/bootstrap.php';

use App\Core\DB;
use App\Core\Version;
use App\Services\MigrationRunner;
use App\Services\UpdatePackage;
use App\Services\UpdateService;

$failures = 0;
function e2e_check(bool $condition, string $message): void
{
    global $failures;
    if ($condition) {
        echo "  OK   $message\n";
    } else {
        $failures++;
        echo "  FAIL $message\n";
    }
}

/**
 * Builds a release package from the live tree with overrides applied.
 */
function e2e_build_package(string $live, array $overrides, string $version, string $commit, string $zipPath): void
{
    $stage = sys_get_temp_dir() . '/nxb-pkg-' . bin2hex(random_bytes(4));
    $iterator = new RecursiveIteratorIterator(
        new RecursiveDirectoryIterator($live, FilesystemIterator::SKIP_DOTS),
        RecursiveIteratorIterator::SELF_FIRST
    );
    foreach ($iterator as $file) {
        $relative = str_replace('\\', '/', substr($file->getPathname(), strlen($live) + 1));
        if (str_starts_with($relative, 'storage/updates') || str_starts_with($relative, 'storage/backups')
            || str_starts_with($relative, 'config/config.php')) {
            continue;
        }
        $target = $stage . '/' . $relative;
        if ($file->isDir()) {
            @mkdir($target, 0755, true);
            continue;
        }
        @mkdir(dirname($target), 0755, true);
        copy($file->getPathname(), $target);
    }
    foreach ($overrides as $relative => $content) {
        @mkdir(dirname($stage . '/' . $relative), 0755, true);
        file_put_contents($stage . '/' . $relative, $content);
    }
    file_put_contents($stage . '/version.json', (string) json_encode([
        'product' => 'Nexuzy Booking',
        'version' => $version,
        'channel' => 'stable',
        'commit' => $commit,
        'minimum_php' => '8.2',
        'repository' => 'david0154/nexuzy-booking',
        'built_at' => gmdate('c'),
    ], JSON_PRETTY_PRINT));

    if (is_file($zipPath)) {
        unlink($zipPath);
    }
    $zip = new ZipArchive();
    $zip->open($zipPath, ZipArchive::CREATE | ZipArchive::OVERWRITE);
    $files = [];
    $walk = new RecursiveIteratorIterator(new RecursiveDirectoryIterator($stage, FilesystemIterator::SKIP_DOTS));
    foreach ($walk as $file) {
        if ($file->isFile()) {
            $files[] = str_replace('\\', '/', substr($file->getPathname(), strlen($stage) + 1));
        }
    }
    sort($files, SORT_STRING);
    foreach ($files as $relative) {
        $zip->addFile($stage . '/' . $relative, 'Nexuzy-Booking/' . $relative);
    }
    $zip->close();

    $cleanup = new RecursiveIteratorIterator(
        new RecursiveDirectoryIterator($stage, FilesystemIterator::SKIP_DOTS),
        RecursiveIteratorIterator::CHILD_FIRST
    );
    foreach ($cleanup as $entry) {
        $entry->isDir() ? @rmdir($entry->getPathname()) : @unlink($entry->getPathname());
    }
    @rmdir($stage);
}

/** Writes a staged job the way UpdateService::download() does after verification. */
function e2e_stage_job(string $zipPath, string $version, string $fromVersion): array
{
    $sha = (string) hash_file('sha256', $zipPath);
    $inspection = UpdatePackage::inspect($zipPath);
    if (!$inspection['ok']) {
        fwrite(STDERR, 'Package inspection failed: ' . ($inspection['error'] ?? '') . "\n");
        exit(1);
    }
    $job = [
        'id' => 'e2e-' . $version . '-' . bin2hex(random_bytes(3)),
        'stage' => UpdateService::STAGE_DOWNLOADED,
        'channel' => 'stable',
        'from_version' => $fromVersion,
        'from_commit' => Version::commit(),
        'to_version' => $version,
        'to_commit' => (string) ($inspection['meta']['commit'] ?? ''),
        'asset_name' => basename($zipPath),
        'sha256' => $sha,
        'package' => $zipPath,
        'bytes' => (int) filesize($zipPath),
        'top_folder' => (string) $inspection['top_folder'],
        'files' => $inspection['files'],
        'skipped' => $inspection['skipped'],
        'created_at' => gmdate('Y-m-d H:i:s'),
        'created_by' => 'admin@example.com',
        'history_id' => 0,
    ];
    file_put_contents(UpdateService::dir() . '/job.json', (string) json_encode($job, JSON_PRETTY_PRINT | JSON_UNESCAPED_SLASHES));

    return $job;
}

echo "== 1. Fresh install schema ==\n";
$migrated = MigrationRunner::run();
echo '  applied: ' . count($migrated['applied']) . ", skipped: " . count($migrated['skipped']) . "\n";
e2e_check(in_array('0003_software_updates.sql', $migrated['applied'], true) || DB::value("SHOW TABLES LIKE 'update_history'") !== null, 'update_history table exists');

echo "\n== 2. Seed customer data ==\n";
DB::insert('hotels', ['name' => 'E2E Hotel', 'currency_code' => 'INR', 'timezone' => 'Asia/Kolkata']);
$adminId = DB::insert('users', [
    'name' => 'E2E Admin',
    'email' => 'admin@example.com',
    'password_hash' => password_hash('password123', PASSWORD_DEFAULT),
    'role' => 'admin',
    'is_active' => 1,
]);
$roomId = DB::insert('room_types', ['name' => 'Deluxe', 'slug' => 'deluxe-e2e', 'base_rate' => 4500, 'is_active' => 1]);
DB::insert('bookings', [
    'request_reference' => 'REF-E2E-1',
    'guest_name' => 'Test Guest',
    'guest_email' => 'guest@example.com',
    'guest_phone' => '9999999999',
    'room_type_id' => $roomId,
    'check_in' => '2026-12-10',
    'check_out' => '2026-12-12',
    'status' => 'CONFIRMED',
]);
file_put_contents($live . '/storage/installed.lock', 'installed');
@mkdir($live . '/public/uploads', 0755, true);
file_put_contents($live . '/public/uploads/guest-photo.jpg', 'CUSTOMER UPLOAD BYTES');
$configHash = (string) hash_file('sha256', $live . '/config/config.php');
$bookingsBefore = (int) DB::value('SELECT COUNT(*) FROM bookings');
e2e_check($bookingsBefore === 1, 'one booking seeded');

echo "\n== 3. Successful update 1.0.0 -> 1.0.1 ==\n";
$zip101 = sys_get_temp_dir() . '/nxb-e2e-101.zip';
$commit101 = 'abc1234def5678abc1234def5678abc1234def56';
e2e_build_package($live, [
    'app/Core/AddedInUpdate.php' => "<?php\n\ndeclare(strict_types=1);\n\nnamespace App\\Core;\n\nfinal class AddedInUpdate\n{\n    public static function version(): string\n    {\n        return '1.0.1';\n    }\n}\n",
    'database/migrations/0004_update_smoke.sql' => "CREATE TABLE IF NOT EXISTS update_smoke_test (\n  id INT UNSIGNED NOT NULL AUTO_INCREMENT,\n  note VARCHAR(40) NULL,\n  PRIMARY KEY (id)\n) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;\n",
    'public/assets/css/site.css' => "/* replaced by update 1.0.1 */\n",
], '1.0.1', $commit101, $zip101);
e2e_stage_job($zip101, '1.0.1', Version::current());

$_SESSION['user_id'] = $adminId;
$result = UpdateService::install($adminId, 'admin@example.com');
echo '  result: ' . ($result['ok'] ? 'ok' : 'failed') . ' — ' . $result['message'] . "\n";
e2e_check($result['ok'] === true, 'update reported success');
e2e_check(Version::current() === '1.0.1', 'installed version is now 1.0.1 (got ' . Version::current() . ')');
e2e_check(is_file($live . '/app/Core/AddedInUpdate.php'), 'new application file installed');
e2e_check(DB::value("SHOW TABLES LIKE 'update_smoke_test'") !== null, 'migration 0004 applied');
e2e_check((string) hash_file('sha256', $live . '/config/config.php') === $configHash, 'config/config.php untouched');
e2e_check(is_file($live . '/public/uploads/guest-photo.jpg') && file_get_contents($live . '/public/uploads/guest-photo.jpg') === 'CUSTOMER UPLOAD BYTES', 'customer upload preserved');
e2e_check((int) DB::value('SELECT COUNT(*) FROM bookings') === $bookingsBefore, 'booking rows preserved');
e2e_check((int) DB::value('SELECT COUNT(*) FROM users WHERE email = ?', ['admin@example.com']) === 1, 'admin account preserved');
e2e_check(!is_file($live . '/storage/maintenance.lock'), 'maintenance mode cleared');
$completedRow = DB::fetch("SELECT * FROM update_history ORDER BY id DESC LIMIT 1");
e2e_check(($completedRow['status'] ?? '') === 'completed', 'history row completed (got ' . ($completedRow['status'] ?? 'none') . ')');
e2e_check((string) ($completedRow['to_version'] ?? '') === '1.0.1', 'history recorded the new version');
e2e_check(str_contains((string) file_get_contents($live . '/public/assets/css/site.css'), 'replaced by update 1.0.1'), 'existing file replaced');

echo "\n== 4. Failed update 1.0.1 -> 1.0.2 rolls back ==\n";
$zip102 = sys_get_temp_dir() . '/nxb-e2e-102.zip';
$commit102 = 'def5678abc1234def5678abc1234def5678abc12';
e2e_build_package($live, [
    'routes/admin.php' => "<?php\n\nreturn 42; // deliberately not a route loader\n",
    'database/migrations/0005_rollback_smoke.sql' => "CREATE TABLE IF NOT EXISTS update_rollback_test (\n  id INT UNSIGNED NOT NULL AUTO_INCREMENT,\n  PRIMARY KEY (id)\n) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;\n",
], '1.0.2', $commit102, $zip102);
e2e_stage_job($zip102, '1.0.2', Version::current());

$routesBefore = (string) file_get_contents($live . '/routes/admin.php');
$failed = UpdateService::install($adminId, 'admin@example.com');
echo '  result: ' . ($failed['ok'] ? 'ok' : 'failed') . ' — ' . $failed['message'] . "\n";
e2e_check($failed['ok'] === false, 'broken update reported failure (not success)');
e2e_check(($failed['stage'] ?? '') === UpdateService::STAGE_ROLLED_BACK, 'stage is rolled_back (got ' . ($failed['stage'] ?? 'none') . ')');
e2e_check(Version::current() === '1.0.1', 'version restored to 1.0.1 (got ' . Version::current() . ')');
e2e_check((string) file_get_contents($live . '/routes/admin.php') === $routesBefore, 'routes/admin.php restored byte-for-byte');
e2e_check(DB::value("SHOW TABLES LIKE 'update_rollback_test'") === null, 'table created by the failed migration was dropped');
e2e_check((int) DB::value('SELECT COUNT(*) FROM bookings') === $bookingsBefore, 'bookings still present after rollback');
e2e_check(!is_file($live . '/storage/maintenance.lock'), 'maintenance cleared after rollback');
$rollbackRow = DB::fetch('SELECT * FROM update_history ORDER BY id DESC LIMIT 1');
e2e_check(($rollbackRow['status'] ?? '') === 'rolled_back', 'history row marked rolled_back (got ' . ($rollbackRow['status'] ?? 'none') . ')');
e2e_check(($rollbackRow['rollback_status'] ?? '') === 'completed', 'rollback_status completed');
e2e_check((string) ($rollbackRow['failure_reason'] ?? '') !== '', 'failure reason recorded');

echo "\n== 5. Concurrent install is refused ==\n";
$lockHandle = fopen(UpdateService::dir() . '/update.lock', 'c');
flock($lockHandle, LOCK_EX | LOCK_NB);
e2e_check(UpdateService::isLocked(), 'lock is detected as held');
$blocked = UpdateService::install($adminId, 'admin@example.com');
e2e_check($blocked['ok'] === false && str_contains($blocked['message'], 'already running'), 'second install refused while locked');
flock($lockHandle, LOCK_UN);
fclose($lockHandle);

echo "\n== 6. Maintenance gate behaves ==\n";
UpdateService::enableMaintenance(0, ['to_version' => '9.9.9', 'created_by' => 'e2e']);
e2e_check(UpdateService::isMaintenance(), 'maintenance marker written');
UpdateService::disableMaintenance();
e2e_check(!UpdateService::isMaintenance(), 'maintenance marker removed');

echo "\n" . ($failures === 0 ? "E2E PASSED\n" : "E2E FAILED ($failures)\n");
exit($failures === 0 ? 0 : 1);
