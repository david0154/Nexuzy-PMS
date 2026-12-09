<?php
/**
 * Admin → Software updates → Update history.
 *
 * @var array<int, array<string, mixed>> $history
 * @var array<string, mixed> $status
 * @var string $csrf
 */
$statusTone = static function (string $status): string {
    return match ($status) {
        'completed' => 'success',
        'rolled_back' => 'warning',
        'failed' => 'danger',
        default => 'muted',
    };
};
?>

<div class="a-card">
    <div class="a-card__head">
        <h2>Update history</h2>
        <a class="btn btn--ghost btn--sm" href="<?= e(url('admin/updates')) ?>">Back to updates</a>
    </div>
    <div class="a-card__body a-card__body--flush">
        <?php if (!$history): ?>
            <div class="table-empty">No updates have been recorded yet.</div>
        <?php else: ?>
            <div class="table-wrap">
                <table class="table">
                    <thead>
                        <tr>
                            <th>#</th>
                            <th>Date (UTC)</th>
                            <th>Version</th>
                            <th>Commit</th>
                            <th>Channel</th>
                            <th>Status</th>
                            <th>Migrations</th>
                            <th>Rollback</th>
                            <th>Administrator</th>
                        </tr>
                    </thead>
                    <tbody>
                        <?php foreach ($history as $row): ?>
                            <tr>
                                <td><?= (int) $row['id'] ?></td>
                                <td><?= e((string) ($row['started_at'] ?? '')) ?></td>
                                <td><?= e((string) ($row['from_version'] ?? '')) ?> → <strong><?= e((string) ($row['to_version'] ?? '')) ?></strong></td>
                                <td>
                                    <span class="inline-code"><?= e(substr((string) ($row['from_commit'] ?? ''), 0, 8) ?: '—') ?></span>
                                    →
                                    <span class="inline-code"><?= e(substr((string) ($row['to_commit'] ?? ''), 0, 8) ?: '—') ?></span>
                                </td>
                                <td><?= e((string) ($row['channel'] ?? '')) ?></td>
                                <td>
                                    <span class="badge badge--<?= e($statusTone((string) $row['status'])) ?>">
                                        <?= e(ucfirst(str_replace('_', ' ', (string) $row['status']))) ?>
                                    </span>
                                    <?php if (!empty($row['step'])): ?>
                                        <div class="hint">step: <?= e((string) $row['step']) ?></div>
                                    <?php endif; ?>
                                </td>
                                <td><?= e((string) ($row['migration_status'] ?? '—')) ?></td>
                                <td>
                                    <?= e((string) ($row['rollback_status'] ?? '—')) ?>
                                    <?php if (!empty($row['rollback_reason'])): ?>
                                        <div class="hint"><?= e((string) $row['rollback_reason']) ?></div>
                                    <?php endif; ?>
                                </td>
                                <td><?= e((string) ($row['initiated_by_email'] ?? '—')) ?></td>
                            </tr>
                            <?php if (!empty($row['failure_reason']) || !empty($row['backup_ref'])): ?>
                                <tr>
                                    <td colspan="9" class="hint">
                                        <?php if (!empty($row['failure_reason'])): ?>
                                            <strong>Failure:</strong> <?= e((string) $row['failure_reason']) ?><br>
                                        <?php endif; ?>
                                        <?php if (!empty($row['backup_ref'])): ?>
                                            <strong>Backup:</strong> <span class="inline-code"><?= e(basename((string) $row['backup_ref'])) ?></span><br>
                                        <?php endif; ?>
                                        <?php if (!empty($row['package_sha256'])): ?>
                                            <strong>Package SHA-256:</strong> <span class="inline-code"><?= e((string) $row['package_sha256']) ?></span>
                                        <?php endif; ?>
                                    </td>
                                </tr>
                            <?php endif; ?>
                        <?php endforeach; ?>
                    </tbody>
                </table>
            </div>
        <?php endif; ?>
    </div>
</div>
