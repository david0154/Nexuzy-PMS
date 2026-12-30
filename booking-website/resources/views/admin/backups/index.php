<?php
/**
 * Website backups, restore and remote backup destinations. Administrator only.
 *
 * @var array<int, array<string, mixed>> $backups
 * @var string $directory
 * @var string $csrf
 * @var array<string, mixed> $remote
 * @var array<string, string> $providers
 * @var bool $remoteConfigured
 * @var array<int, string> $remoteMissing
 * @var array<int, array<string, mixed>> $remoteLogs
 */
$selectedProvider = (string) ($remote['provider'] ?? '');
$hasProvider = $selectedProvider !== '';
$providerLabel = static fn (string $key): string => $providers[$key] ?? ucfirst($key);
?>
<div class="a-grid a-grid--2">
    <div class="a-card">
        <div class="a-card__head"><h2>Create a backup</h2></div>
        <div class="a-card__body">
            <p class="url-preview">Backups are written to the private storage folder on this hosting account, hashed with SHA-256 and encrypted with the application key when OpenSSL is available. Only backups you download or copy to your own remote storage leave the hotel's server.</p>
            <div class="row-actions" style="margin-top:.9rem;display:flex;flex-wrap:wrap;gap:.5rem">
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

<div class="a-card" id="remote-backup">
    <div class="a-card__head">
        <h2>Remote backup destination</h2>
        <span class="badge badge--<?= $hasProvider && $remoteConfigured ? 'success' : 'muted' ?>">
            <?= $hasProvider ? e($providerLabel($selectedProvider)) : 'Local only' ?>
        </span>
    </div>
    <div class="a-card__body">
        <p class="hint">Copy every backup to your own cloud account as well. Supported: FTP / FTPS, Amazon S3, DigitalOcean Spaces, Oracle Cloud (OCI) Object Storage, Google Cloud Storage, Google Drive and other S3-compatible storage. Credentials are stored encrypted and never shown back in the browser.</p>
        <?php if ($hasProvider && $remoteMissing !== []): ?>
            <div class="alert alert--warning" style="margin-top:.8rem">
                <span aria-hidden="true">!</span>
                <div><p><strong>Destination is not ready.</strong> Missing: <?= e(implode(', ', $remoteMissing)) ?>.</p></div>
            </div>
        <?php endif; ?>
        <form method="post" action="<?= e(url('admin/backups/remote')) ?>" style="margin-top:1rem">
            <input type="hidden" name="_token" value="<?= e($csrf) ?>">
            <div class="form-grid">
                <div class="field">
                    <label for="remote_provider">Destination</label>
                    <select id="remote_provider" name="provider" data-remote-provider>
                        <option value="" <?= $selectedProvider === '' ? 'selected' : '' ?>>Local storage only (no remote copy)</option>
                        <?php foreach ($providers as $key => $label): ?>
                            <option value="<?= e($key) ?>" <?= $selectedProvider === $key ? 'selected' : '' ?>><?= e($label) ?></option>
                        <?php endforeach; ?>
                    </select>
                </div>
                <div class="field">
                    <label for="remote_path">Remote folder / prefix</label>
                    <input type="text" id="remote_path" name="path" value="<?= e((string) ($remote['path'] ?? 'backups')) ?>" maxlength="200" placeholder="backups">
                    <span class="hint">Created automatically on upload (FTP and S3-compatible). Batch prefix or folder for Google Drive is set by the folder ID below.</span>
                </div>
            </div>
            <label class="checkbox" style="margin-top:.8rem">
                <input type="checkbox" name="auto" value="1" <?= !empty($remote['auto']) ? 'checked' : '' ?>>
                <span>Automatically copy each new backup to this destination</span>
            </label>

            <div class="form-section" data-provider-group="ftp" <?= $selectedProvider === 'ftp' ? '' : 'hidden' ?>>
                <h3>FTP / FTPS</h3>
                <div class="form-grid form-grid--3">
                    <div class="field">
                        <label for="ftp_host">FTP host</label>
                        <input type="text" id="ftp_host" name="ftp_host" value="<?= e((string) ($remote['ftp_host'] ?? '')) ?>" maxlength="190" placeholder="ftp.yourdomain.com" autocomplete="off">
                    </div>
                    <div class="field">
                        <label for="ftp_port">Port</label>
                        <input type="number" id="ftp_port" name="ftp_port" value="<?= (int) ($remote['ftp_port'] ?? 21) ?>" min="1" max="65535">
                    </div>
                    <div class="field">
                        <label for="ftp_secure">Encryption</label>
                        <select id="ftp_secure" name="ftp_secure">
                            <?php foreach (['ftp' => 'FTP (plain)', 'ftps' => 'FTPS (explicit TLS)', 'ftps_implicit' => 'FTPS (implicit TLS, usually port 990)'] as $value => $label): ?>
                                <option value="<?= e($value) ?>" <?= (string) ($remote['ftp_secure'] ?? 'ftp') === $value ? 'selected' : '' ?>><?= e($label) ?></option>
                            <?php endforeach; ?>
                        </select>
                    </div>
                    <div class="field">
                        <label for="ftp_username">Username</label>
                        <input type="text" id="ftp_username" name="ftp_username" value="<?= e((string) ($remote['ftp_username'] ?? '')) ?>" maxlength="190" autocomplete="off">
                    </div>
                    <div class="field">
                        <label for="ftp_password">Password</label>
                        <input type="password" id="ftp_password" name="ftp_password" autocomplete="new-password" placeholder="<?= !empty($remote['ftp_password_saved']) ? 'Saved — leave blank to keep' : 'Enter FTP password' ?>">
                    </div>
                </div>
            </div>

            <div class="form-section" data-provider-group="s3" data-provider-alias="digitalocean oracle gcp custom" <?= in_array($selectedProvider, ['s3', 'digitalocean', 'oracle', 'gcp', 'custom'], true) ? '' : 'hidden' ?>>
                <h3>S3-compatible storage</h3>
                <p class="hint">Amazon S3 needs only bucket, region and keys. DigitalOcean Spaces uses the region code (for example <span class="inline-code">nyc3</span>). Oracle Cloud needs the namespace and region, or an endpoint URL. Google Cloud Storage uses HMAC keys from Cloud Storage → Settings → Interoperability. Other providers can set any endpoint URL.</p>
                <div class="form-grid form-grid--3">
                    <div class="field">
                        <label for="bucket">Bucket / container</label>
                        <input type="text" id="bucket" name="bucket" value="<?= e((string) ($remote['bucket'] ?? '')) ?>" maxlength="190" autocomplete="off">
                    </div>
                    <div class="field">
                        <label for="region">Region</label>
                        <input type="text" id="region" name="region" value="<?= e((string) ($remote['region'] ?? '')) ?>" maxlength="80" placeholder="us-east-1 / nyc3 / auto" autocomplete="off">
                    </div>
                    <div class="field">
                        <label for="namespace">Oracle namespace <span class="muted">(Oracle only)</span></label>
                        <input type="text" id="namespace" name="namespace" value="<?= e((string) ($remote['namespace'] ?? '')) ?>" maxlength="120" autocomplete="off">
                    </div>
                    <div class="field">
                        <label for="access_key">Access key / key ID</label>
                        <input type="text" id="access_key" name="access_key" value="<?= e((string) ($remote['access_key'] ?? '')) ?>" maxlength="190" autocomplete="off">
                    </div>
                    <div class="field">
                        <label for="access_key_secret">Secret key</label>
                        <input type="password" id="access_key_secret" name="access_key_secret" autocomplete="new-password" placeholder="<?= !empty($remote['secret_key_saved']) ? 'Saved — leave blank to keep' : 'Enter secret key' ?>">
                    </div>
                    <div class="field">
                        <label for="endpoint">Endpoint URL <span class="muted">(optional for AWS / DO / GCP)</span></label>
                        <input type="url" id="endpoint" name="endpoint" value="<?= e((string) ($remote['endpoint'] ?? '')) ?>" maxlength="255" placeholder="https://…" autocomplete="off">
                        <span class="hint">Oracle: https://NETWORK-NAMESPACE.compat.objectstorage.REGION.oraclecloud.com — Google: https://storage.googleapis.com</span>
                    </div>
                </div>
            </div>

            <div class="form-section" data-provider-group="google_drive" <?= $selectedProvider === 'google_drive' ? '' : 'hidden' ?>>
                <h3>Google Drive</h3>
                <p class="hint">Create a Google Cloud OAuth client (Web application), add the Drive scope, and authorise once to get a refresh token. Paste the client ID, client secret and refresh token here. Optional folder ID: the folder must be shared with the same Google account.</p>
                <div class="form-grid">
                    <div class="field">
                        <label for="drive_client_id">OAuth client ID</label>
                        <input type="text" id="drive_client_id" name="drive_client_id" value="<?= !empty($remote['drive_client_id_saved']) ? e((string) \App\Core\Settings::get('backup_remote_drive_client_id', '')) : '' ?>" maxlength="255" autocomplete="off">
                    </div>
                    <div class="field">
                        <label for="drive_client_secret">OAuth client secret</label>
                        <input type="password" id="drive_client_secret" name="drive_client_secret" autocomplete="new-password" placeholder="<?= !empty($remote['drive_client_secret_saved']) ? 'Saved — leave blank to keep' : 'Enter client secret' ?>">
                    </div>
                    <div class="field">
                        <label for="drive_refresh_token">Refresh token</label>
                        <input type="password" id="drive_refresh_token" name="drive_refresh_token" autocomplete="new-password" placeholder="<?= !empty($remote['drive_refresh_token_saved']) ? 'Saved — leave blank to keep' : 'Enter refresh token' ?>">
                    </div>
                    <div class="field">
                        <label for="drive_folder_id">Google Drive folder ID <span class="muted">(optional)</span></label>
                        <input type="text" id="drive_folder_id" name="drive_folder_id" value="<?= e((string) ($remote['drive_folder_id'] ?? '')) ?>" maxlength="190" autocomplete="off">
                        <span class="hint">Leave blank to upload to My Drive.</span>
                    </div>
                </div>
            </div>

            <div class="row-actions" style="margin-top:1rem;display:flex;flex-wrap:wrap;gap:.5rem">
                <button class="btn btn--primary" type="submit">Save remote destination</button>
            </div>
        </form>
        <?php if ($hasProvider): ?>
            <form method="post" action="<?= e(url('admin/backups/remote/test')) ?>" style="margin-top:.6rem">
                <input type="hidden" name="_token" value="<?= e($csrf) ?>">
                <button class="btn btn--ghost btn--sm" type="submit" data-confirm="Test the connection to <?= e($providerLabel($selectedProvider)) ?>? No backup data is uploaded.">Test connection</button>
            </form>
        <?php endif; ?>
    </div>
