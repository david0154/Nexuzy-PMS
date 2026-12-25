<?php
/**
 * @var array<string, mixed> $booking
 * @var float $amountDue
 * @var array<string, mixed> $razorpay
 * @var bool $razorpayEnabled
 * @var string $token
 * @var string $csrf
 */
$reference = $booking['request_reference'];
?>
<section class="page-head">
    <div class="container">
        <nav class="breadcrumbs" aria-label="Breadcrumb">
            <a href="<?= e(url('/')) ?>">Home</a><span>/</span>
            <a href="<?= e(url('booking/' . $reference) . '?t=' . urlencode($token)) ?>">Booking</a><span>/</span>
            <span>Payment</span>
        </nav>
        <h1>Secure payment</h1>
        <p><?= e($booking['booking_number'] ?: $reference) ?> · <?= e($booking['room_type_name']) ?></p>
    </div>
</section>

<div class="container booking-layout">
    <div class="form-card">
        <h2>Amount due</h2>
        <p style="font-family:var(--font-display);font-size:2.6rem;margin:.2rem 0 1rem"><?= e(money($amountDue)) ?></p>
        <ul class="summary-list">
            <?php $webAdjustment = (float) ($booking['website_price_adjustment'] ?? 0); ?>
            <?php if (($booking['original_room_total'] ?? null) !== null && abs($webAdjustment) >= 0.005): ?>
                <li><span>Room charges at standard rate</span><span><?= e(money($booking['original_room_total'])) ?></span></li>
                <li><span>Website date price adjustment</span><span><?= $webAdjustment >= 0 ? '+' : '−' ?><?= e(money(abs($webAdjustment))) ?></span></li>
            <?php endif; ?>
            <li><span>Total booking value</span><span><?= e(money($booking['total_amount'])) ?></span></li>
            <li><span>Already paid</span><span><?= e(money($booking['paid_amount'])) ?></span></li>
            <li><span>Balance after this payment</span><span><?= e(money(max(0, (float) $booking['balance_amount'] - $amountDue))) ?></span></li>
        </ul>

        <?php if (!$razorpayEnabled): ?>
            <div class="alert alert--warning">
                Online payment is not enabled. Please pay at the hotel, or contact us to arrange a bank transfer or UPI payment.
            </div>
            <a class="btn btn--outline" href="<?= e(url('contact')) ?>">Contact the hotel</a>
        <?php elseif ($amountDue <= 0): ?>
            <div class="alert alert--success">Nothing is due on this booking. Thank you!</div>
            <a class="btn btn--primary" href="<?= e(url('booking/' . $reference) . '?t=' . urlencode($token)) ?>">Back to booking</a>
        <?php else: ?>
            <button class="btn btn--primary btn--lg btn--full" type="button"
                data-pay
                data-csrf="<?= e($csrf) ?>"
                data-token="<?= e($token) ?>"
                data-order-url="<?= e(url('pay/' . $reference . '/order')) ?>"
                data-verify-url="<?= e(url('pay/' . $reference . '/verify')) ?>">
                Pay <?= e(money($amountDue)) ?> securely
            </button>
            <div class="alert alert--info" data-pay-status hidden style="margin-top:1rem"></div>
            <p class="muted" style="font-size:.8rem;margin-top:1rem">
                Payments are processed by Razorpay<?= !empty($razorpay['test_mode']) && ($razorpay['key_mode'] ?? 'test') === 'test' ? ' in test mode' : '' ?>.
                UPI, cards, net banking and wallets are supported. Card details never reach our servers.
            </p>
        <?php endif; ?>
    </div>

    <aside class="summary-card">
        <h2>Before you pay</h2>
        <ul class="timeline">
            <li><strong>Payment is verified on our server</strong>A browser success message alone never confirms a booking.</li>
            <li><strong>The hotel system validates the room</strong>If the room is unavailable, the payment is refunded.</li>
            <li><strong>You receive a receipt instantly</strong>The receipt and voucher are emailed and downloadable.</li>
        </ul>
        <a class="btn btn--ghost btn--full" href="<?= e(url('booking/' . $reference) . '?t=' . urlencode($token)) ?>">Back to booking</a>
    </aside>
</div>
