<?php
/**
 * Availability snapshot published by Nexuzy PMS.
 *
 * @var array<int, array<string, mixed>> $roomTypes
 * @var array<int, array<int, array<string, mixed>>> $snapshot
 * @var string|null $latest
 * @var array<string, mixed> $pms
 * @var string $csrf
 */
?>
<div class="alert <?= !empty($pms['online']) ? 'alert--success' : 'alert--warning' ?>">
    <span aria-hidden="true"><?= !empty($pms['online']) ? '✓' : '!' ?></span>
    <p>
        <?php if (!empty($pms['online'])): ?>
            <strong>Availability is live.</strong> Nexuzy PMS last published inventory
            <?= $latest ? e(dt_local((string) $latest)) : 'recently' ?>.
        <?php elseif (!empty($pms['connected'])): ?>
            <strong>Nexuzy PMS has not synced recently.</strong> Availability below may be stale. The website keeps taking
            bookings — including online payment — from this last published inventory, and those bookings confirm themselves
            when the sync returns.
        <?php else: ?>
            <strong>Nexuzy PMS is not connected.</strong> No inventory is published to the website yet.
        <?php endif; ?>
    </p>
</div>

<?php if (empty($pms['online'])): ?>
    <div class="a-card">
        <div class="a-card__head">
            <div>
                <h2>Sync status and what the website does meanwhile</h2>
                <p>Bookings continue from the last inventory the hotel system published. Full and advance payments are accepted and confirm themselves when the PMS reconnects.</p>
            </div>
        </div>
        <div class="a-card__body">
            <dl class="kv kv--tight">
                <div><dt>Last contact from PMS</dt><dd><?= !empty($pms['last_contact']) ? e(dt_local((string) $pms['last_contact'])) : 'never' ?></dd></div>
                <div><dt>Connection key</dt><dd class="mono"><?= !empty($pms['key_id']) ? e(substr((string) $pms['key_id'], 0, 14)) . '…' : '—' ?></dd></div>
                <div><dt>Events waiting for the PMS</dt><dd><?= (int) ($pms['pending'] ?? 0) ?></dd></div>
                <div><dt>Failed sync events</dt><dd><?= (int) ($pms['failed'] ?? 0) ?></dd></div>
            </dl>
            <?php if (!empty($pms['hint'])): ?>
                <p class="hint" style="margin-top:.8rem"><?= e((string) $pms['hint']) ?></p>
            <?php endif; ?>
            <?php if (!empty($pms['last_error'])): ?>
                <p class="hint"><strong>Last error reported while applying a sync:</strong> <?= e(mb_substr((string) $pms['last_error'], 0, 300)) ?></p>
            <?php endif; ?>
            <div class="row-actions" style="margin-top:.8rem">
                <a class="btn btn--ghost btn--sm" href="<?= e(url('admin/logs?tab=sync')) ?>">Open PMS sync log</a>
                <a class="btn btn--ghost btn--sm" href="<?= e(url('admin/settings#pms')) ?>">Connection settings</a>
            </div>
        </div>
    </div>
<?php endif; ?>

<div class="a-card">
    <div class="a-card__head">
        <div>
            <h2>Availability — next 14 days</h2>
            <p>Free rooms per category per night, as published by the hotel system.</p>
        </div>
        <div class="row-actions">
            <?php if (!empty($pms['connected'])): ?>
                <form method="post" action="<?= e(url('admin/availability/sync')) ?>">
                    <input type="hidden" name="_token" value="<?= e($csrf) ?>">
                    <button class="btn btn--primary btn--sm" type="submit">Sync now</button>
                </form>
            <?php else: ?>
                <a class="btn btn--ghost btn--sm" href="<?= e(url('admin/settings')) ?>">Connect PMS</a>
            <?php endif; ?>
        </div>
    </div>
    <div class="a-card__body a-card__body--flush">
        <?php if (!$roomTypes): ?>
            <div class="table-empty">No room categories yet. Connect Nexuzy PMS to publish your rooms.</div>
        <?php else: ?>
            <div class="table-wrap">
                <table class="table">
                    <thead>
                        <tr>
                            <th>Room category</th>
                            <?php
                            $days = [];
                            for ($i = 0; $i < 14; $i++) {
                                $days[] = (new DateTimeImmutable('+' . $i . ' days'))->format('Y-m-d');
                            }
                            foreach ($days as $day): ?>
                                <th class="num" title="<?= e($day) ?>">
                                    <?= e(date('D', strtotime($day))) ?><br>
                                    <span class="muted" style="font-weight:500"><?= e(date('d', strtotime($day))) ?></span>
                                </th>
                            <?php endforeach; ?>
                        </tr>
                    </thead>
                    <tbody>
                    <?php foreach ($roomTypes as $room): ?>
                        <?php
                        $byDate = [];
                        foreach ($snapshot[(int) $room['id']] ?? [] as $row) {
                            $byDate[(string) $row['stay_date']] = $row;
                        }
                        ?>
                        <tr>
                            <td>
                                <a class="strong" href="<?= e(url('admin/rooms/' . $room['id'])) ?>"><?= e($room['name']) ?></a>
                                <span class="sub"><?= e((string) $room['total_rooms']) ?> physical rooms</span>
                            </td>
                            <?php foreach ($days as $day): ?>
                                <?php $cell = $byDate[$day] ?? null; ?>
                                <td class="num">
                                    <?php if ($cell === null): ?>
                                        <span class="muted">—</span>
                                    <?php else: ?>
                                        <span class="badge badge--<?= (int) $cell['available_count'] > 0 ? 'success' : 'danger' ?>"><?= e((string) (int) $cell['available_count']) ?></span>
                                    <?php endif; ?>
                                </td>
                            <?php endforeach; ?>
                        </tr>
                    <?php endforeach; ?>
                    </tbody>
                </table>
            </div>
        <?php endif; ?>
    </div>
    <div class="a-card__foot">
        <p class="url-preview">
            The website never writes inventory back to Nexuzy PMS. Holds created by pending requests are released
            automatically when a request expires or is rejected; the PMS always re-checks availability before confirming.
        </p>
    </div>
</div>
