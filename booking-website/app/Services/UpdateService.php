<?php

declare(strict_types=1);

namespace App\Services;

use App\Core\Auth;
use App\Core\Config;
use App\Core\DB;
use App\Core\Logger;
use App\Core\Settings;
use App\Core\Version;
use App\Core\View;

/**
 * Software updates from the official public GitHub repository.
 *
 * Design constraints (cPanel shared hosting, no SSH, no Composer, no workers):
 *  - every network call is server-side and only ever targets the configured
 *    repository; a browser can never influence the download URL;
 *  - download and install are separate administrator actions;
 *  - a package is only installed when its SHA-256 matches the checksum file
 *    published with the release;
 *  - customer data (config, storage, uploads, database rows) is never touched
 *    except by forward migrations, which are recorded and reversible by the
 *    update's own database snapshot.
 */
final class UpdateService
{
    public const CHANNEL_STABLE = 'stable';
    public const CHANNEL_LATEST = 'latest';
    public const KEEP_FILE_BACKUPS = 2;

    public const STAGE_DOWNLOADED = 'downloaded';
    public const STAGE_INSTALLING = 'installing';
    public const STAGE_INSTALLED = 'installed';
    public const STAGE_FAILED = 'failed';
    public const STAGE_ROLLED_BACK = 'rolled_back';

    // ------------------------------------------------------------------ paths

    public static function dir(): string
    {
        $dir = NXB_STORAGE . '/updates';
        if (!is_dir($dir)) {
            @mkdir($dir, 0755, true);
        }
        return $dir;
    }

    public static function maintenanceFile(): string
    {
        return NXB_STORAGE . '/maintenance.lock';
    }

    public static function isMaintenance(): bool
    {
        $file = self::maintenanceFile();
        if (!is_file($file)) {
            return false;
        }
        // A lock older than 15 minutes with no install holding the update lock
        // is abandoned (a host can kill a long request). Treat it as inactive
        // so the administrator can open the site and the updates screen.
        $age = time() - (int) @filemtime($file);
        if ($age > 900 && !self::isLocked()) {
            return false;
        }
        return true;
    }

    private static function jobFile(): string
    {
        return self::dir() . '/job.json';
    }

    private static function lockPath(): string
    {
        return self::dir() . '/update.lock';
    }

    // ------------------------------------------------------------- read model

    /**
     * Everything the admin screen needs, without contacting GitHub.
     *
     * @return array<string, mixed>
     */
    public static function status(): array
    {
        self::reconcileStaleRunning();
        $installed = Version::current();
        $commit = Version::commit();
        $channel = self::channel();
        $latestVersion = (string) Settings::get('update_latest_version', '');
        $latestCommit = (string) Settings::get('update_latest_commit', '');
        $job = self::currentJob();
        $available = (bool) Settings::get('update_available', false);

        return [
            'installed_version' => $installed,
            'installed_commit' => $commit,
            'channel' => $channel,
            'latest_version' => $latestVersion,
            'latest_commit' => $latestCommit,
            'available' => $available,
            'verifiable' => (bool) Settings::get('update_verifiable', false),
            'release_date' => (string) Settings::get('update_release_date', ''),
            'release_notes' => (string) Settings::get('update_release_notes', ''),
            'release_url' => (string) Settings::get('update_release_url', ''),
            'commits_behind' => Settings::get('update_commits_behind', null),
            'last_error' => (string) Settings::get('update_last_error', ''),
            'checked_at' => (string) Settings::get('update_checked_at', ''),
            'last_success_at' => (string) Settings::get('update_last_success_at', ''),
            'last_success_version' => (string) Settings::get('update_last_success_version', ''),
            'last_result' => Settings::get('update_last_result', null),
            'state' => (string) Settings::get('update_state', $available ? 'available' : 'idle'),
            'maintenance' => self::isMaintenance(),
            'job' => $job,
            'repository' => Version::repository(),
            'php_ok' => version_compare(PHP_VERSION, Version::minimumPhp(), '>='),
            'php_version' => PHP_VERSION,
            'zip' => class_exists('ZipArchive'),
            'curl' => function_exists('curl_init'),
            'disk_free' => self::diskFree(),
            'can_install' => $job !== null && ($job['stage'] ?? '') === self::STAGE_DOWNLOADED,
        ];
    }

    public static function channel(): string
    {
        $channel = (string) Settings::get('update_channel', self::CHANNEL_STABLE);
        return $channel === self::CHANNEL_LATEST ? self::CHANNEL_LATEST : self::CHANNEL_STABLE;
    }

    public static function setChannel(string $channel): void
    {
        $channel = $channel === self::CHANNEL_LATEST ? self::CHANNEL_LATEST : self::CHANNEL_STABLE;
        Settings::set('update_channel', $channel);
    }

    /** @return array<string, mixed>|null */
    public static function currentJob(): ?array
    {
        $file = self::jobFile();
        if (!is_file($file)) {
            return null;
        }
        $raw = @file_get_contents($file);
        if ($raw === false || $raw === '') {
            return null;
        }
        $job = json_decode($raw, true);
        return is_array($job) ? $job : null;
    }

    public static function discardJob(): void
    {
        $job = self::currentJob();
        if ($job !== null && isset($job['id'])) {
            self::removeDirectory(self::dir() . '/' . (string) $job['id']);
        }
        @unlink(self::jobFile());
        Settings::set('update_state', 'idle');
    }

    /** @return array<int, array<string, mixed>> */
    public static function history(int $limit = 50): array
    {
        self::ensureHistoryTable();
        self::reconcileStaleRunning();
        try {
            return DB::fetchAll(
                'SELECT * FROM update_history ORDER BY id DESC LIMIT ' . max(1, min(200, $limit))
            );
        } catch (\Throwable $e) {
            Logger::warning('Update history could not be read: ' . $e->getMessage());
            return [];
        }
    }

    /**
     * Closes update history rows that were left at "running" when the host
     * killed an install request before PHP could finish or roll back. Without
     * this the administrator kept seeing a stuck "Running" row after every
     * retry. Only stale rows are touched when no install holds the lock.
     */
    public static function reconcileStaleRunning(): int
    {
        if (self::isLocked()) {
            return 0;
        }
        self::ensureHistoryTable();
        try {
            return DB::run(
                "UPDATE update_history
                 SET status = 'failed',
                     failure_reason = COALESCE(NULLIF(failure_reason, ''), 'The server stopped the update request before it finished.'),
                     completed_at = COALESCE(completed_at, UTC_TIMESTAMP()),
                     maintenance_active = 0
                 WHERE status = 'running' AND started_at < DATE_SUB(NOW(), INTERVAL 10 MINUTE)"
            )->rowCount();
        } catch (\Throwable $e) {
            Logger::warning('Stale update history could not be closed: ' . $e->getMessage());
            return 0;
        }
    }

    // ------------------------------------------------------------------ check

