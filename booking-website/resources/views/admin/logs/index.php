<?php
/**
 * Operational logs: PMS sync, email queue, security, admin activity, webhooks.
 *
 * @var string $tab
 * @var array<int, array<string, mixed>> $rows
 * @var array<string, mixed> $queue
 * @var string $csrf
 */
$tabs = [
    'sync' => 'PMS sync',
    'email' => 'Email queue',
    'security' => 'Security',
    'activity' => 'Admin activity',
    'webhooks' => 'Webhooks',
];
?>
<div class="stats">
    <div class="stat stat--warn">
        <p class="stat__label">Pending events</p>
        <p class="stat__value"><?= e((string) (int) ($queue['pending'] ?? 0)) ?></p>
        <p class="stat__hint">Waiting for the PMS to collect</p>
    </div>
    <div class="stat stat--danger">
        <p class="stat__label">Failed events</p>
        <p class="stat__value"><?= e((string) (int) ($queue['failed'] ?? 0)) ?></p>
        <p class="stat__hint">Need attention</p>
    </div>
    <div class="stat">
        <p class="stat__label">Delivered / processed</p>
        <p class="stat__value"><?= e((string) ((int) ($queue['delivered'] ?? 0) + (int) ($queue['processed'] ?? 0))) ?></p>
        <p class="stat__hint">Successfully synchronised</p>
    </div>
</div>

<div class="tabs">
    <?php foreach ($tabs as $key => $label): ?>
        <a href="<?= e(url('admin/logs?tab=' . $key)) ?>" class="<?= $tab === $key ? 'is-active' : '' ?>"><?= e($label) ?></a>
    <?php endforeach; ?>
</div>

