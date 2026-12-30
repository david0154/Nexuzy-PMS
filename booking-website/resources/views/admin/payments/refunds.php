<?php
/**
 * Refunds awaiting payout or already processed.
 *
 * @var array<int, array<string, mixed>> $refunds
 * @var bool $isAdmin
 * @var string $csrf
 */
$pending = 0.0;
foreach ($refunds as $refund) {
    if ($refund['status'] !== 'processed') {
        $pending += (float) $refund['amount'];
    }
}
?>
<div class="stats">
    <div class="stat stat--danger">
        <p class="stat__label">Refunds outstanding</p>
        <p class="stat__value"><?= e(money($pending)) ?></p>
        <p class="stat__hint">Not yet marked processed</p>
    </div>
    <div class="stat">
        <p class="stat__label">Refund records</p>
        <p class="stat__value"><?= e((string) count($refunds)) ?></p>
        <p class="stat__hint">Most recent 200</p>
    </div>
</div>

<div class="alert alert--info">
    <span aria-hidden="true">i</span>
    <p>
        Online Razorpay refunds are sent to the gateway automatically when created.
        Cash, UPI and bank refunds must be paid out by the hotel and then marked processed here so the books reconcile.
    </p>
</div>

<div class="a-card">
    <div class="a-card__head"><h2>Refund ledger</h2><a class="btn btn--ghost btn--sm" href="<?= e(url('admin/payments')) ?>">Payments</a></div>
    <div class="a-card__body a-card__body--flush">
        <?php if (!$refunds): ?>
            <div class="table-empty">No refunds recorded. Refunds appear here when a paid booking is rejected, cancelled or reconciled.</div>
        <?php else: ?>
            <div class="table-wrap">
                <table class="table">
                    <thead>
                        <tr><th>Created</th><th>Booking</th><th>Guest</th><th>Source</th><th class="num">Amount</th><th>Status</th><th>Reason</th><th></th></tr>
                    </thead>
                    <tbody>
                    <?php foreach ($refunds as $refund): ?>
                        <tr>
                            <td><?= e(dt_local((string) $refund['created_at'])) ?></td>
                            <td>
                                <a class="mono" href="<?= e(url('admin/reservations/' . $refund['booking_id'])) ?>"><?= e($refund['booking_number'] ?: $refund['request_reference']) ?></a>
                            </td>
                            <td><?= e($refund['guest_name']) ?></td>
                            <td>
                                <?php if (in_array(($refund['gateway'] ?? ''), ['razorpay', 'cashfree', 'paytm'], true)): ?>
                                    <span class="badge badge--info"><?= e(ucfirst((string) $refund['gateway'])) ?></span>
                                <?php elseif (($refund['gateway'] ?? '') === 'manual'): ?>
                                    <span class="badge badge--teal">Direct</span>
                                <?php else: ?>
                                    <span class="badge badge--muted">—</span>
                                <?php endif; ?>
                                <span class="sub"><?= e(ucwords(str_replace('_', ' ', (string) ($refund['method'] ?? '')))) ?></span>
                            </td>
                            <td class="num strong"><?= e(money((float) $refund['amount'])) ?></td>
                            <td><span class="badge badge--<?= $refund['status'] === 'processed' ? 'success' : ($refund['status'] === 'failed' ? 'danger' : 'warning') ?>"><?= e(ucfirst((string) $refund['status'])) ?></span></td>
                            <td><?= e((string) ($refund['reason'] ?: '—')) ?></td>
                            <td>
                                <?php if ($refund['status'] !== 'processed' && $isAdmin): ?>
                                    <form method="post" action="<?= e(url('admin/refunds/' . $refund['id'] . '/processed')) ?>" data-confirm="Mark this refund as paid out? Only confirm once the money has left the hotel account.">
                                        <input type="hidden" name="_token" value="<?= e($csrf) ?>">
                                        <button class="btn btn--ghost btn--sm" type="submit">Mark processed</button>
                                    </form>
                                <?php endif; ?>
                            </td>
                        </tr>
                    <?php endforeach; ?>
                    </tbody>
                </table>
            </div>
        <?php endif; ?>
    </div>
</div>