</div>

<div class="a-card">
    <div class="a-card__head"><h2>Backup history</h2><span class="badge badge--outline"><?= e((string) count($backups)) ?> records</span></div>
    <div class="a-card__body a-card__body--flush">
        <?php if (!$backups): ?>
            <div class="table-empty">No backups yet. Create one now, then schedule daily backups in cPanel.</div>
        <?php else: ?>
            <div class="table-wrap">
                <table class="table">
                    <thead><tr><th>File</th><th>Created</th><th class="num">Size</th><th>Status</th><th>SHA-256</th><th></th></tr></thead>
                    <tbody>
                    <?php foreach ($backups as $backup): ?>
                        <?php
                        $file = (string) ($backup['file'] ?? $backup['filename'] ?? '');
                        $size = (float) ($backup['size'] ?? $backup['size_bytes'] ?? 0);
                        $created = (string) ($backup['created_at'] ?? $backup['mtime'] ?? '');
                        $status = (string) ($backup['status'] ?? 'completed');
                        $exists = $file !== '' && is_file($directory . '/' . $file);
                        ?>
                        <tr>
                            <td class="mono"><?= $file !== '' ? e($file) : '—' ?></td>
                            <td><?= $created !== '' ? e(dt_local(date('Y-m-d H:i:s', strtotime($created)))) : '—' ?></td>
                            <td class="num"><?= $file !== '' ? e(number_format($size / 1024, 1)) . ' KB' : '—' ?></td>
                            <td>
                                <span class="badge badge--<?= $status === 'completed' ? 'success' : ($status === 'failed' ? 'danger' : 'warning') ?>"><?= e(ucfirst($status)) ?></span>
                                <?php if ($status === 'failed' && !empty($backup['error'])): ?>
                                    <span class="sub"><?= e((string) $backup['error']) ?></span>
                                <?php endif; ?>
                            </td>
                            <td class="mono">
                                <?php if (!empty($backup['sha256'])): ?>
                                    <?= e(substr((string) $backup['sha256'], 0, 16)) ?>…
                                <?php else: ?>
                                    <span class="muted">—</span>
                                <?php endif; ?>
                            </td>
                            <td>
                                <?php if ($exists): ?>
                                    <div class="row-actions" style="gap:.35rem;flex-wrap:wrap">
                                        <a class="btn btn--ghost btn--sm" href="<?= e(url('admin/backups/download/' . rawurlencode($file))) ?>">Download</a>
                                        <?php if ($hasProvider && $remoteConfigured): ?>
                                            <form method="post" action="<?= e(url('admin/backups/upload/' . rawurlencode($file))) ?>">
                                                <input type="hidden" name="_token" value="<?= e($csrf) ?>">
                                                <button class="btn btn--ghost btn--sm" type="submit">Upload to <?= e($providerLabel($selectedProvider)) ?></button>
                                            </form>
                                        <?php endif; ?>
                                    </div>
                                <?php endif; ?>
                            </td>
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