    /**
     * Contacts GitHub and stores the result. Never installs anything.
     *
     * @return array{ok: bool, message: string, available?: bool, detail?: array<string, mixed>}
     */
    public static function check(): array
    {
        $channel = self::channel();
        $client = new GitHubClient();
        $installed = Version::current();
        $installedCommit = Version::commit();

        $commitData = $client->latestCommit('main');
        $latestCommit = is_array($commitData) ? (string) ($commitData['sha'] ?? '') : '';
        $commitError = $latestCommit === '' ? ($client->lastError() ?? 'GitHub did not return the main branch.') : null;

        // A 404 or an empty release list means "nothing published yet"; there is
        // no release to read but the check itself worked.
        $release = null;
        $releaseError = null;
        if ($channel === self::CHANNEL_STABLE) {
            $release = self::findBookingRelease($client);
            if (!is_array($release) && !in_array($client->lastStatus(), [200, 404], true) && $client->lastError() !== null) {
                $releaseError = $client->lastError();
            }
        } else {
            $release = self::findLatestChannelRelease($client);
            if (!is_array($release) && !in_array($client->lastStatus(), [200, 404], true) && $client->lastError() !== null) {
                $releaseError = $client->lastError();
            }
        }

        if ($latestCommit === '' && $release === null) {
            return self::checkFailed((string) ($commitError ?? $releaseError ?? 'GitHub is unreachable from this server.'), $channel, $installed);
        }
        if ($releaseError !== null) {
            // The branch answered but the release list did not: keep the values
            // that are already stored instead of overwriting them with blanks.
            return self::checkFailed($releaseError, $channel, $installed);
        }

        $latestVersion = $installed;
        $releaseDate = '';
        $notes = '';
        $releaseUrl = '';

        if (is_array($release)) {
            $tag = (string) ($release['tag_name'] ?? '');
            $latestVersion = ltrim($tag, 'vV');
            if (preg_match('/^[0-9]+(\.[0-9]+)+$/', $latestVersion) !== 1) {
                $latestVersion = $installed;
            }
            $releaseDate = (string) ($release['published_at'] ?? '');
            $notes = (string) ($release['body'] ?? '');
            $releaseUrl = (string) ($release['html_url'] ?? '');
        }

        $commitsBehind = null;
        if ($installedCommit !== '' && $latestCommit !== '') {
            $commitsBehind = hash_equals($installedCommit, $latestCommit)
                ? 0
                : $client->commitsBehind($installedCommit, 'main');
        }

        $commitAhead = $installedCommit !== '' && $latestCommit !== '' && !hash_equals($installedCommit, $latestCommit);
        $newerRelease = is_array($release) && Version::isNewer($latestVersion, $installed);

        // A release can be rebuilt and re-published under the same version
        // number (a fixed 1.2.1). That package never looked like an update, so
        // a site already on 1.2.1 was told "up to date" and could not install
        // the fixes. Compare the published package hash instead of the number
        // alone, and only when this site recorded the hash it installed.
        $releasedAsset = is_array($release) ? self::pickAsset($release, $latestVersion) : null;
        $releaseDigest = self::assetDigest($releasedAsset);
        $installedDigest = strtolower((string) Settings::get('update_installed_sha256', ''));
        $sameVersionNewBuild = $channel === self::CHANNEL_STABLE
            && is_array($release)
            && !$newerRelease
            && $releaseDigest !== ''
            && $installedDigest !== ''
            && !hash_equals($installedDigest, $releaseDigest)
            && version_compare(ltrim($latestVersion, 'vV'), ltrim($installed, 'vV'), '==');

        $available = $channel === self::CHANNEL_STABLE
            ? ($newerRelease || $sameVersionNewBuild)
            : ($commitAhead || $newerRelease);

        // A verifiable package is required to install. Without a checksum asset
        // the UI must say so instead of offering an install.
        $installableAsset = $releasedAsset;
        $verifiable = $installableAsset !== null
            && self::publishedChecksum($release, $installableAsset) !== null;

        $writes = [
            'update_latest_commit' => $latestCommit,
            'update_release_date' => $releaseDate,
            'update_release_notes' => mb_substr($notes, 0, 20000),
            'update_release_url' => $releaseUrl,
            'update_checked_at' => gmdate('Y-m-d H:i:s'),
            'update_available' => $available,
            'update_verifiable' => $verifiable,
            'update_state' => $available ? ($verifiable ? 'available' : 'unverified') : 'uptodate',
            'update_last_error' => '',
        ];
        if (is_array($release)) {
            $writes['update_latest_version'] = $latestVersion;
        }
        if ($commitsBehind !== null) {
            $writes['update_commits_behind'] = $commitsBehind;
        }
        Settings::setMany($writes);

        if ($available) {
            Settings::set('update_notified_at', gmdate('Y-m-d H:i:s'));
        }

        UpdatePackage::log('Update check completed', [
            'channel' => $channel,
            'installed' => $installed,
            'latest' => $latestVersion,
            'release' => is_array($release) ? (string) ($release['tag_name'] ?? '') : null,
            'available' => $available,
            'verifiable' => $verifiable,
            // A successful check leaves no error. GitHub answers 404 for an
            // optional file that is simply absent (no checksum asset on an
            // older release), which is not a check failure and must not be
            // written to the log as one.
            'error' => ($available || is_array($release)) ? null : $client->lastError(),
        ]);

        if ($available && !$verifiable) {
            $message = $commitsBehind === null
                ? 'New commits are on main, but no package with a checksum is published yet, so there is nothing safe to install.'
                : 'New code is on main (' . $commitsBehind . ' commit(s) ahead) but no package with a checksum is published yet, so there is nothing safe to install.';
        } elseif ($available && $sameVersionNewBuild) {
            $message = 'A newer build of version ' . $latestVersion . ' is published. Install it to get the latest fixes.';
        } elseif ($available) {
            $message = 'Update available: ' . $latestVersion . '.';
        } elseif (!is_array($release) && $channel === self::CHANNEL_LATEST) {
            $message = 'You are on the newest main-branch commit. No rolling build is published.';
        } else {
            $message = 'You are running the latest ' . $channel . ' version.';
        }

        return [
            'ok' => true,
            'message' => $message,
            'available' => $available,
            'detail' => [
                'channel' => $channel,
                'installed_version' => $installed,
                'latest_version' => $latestVersion,
                'installed_commit' => $installedCommit,
                'latest_commit' => $latestCommit,
                'commits_behind' => $commitsBehind,
                'verifiable' => $verifiable,
            ],
        ];
    }

    /**
     * Records a check that could not read GitHub. The last known-good result is
     * left in place so the screen does not show "commits behind 0" for a check
     * that never happened.
     *
     * @return array{ok: bool, message: string}
     */
    private static function checkFailed(string $reason, string $channel, string $installed): array
    {
        Settings::setMany([
            'update_checked_at' => gmdate('Y-m-d H:i:s'),
            'update_state' => 'check_failed',
            'update_last_error' => $reason,
        ]);
        UpdatePackage::log('Update check failed', [
            'channel' => $channel,
            'installed' => $installed,
            'error' => $reason,
        ]);

        return ['ok' => false, 'message' => $reason];
    }

    // --------------------------------------------------------------- download

