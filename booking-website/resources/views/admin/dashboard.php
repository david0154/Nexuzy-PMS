<?php
/**
 * Admin dashboard.
 *
 * @var array<string, mixed> $stats
 * @var array<int, array<string, mixed>> $arrivals
 * @var array<int, array<string, mixed>> $recent
 * @var array<int, array<string, mixed>> $needsAction
 * @var float $weekRevenue
 * @var array<string, mixed> $pms
 * @var array<string, mixed> $queue
 * @var array<string, mixed> $hotel
 */
$pending = (int) ($stats['pending_requests'] ?? 0);
$failed = (int) ($stats['failed_events'] ?? 0);
?>
<div class="stats">
    <div class="stat">
        <p class="stat__label">Today's arrivals</p>
        <p class="stat__value"><?= e((string) (int) ($stats['arrivals'] ?? 0)) ?></p>
        <p class="stat__hint"><a href="<?= e(url('admin/reservations?from=' . urlencode(date('Y-m-d')) . '&to=' . urlencode(date('Y-m-d')))) ?>">View today's check-ins</a></p>
    </div>
    <div class="stat stat--warn">
        <p class="stat__label">Awaiting hotel action</p>
        <p class="stat__value"><?= e((string) $pending) ?></p>
        <p class="stat__hint"><a href="<?= e(url('admin/reservations?status=new_requests')) ?>">Approve or reject requests</a></p>
    </div>
    <div class="stat stat--gold">
        <p class="stat__label">Collected today</p>
        <p class="stat__value"><?= e(money((float) ($stats['today_collected'] ?? 0))) ?></p>
        <p class="stat__hint"><?= e(money($weekRevenue)) ?> in the last 7 days</p>
    </div>
    <div class="stat stat--info">
        <p class="stat__label">Confirmed stays</p>
        <p class="stat__value"><?= e((string) (int) ($stats['confirmed'] ?? 0)) ?></p>
        <p class="stat__hint">All confirmed website bookings</p>
    </div>
    <div class="stat stat--danger">
        <p class="stat__label">Needs reconciliation</p>
        <p class="stat__value"><?= e((string) (int) ($stats['reconciliation'] ?? 0)) ?></p>
        <p class="stat__hint"><a href="<?= e(url('admin/reservations?status=RECONCILIATION_REQUIRED')) ?>">Paid but unconfirmed</a></p>
    </div>
</div>

<?php if ($pending > 0 || (int) ($stats['reconciliation'] ?? 0) > 0 || $failed > 0): ?>
    <div class="alert alert--warning">
        <span aria-hidden="true">!</span>
        <p>
            <?php if ($pending > 0): ?><strong><?= e((string) $pending) ?></strong> request(s) need hotel confirmation. <?php endif; ?>
            <?php if ((int) ($stats['reconciliation'] ?? 0) > 0): ?><strong><?= e((string) (int) $stats['reconciliation']) ?></strong> paid booking(s) could not be confirmed by Nexuzy PMS and need a refund or alternative room. <?php endif; ?>
            <?php if ($failed > 0): ?><strong><?= e((string) $failed) ?></strong> synchronisation event(s) failed — <a href="<?= e(url('admin/logs?tab=sync')) ?>">review the logs</a>. <?php endif; ?>
        </p>
    </div>
<?php endif; ?>

<?php if (empty($pms['connected'])): ?>
    <div class="alert alert--info">
        <span aria-hidden="true">i</span>
        <p>
            <strong>Nexuzy PMS is not connected.</strong>
            The website can still take reservation requests, but availability and final confirmation must be handled by staff.
            <a href="<?= e(url('admin/settings')) ?>">Generate integration credentials</a> to connect your hotel system.
        </p>
    </div>
<?php elseif (empty($pms['online'])): ?>
    <div class="alert alert--warning">
        <span aria-hidden="true">!</span>
        <p>
            <strong>Nexuzy PMS is offline.</strong>
            <?= e((string) ($pms['detail'] ?? '')) ?>
            The website keeps taking bookings, including full and advance payments, from the last inventory the PMS published; those bookings confirm themselves when the sync returns.
        </p>
    </div>
<?php endif; ?>