<?php if ($remoteLogs): ?>
<div class="a-card">
    <div class="a-card__head"><h2>Remote copy history</h2></div>
    <div class="a-card__body a-card__body--flush">
        <div class="table-wrap">
            <table class="table">
                <thead><tr><th>When</th><th>Backup file</th><th>Destination</th><th>Status</th><th>Remote path</th></tr></thead>
                <tbody>
                <?php foreach ($remoteLogs as $log): ?>
                    <tr>
                        <td><?= e(dt_local(date('Y-m-d H:i:s', strtotime((string) $log['created_at'])))) ?></td>
                        <td class="mono"><?= e((string) ($log['backup_file'] ?? '—')) ?></td>
                        <td><?= e($providerLabel((string) ($log['provider'] ?? ''))) ?></td>
                        <td>
                            <span class="badge badge--<?= ($log['status'] ?? '') === 'uploaded' ? 'success' : 'danger' ?>"><?= e(ucfirst((string) ($log['status'] ?? ''))) ?></span>
                            <?php if (!empty($log['error'])): ?><span class="sub"><?= e((string) $log['error']) ?></span><?php endif; ?>
                        </td>
                        <td class="mono"><?= e((string) ($log['remote_path'] ?? '—')) ?></td>
                    </tr>
                <?php endforeach; ?>
                </tbody>
            </table>
        </div>
    </div>
</div>
<?php endif; ?>

<script>
(function () {
    var select = document.querySelector('[data-remote-provider]');
    if (!select) { return; }
    var groups = document.querySelectorAll('[data-provider-group]');
    function refresh() {
        var value = select.value;
        groups.forEach(function (group) {
            var name = group.getAttribute('data-provider-group');
            var aliases = (group.getAttribute('data-provider-alias') || '').split(' ');
            var show = name === value || aliases.indexOf(value) !== -1;
            group.hidden = !show;
        });
    }
    select.addEventListener('change', refresh);
    refresh();
})();
</script>