    /**
     * Downloads and verifies the release package. Nothing is installed here.
     *
     * @return array{ok: bool, message: string, stage?: string}
     */
    public static function download(int $userId, string $email): array
    {
        if (!Auth::isAdmin()) {
            return ['ok' => false, 'message' => 'Only a hotel administrator can download software updates.'];
        }
        if (self::isMaintenance()) {
            return ['ok' => false, 'message' => 'The site is in maintenance mode. Clear the maintenance lock first.'];
        }
        if (!class_exists('ZipArchive')) {
            return ['ok' => false, 'message' => 'The PHP zip extension is required. Ask your host to enable it.'];
        }
        $lock = self::acquireLock();
        if ($lock === null) {
            return ['ok' => false, 'message' => 'Another update operation is already running.'];
        }

        @set_time_limit(300);
        ignore_user_abort(true);

        try {
            // Metadata is always re-read from GitHub: the browser never supplies
            // a version, asset name or URL.
            $channel = self::channel();
            $client = new GitHubClient();
            // Fresh list for downloads: a release published seconds ago may have
            // had its package still uploading when the 5-minute cache was filled.
            $release = $channel === self::CHANNEL_STABLE
                ? self::findBookingRelease($client, true)
                : self::findLatestChannelRelease($client);

            if (!is_array($release)) {
                $message = $client->lastError();
                if ($message === null || $message === '') {
                    $message = $channel === self::CHANNEL_STABLE
                        ? 'No published release includes a Nexuzy Booking package yet. Publish the release with its cPanel zip and SHA256SUMS.txt, then try again.'
                        : 'No release is published for the ' . $channel . ' channel.';
                }
                return ['ok' => false, 'message' => $message];
            }

            $tagVersion = ltrim((string) ($release['tag_name'] ?? ''), 'vV');
            $asset = self::pickAsset($release, $tagVersion);
            if ($asset === null) {
                return ['ok' => false, 'message' => 'This release does not publish a Nexuzy Booking cPanel package asset yet. If it was just published, wait a minute for the assets to finish uploading and try again.'];
            }
            $expected = self::publishedChecksum($release, $asset);
            if ($expected === null) {
                return ['ok' => false, 'message' => 'This release has no published SHA-256 checksum for the cPanel package. Installation is blocked.'];
            }

            $id = gmdate('Ymd-His') . '-' . bin2hex(random_bytes(3));
            $jobDir = self::dir() . '/' . $id;
            if (!is_dir($jobDir) && !@mkdir($jobDir, 0755, true) && !is_dir($jobDir)) {
                return ['ok' => false, 'message' => 'Unable to create the update working directory.'];
            }

            $packagePath = $jobDir . '/package.zip';
            $download = $client->download((string) ($asset['browser_download_url'] ?? ''), $packagePath);
            if (!$download['ok']) {
                self::removeDirectory($jobDir);
                return ['ok' => false, 'message' => (string) ($download['error'] ?? 'The package could not be downloaded.')];
            }

            $actual = (string) hash_file('sha256', $packagePath);
            if (!hash_equals($expected, $actual)) {
                self::removeDirectory($jobDir);
                Logger::error('Update package checksum mismatch', ['expected' => $expected, 'actual' => $actual]);
                return ['ok' => false, 'message' => 'The package failed SHA-256 verification and was rejected.'];
            }

            // A checksum published in the same release proves integrity, not
            // authorship: whoever can publish a release can publish a matching
            // checksum. When a release-signing public key is configured, the
            // detached Ed25519 signature is required as well.
            $signatureCheck = self::verifyReleaseSignature($release, $asset, $packagePath, $client);
            if (!$signatureCheck['ok']) {
                self::removeDirectory($jobDir);
                Logger::error('Update package signature rejected', ['reason' => $signatureCheck['message']]);
                return ['ok' => false, 'message' => $signatureCheck['message']];
            }

            $inspection = UpdatePackage::inspect($packagePath);
            if (!$inspection['ok']) {
                self::removeDirectory($jobDir);
                return ['ok' => false, 'message' => (string) ($inspection['error'] ?? 'The package is not valid.')];
            }

            /** @var array<string, mixed> $meta */
            $meta = $inspection['meta'];
            $compat = self::compatibility($meta);
            if (!$compat['ok']) {
                self::removeDirectory($jobDir);
                return ['ok' => false, 'message' => $compat['message']];
            }

            $packageCommit = (string) ($meta['commit'] ?? '');
            $expectedCommit = $channel === self::CHANNEL_LATEST
                ? self::mainCommit($client)
                : '';
            if ($expectedCommit !== '' && $packageCommit !== '' && $packageCommit !== 'dev'
                && !hash_equals($expectedCommit, $packageCommit)) {
                self::removeDirectory($jobDir);
                return ['ok' => false, 'message' => 'The package was built from a different commit than the current main branch and was rejected.'];
            }

            $job = [
                'id' => $id,
                'stage' => self::STAGE_DOWNLOADED,
                'channel' => $channel,
                'from_version' => Version::current(),
                'from_commit' => Version::commit(),
                'to_version' => (string) ($meta['version'] ?? $tagVersion),
                'to_commit' => $packageCommit,
                'asset_name' => (string) ($asset['name'] ?? ''),
                'sha256' => $actual,
                'package' => $packagePath,
                'bytes' => (int) ($download['bytes'] ?? 0),
                'top_folder' => (string) ($inspection['top_folder'] ?? ''),
                'files' => $inspection['files'],
                'skipped' => $inspection['skipped'],
                'created_at' => gmdate('Y-m-d H:i:s'),
                'created_by' => $email,
                'history_id' => 0,
            ];
            file_put_contents(self::jobFile(), json_encode($job, JSON_PRETTY_PRINT | JSON_UNESCAPED_SLASHES));

            Settings::set('update_state', 'downloaded');
            Logger::activity('update.downloaded', 'update', $id, [
                'from' => $job['from_version'],
                'to' => $job['to_version'],
                'sha256' => $actual,
            ]);

            return [
                'ok' => true,
                'stage' => self::STAGE_DOWNLOADED,
                'message' => 'Package ' . $job['to_version'] . ' downloaded and verified (' . count($job['files']) . ' files). Ready to install.',
            ];
        } catch (\Throwable $e) {
            Logger::error('Update download failed: ' . $e->getMessage());
            return ['ok' => false, 'message' => 'The download failed: ' . $e->getMessage()];
        } finally {
            self::releaseLock($lock);
        }
    }

    // ---------------------------------------------------------------- install

