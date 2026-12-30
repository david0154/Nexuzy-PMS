<?php
/**
 * Payment detail with gateway references and refund history.
 *
 * @var array<string, mixed> $payment
 * @var array<int, array<string, mixed>> $refunds
 */
$onlineGateways = ['razorpay' => 'Razorpay', 'cashfree' => 'Cashfree', 'paytm' => 'Paytm'];
$gatewayKey = (string) $payment['gateway'];
$gatewayLabel = isset($onlineGateways[$gatewayKey]) ? $onlineGateways[$gatewayKey] . ' (online)' : ($gatewayKey === 'manual' ? 'Recorded directly at the hotel' : ucfirst($gatewayKey));
$gatewayName = $onlineGateways[$gatewayKey] ?? 'Gateway';
?>
<div class="a-grid a-grid--2">
    <div class="a-card">
        <div class="a-card__head">
            <div>
                <h2 class="mono"><?= e((string) ($payment['receipt_number'] ?: 'Payment #' . $payment['id'])) ?></h2>
                <p><?= e($gatewayLabel) ?></p>
            </div>
            <span class="badge badge--<?= $payment['status'] === 'paid' ? 'success' : ($payment['status'] === 'failed' ? 'danger' : 'warning') ?>"><?= e(ucfirst(str_replace('_', ' ', (string) $payment['status']))) ?></span>
        </div>
        <div class="a-card__body">
            <dl class="kv kv--tight">
                <div><dt>Amount</dt><dd class="strong"><?= e(money((float) $payment['amount'], (string) $payment['currency'])) ?></dd></div>
                <div><dt>Kind</dt><dd><?= e(ucfirst((string) $payment['payment_kind'])) ?></dd></div>
                <div><dt>Method</dt><dd><?= e(ucwords(str_replace('_', ' ', (string) ($payment['method'] ?: '—')))) ?></dd></div>
                <div><dt>Paid at</dt><dd><?= $payment['paid_at'] ? e(dt_local((string) $payment['paid_at'])) : '—' ?></dd></div>
                <div><dt>Recorded by</dt><dd><?= e((string) ($payment['recorded_by'] ?: 'Gateway callback')) ?></dd></div>
                <?php if (!empty($payment['razorpay_order_id'])): ?>
                    <div><dt><?= e($gatewayName) ?> order</dt><dd class="mono"><?= e((string) $payment['razorpay_order_id']) ?></dd></div>
                <?php endif; ?>
                <?php if (!empty($payment['razorpay_payment_id'])): ?>
                    <div><dt><?= e($gatewayName) ?> payment</dt><dd class="mono"><?= e((string) $payment['razorpay_payment_id']) ?></dd></div>
                <?php endif; ?>
                <?php if (!empty($payment['transaction_ref'])): ?>
                    <div><dt>Transaction ref</dt><dd class="mono"><?= e((string) $payment['transaction_ref']) ?></dd></div>
                <?php endif; ?>
                <?php if (!empty($payment['notes'])): ?>
                    <div><dt>Notes</dt><dd><?= e((string) $payment['notes']) ?></dd></div>
                <?php endif; ?>
                <div><dt>Created</dt><dd><?= e(dt_local((string) $payment['created_at'])) ?></dd></div>
            </dl>
        </div>
        <div class="a-card__foot">
            <div class="row-actions">
                <a class="btn btn--primary btn--sm" href="<?= e(url('admin/reservations/' . $payment['booking_id'])) ?>">Open booking</a>
                <a class="btn btn--ghost btn--sm" href="<?= e(url('admin/reservations/' . $payment['booking_id'] . '/document/receipt')) ?>" target="_blank" rel="noopener">Receipt PDF</a>
            </div>
        </div>
    </div>

    <div class="a-card">
        <div class="a-card__head"><h2>Booking</h2></div>
        <div class="a-card__body">
            <dl class="kv kv--tight">
                <div><dt>Booking number</dt><dd class="mono"><?= e((string) ($payment['booking_number'] ?: '—')) ?></dd></div>
                <div><dt>Request reference</dt><dd class="mono"><?= e((string) $payment['request_reference']) ?></dd></div>
                <div><dt>Guest</dt><dd><?= e($payment['guest_name']) ?></dd></div>
                <div><dt>Guest email</dt><dd><?= e($payment['guest_email']) ?></dd></div>
                <div><dt>Booking total</dt><dd><?= e(money((float) $payment['total_amount'])) ?></dd></div>
                <div><dt>Paid so far</dt><dd><?= e(money((float) $payment['paid_amount'])) ?></dd></div>
                <div><dt>Balance</dt><dd class="strong"><?= e(money((float) $payment['balance_amount'])) ?></dd></div>
            </dl>
        </div>
    </div>
</div>

<div class="a-card">
    <div class="a-card__head"><h2>Refunds for this payment</h2><a class="btn btn--ghost btn--sm" href="<?= e(url('admin/refunds')) ?>">All refunds</a></div>
    <div class="a-card__body a-card__body--flush">
        <?php if (!$refunds): ?>
            <div class="table-empty">No refunds recorded against this payment.</div>
        <?php else: ?>
            <div class="table-wrap">
                <table class="table">
                    <thead><tr><th>Created</th><th>Amount</th><th>Status</th><th>Gateway refund</th><th>Reason</th><th>Processed</th></tr></thead>
                    <tbody>
                    <?php foreach ($refunds as $refund): ?>
                        <tr>
                            <td><?= e(dt_local((string) $refund['created_at'])) ?></td>
                            <td class="num"><?= e(money((float) $refund['amount'])) ?></td>
                            <td><span class="badge badge--<?= $refund['status'] === 'processed' ? 'success' : ($refund['status'] === 'failed' ? 'danger' : 'warning') ?>"><?= e(ucfirst((string) $refund['status'])) ?></span></td>
                            <td class="mono"><?= e((string) ($refund['gateway_refund_id'] ?: '—')) ?></td>
                            <td><?= e((string) ($refund['reason'] ?: '—')) ?></td>
                            <td><?= $refund['processed_at'] ? e(dt_local((string) $refund['processed_at'])) : '—' ?></td>
                        </tr>
                    <?php endforeach; ?>
                    </tbody>
                </table>
            </div>
        <?php endif; ?>
    </div>
</div>
