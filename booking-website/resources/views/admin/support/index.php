<?php
/**
 * Guest messages from the website contact form.
 *
 * @var array<int, array<string, mixed>> $messages
 * @var string $status
 * @var array<string, int> $counts
 */
$tabs = [
    'all' => 'All',
    'new' => 'New',
    'replied' => 'Replied',
    'closed' => 'Closed',
];
?>
<div class="stats">
    <div class="stat stat--warn">
        <p class="stat__label">Waiting for a reply</p>
        <p class="stat__value"><?= e((string) (int) ($counts['new'] ?? 0)) ?></p>
        <p class="stat__hint">New messages from the website</p>
    </div>
    <div class="stat">
        <p class="stat__label">Replied</p>
        <p class="stat__value"><?= e((string) (int) ($counts['replied'] ?? 0)) ?></p>
        <p class="stat__hint">Answered by staff</p>
    </div>
    <div class="stat">
        <p class="stat__label">Closed</p>
        <p class="stat__value"><?= e((string) (int) ($counts['closed'] ?? 0)) ?></p>
        <p class="stat__hint">No further action needed</p>
    </div>
</div>

<div class="tabs">
    <?php foreach ($tabs as $key => $label): ?>
        <a href="<?= e(url('admin/messages' . ($key === 'all' ? '' : '?status=' . $key))) ?>" class="<?= $status === $key ? 'is-active' : '' ?>"><?= e($label) ?></a>
    <?php endforeach; ?>
</div>

<div class="a-card">
    <div class="a-card__head">
        <div>
            <h2><?= e($tabs[$status] ?? 'All') ?> guest messages</h2>
            <p>Every enquiry from the website contact form is kept here, even if the hotel mailbox could not receive it.</p>
        </div>
        <span class="badge badge--outline"><?= e((string) count($messages)) ?> rows</span>
    </div>
    <div class="a-card__body a-card__body--flush">
        <?php if (!$messages): ?>
            <div class="table-empty">No guest messages yet. Enquiries sent from the website contact page appear here.</div>
        <?php else: ?>
            <div class="table-wrap">
                <table class="table">
                    <thead>
                        <tr>
                            <th>Received</th>
                            <th>Guest</th>
                            <th>Message</th>
                            <th>Status</th>
                            <th></th>
                        </tr>
                    </thead>
                    <tbody>
                    <?php foreach ($messages as $row): ?>
                        <tr>
                            <td><?= e(dt_local((string) $row['created_at'], 'd M, H:i')) ?></td>
                            <td>
                                <span class="strong"><?= e((string) $row['name']) ?></span>
                                <span class="sub"><?= e((string) $row['email']) ?></span>
                            </td>
                            <td style="max-width:420px">
                                <?= e(mb_substr((string) $row['message'], 0, 120)) ?><?= mb_strlen((string) $row['message']) > 120 ? '…' : '' ?>
                            </td>
                            <td>
                                <span class="badge badge--<?= $row['status'] === 'new' ? 'warning' : ($row['status'] === 'replied' ? 'success' : 'muted') ?>"><?= e(ucfirst((string) $row['status'])) ?></span>
                            </td>
                            <td class="num">
                                <a class="btn btn--ghost btn--sm" href="<?= e(url('admin/messages/' . (int) $row['id'])) ?>">Open</a>
                            </td>
                        </tr>
                    <?php endforeach; ?>
                    </tbody>
                </table>
            </div>
        <?php endif; ?>
    </div>
</div>