<div class="a-card">
    <div class="a-card__head"><h2><?= e($tabs[$tab] ?? 'Logs') ?></h2><span class="badge badge--outline"><?= e((string) count($rows)) ?> rows</span></div>
    <div class="a-card__body a-card__body--flush">
        <?php if (!$rows): ?>
            <div class="table-empty">Nothing logged in this view yet.</div>
        <?php elseif ($tab === 'sync'): ?>
            <div class="table-wrap">
                <table class="table">
                    <thead><tr><th>Event</th><th>Type</th><th>Direction</th><th>Status</th><th class="num">Attempts</th><th>Created</th><th>Error</th><th></th></tr></thead>
                    <tbody>
                    <?php foreach ($rows as $row): ?>
                        <tr>
                            <td class="mono"><?= e(substr((string) $row['event_id'], 0, 12)) ?>…</td>
                            <td><?= e((string) $row['event_type']) ?><span class="sub"><?= e((string) ($row['aggregate_type'] ? $row['aggregate_type'] . ' #' . $row['aggregate_id'] : '')) ?></span></td>
                            <td><span class="badge badge--<?= $row['direction'] === 'to_pms' ? 'info' : 'teal' ?>"><?= $row['direction'] === 'to_pms' ? 'Website → PMS' : 'PMS → Website' ?></span></td>
                            <td><span class="badge badge--<?= $row['status'] === 'processed' ? 'success' : ($row['status'] === 'failed' ? 'danger' : 'warning') ?>"><?= e(ucfirst((string) $row['status'])) ?></span></td>
                            <td class="num"><?= e((string) (int) $row['attempts']) ?></td>
                            <td><?= e(dt_local((string) $row['created_at'], 'd M, H:i')) ?></td>
                            <td><?= $row['last_error'] ? '<span class="badge badge--danger">' . e(mb_substr((string) $row['last_error'], 0, 60)) . '</span>' : '<span class="muted">—</span>' ?></td>
                            <td>
                                <?php if ($row['status'] === 'failed'): ?>
                                    <form method="post" action="<?= e(url('admin/logs/retry/' . $row['id'])) ?>">
                                        <input type="hidden" name="_token" value="<?= e($csrf) ?>">
                                        <button class="btn btn--ghost btn--sm" type="submit">Retry</button>
                                    </form>
                                <?php endif; ?>
                            </td>
                        </tr>
                    <?php endforeach; ?>
                    </tbody>
                </table>
            </div>
        <?php elseif ($tab === 'email'): ?>
            <div class="table-wrap">
                <table class="table">
                    <thead><tr><th>To</th><th>Subject</th><th>Template</th><th>Status</th><th>Sent</th><th>Error</th></tr></thead>
                    <tbody>
                    <?php foreach ($rows as $row): ?>
                        <tr>
                            <td><?= e((string) $row['to_email']) ?></td>
                            <td><?= e((string) $row['subject']) ?></td>
                            <td class="mono"><?= e((string) ($row['template'] ?: '—')) ?></td>
                            <td><span class="badge badge--<?= $row['status'] === 'sent' ? 'success' : ($row['status'] === 'failed' ? 'danger' : 'warning') ?>"><?= e(ucfirst((string) $row['status'])) ?></span></td>
                            <td><?= $row['sent_at'] ? e(dt_local((string) $row['sent_at'], 'd M, H:i')) : '—' ?></td>
                            <td><?= $row['error'] ? '<span class="badge badge--danger">' . e(mb_substr((string) $row['error'], 0, 60)) . '</span>' : '<span class="muted">—</span>' ?></td>
                        </tr>
                    <?php endforeach; ?>
                    </tbody>
                </table>
            </div>
        <?php elseif ($tab === 'security'): ?>
            <div class="table-wrap">
                <table class="table">
                    <thead><tr><th>When</th><th>Event</th><th>Email</th><th>IP</th><th>Detail</th></tr></thead>
                    <tbody>
                    <?php foreach ($rows as $row): ?>
                        <tr>
                            <td><?= e(dt_local((string) $row['created_at'], 'd M, H:i')) ?></td>
                            <td><span class="badge badge--<?= str_contains((string) $row['event'], 'fail') || str_contains((string) $row['event'], 'bad') ? 'danger' : 'muted' ?>"><?= e(str_replace('_', ' ', (string) $row['event'])) ?></span></td>
                            <td><?= e((string) ($row['email'] ?: '—')) ?></td>
                            <td class="mono"><?= e((string) ($row['ip_address'] ?: '—')) ?></td>
                            <td><?= e((string) ($row['detail'] ?: '—')) ?></td>
                        </tr>
                    <?php endforeach; ?>
                    </tbody>
                </table>
            </div>
        <?php elseif ($tab === 'activity'): ?>
            <div class="table-wrap">
                <table class="table">
                    <thead><tr><th>When</th><th>Staff</th><th>Action</th><th>Entity</th><th>Details</th></tr></thead>
                    <tbody>
                    <?php foreach ($rows as $row): ?>
                        <tr>
                            <td><?= e(dt_local((string) $row['created_at'], 'd M, H:i')) ?></td>
                            <td><?= e((string) ($row['user_name'] ?: 'System')) ?></td>
                            <td class="mono"><?= e((string) $row['action']) ?></td>
                            <td><?= e((string) ($row['entity_type'] ?: '—')) ?><?= $row['entity_id'] ? ' #' . e((string) $row['entity_id']) : '' ?></td>
                            <td><?= e(mb_substr((string) ($row['details'] ?: '—'), 0, 120)) ?></td>
                        </tr>
                    <?php endforeach; ?>
                    </tbody>
                </table>
            </div>
        <?php else: ?>
            <div class="table-wrap">
                <table class="table">
                    <thead><tr><th>When</th><th>Event ID</th><th>Type</th><th>Status</th><th>Error</th></tr></thead>
                    <tbody>
                    <?php foreach ($rows as $row): ?>
                        <tr>
                            <td><?= e(dt_local((string) $row['created_at'], 'd M, H:i')) ?></td>
                            <td class="mono"><?= e(substr((string) $row['event_id'], 0, 18)) ?></td>
                            <td><?= e((string) ($row['event_type'] ?? '—')) ?></td>
                            <td><span class="badge badge--<?= ($row['status'] ?? '') === 'processed' ? 'success' : (($row['status'] ?? '') === 'failed' ? 'danger' : 'warning') ?>"><?= e(ucfirst((string) ($row['status'] ?? 'received'))) ?></span></td>
                            <td><?= !empty($row['last_error']) ? e(mb_substr((string) $row['last_error'], 0, 80)) : '<span class="muted">—</span>' ?></td>
                        </tr>
                    <?php endforeach; ?>
                    </tbody>
                </table>
            </div>
        <?php endif; ?>
    </div>
    <div class="a-card__foot">
        <p class="url-preview">Logs never contain passwords, API secrets or card data. Credentials are stored encrypted in the database and are never written to log files.</p>
    </div>
</div>