    /**
     * Installs the previously downloaded and verified package.
     *
     * @return array{ok: bool, message: string, stage?: string, history_id?: int}
     */
    public static function install(int $userId, string $email): array
    {
        if (!Auth::isAdmin()) {
            return ['ok' => false, 'message' => 'Only a hotel administrator can install software updates.'];
        }

        // Replacing every application file needs more memory than a normal page.
        // Shared hosts often ship 128M, which a copy of vendor/ can exhaust; the
        // result was a blank "Something went wrong" page with no reason.
        @ini_set('memory_limit', '512M');

        // Concurrency is checked before the job state: while a job holds the
        // lock, a second request must be told the update is already running
        // rather than that the staged package is in the wrong stage.
        $lock = self::acquireLock();
        if ($lock === null) {
            return ['ok' => false, 'message' => 'Another update operation is already running.'];
        }

        $job = self::currentJob();
        if ($job === null) {
            self::releaseLock($lock);
            return ['ok' => false, 'message' => 'Download an update before installing.'];
        }
        if (($job['stage'] ?? '') !== self::STAGE_DOWNLOADED) {
            self::releaseLock($lock);
            return ['ok' => false, 'message' => 'This update is not in a downloadable state (stage: ' . (string) ($job['stage'] ?? 'unknown') . ').'];
        }

        @set_time_limit(600);
        ignore_user_abort(true);

        $env = self::environmentCheck();
        if (!$env['ok']) {
            self::releaseLock($lock);
            return ['ok' => false, 'message' => $env['message']];
        }

        $packagePath = (string) ($job['package'] ?? '');
        if (!is_file($packagePath)) {
            self::releaseLock($lock);
            return ['ok' => false, 'message' => 'The downloaded package is no longer on disk. Download it again.'];
        }
        if (!hash_equals((string) ($job['sha256'] ?? ''), (string) hash_file('sha256', $packagePath))) {
            self::releaseLock($lock);
            return ['ok' => false, 'message' => 'The package changed on disk and failed verification. Download it again.'];
        }

        $historyId = self::startHistory($job, $userId, $email);
        // A previous attempt killed by the host can still say "running". Close
        // it now so the history never shows two live attempts.
        try {
            DB::run(
                "UPDATE update_history SET status = 'failed',
                 failure_reason = COALESCE(NULLIF(failure_reason, ''), 'Replaced by a newer update attempt.'),
                 completed_at = COALESCE(completed_at, UTC_TIMESTAMP())
                 WHERE status = 'running' AND id <> ?",
                [$historyId]
            );
        } catch (\Throwable $e) {
            Logger::warning('Older running update rows could not be closed: ' . $e->getMessage());
        }
        $migrationsApplied = [];
        $state = [
            'backup_dir' => null,
            'db_dump' => null,
            'created_files' => [],
            'migrations' => [],
            'tables_before' => [],
            'applied' => false,
            'maintenance' => false,
        ];

        // Armed only for the long part: a fatal error here must be recorded and
        // must not leave the site in maintenance mode.
        self::beginInstallGuard($userId, $historyId);

        try {
            // 1. Backup: database snapshot only when the package has new
            // migrations, plus every file the update will replace. Skipping an
            // unnecessary full dump keeps an install on an active site short
            // enough for shared-host request limits.
            $pendingMigrations = self::pendingMigrationFiles($job);
            if ($pendingMigrations !== []) {
                $created = self::backupDatabaseForUpdate($job);
                if (!$created['ok']) {
                    throw new \RuntimeException($created['error'] ?? 'The database backup failed.');
                }
                $state['db_dump'] = $created['file'] ?? null;
                self::updateHistory($historyId, ['step' => 'database_backed_up']);
            } else {
                $state['db_dump'] = null;
                self::updateHistory($historyId, ['step' => 'no_new_migrations']);
                Settings::set('update_state', 'backup_complete');
            }

            $fileBackup = self::backupFilesForUpdate($job);
            if (!$fileBackup['ok']) {
                throw new \RuntimeException($fileBackup['error'] ?? 'The file backup failed.');
            }
            $state['backup_dir'] = $fileBackup['dir'] ?? null;

            self::updateHistory($historyId, ['step' => 'backed_up', 'backup_ref' => (string) $state['backup_dir']]);
            Settings::set('update_state', 'backup_complete');

            // 2. Maintenance mode before any live file is touched.
            self::enableMaintenance($historyId, $job);
            $state['maintenance'] = true;

            // 3. Extract into the private staging directory.
            $extractDir = self::dir() . '/' . (string) $job['id'] . '/extract';
            self::removeDirectory($extractDir);
            $extraction = UpdatePackage::extract(
                $packagePath,
                $extractDir,
                is_array($job['files'] ?? null) ? $job['files'] : [],
                (string) ($job['top_folder'] ?? '')
            );
            if (!$extraction['ok']) {
                throw new \RuntimeException($extraction['error'] ?? 'The package could not be extracted.');
            }
            self::updateHistory($historyId, ['step' => 'extracted']);
            Settings::set('update_state', 'extracted');

            // 4. Replace application files, never a protected path.
            $apply = self::applyFiles($extractDir, is_array($extraction['files'] ?? null) ? $extraction['files'] : []);
            if (!$apply['ok']) {
                throw new \RuntimeException($apply['error'] ?? 'The update files could not be installed.');
            }
            $state['created_files'] = $apply['created'] ?? [];
            $state['applied'] = true;
            self::updateHistory($historyId, ['step' => 'files_installed']);
            Settings::set('update_state', 'installing');

            // 5. Pending migrations only. The table list is captured first so a
            // rollback can drop tables this update created (a SQL dump can only
            // recreate tables that already existed when it was taken).
            // Replacing hundreds of files can outlast MySQL's idle timeout, so
            // the connection is used again before the first database step.
            DB::keepAlive();
            $state['tables_before'] = self::tableList();
            $migration = self::runMigrations();
            $migrationsApplied = $migration['applied'];
            // Recorded so a rollback knows whether the schema was changed and
            // which migration rows belong to this update.
            $state['migrations'] = $migrationsApplied;
            self::updateHistory($historyId, [
                'step' => 'migrated',
                'migration_status' => $migration['ok'] ? 'completed' : 'failed',
                'migration_log' => json_encode($migration, JSON_UNESCAPED_SLASHES),
            ]);
            if (!$migration['ok']) {
                throw new \RuntimeException($migration['message']);
            }
            Settings::set('update_state', 'migrated');

            // 6. Caches and OPcache.
            self::clearCaches();

            // 7. Verify the application can boot before declaring success.
            // The file copy above can take long enough for MySQL to drop an
            // idle connection, so it is used (and re-opened if needed) first.
            DB::keepAlive();
            $verify = self::verifyStartup();
            if (!$verify['ok']) {
                throw new \RuntimeException('Post-update verification failed: ' . $verify['message']);
            }

            self::disableMaintenance();
            $state['maintenance'] = false;

            $job['stage'] = self::STAGE_INSTALLED;
            $job['installed_at'] = gmdate('Y-m-d H:i:s');
            $job['history_id'] = $historyId;
            file_put_contents(self::jobFile(), json_encode($job, JSON_PRETTY_PRINT | JSON_UNESCAPED_SLASHES));

            self::updateHistory($historyId, [
                'status' => 'completed',
                'step' => 'completed',
                'completed_at' => gmdate('Y-m-d H:i:s'),
                'maintenance_active' => 0,
                'migration_status' => $migration['ok'] ? 'completed' : 'failed',
            ]);

            // The files are installed at this point. A status write that fails
            // must not turn a completed install into an error page.
            try {
                Settings::setMany([
                    'update_last_success_at' => gmdate('Y-m-d H:i:s'),
                    'update_last_success_version' => (string) ($job['to_version'] ?? ''),
                    'update_last_result' => ['status' => 'completed', 'version' => (string) ($job['to_version'] ?? ''), 'at' => gmdate('Y-m-d H:i:s')],
                    'update_available' => false,
                    'update_state' => 'completed',
                    // Recorded so a rebuilt package for the same version is still
                    // offered later, and so a site never reinstalls what it runs.
                    'update_installed_sha256' => (string) ($job['sha256'] ?? ''),
                ]);
            } catch (\Throwable $settingsError) {
                Logger::warning('Update installed but its status could not be saved: ' . $settingsError->getMessage());
            }

            Version::refresh();
            self::pruneFileBackups();
            Logger::activity('update.installed', 'update', $historyId, [
                'from' => (string) ($job['from_version'] ?? ''),
                'to' => (string) ($job['to_version'] ?? ''),
            ]);

            return [
                'ok' => true,
                'stage' => self::STAGE_INSTALLED,
                'history_id' => $historyId,
                'message' => 'Update ' . (string) ($job['to_version'] ?? '') . ' installed and verified.',
            ];
        } catch (\Throwable $e) {
            Logger::error('Update installation failed: ' . $e->getMessage(), [
                'history' => $historyId,
                'stage' => (string) Settings::get('update_state', ''),
            ]);

            $rollback = self::rollback($state, $historyId, $e->getMessage());

            // A failed install must still answer the administrator. The reason
            // is written best-effort: if the database connection is what failed,
            // the message below is the only place the reason survives.
            try {
                DB::keepAlive();
                Settings::setMany([
                    'update_last_result' => [
                        'status' => $rollback['ok'] ? 'rolled_back' : 'failed',
                        'error' => mb_substr($e->getMessage(), 0, 400),
                        'at' => gmdate('Y-m-d H:i:s'),
                    ],
                    'update_state' => $rollback['ok'] ? 'rolled_back' : 'failed',
                ]);
            } catch (\Throwable $settingsError) {
                Logger::warning('Update failure could not be saved: ' . $settingsError->getMessage());
            }

            $job['stage'] = self::STAGE_FAILED;
            $job['failed_at'] = gmdate('Y-m-d H:i:s');
            $job['failure'] = mb_substr($e->getMessage(), 0, 400);
            file_put_contents(self::jobFile(), json_encode($job, JSON_PRETTY_PRINT | JSON_UNESCAPED_SLASHES));

            try {
                Logger::activity('update.failed', 'update', $historyId, [
                    'error' => mb_substr($e->getMessage(), 0, 400),
                    'rollback' => $rollback['message'],
                ]);
            } catch (\Throwable $logError) {
                // The activity log is optional on a dying request.
            }

            return [
                'ok' => false,
                'stage' => $rollback['ok'] ? self::STAGE_ROLLED_BACK : self::STAGE_FAILED,
                'history_id' => $historyId,
                'message' => $rollback['ok']
                    ? 'The update failed and was rolled back: ' . $e->getMessage()
                    : 'The update failed and automatic rollback also reported a problem: ' . $rollback['message'] . ' — original error: ' . $e->getMessage(),
            ];
        } finally {
            self::disableMaintenance();
            self::releaseLock($lock);
            self::endInstallGuard();
        }
    }

    /**
     * Records a reason when the install request dies without an exception:
     * a PHP timeout, a memory limit or a host that kills the process. Without
     * this the administrator only saw "Something went wrong", maintenance mode
     * stayed on and the update history kept saying "running".
     */
    private static function beginInstallGuard(int $userId, int $historyId = 0): void
    {
        $GLOBALS['nxb_update_guard'] = ['user' => $userId, 'history' => $historyId, 'done' => false];
        register_shutdown_function(static function (): void {
            $guard = $GLOBALS['nxb_update_guard'] ?? null;
            if (!is_array($guard) || !empty($guard['done'])) {
                return;
            }
            $error = error_get_last();
            $fatalTypes = [E_ERROR, E_PARSE, E_CORE_ERROR, E_COMPILE_ERROR, E_USER_ERROR, E_RECOVERABLE_ERROR];
            if (is_array($error) && in_array((int) $error['type'], $fatalTypes, true)) {
                $reason = (string) ($error['message'] ?? 'PHP stopped the install.') . ' (' . (string) ($error['file'] ?? '') . ':' . (int) ($error['line'] ?? 0) . ')';
            } else {
                $reason = 'The server stopped the install request before it finished. The host may limit how long one request may run.';
            }
            $historyId = (int) ($guard['history'] ?? 0);
            try {
                Logger::error('Update install was interrupted: ' . $reason, ['user' => $guard['user'] ?? 0, 'history' => $historyId]);
            } catch (\Throwable $e) {
                // Logging is best effort in a dying request.
            }
            if ($historyId > 0) {
                try {
                    DB::update('update_history', [
                        'status' => 'failed',
                        'failure_reason' => mb_substr($reason, 0, 490),
                        'completed_at' => gmdate('Y-m-d H:i:s'),
                        'maintenance_active' => 0,
                    ], 'id = ?', [$historyId]);
                } catch (\Throwable $e) {
                    // The database connection may already be gone.
                }
            }
            try {
                Settings::setMany([
                    'update_last_result' => [
                        'status' => 'failed',
                        'error' => mb_substr($reason, 0, 400),
                        'at' => gmdate('Y-m-d H:i:s'),
                    ],
                    'update_state' => 'failed',
                ]);
            } catch (\Throwable $e) {
                // The settings table may be busy while the process ends.
            }
            self::disableMaintenance();
        });
    }

    private static function endInstallGuard(): void
    {
        if (isset($GLOBALS['nxb_update_guard']) && is_array($GLOBALS['nxb_update_guard'])) {
            $GLOBALS['nxb_update_guard']['done'] = true;
        }
    }

