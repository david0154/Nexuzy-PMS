<?php
/**
 * Admin → Software updates → Release notes.
 *
 * @var array<string, mixed> $status
 */
$notes = trim((string) ($status['release_notes'] ?? ''));
?>

<div class="a-card">
    <div class="a-card__head">
        <h2>Release notes — v<?= e((string) ($status['latest_version'] ?? '')) ?></h2>
        <a class="btn btn--ghost btn--sm" href="<?= e(url('admin/updates')) ?>">Back to updates</a>
    </div>
    <div class="a-card__body">
        <p class="hint">
            Channel: <?= e(ucfirst((string) ($status['channel'] ?? 'stable'))) ?>
            <?php if (!empty($status['release_date'])): ?>
                · published <?= e((string) $status['release_date']) ?>
            <?php endif; ?>
        </p>

        <?php if ($notes === ''): ?>
            <div class="table-empty">No release notes have been published for this version.</div>
        <?php else: ?>
            <pre style="white-space:pre-wrap;font-size:.9rem;line-height:1.65;max-height:32rem;overflow:auto"><?= e($notes) ?></pre>
        <?php endif; ?>

        <?php if (!empty($status['release_url'])): ?>
            <p class="hint" style="margin-top:1rem">
                Official release page:
                <a href="<?= e((string) $status['release_url']) ?>" target="_blank" rel="noopener noreferrer"><?= e((string) $status['release_url']) ?></a>
            </p>
        <?php endif; ?>
    </div>
</div>
