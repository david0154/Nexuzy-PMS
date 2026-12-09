<?php
/**
 * Customer profile with booking history.
 *
 * @var array<string, mixed> $customer
 * @var array<int, array<string, mixed>> $bookings
 * @var bool $isAdmin
 * @var string $csrf
 */
$totalPaid = 0.0;
foreach ($bookings as $booking) {
    $totalPaid += (float) $booking['paid_amount'];
}
?>
<div class="a-grid a-grid--sidebar">
    <div>
        <div class="a-card">
            <div class="a-card__head">
                <div class="field-row">
                    <span class="avatar-lg"><?= e(initals_of((string) $customer['name'])) ?></span>
                    <div>
                        <h2><?= e($customer['name']) ?></h2>
                        <p><?= e($customer['email']) ?><?= !empty($customer['phone']) ? ' · ' . e($customer['phone']) : '' ?></p>
                    </div>
                </div>
                <a class="btn btn--ghost btn--sm" href="<?= e(url('admin/customers')) ?>">← Customers</a>
            </div>
            <div class="a-card__body">
                <dl class="kv kv--tight">
                    <div><dt>Account</dt><dd>#<?= e((string) $customer['id']) ?> · <?= e(ucfirst((string) $customer['role'])) ?></dd></div>
                    <div><dt>Email verified</dt><dd><?= !empty($customer['email_verified_at']) ? e(dt_local((string) $customer['email_verified_at'], 'd M Y, H:i')) : '<span class="badge badge--warning">Not verified</span>' ?></dd></div>
                    <div><dt>Signed up</dt><dd><?= e(dt_local((string) $customer['created_at'])) ?></dd></div>
                    <div><dt>Last sign-in</dt><dd><?= $customer['last_login_at'] ? e(dt_local((string) $customer['last_login_at'])) : '—' ?></dd></div>
                    <div><dt>Bookings</dt><dd><?= e((string) count($bookings)) ?></dd></div>
                    <div><dt>Lifetime paid</dt><dd class="strong"><?= e(money($totalPaid)) ?></dd></div>
                </dl>
            </div>
            <div class="a-card__foot">
                <div class="row-actions">
                    <a class="btn btn--ghost btn--sm" href="mailto:<?= e((string) $customer['email']) ?>">Email customer</a>
                    <?php if (!empty($customer['phone'])): ?>
                        <a class="btn btn--ghost btn--sm" href="tel:<?= e((string) $customer['phone']) ?>">Call</a>
                    <?php endif; ?>
                    <?php if ($isAdmin): ?>
                        <form method="post" action="<?= e(url('admin/customers/' . $customer['id'] . '/toggle')) ?>" data-confirm="<?= (int) $customer['is_active'] === 1 ? 'Disable this customer account? They are signed out immediately.' : 'Re-activate this customer account?' ?>">
                            <input type="hidden" name="_token" value="<?= e($csrf) ?>">
                            <button class="btn <?= (int) $customer['is_active'] === 1 ? 'btn--danger' : 'btn--primary' ?> btn--sm" type="submit">
                                <?= (int) $customer['is_active'] === 1 ? 'Disable account' : 'Re-activate account' ?>
                            </button>
                        </form>
                    <?php endif; ?>
                </div>
            </div>
        </div>

        <div class="a-card">
            <div class="a-card__head"><h2>Bookings</h2></div>
            <div class="a-card__body a-card__body--flush">
                <?php if (!$bookings): ?>
                    <div class="table-empty">No bookings for this customer yet.</div>
                <?php else: ?>
                    <div class="table-wrap">
                        <table class="table">
                            <thead><tr><th>Reference</th><th>Room</th><th>Stay</th><th>Status</th><th class="num">Total</th><th class="num">Paid</th><th></th></tr></thead>
                            <tbody>
                            <?php foreach ($bookings as $booking): ?>
                                <tr>
                                    <td class="mono"><?= e($booking['booking_number'] ?: $booking['request_reference']) ?></td>
                                    <td><?= e($booking['room_type_name']) ?></td>
                                    <td><?= e(date('d M', strtotime((string) $booking['check_in']))) ?> → <?= e(date('d M Y', strtotime((string) $booking['check_out']))) ?></td>
                                    <td><span class="badge badge--<?= e(status_tone((string) $booking['status'])) ?>"><?= e(status_label((string) $booking['status'])) ?></span></td>
                                    <td class="num"><?= e(money((float) $booking['total_amount'], (string) $booking['currency'])) ?></td>
                                    <td class="num"><?= e(money((float) $booking['paid_amount'], (string) $booking['currency'])) ?></td>
                                    <td><a class="btn btn--ghost btn--sm" href="<?= e(url('admin/reservations/' . $booking['id'])) ?>">Open</a></td>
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
            <div class="a-card__head"><h2>Account notes</h2></div>
            <div class="a-card__body">
                <p class="url-preview">
                    The hotel can see this customer's contact details and booking history only.
                    Card data, passwords and payment credentials are never visible here.
                </p>
                <p class="url-preview">
                    Disabling an account is reversible and does not remove reservations, invoices or refunds.
                </p>
            </div>
        </div>
    </div>
</div>