    // --------------------------------------------------------------- rollback

    /**
     * Restores the files and (only when migrations ran) the database snapshot.
     *
     * @param array<string, mixed> $state
     * @return array{ok: bool, message: string}
     */
    public static function rollback(array $state, int $historyId, string $reason): array
    {
        $problems = [];
        // Nothing was replaced when the failure happened before the file copy:
        // there is no file backup to complain about in that case.
        $applied = (bool) ($state['applied'] ?? false);
        $backupDir = (string) ($state['backup_dir'] ?? '');
        $createdFiles = is_array($state['created_files'] ?? null) ? $state['created_files'] : [];
        $migrations = is_array($state['migrations'] ?? null) ? $state['migrations'] : [];
        $dbDump = (string) ($state['db_dump'] ?? '');

        // 1. Remove files the update added (they did not exist before).
        foreach ($createdFiles as $relative) {
            $target = NXB_ROOT . '/' . ltrim((string) $relative, '/');
            if (is_file($target) && self::isSafeTarget($target)) {
                @unlink($target);
            }
        }

        // 2. Restore every replaced file from the file backup.
        if ($backupDir !== '' && is_dir($backupDir)) {
            $indexFile = $backupDir . '/index.json';
            $index = is_file($indexFile) ? json_decode((string) file_get_contents($indexFile), true) : null;
            if (is_array($index)) {
                foreach ($index as $relative) {
                    $source = $backupDir . '/files/' . $relative;
                    $target = NXB_ROOT . '/' . $relative;
                    if (!is_file($source) || !self::isSafeTarget($target)) {
                        continue;
                    }
                    $dir = dirname($target);
                    if (!is_dir($dir)) {
                        @mkdir($dir, 0755, true);
                    }
                    if (!@copy($source, $target)) {
                        $problems[] = 'could not restore ' . $relative;
                    }
                }
            }
        } elseif ($applied) {
            $problems[] = 'no file backup was available';
        }

        // 3. Database: only when this update actually applied migrations.
        $dbRestored = false;
        if ($migrations !== [] && $dbDump !== '' && is_file($dbDump)) {
            $restore = self::restoreDatabaseFromDump($dbDump);
            $dbRestored = $restore['ok'];
            if (!$restore['ok']) {
                $problems[] = 'database restore failed: ' . ($restore['error'] ?? 'unknown error');
            }
        }
        // A dump only recreates tables that existed when it was taken, so drop
        // any table this update created. Only tables that are new are dropped.
        $before = is_array($state['tables_before'] ?? null) ? $state['tables_before'] : [];
        if ($before !== []) {
            foreach (self::tableList() as $table) {
                if (!in_array($table, $before, true)) {
                    try {
                        DB::pdo()->exec('DROP TABLE IF EXISTS `' . str_replace('`', '', $table) . '`');
                        Logger::warning('Update rollback dropped a table created by the update', ['table' => $table]);
                    } catch (\Throwable $e) {
                        $problems[] = 'could not drop table ' . $table;
                    }
                }
            }
        }

        // The migrations table is excluded from dumps, so undo the rows added by
        // this update; otherwise the schema and the ledger disagree.
        foreach ($migrations as $name) {
            try {
                DB::run('DELETE FROM migrations WHERE migration = ?', [(string) $name]);
            } catch (\Throwable $e) {
                $problems[] = 'could not clear migration record ' . $name;
            }
        }

        self::clearCaches();
        // Files were rolled back, so the cached manifest must be re-read or the
        // process would report the version that was just rolled back.
        Version::refresh();
        self::disableMaintenance();

        $ok = $problems === [];
        self::updateHistory($historyId, [
            'status' => $ok ? 'rolled_back' : 'failed',
            'rollback_status' => $ok ? 'completed' : 'incomplete',
            'rollback_reason' => mb_substr(implode('; ', $problems) ?: 'Restored previous application files' . ($dbRestored ? ' and database snapshot' : ''), 0, 490),
            'failure_reason' => mb_substr($reason, 0, 490),
            'maintenance_active' => 0,
            'completed_at' => gmdate('Y-m-d H:i:s'),
        ]);

        Logger::warning('Update rollback ' . ($ok ? 'completed' : 'incomplete'), [
            'history' => $historyId,
            'problems' => $problems,
            'database_restored' => $dbRestored,
        ]);

        return [
            'ok' => $ok,
            'message' => $ok
                ? 'Previous application files restored' . ($dbRestored ? ' and the database snapshot was restored' : '') . '.'
                : implode('; ', $problems),
        ];
    }

    // ---------------------------------------------------------------- helpers

    /** @return array{ok: bool, message: string} */
    public static function environmentCheck(): array
    {
        if (version_compare(PHP_VERSION, Version::minimumPhp(), '<')) {
            return ['ok' => false, 'message' => 'This update requires PHP ' . Version::minimumPhp() . ' or newer; this server runs ' . PHP_VERSION . '.'];
        }
        foreach (['pdo_mysql', 'openssl', 'mbstring', 'zip'] as $extension) {
            if (!extension_loaded($extension)) {
                return ['ok' => false, 'message' => 'The PHP ' . $extension . ' extension is required to install updates.'];
            }
        }
        $free = self::diskFree();
        if ($free !== null && $free < 64 * 1024 * 1024) {
            return ['ok' => false, 'message' => 'Not enough free disk space (at least 64 MB is required).'];
        }
        if (!is_writable(NXB_ROOT)) {
            return ['ok' => false, 'message' => 'The project directory is not writable, so files cannot be replaced. Set it to 755 (or 775) and retry.'];
        }
        if (!is_dir(NXB_STORAGE . '/backups') || !is_writable(NXB_STORAGE . '/backups')) {
            return ['ok' => false, 'message' => 'storage/backups is not writable, so no backup can be taken.'];
        }
        return ['ok' => true, 'message' => 'Ready'];
    }

    /**
     * @param array<string, mixed> $meta
     * @return array{ok: bool, message: string}
     */
    public static function compatibility(array $meta): array
    {
        if (($meta['product'] ?? '') !== Version::PRODUCT) {
            return ['ok' => false, 'message' => 'The package is not a ' . Version::PRODUCT . ' release.'];
        }
        $minimum = (string) ($meta['minimum_php'] ?? '8.2');
        if (version_compare(PHP_VERSION, $minimum, '<')) {
            return ['ok' => false, 'message' => 'The package requires PHP ' . $minimum . '; this server runs ' . PHP_VERSION . '.'];
        }
        $target = (string) ($meta['version'] ?? '');
        if ($target === '') {
            return ['ok' => false, 'message' => 'The package has no version number.'];
        }
        if (version_compare(ltrim($target, 'vV'), Version::current(), '<')) {
            return ['ok' => false, 'message' => 'The package (' . $target . ') is older than the installed version (' . Version::current() . '). Downgrades are not supported.'];
        }
        return ['ok' => true, 'message' => 'Compatible'];
    }

    /**
     * Picks the Nexuzy Booking cPanel package from a release. Packages for other
     * products (for example Nexuzy PMS) and source archives are never chosen, so
     * a mixed release list cannot hand the wrong zip to the updater.
     *
     * @param array<string, mixed> $release
     * @return array<string, mixed>|null
     */
    private static function pickAsset(array $release, string $version): ?array
    {
        $assets = is_array($release['assets'] ?? null) ? $release['assets'] : [];
        $candidates = [];
        foreach ($assets as $asset) {
            if (!is_array($asset) || !isset($asset['name'], $asset['browser_download_url'])) {
                continue;
            }
            $name = (string) $asset['name'];
            $lower = strtolower($name);
            if (preg_match('/^sha256sums/i', $name) === 1 || str_ends_with($lower, '.sha256') || str_ends_with($lower, '.sig')) {
                continue;
            }
            if (!str_ends_with($lower, '.zip')) {
                continue;
            }
            if (str_contains($lower, 'pms') || str_contains($lower, 'source')) {
                continue;
            }
            if (!str_contains($lower, 'booking')) {
                continue;
            }
            $score = 0;
            if ($version !== '' && str_contains($lower, 'v' . strtolower($version))) {
                $score += 40;
            }
            if (str_contains($lower, 'cpanel')) {
                $score += 30;
            }
            $candidates[] = ['score' => $score] + $asset;
        }
        if ($candidates === []) {
            return null;
        }
        usort($candidates, static fn (array $a, array $b): int => $b['score'] <=> $a['score']);
        return $candidates[0];
    }

