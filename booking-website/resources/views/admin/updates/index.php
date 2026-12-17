<?php
/**
 * Admin → Settings → System → Software Updates.
 *
 * @var array<string, mixed> $status
 * @var array<int, array<string, mixed>> $history
 * @var string $csrf
 * @var bool $isAdmin
 * @var bool $isLocked
 */
$state = (string) ($status['state'] ?? 'idle');
$tone = match ($state) {
    'uptodate', 'completed' => 'success',
    'available', 'downloaded' => 'info',
    'unverified', 'rolled_back', 'migrated', 'extracting' => 'warning',
    'failed', 'check_failed' => 'danger',
    default => 'muted',
};
$label = match ($state) {
    'uptodate' => 'Up to date',
    'available' => 'Update available',
    'unverified' => 'Release is not verifiable',
    'downloaded' => 'Package downloaded — ready to install',
    'installing' => 'Installing',
    'migrated' => 'Database migration in progress',
    'completed' => 'Update completed',
    'rolled_back' => 'Rollback completed',
    'failed' => 'Update failed',
    'check_failed' => 'Update check failed',
    default => 'Never checked',
};
$job = $status['job'] ?? null;
$channel = (string) ($status['channel'] ?? 'stable');
$checked = (string) ($status['checked_at'] ?? '');
$notes = trim((string) ($status['release_notes'] ?? ''));
$formatWhen = static function (string $utc): string {
    if ($utc === '') {
        return '—';
    }
    $ts = strtotime($utc . ' UTC');
    return $ts === false ? $utc : gmdate('d M Y, H:i', $ts) . ' UTC';
};
?>

<?php if (!empty($status['maintenance'])): ?>
    <div class="alert alert--danger">
        <p><strong>Maintenance mode is active.</strong> Visitors currently see a maintenance page. If an update was interrupted, review the result below and clear maintenance mode once the site is healthy.</p>
        <form method="post" action="<?= e(url('admin/updates/maintenance')) ?>" style="margin-top:.6rem">
            <input type="hidden" name="_token" value="<?= e($csrf) ?>">
            <button class="btn btn--ghost btn--sm" type="submit" data-confirm="Clear maintenance mode and let visitors back in?">Clear maintenance mode</button>
        </form>
    </div>
<?php endif; ?>