<div class="a-grid a-grid--sidebar">
    <div>
        <div class="a-card">
            <div class="a-card__head">
                <div>
                    <h2>Needs your attention</h2>
                    <p>New requests, cancellations and payments that require a decision.</p>
                </div>
                <a class="btn btn--ghost btn--sm" href="<?= e(url('admin/reservations')) ?>">All reservations</a>
            </div>
            <div class="a-card__body a-card__body--flush">
                <?php if (!$needsAction): ?>
                    <div class="table-empty">Nothing waiting. Every request has been handled.</div>
                <?php else: ?>
                    <div class="table-wrap">
                        <table class="table">
                            <thead>
                                <tr>
                                    <th>Booking</th>
                                    <th>Guest</th>
                                    <th>Stay</th>
                                    <th>Status</th>
                                    <th class="num">Total</th>
                                    <th></th>
                                </tr>
                            </thead>
                            <tbody>
                                <?php foreach ($needsAction as $row): ?>
                                    <tr>
                                        <td>
                                            <span class="strong mono"><?= e($row['booking_number'] ?: $row['request_reference']) ?></span>
                                            <span class="sub"><?= e(ucfirst((string) $row['booking_method'])) ?> booking</span>
                                        </td>
                                        <td>
                                            <span class="strong"><?= e($row['guest_name']) ?></span>
                                            <span class="sub"><?= e($row['guest_phone']) ?></span>
                                        </td>
                                        <td>
                                            <?= e(date('d M', strtotime((string) $row['check_in']))) ?> →
                                            <?= e(date('d M Y', strtotime((string) $row['check_out']))) ?>
                                            <span class="sub"><?= e($row['room_type_name']) ?></span>
                                        </td>
                                        <td><span class="badge badge--<?= e(status_tone((string) $row['status'])) ?>"><?= e(status_label((string) $row['status'])) ?></span></td>
                                        <td class="num"><?= e(money((float) $row['total_amount'])) ?></td>
                                        <td><a class="btn btn--primary btn--sm" href="<?= e(url('admin/reservations/' . $row['id'])) ?>">Open</a></td>
                                    </tr>
                                <?php endforeach; ?>
                            </tbody>
                        </table>
                    </div>
                <?php endif; ?>
            </div>
        </div>

        <div class="a-card">
            <div class="a-card__head">
                <h2>Latest website bookings</h2>
                <a class="btn btn--ghost btn--sm" href="<?= e(url('admin/reservations')) ?>">View all</a>
            </div>
            <div class="a-card__body a-card__body--flush">
                <?php if (!$recent): ?>
                    <div class="table-empty">No bookings yet. Share your website to start receiving reservations.</div>
                <?php else: ?>
                    <div class="table-wrap">
                        <table class="table">
                            <thead>
                                <tr><th>Reference</th><th>Guest</th><th>Room</th><th>Status</th><th class="num">Paid</th><th class="num">Balance</th></tr>
                            </thead>
                            <tbody>
                                <?php foreach ($recent as $row): ?>
                                    <tr>
                                        <td>
                                            <a class="strong mono" href="<?= e(url('admin/reservations/' . $row['id'])) ?>"><?= e($row['booking_number'] ?: $row['request_reference']) ?></a>
                                            <span class="sub"><?= e(dt_local((string) $row['created_at'], 'd M, H:i')) ?></span>
                                        </td>
                                        <td><?= e($row['guest_name']) ?><span class="sub"><?= e($row['guest_email']) ?></span></td>
                                        <td><?= e($row['room_type_name']) ?><span class="sub"><?= e($row['nights']) ?> night(s)</span></td>
                                        <td><span class="badge badge--<?= e(status_tone((string) $row['status'])) ?>"><?= e(status_label((string) $row['status'])) ?></span></td>
                                        <td class="num"><?= e(money((float) $row['paid_amount'])) ?></td>
                                        <td class="num <?= (float) $row['balance_amount'] > 0 ? 'strong' : '' ?>"><?= e(money((float) $row['balance_amount'])) ?></td>
                                    </tr>
                                <?php endforeach; ?>
                            </tbody>
                        </table>
                    </div>
                <?php endif; ?>
            </div>
        </div>
    </div>

    <div>
        <div class="a-card">
            <div class="a-card__head">
                <h2>Arriving today</h2>
                <span class="badge badge--teal"><?= e(date('d M Y')) ?></span>
            </div>
            <div class="a-card__body a-card__body--flush">
                <?php if (!$arrivals): ?>
                    <div class="table-empty">No confirmed arrivals today.</div>
                <?php else: ?>
                    <table class="table" style="min-width:0">
                        <tbody>
                        <?php foreach ($arrivals as $row): ?>
                            <tr>
                                <td>
                                    <a class="strong" href="<?= e(url('admin/reservations/' . $row['id'])) ?>"><?= e($row['guest_name']) ?></a>
                                    <span class="sub"><?= e($row['room_type_name']) ?> · <?= e((string) $row['adults']) ?> adult(s)<?= (int) $row['children'] > 0 ? ', ' . e((string) $row['children']) . ' child(ren)' : '' ?></span>
                                </td>
                                <td class="num">
                                    <?php if ((float) $row['balance_amount'] > 0): ?>
                                        <span class="badge badge--warning">Due <?= e(money((float) $row['balance_amount'])) ?></span>
                                    <?php else: ?>
                                        <span class="badge badge--success">Paid</span>
                                    <?php endif; ?>
                                </td>
                            </tr>
                        <?php endforeach; ?>
                        </tbody>
                    </table>
                <?php endif; ?>
            </div>
        </div>

        <div class="a-card">
            <div class="a-card__head"><h2>Nexuzy PMS</h2></div>
            <div class="a-card__body">
                <dl class="kv kv--tight">
                    <div>
                        <dt>Status</dt>
                        <dd>
                            <span class="status-dot <?= !empty($pms['online']) ? 'status-dot--on' : (!empty($pms['connected']) ? 'status-dot--off' : '') ?>"></span>
                            <?= e((string) ($pms['label'] ?? 'Not connected')) ?>
                        </dd>
                    </div>
                    <div><dt>Last sync</dt><dd><?= e($pms['last_sync'] ? dt_local((string) $pms['last_sync']) : 'Never') ?></dd></div>
                    <div><dt>Waiting events</dt><dd><?= e((string) (int) ($queue['pending'] ?? 0)) ?></dd></div>
                    <div><dt>Failed events</dt><dd><?= e((string) (int) ($queue['failed'] ?? 0)) ?></dd></div>
                </dl>
                <?php if (!empty($pms['last_error'])): ?>
                    <div class="alert alert--danger" style="margin-top:.8rem"><p><strong>Last error:</strong> <?= e((string) $pms['last_error']) ?></p></div>
                <?php endif; ?>
                <div class="row-actions" style="margin-top:.9rem">
                    <a class="btn btn--ghost btn--sm" href="<?= e(url('admin/logs?tab=sync')) ?>">Sync log</a>
                    <a class="btn btn--ghost btn--sm" href="<?= e(url('admin/availability')) ?>">Availability</a>
                    <?php if (!empty($isAdmin)): ?>
                        <a class="btn btn--ghost btn--sm" href="<?= e(url('admin/settings')) ?>">Settings</a>
                    <?php endif; ?>
                </div>
            </div>
        </div>

        <div class="a-card">
            <div class="a-card__head"><h2>Quick actions</h2></div>
            <div class="a-card__body">
                <div class="row-actions">
                    <a class="btn btn--primary btn--sm" href="<?= e(url('admin/reservations?status=new_requests')) ?>">New requests</a>
                    <a class="btn btn--ghost btn--sm" href="<?= e(url('admin/rooms')) ?>">Room categories</a>
                    <a class="btn btn--ghost btn--sm" href="<?= e(url('admin/rates')) ?>">Rates</a>
                    <a class="btn btn--ghost btn--sm" href="<?= e(url('admin/coupons')) ?>">Coupons</a>
                    <a class="btn btn--ghost btn--sm" href="<?= e(url('admin/payments')) ?>">Payments</a>
                    <a class="btn btn--ghost btn--sm" href="<?= e(url('admin/pages')) ?>">Website pages</a>
                </div>
            </div>
        </div>
    </div>
</div>