    /**
     * The newest published stable release that carries a Nexuzy Booking package.
     * Releases whose assets are still uploading (or releases for another product)
     * are skipped, so a rapid retry does not fail on the newest empty release.
     *
     * @return array<string, mixed>|null
     */
    private static function findBookingRelease(GitHubClient $client, bool $fresh = false): ?array
    {
        foreach ($client->releases(30, $fresh) as $candidate) {
            if (!empty($candidate['draft']) || !empty($candidate['prerelease'])) {
                continue;
            }
            $tag = (string) ($candidate['tag_name'] ?? '');
            if ($tag === 'latest' || str_starts_with($tag, 'latest-')) {
                continue;
            }
            if (self::pickAsset($candidate, ltrim($tag, 'vV')) !== null) {
                return $candidate;
            }
        }
        return null;
    }

    /** @param array<string, mixed> $release */
    private static function pickChecksumAsset(array $release): ?array
    {
        $assets = is_array($release['assets'] ?? null) ? $release['assets'] : [];
        foreach ($assets as $asset) {
            if (!is_array($asset) || !isset($asset['name'], $asset['browser_download_url'])) {
                continue;
            }
            if ((string) $asset['name'] === 'SHA256SUMS.txt') {
                return $asset;
            }
        }
        foreach ($assets as $asset) {
            if (!is_array($asset) || !isset($asset['name'], $asset['browser_download_url'])) {
                continue;
            }
            $name = (string) $asset['name'];
            if (preg_match('/^sha256sums(\.txt)?$/i', $name) === 1) {
                return $asset;
            }
        }
        foreach ($assets as $asset) {
            if (!is_array($asset) || !isset($asset['name'], $asset['browser_download_url'])) {
                continue;
            }
            if (str_ends_with(strtolower((string) $asset['name']), '.sha256')) {
                return $asset;
            }
        }
        return null;
    }

    /**
     * GitHub's own SHA-256 for a release asset, without the "sha256:" prefix.
     *
     * @param array<string, mixed>|null $asset
     */
    private static function assetDigest(?array $asset): string
    {
        $digest = strtolower((string) ($asset['digest'] ?? ''));
        if (preg_match('/^sha256:([0-9a-f]{64})$/', $digest, $match) === 1) {
            return $match[1];
        }
        return '';
    }

    /** Prefer GitHub's server-published asset digest; support the release sums file for older releases. */
    private static function publishedChecksum(?array $release, ?array $asset): ?string
    {
        if ($release === null || $asset === null) {
            return null;
        }
        $digest = strtolower((string) ($asset['digest'] ?? ''));
        if (preg_match('/^sha256:([0-9a-f]{64})$/', $digest, $match) === 1) {
            return $match[1];
        }

        $checksumAsset = self::pickChecksumAsset($release);
        if ($checksumAsset === null) {
            return null;
        }
        $path = self::dir() . '/release-checksums-' . hash('sha256', (string) ($checksumAsset['browser_download_url'] ?? '')) . '.txt';
        $client = new GitHubClient();
        $download = $client->download((string) ($checksumAsset['browser_download_url'] ?? ''), $path, 262144);
        if (!$download['ok']) {
            @unlink($path);
            return null;
        }
        $sums = (string) @file_get_contents($path);
        @unlink($path);
        return self::checksumFor($sums, (string) ($asset['name'] ?? ''));
    }

    /**
     * Verifies a detached Ed25519 signature over the package when the hotel has
     * configured a release public key. Without a configured key the update
     * still requires a valid SHA-256, and the result says so.
     *
     * @param array<string, mixed> $release
     * @param array<string, mixed> $asset
     * @return array{ok: bool, message: string}
     */
    private static function verifyReleaseSignature(array $release, array $asset, string $packagePath, GitHubClient $client): array
    {
        $publicKey = self::releasePublicKey();
        if ($publicKey === '') {
            return ['ok' => true, 'message' => 'No release signing key is configured; SHA-256 only.'];
        }
        if (!function_exists('sodium_crypto_sign_verify_detached')) {
            return ['ok' => false, 'message' => 'A release signing key is configured but the PHP sodium extension is missing, so the package cannot be authenticated.'];
        }
        $signatureAsset = self::signatureAssetFor($release, (string) ($asset['name'] ?? ''));
        if ($signatureAsset === null) {
            return ['ok' => false, 'message' => 'This release has no detached .sig signature for the package, and a signing key is configured. Installation is blocked.'];
        }
        $path = self::dir() . '/release-signature-' . hash('sha256', (string) ($signatureAsset['browser_download_url'] ?? '')) . '.sig';
        $download = $client->download((string) ($signatureAsset['browser_download_url'] ?? ''), $path, 8192);
        if (!$download['ok']) {
            @unlink($path);
            return ['ok' => false, 'message' => 'The package signature could not be downloaded.'];
        }
        $encoded = trim((string) @file_get_contents($path));
        @unlink($path);
        $signature = base64_decode(preg_replace('/\s+/', '', $encoded) ?? '', true);
        if (!is_string($signature) || strlen($signature) !== SODIUM_CRYPTO_SIGN_BYTES) {
            return ['ok' => false, 'message' => 'The package signature is malformed.'];
        }
        $message = @file_get_contents($packagePath);
        if (!is_string($message) || $message === '') {
            return ['ok' => false, 'message' => 'The downloaded package could not be read for signature verification.'];
        }
        if (!sodium_crypto_sign_verify_detached($signature, $message, $publicKey)) {
            return ['ok' => false, 'message' => 'The package signature does not match the configured release key. Installation is blocked.'];
        }
        return ['ok' => true, 'message' => 'Release signature verified.'];
    }

    /**
     * The base64 Ed25519 public key pinned by the hotel, if any.
     */
    public static function releasePublicKey(): string
    {
        // Either an admin-managed setting or a line shipped in
        // config/config.php (app.update_public_key) can pin the release key.
        $key = trim((string) Settings::get('update_public_key', ''));
        if ($key === '') {
            $key = trim((string) Config::get('app.update_public_key', ''));
        }
        if ($key === '') {
            return '';
        }
        if (!defined('SODIUM_CRYPTO_SIGN_PUBLICKEYBYTES')) {
            return '';
        }
        $length = (int) SODIUM_CRYPTO_SIGN_PUBLICKEYBYTES;
        $decoded = base64_decode(preg_replace('/\s+/', '', $key) ?? '', true);
        $binary = is_string($decoded) && strlen($decoded) === $length ? $decoded : $key;
        return strlen($binary) === $length ? $binary : '';
    }

    /**
     * @param array<string, mixed> $release
     * @return array<string, mixed>|null
     */
    private static function signatureAssetFor(array $release, string $packageName): ?array
    {
        $wanted = strtolower($packageName) . '.sig';
        foreach ((array) ($release['assets'] ?? []) as $asset) {
            if (!is_array($asset) || !isset($asset['name'], $asset['browser_download_url'])) {
                continue;
            }
            if (strtolower((string) $asset['name']) === $wanted) {
                return $asset;
            }
        }
        return null;
    }

    /**
     * Finds the digest for $assetName in a SHA256SUMS file ("<hash>  <name>").
     */
    public static function checksumFor(string $sums, string $assetName): ?string
    {
        $assetName = basename($assetName);
        foreach (preg_split('/\r\n|\r|\n/', $sums) ?: [] as $line) {
            $line = trim($line);
            if ($line === '') {
                continue;
            }
            if (preg_match('/^([0-9a-f]{64})\s+\*?(.+)$/i', $line, $m) !== 1) {
                continue;
            }
            $name = basename(trim($m[2]));
            if ($name === $assetName) {
                return strtolower($m[1]);
            }
        }
        return null;
    }

    /** @param array<string, mixed>|null $state */
    private static function updateHistory(int $historyId, array $fields): void
    {
        if ($historyId <= 0 || $fields === []) {
            return;
        }
        try {
            DB::update('update_history', $fields, 'id = ?', [$historyId]);
        } catch (\Throwable $e) {
            Logger::warning('Update history could not be updated: ' . $e->getMessage());
        }
    }