<div class="a-card">
    <div class="a-card__head">
        <h2>Software updates</h2>
        <span class="badge badge--<?= e($tone) ?>"><?= e($label) ?></span>
    </div>
    <div class="a-card__body">
        <p class="hint">
            Updates are downloaded from the official public repository
            <span class="inline-code"><?= e((string) $status['repository']) ?></span> and every package must match the
            SHA-256 checksum published with its release. Hotel settings, uploaded files, bookings and payments are never
            modified by an update.
        </p>

        <div class="table-wrap" style="margin-top:1rem">
            <table class="table">
                <tbody>
                    <tr><th scope="row">Installed version</th><td><strong><?= e((string) $status['installed_version']) ?></strong></td></tr>
                    <tr><th scope="row">Installed commit</th><td><span class="inline-code"><?= e($status['installed_commit'] !== '' ? substr((string) $status['installed_commit'], 0, 12) : 'not recorded') ?></span></td></tr>
                    <tr><th scope="row">Latest available version</th><td><?= e((string) ($status['latest_version'] !== '' ? $status['latest_version'] : '—')) ?></td></tr>
                    <tr><th scope="row">Latest commit (main)</th><td><span class="inline-code"><?= e((string) ($status['latest_commit'] !== '' ? substr((string) $status['latest_commit'], 0, 12) : '—')) ?></span></td></tr>
                    <tr><th scope="row">Commits behind</th><td><?= $status['commits_behind'] === null ? '— (not compared)' : (int) $status['commits_behind'] ?></td></tr>
                    <tr><th scope="row">Release date</th><td><?= e($formatWhen((string) $status['release_date'])) ?></td></tr>
                    <tr><th scope="row">Update channel</th><td><?= e(ucfirst($channel)) ?><?= $channel === 'stable' ? ' (recommended)' : '' ?></td></tr>
                    <tr><th scope="row">Last update check</th><td><?= e($formatWhen($checked)) ?></td></tr>
                    <tr><th scope="row">Last successful update</th><td><?= e($formatWhen((string) $status['last_success_at'])) ?><?= $status['last_success_version'] !== '' ? ' — v' . e((string) $status['last_success_version']) : '' ?></td></tr>
                    <tr><th scope="row">Update installation status</th><td><?= e($label) ?></td></tr>
                </tbody>
            </table>
        </div>

        <?php if ($state === 'check_failed' && (string) ($status['last_error'] ?? '') !== ''): ?>
            <div class="alert alert--danger" style="margin-top:1rem">
                <p><strong>GitHub could not be read on the last check.</strong></p>
                <p class="hint"><?= e((string) $status['last_error']) ?></p>
                <p class="hint">The values above are from the last check that worked; nothing on your site was changed. Press <em>Check for Updates</em> again in a minute — an unauthenticated GitHub API allows 60 requests an hour.</p>
            </div>
        <?php endif; ?>

        <div class="row-actions" style="margin-top:1rem;display:flex;flex-wrap:wrap;gap:.5rem">
            <form method="post" action="<?= e(url('admin/updates/check')) ?>">
                <input type="hidden" name="_token" value="<?= e($csrf) ?>">
                <button class="btn btn--ghost" type="submit">Check for Updates</button>
            </form>

            <form method="post" action="<?= e(url('admin/updates/download')) ?>">
                <input type="hidden" name="_token" value="<?= e($csrf) ?>">
                <button class="btn btn--primary" type="submit"
                    <?= empty($status['available']) || empty($status['verifiable']) ? 'disabled' : '' ?>
                    data-confirm="Download and verify the latest update package? Nothing is installed yet.">Download Update</button>
            </form>

            <form method="post" action="<?= e(url('admin/updates/install')) ?>" id="form-install-update">
                <input type="hidden" name="_token" value="<?= e($csrf) ?>">
                <button class="btn btn--primary" type="submit" id="btn-install-update"
                    <?= empty($status['can_install']) || $isLocked ? 'disabled' : '' ?>
                    data-confirm="Install the verified update now? A backup is taken automatically and the site enters maintenance mode briefly.">Install Update</button>
            </form>

            <form method="post" action="<?= e(url('admin/updates/backup')) ?>">
                <input type="hidden" name="_token" value="<?= e($csrf) ?>">
                <button class="btn btn--ghost" type="submit">Backup Before Update</button>
            </form>

            <a class="btn btn--ghost" href="<?= e(url('admin/updates/release-notes')) ?>">View Release Notes</a>
        </div>

        <?php if ($job !== null): ?>
            <div class="alert alert--<?= ($job['stage'] ?? '') === 'downloaded' ? 'success' : 'warning' ?>" style="margin-top:1rem">
                <p>
                    <strong>Staged package:</strong>
                    v<?= e((string) ($job['to_version'] ?? '')) ?>
                    (stage: <?= e((string) ($job['stage'] ?? '')) ?>)
                    <?php if (!empty($job['asset_name'])): ?>
                        — <span class="inline-code"><?= e((string) $job['asset_name']) ?></span>
                    <?php endif; ?>
                </p>
                <p class="hint">
                    Verified SHA-256: <span class="inline-code"><?= e(substr((string) ($job['sha256'] ?? ''), 0, 16)) ?>…</span>
                    · <?= e((string) count((array) ($job['files'] ?? []))) ?> files
                    · downloaded <?= e((string) ($job['created_at'] ?? '')) ?> UTC
                </p>
                <?php if (($job['stage'] ?? '') !== 'installed'): ?>
                    <form method="post" action="<?= e(url('admin/updates/discard')) ?>" style="margin-top:.5rem">
                        <input type="hidden" name="_token" value="<?= e($csrf) ?>">
                        <button class="btn btn--ghost btn--sm" type="submit" data-confirm="Discard the staged package? The installed files are not changed.">Discard package</button>
                    </form>
                <?php endif; ?>
            </div>
        <?php endif; ?>

        <?php if (!empty($status['last_result'])): ?>
            <?php $lastResult = (array) $status['last_result']; ?>
            <div class="alert alert--<?= ($lastResult['status'] ?? '') === 'completed' ? 'success' : 'warning' ?>" style="margin-top:1rem">
                <p><strong>Last attempt:</strong> <?= e(str_replace('_', ' ', (string) ($lastResult['status'] ?? 'unknown'))) ?>
                    <?= !empty($lastResult['version']) ? '— v' . e((string) $lastResult['version']) : '' ?>
                    <?= !empty($lastResult['at']) ? 'on ' . e((string) $lastResult['at']) . ' UTC' : '' ?></p>
                <?php if (!empty($lastResult['error'])): ?>
                    <p class="hint"><?= e((string) $lastResult['error']) ?></p>
                <?php endif; ?>
            </div>
        <?php endif; ?>

        <?php if ($notes !== ''): ?>
            <div style="margin-top:1.2rem">
                <h3>Release notes</h3>
                <pre style="white-space:pre-wrap;font-size:.85rem;line-height:1.6;max-height:18rem;overflow:auto"><?= e(mb_substr($notes, 0, 4000)) ?></pre>
            </div>
        <?php endif; ?>

        <form method="post" action="<?= e(url('admin/updates/channel')) ?>" style="margin-top:1.2rem">
            <input type="hidden" name="_token" value="<?= e($csrf) ?>">
            <div class="field" style="max-width:22rem">
                <label for="channel">Update channel</label>
                <select id="channel" name="channel">
                    <option value="stable" <?= $channel === 'stable' ? 'selected' : '' ?>>Stable — official GitHub releases (recommended)</option>
                    <option value="latest" <?= $channel === 'latest' ? 'selected' : '' ?>>Latest — verified build of the main branch</option>
                </select>
                <span class="hint">Stable is the default. The latest channel installs a rolling build published from the exact main-branch commit. Saving a channel installs nothing and never changes your version — an update happens only when you press <em>Install Update</em>.</span>
            </div>
            <button class="btn btn--ghost btn--sm" type="submit" style="margin-top:.5rem"
                data-confirm="Change the update channel? Nothing is installed and your version stays the same.">Save channel</button>
        </form>
    </div>
