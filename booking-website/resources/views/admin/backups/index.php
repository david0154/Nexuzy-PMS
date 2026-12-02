<?php
/**
 * Website backups and restore. Administrator only.
 *
 * @var array<int, array<string, mixed>> $backups
 * @var string $directory
 * @var string $csrf
 */
?>
<div class="a-grid a-grid--2">
    <div class="a-card">
        <div class="a-card__head"><h2>Create a backup</h2></div>
        <div class="a-card__body">
            <p class="url-preview">Backups are written to the private storage folder on this hosting account, hashed with SHA-256 and encrypted with the application key. Only backups you download leave the hotel's own server.</p>
            <div class="row-actions" style="margin-top:.9rem">
                <form method="post" action="<?= e(url('admin/backups/database')) ?>">
                    <input type="hidden" name="_token" value="<?= e($csrf) ?>">
                    <button class="btn btn--primary" type="submit">Back up database now</button>
                </form>
                <form method="post" action="<?= e(url('admin/backups/full')) ?>">
                    <input type="hidden" name="_token" value="<?= e($csrf) ?>">
                    <button class="btn btn--gold" type="submit">Full backup (database + uploads)</button>
                </form>
            </div>
            <p class="hint" style="margin-top:.8rem">
                Schedule automatic backups with cPanel cron:
                <span class="inline-code">php <?= e($directory) ?>/../../cron/backup-database.php</span>
            </p>
        </div>
    </div>

    <div class="a-card">
        <div class="a-card__head"><h2>Restore from a backup</h2></div>
        <div class="a-card__body">
            <div class="alert alert--danger">
                <p><strong>Restoring replaces the current database.</strong> Take a fresh backup first. The hotel's Nexuzy PMS database is never touched by a website restore.</p>
            </div>
            <form method="post" action="<?= e(url('admin/backups/restore')) ?>" enctype="multipart/form-data" data-confirm="Restore this backup over the live database? Current data will be replaced.">
                <input type="hidden" name="_token" value="<?= e($csrf) ?>">
                <div class="field">
                    <label for="backup">Backup file (.sql or .sql.gz)</label>
                    <input type="file" id="backup" name="backup" accept=".sql,.gz,.sql.gz" required>
                </div>
                <label class="checkbox" style="margin-top:.7rem">
                    <input type="checkbox" name="confirm_restore" value="1" required>
                    <span>I understand this replaces the current website database.</span>
                </label>
                <button class="btn btn--danger btn--full" type="submit" style="margin-top:.7rem">Restore database</button>
            </form>
        </div>
    </div>
</div>

<div class="a-card">
    <div class="a-card__head"><h2>Backup history</h2><span class="badge badge--outline"><?= e((string) count($backups)) ?> files</span></div>
    <div class="a-card__body a-card__body--flush">
        <?php if (!$backups): ?>
            <div class="table-empty">No backups yet. Create one now, then schedule daily backups in cPanel.</div>
        <?php else: ?>
            <div class="table-wrap">
                <table class="table">
                    <thead><tr><th>File</th><th>Created</th><th class="num">Size</th><th>SHA-256</th><th></th></tr></thead>
                    <tbody>
                    <?php foreach ($backups as $backup): ?>
                        <?php
                        $file = (string) ($backup['file'] ?? $backup['filename'] ?? '');
                        $size = (float) ($backup['size'] ?? $backup['size_bytes'] ?? 0);
                        $created = (string) ($backup['created_at'] ?? $backup['mtime'] ?? '');
                        ?>
                        <tr>
                            <td class="mono"><?= e($file) ?></td>
                            <td><?= $created !== '' ? e(dt_local(date('Y-m-d H:i:s', strtotime($created)))) : '—' ?></td>
                            <td class="num"><?= e(number_format($size / 1024, 1)) ?> KB</td>
                            <td class="mono">
                                <?php if (!empty($backup['sha256'])): ?>
                                    <?= e(substr((string) $backup['sha256'], 0, 16)) ?>…
                                <?php else: ?>
                                    <span class="muted">—</span>
                                <?php endif; ?>
                            </td>
                            <td><a class="btn btn--ghost btn--sm" href="<?= e(url('admin/backups/download/' . rawurlencode($file))) ?>">Download</a></td>
                        </tr>
                    <?php endforeach; ?>
                    </tbody>
                </table>
            </div>
        <?php endif; ?>
    </div>
    <div class="a-card__foot">
        <p class="url-preview">
            Recommended cPanel schedule: database backup every 6 hours, full backup daily, retention configured in Settings.
            Backups of the native Nexuzy PMS (.nxp files) remain separate and are created from the desktop application.
        </p>
    </div>
</div>