    /** @param array<string, mixed> $job */
    private static function startHistory(array $job, int $userId, string $email): int
    {
        self::ensureHistoryTable();
        try {
            return DB::insert('update_history', [
                'channel' => (string) ($job['channel'] ?? self::CHANNEL_STABLE),
                'from_version' => (string) ($job['from_version'] ?? ''),
                'to_version' => (string) ($job['to_version'] ?? ''),
                'from_commit' => (string) ($job['from_commit'] ?? ''),
                'to_commit' => (string) ($job['to_commit'] ?? ''),
                'package_sha256' => (string) ($job['sha256'] ?? ''),
                'asset_name' => (string) ($job['asset_name'] ?? ''),
                'status' => 'running',
                'step' => 'starting',
                'initiated_by' => $userId > 0 ? $userId : null,
                'initiated_by_email' => $email !== '' ? $email : null,
            ]);
        } catch (\Throwable $e) {
            Logger::warning('Update history row could not be created: ' . $e->getMessage());
            return 0;
        }
    }

    /**
     * Creates update_history when the migration has not run yet (an install that
     * was upgraded by an earlier package).
     */
    public static function ensureHistoryTable(): void
    {
        try {
            DB::pdo()->exec(
                'CREATE TABLE IF NOT EXISTS update_history (
                    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
                    channel VARCHAR(20) NOT NULL DEFAULT \'stable\',
                    from_version VARCHAR(40) NULL,
                    to_version VARCHAR(40) NULL,
                    from_commit VARCHAR(64) NULL,
                    to_commit VARCHAR(64) NULL,
                    package_sha256 CHAR(64) NULL,
                    asset_name VARCHAR(255) NULL,
                    status VARCHAR(40) NOT NULL DEFAULT \'running\',
                    step VARCHAR(60) NULL,
                    migration_status VARCHAR(40) NULL,
                    migration_log LONGTEXT NULL,
                    backup_ref VARCHAR(255) NULL,
                    rollback_status VARCHAR(40) NULL,
                    rollback_reason VARCHAR(500) NULL,
                    failure_reason VARCHAR(500) NULL,
                    maintenance_active TINYINT(1) NOT NULL DEFAULT 0,
                    initiated_by INT UNSIGNED NULL,
                    initiated_by_email VARCHAR(190) NULL,
                    started_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
                    completed_at DATETIME NULL,
                    PRIMARY KEY (id),
                    KEY idx_update_history_started (started_at),
                    KEY idx_update_history_status (status)
                ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci'
            );
        } catch (\Throwable $e) {
            Logger::warning('update_history table could not be created: ' . $e->getMessage());
        }
    }

    /**
     * Migration files in the package that this database has not run yet.
     *
     * @param array<string, mixed> $job
     * @return array<int, string>
     */
    private static function pendingMigrationFiles(array $job): array
    {
        $done = [];
        try {
            $rows = DB::fetchAll('SELECT migration FROM migrations');
            foreach ($rows as $row) {
                $done[(string) ($row['migration'] ?? '')] = true;
            }
        } catch (\Throwable $e) {
            // No migrations table yet: every migration file is new.
        }
        $pending = [];
        foreach ((array) ($job['files'] ?? []) as $relative) {
            if (preg_match('#^database/migrations/([^/]+\.sql)$#', (string) $relative, $m) === 1) {
                $name = $m[1];
                if (!isset($done[$name])) {
                    $pending[] = $name;
                }
            }
        }
        return array_values(array_unique($pending));
    }

    /** @return array{ok: bool, file?: string, error?: string} */
    private static function backupDatabaseForUpdate(array $job): array
    {
        $jobDir = self::dir() . '/' . (string) $job['id'];
        if (!is_dir($jobDir) && !@mkdir($jobDir, 0755, true) && !is_dir($jobDir)) {
            return ['ok' => false, 'error' => 'The update working directory could not be created.'];
        }
        $file = $jobDir . '/database-before-update.sql';
        try {
            $result = BackupService::dumpSqlToFile($file);
            if (empty($result['ok']) || !is_file($file) || (int) filesize($file) === 0) {
                @unlink($file);
                return ['ok' => false, 'error' => 'The database snapshot could not be written.' . (!empty($result['error']) ? ' ' . $result['error'] : '')];
            }
            // Keep a copy with the other backups so the administrator can find it.
            $copy = BackupService::directory() . '/update-' . (string) $job['id'] . '-db.sql';
            @copy($file, $copy);
            return ['ok' => true, 'file' => $file];
        } catch (\Throwable $e) {
            @unlink($file);
            return ['ok' => false, 'error' => 'The database snapshot failed: ' . $e->getMessage()];
        }
    }

    /** @return array{ok: bool, dir?: string, error?: string} */
    private static function backupFilesForUpdate(array $job): array
    {
        $dir = BackupService::directory() . '/update-' . (string) $job['id'] . '-files';
        $filesDir = $dir . '/files';
        if (!is_dir($filesDir) && !@mkdir($filesDir, 0755, true) && !is_dir($filesDir)) {
            return ['ok' => false, 'error' => 'The file backup directory could not be created.'];
        }

        $index = [];
        foreach ((array) ($job['files'] ?? []) as $relative) {
            $relative = (string) $relative;
            if ($relative === '' || strpos($relative, '..') !== false) {
                continue;
            }
            $source = NXB_ROOT . '/' . $relative;
            if (!is_file($source)) {
                continue; // a new file: nothing to restore later
            }
            $target = $filesDir . '/' . $relative;
            $targetDir = dirname($target);
            if (!is_dir($targetDir) && !@mkdir($targetDir, 0755, true) && !is_dir($targetDir)) {
                return ['ok' => false, 'error' => 'The file backup could not be written: ' . $relative];
            }
            if (!@link($source, $target) && !@copy($source, $target)) {
                return ['ok' => false, 'error' => 'The file backup could not be written: ' . $relative];
            }
            $index[] = $relative;
        }

        if (file_put_contents($dir . '/index.json', json_encode($index, JSON_PRETTY_PRINT | JSON_UNESCAPED_SLASHES)) === false) {
            return ['ok' => false, 'error' => 'The file backup index could not be written.'];
        }

        return ['ok' => true, 'dir' => $dir];
    }

    /**
     * @param array<int, string> $files
     * @return array{ok: bool, created?: array<int, string>, error?: string}
     */
    private static function applyFiles(string $extractDir, array $files): array
    {
        $created = [];
        foreach ($files as $relative) {
            $relative = (string) $relative;
            $source = $extractDir . '/' . $relative;
            if (!is_file($source)) {
                continue;
            }
            if (!UpdatePackage::isInstallable($relative)) {
                return ['ok' => false, 'error' => 'Refusing to install a protected path: ' . $relative];
            }
            $target = NXB_ROOT . '/' . $relative;
            if (!self::isSafeTarget($target)) {
                return ['ok' => false, 'error' => 'Refusing to write outside the project directory: ' . $relative];
            }
            $dir = dirname($target);
            if (!is_dir($dir) && !@mkdir($dir, 0755, true) && !is_dir($dir)) {
                return ['ok' => false, 'error' => 'Unable to create the folder for: ' . $relative];
            }
            $existed = is_file($target);
            // Identical files are left alone: a retry after a partial change
            // then finishes quickly instead of rewriting the whole package.
            if ($existed && @filesize($target) === @filesize($source) && @hash_file('sha256', $target) === @hash_file('sha256', $source)) {
                continue;
            }
            $tmp = $target . '.nxb-new';
            if (!@copy($source, $tmp)) {
                @unlink($tmp);
                return ['ok' => false, 'error' => 'Unable to write: ' . $relative];
            }
            @chmod($tmp, 0644);
            if (!@rename($tmp, $target)) {
                // Some shared hosts refuse to replace an open file; remove the
                // old entry first so a hard-linked backup keeps its old bytes.
                @unlink($target);
                if (!@rename($tmp, $target) && !@copy($tmp, $target)) {
                    @unlink($tmp);
                    return ['ok' => false, 'error' => 'Unable to replace: ' . $relative];
                }
                @unlink($tmp);
            }
            if (!$existed) {
                $created[] = $relative;
            }
        }
        return ['ok' => true, 'created' => $created];
    }

    /** @return array{ok: bool, applied: array<int, string>, message: string, skipped: array<int, string>, failed: array<int, string>} */
    private static function runMigrations(): array
    {
        try {
            $result = MigrationRunner::run();
            $applied = [];
            foreach ($result['applied'] as $name) {
                $applied[] = preg_replace('/\s+\(repaired\)$/', '', (string) $name) ?? (string) $name;
            }
            $checksums = [];
            foreach (glob(NXB_ROOT . '/database/migrations/*.sql') ?: [] as $file) {
                $checksums[basename($file)] = (string) hash_file('sha256', $file);
            }
            UpdatePackage::log('Migrations executed during update', [
                'applied' => $applied,
                'skipped' => count($result['skipped']),
                'checksums' => $checksums,
            ]);
            return ['ok' => true, 'applied' => $applied, 'skipped' => $result['skipped'], 'failed' => [], 'message' => 'Migrations completed'];
        } catch (\Throwable $e) {
            return ['ok' => false, 'applied' => [], 'skipped' => [], 'failed' => [$e->getMessage()], 'message' => 'Migration failed: ' . $e->getMessage()];
        }
    }