</div>

<div class="a-card">
    <div class="a-card__head">
        <h2>Requirements on this server</h2>
    </div>
    <div class="a-card__body">
        <ul class="hint" style="line-height:2;margin:0;padding-left:1.1rem">
            <li>PHP <?= e((string) ($status['php_version'] ?? PHP_VERSION)) ?> — <?= !empty($status['php_ok']) ? 'supported' : 'too old, upgrade PHP before updating' ?></li>
            <li>Zip extension — <?= !empty($status['zip']) ? 'available' : 'missing (required to install updates)' ?></li>
            <li>cURL — <?= !empty($status['curl']) ? 'available' : 'missing (PHP stream fallback is used)' ?></li>
            <li>Free disk space — <?= $status['disk_free'] !== null ? e(number_format(((int) $status['disk_free']) / 1048576)) . ' MB' : 'unknown' ?></li>
        </ul>
        <p class="hint">The install replaces files, runs only new migrations and verifies the site before finishing. Keep this page open until it returns to Software updates. If the host stops a long request, open Software updates again to see the reason and clear maintenance mode if needed.</p>
        <script>
        (function () {
            var form = document.getElementById('form-install-update');
            var button = document.getElementById('btn-install-update');
            if (!form || !button) { return; }
            form.addEventListener('submit', function () {
                if (button.disabled) { return; }
                button.textContent = 'Installing update… keep this page open';
                button.disabled = true;
                button.removeAttribute('data-confirm');
            });
        })();
        </script>
    </div>
</div>

<div class="a-card">
    <div class="a-card__head">
        <h2>Recent updates</h2>
        <a class="btn btn--ghost btn--sm" href="<?= e(url('admin/updates/history')) ?>">Full history</a>
    </div>
    <div class="a-card__body a-card__body--flush">
        <?php if (!$history): ?>
            <div class="table-empty">No updates have been installed on this installation yet.</div>
        <?php else: ?>
            <div class="table-wrap">
                <table class="table">
                    <thead>
                        <tr><th>Date</th><th>Version</th><th>Status</th><th>By</th></tr>
                    </thead>
                    <tbody>
                        <?php foreach ($history as $row): ?>
                            <tr>
                                <td><?= e((string) ($row['started_at'] ?? '')) ?></td>
                                <td>
                                    <?= e((string) ($row['from_version'] ?? '')) ?> →
                                    <strong><?= e((string) ($row['to_version'] ?? '')) ?></strong>
                                </td>
                                <td><span class="badge badge--<?= e($row['status'] === 'completed' ? 'success' : ($row['status'] === 'rolled_back' ? 'warning' : ($row['status'] === 'failed' ? 'danger' : 'muted'))) ?>"><?= e(ucfirst(str_replace('_', ' ', (string) $row['status']))) ?></span></td>
                                <td><?= e((string) ($row['initiated_by_email'] ?? '—')) ?></td>
                            </tr>
                        <?php endforeach; ?>
                    </tbody>
                </table>
            </div>
        <?php endif; ?>
    </div>
</div>
