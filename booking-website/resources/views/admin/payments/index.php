<?php
/**
 * Payments ledger: Razorpay and direct hotel payments in one list.
 *
 * @var array<int, array<string, mixed>> $payments
 * @var array<string, mixed> $totals
 * @var array<string, string> $filters
 * @var bool $isAdmin
 * @var string $csrf
 */
?>
<div class="stats">
    <div class="stat stat--gold">
        <p class="stat__label">Collected (all time)</p>
        <p class="stat__value"><?= e(money((float) ($totals['collected'] ?? 0))) ?></p>
        <p class="stat__hint">Verified payments only</p>
    </div>
    <div class="stat stat--warn">
        <p class="stat__label">Pending / unverified</p>
        <p class="stat__value"><?= e(money((float) ($totals['pending'] ?? 0))) ?></p>
        <p class="stat__hint">Created but not yet paid</p>
    </div>
    <div class="stat stat--info">
        <p class="stat__label">Rows shown</p>
        <p class="stat__value"><?= e((string) count($payments)) ?></p>
        <p class="stat__hint">Most recent 200 payments</p>
    </div>
</div>

<div class="a-card">
    <div class="a-card__head">
        <form class="filters" method="get" action="<?= e(url('admin/payments')) ?>" style="flex:1">
            <div class="field field--grow">
                <label for="q">Search</label>
                <input type="search" id="q" name="q" value="<?= e($filters['q'] ?? '') ?>" placeholder="Receipt, booking, guest, payment id, reference">
            </div>
            <div class="field">
                <label for="status">Status</label>
                <select id="status" name="status">
                    <option value="">All</option>
                    <?php foreach (['paid', 'created', 'failed', 'refunded', 'partially_refunded'] as $status): ?>
                        <option value="<?= e($status) ?>" <?= ($filters['status'] ?? '') === $status ? 'selected' : '' ?>><?= e(ucwords(str_replace('_', ' ', $status))) ?></option>
                    <?php endforeach; ?>
                </select>
            </div>
            <div class="field">
                <label for="gateway">Source</label>
                <select id="gateway" name="gateway">
                    <option value="">All</option>
                    <option value="razorpay" <?= ($filters['gateway'] ?? '') === 'razorpay' ? 'selected' : '' ?>>Razorpay online</option>
                    <option value="cashfree" <?= ($filters['gateway'] ?? '') === 'cashfree' ? 'selected' : '' ?>>Cashfree online</option>
                    <option value="paytm" <?= ($filters['gateway'] ?? '') === 'paytm' ? 'selected' : '' ?>>Paytm online</option>
                    <option value="manual" <?= ($filters['gateway'] ?? '') === 'manual' ? 'selected' : '' ?>>Direct at hotel</option>
                </select>
            </div>
            <button class="btn btn--primary" type="submit">Filter</button>
            <a class="btn btn--ghost" href="<?= e(url('admin/payments')) ?>">Reset</a>
        </form>
        <?php if ($isAdmin): ?>
            <form method="post" action="<?= e(url('admin/payments/reconcile')) ?>" data-confirm="Check pending online payments against the payment gateways now?">
                <input type="hidden" name="_token" value="<?= e($csrf) ?>">
                <button class="btn btn--gold btn--sm" type="submit">Reconcile online payments</button>
            </form>
        <?php endif; ?>
    </div>

    <div class="a-card__body a-card__body--flush">
        <?php if (!$payments): ?>
            <div class="table-empty">No payments match this filter.</div>
        <?php else: ?>
            <div class="table-wrap">
                <table class="table">
                    <thead>
                        <tr><th>Receipt</th><th>Booking</th><th>Guest</th><th>When</th><th>Source / method</th><th class="num">Amount</th><th>Status</th><th>Reference</th><th></th></tr>
                    </thead>
                    <tbody>
                    <?php foreach ($payments as $payment): ?>
                        <tr>
                            <td class="mono"><?= e((string) ($payment['receipt_number'] ?: '#' . $payment['id'])) ?></td>
                            <td>
                                <a class="mono" href="<?= e(url('admin/reservations/' . $payment['booking_id'])) ?>"><?= e($payment['booking_number'] ?: $payment['request_reference']) ?></a>
                                <span class="sub"><?= e(ucfirst((string) $payment['payment_kind'])) ?></span>
                            </td>
                            <td><?= e($payment['guest_name']) ?></td>
                            <td><?= e(dt_local((string) ($payment['paid_at'] ?: $payment['created_at']))) ?></td>
                            <td>
                                <?php if (in_array($payment['gateway'], ['razorpay', 'cashfree', 'paytm'], true)): ?>
                                    <span class="badge badge--info"><?= e(ucfirst((string) $payment['gateway'])) ?></span>
                                <?php elseif ($payment['gateway'] === 'manual'): ?>
                                    <span class="badge badge--teal">Direct</span>
                                <?php else: ?>
                                    <span class="badge badge--muted"><?= e(ucfirst((string) $payment['gateway'])) ?></span>
                                <?php endif; ?>
                                <span class="sub"><?= e(ucwords(str_replace('_', ' ', (string) ($payment['method'] ?: '—')))) ?></span>
                            </td>
                            <td class="num strong"><?= e(money((float) $payment['amount'], (string) $payment['currency'])) ?></td>
                            <td><span class="badge badge--<?= $payment['status'] === 'paid' ? 'success' : ($payment['status'] === 'failed' ? 'danger' : 'warning') ?>"><?= e(ucfirst(str_replace('_', ' ', (string) $payment['status']))) ?></span></td>
                            <td class="mono"><?= e((string) ($payment['razorpay_payment_id'] ?: ($payment['transaction_ref'] ?: '—'))) ?></td>
                            <td><a class="btn btn--ghost btn--sm" href="<?= e(url('admin/payments/' . $payment['id'])) ?>">Open</a></td>
                        </tr>
                    <?php endforeach; ?>
                    </tbody>
                </table>
            </div>
        <?php endif; ?>
    </div>
    <div class="a-card__foot">
        <p class="url-preview">Direct cash, UPI, bank and card-terminal payments are recorded as hotel payments and are never labelled as Razorpay transactions.</p>
    </div>
</div>