    public static function clearCaches(): void
    {
        foreach (glob(NXB_STORAGE . '/cache/*') ?: [] as $file) {
            if (is_file($file)) {
                @unlink($file);
            } elseif (is_dir($file) && basename($file) !== '.' && basename($file) !== '..') {
                self::removeDirectory($file);
            }
        }
        if (function_exists('opcache_reset')) {
            @opcache_reset();
        }
        Settings::forget();
    }

    /** @return array{ok: bool, message: string} */
    public static function verifyStartup(): array
    {
        $missing = [];
        foreach (UpdatePackage::REQUIRED_FILES as $relative) {
            if (!is_file(NXB_ROOT . '/' . $relative)) {
                $missing[] = $relative;
            }
        }
        if ($missing !== []) {
            return ['ok' => false, 'message' => 'Missing application files: ' . implode(', ', $missing)];
        }

        Version::refresh();
        if (Version::all()['product'] !== Version::PRODUCT) {
            return ['ok' => false, 'message' => 'version.json does not describe a ' . Version::PRODUCT . ' build.'];
        }

        foreach (['home/index', 'admin/login', 'errors/404', 'errors/500', 'layouts/public'] as $view) {
            if (!View::exists($view)) {
                return ['ok' => false, 'message' => 'A required template is missing after the update: ' . $view];
            }
        }

        foreach (['routes/web.php', 'routes/admin.php', 'routes/api.php'] as $routeFile) {
            $path = NXB_ROOT . '/' . $routeFile;
            if (!is_file($path)) {
                return ['ok' => false, 'message' => 'A route file is missing after the update: ' . $routeFile];
            }
            $loader = @include $path;
            if (!is_callable($loader)) {
                return ['ok' => false, 'message' => 'A route file is not loadable after the update: ' . $routeFile];
            }
        }

        try {
            if ((int) DB::value('SELECT 1') !== 1) {
                return ['ok' => false, 'message' => 'The database connection is not usable after the update.'];
            }
        } catch (\Throwable $e) {
            return ['ok' => false, 'message' => 'The database is unreachable after the update: ' . $e->getMessage()];
        }

        return ['ok' => true, 'message' => 'Application verified'];
    }

    public static function backupNow(): array
    {
        if (!Auth::isAdmin()) {
            return ['ok' => false, 'message' => 'Only an administrator can create an update backup.'];
        }
        $db = BackupService::backupDatabase();
        if (!$db['ok']) {
            return ['ok' => false, 'message' => 'The database backup failed: ' . ($db['error'] ?? 'unknown error')];
        }
        Logger::activity('update.backup', 'backup', null, ['file' => $db['file'] ?? '']);
        return ['ok' => true, 'message' => 'Backup created: ' . (string) ($db['file'] ?? '')];
    }

    public static function enableMaintenance(int $historyId, array $job): void
    {
        @file_put_contents(self::maintenanceFile(), json_encode([
            'reason' => 'software-update',
            'version' => (string) ($job['to_version'] ?? ''),
            'history_id' => $historyId,
            'started_at' => gmdate('c'),
            'by' => (string) ($job['created_by'] ?? ''),
        ], JSON_PRETTY_PRINT | JSON_UNESCAPED_SLASHES));
        @chmod(self::maintenanceFile(), 0644);
    }

    public static function disableMaintenance(): void
    {
        if (is_file(self::maintenanceFile())) {
            @unlink(self::maintenanceFile());
        }
    }

    /** @return resource|null */
    private static function acquireLock()
    {
        $path = self::lockPath();
        $handle = @fopen($path, 'c');
        if ($handle === false) {
            return null;
        }
        if (!flock($handle, LOCK_EX | LOCK_NB)) {
            fclose($handle);
            return null;
        }
        ftruncate($handle, 0);
        fwrite($handle, json_encode([
            'pid' => getmypid(),
            'at' => gmdate('c'),
            'by' => Auth::id(),
        ]) ?: '');
        fflush($handle);
        return $handle;
    }

    /** @param resource|null $handle */
    private static function releaseLock($handle): void
    {
        if (is_resource($handle)) {
            flock($handle, LOCK_UN);
            fclose($handle);
        }
    }

    public static function isLocked(): bool
    {
        $path = self::lockPath();
        if (!is_file($path)) {
            return false;
        }
        $handle = @fopen($path, 'c');
        if ($handle === false) {
            return true;
        }
        $free = flock($handle, LOCK_EX | LOCK_NB);
        if ($free) {
            flock($handle, LOCK_UN);
        }
        fclose($handle);
        return !$free;
    }

    private static function isSafeTarget(string $target): bool
    {
        $root = rtrim(str_replace('\\', '/', NXB_ROOT), '/') . '/';
        $normalised = str_replace('\\', '/', $target);
        return str_starts_with($normalised, $root) && strpos($normalised, '..') === false;
    }

    private static function diskFree(): ?int
    {
        if (!function_exists('disk_free_space')) {
            return null;
        }
        $free = @disk_free_space(NXB_ROOT);
        return $free === false ? null : (int) $free;
    }

    /** @return array{ok: bool, error?: string} */
    private static function restoreDatabaseFromDump(string $file): array
    {
        try {
            $sql = (string) file_get_contents($file);
            if (trim($sql) === '') {
                return ['ok' => false, 'error' => 'the snapshot is empty'];
            }
            $pdo = DB::pdo();
            $pdo->exec('SET FOREIGN_KEY_CHECKS=0');
            foreach (BackupService::splitStatements($sql) as $statement) {
                $statement = trim($statement);
                if ($statement === '') {
                    continue;
                }
                $pdo->exec($statement);
            }
            $pdo->exec('SET FOREIGN_KEY_CHECKS=1');
            return ['ok' => true];
        } catch (\Throwable $e) {
            return ['ok' => false, 'error' => $e->getMessage()];
        }
    }

    /** @return array<int, string> */
    private static function tableList(): array
    {
        try {
            $tables = [];
            foreach (DB::fetchAll('SHOW TABLES') as $row) {
                $tables[] = (string) array_values($row)[0];
            }
            return $tables;
        } catch (\Throwable $e) {
            Logger::warning('Could not list database tables: ' . $e->getMessage());
            return [];
        }
    }

    private static function pruneFileBackups(): void
    {
        $dirs = glob(NXB_STORAGE . '/backups/update-*-files') ?: [];
        usort($dirs, static fn (string $a, string $b): int => filemtime($b) <=> filemtime($a));
        foreach (array_slice($dirs, self::KEEP_FILE_BACKUPS) as $old) {
            self::removeDirectory($old);
        }
    }

    public static function removeDirectory(string $dir): void
    {
        if ($dir === '' || !is_dir($dir)) {
            return;
        }
        $root = rtrim(str_replace('\\', '/', NXB_ROOT), '/') . '/';
        $normalised = rtrim(str_replace('\\', '/', $dir), '/');
        if (!str_starts_with($normalised . '/', $root)) {
            return; // never delete outside the project
        }
        $iterator = new \RecursiveIteratorIterator(
            new \RecursiveDirectoryIterator($dir, \FilesystemIterator::SKIP_DOTS),
            \RecursiveIteratorIterator::CHILD_FIRST
        );
        foreach ($iterator as $entry) {
            if ($entry->isDir() && !$entry->isLink()) {
                @rmdir($entry->getPathname());
            } else {
                @unlink($entry->getPathname());
            }
        }
        @rmdir($dir);
    }

    /** @return array<string, mixed>|null */
    private static function findLatestChannelRelease(GitHubClient $client): ?array
    {
        foreach ($client->releases(20) as $candidate) {
            $tag = (string) ($candidate['tag_name'] ?? '');
            $name = strtolower((string) ($candidate['name'] ?? ''));
            if ($tag === 'latest' || str_starts_with($tag, 'latest-') || str_contains($name, 'latest build')) {
                return $candidate;
            }
        }
        return null;
    }

    private static function mainCommit(GitHubClient $client): string
    {
        $commit = $client->latestCommit('main');
        return is_array($commit) ? (string) ($commit['sha'] ?? '') : '';
    }
}
