<?php
/**
 * @var array<string, mixed> $booking
 * @var array<int, array<string, mixed>> $payments
 * @var array<int, array<string, mixed>> $history
 * @var string $token
 * @var bool $canCancel
 * @var array<string, mixed> $documents
 * @var string $csrf
 */
use App\Support\BookingStatus;

$isConfirmed = BookingStatus::isConfirmed((string) $booking['status']);
$reference = $booking['booking_number'] ?: $booking['request_reference'];
$tokenQuery = '?t=' . urlencode($token);
$balance = (float) $booking['balance_amount'];
$canPay = $balance > 0.009 && in_array($booking['status'], ['AWAITING_ADVANCE_PAYMENT', 'AWAITING_FULL_PAYMENT', 'CONFIRMED', 'PARTIALLY_PAID', 'BALANCE_DUE'], true);
?>
<section class="status-hero">
    <div class="container">
        <nav class="breadcrumbs" aria-label="Breadcrumb"><a href="<?= e(url('/')) ?>">Home</a><span>/</span><span>Booking</span></nav>
        <div class="section-head" style="align-items:flex-start;margin-bottom:1.5rem">
            <div>
                <span class="status-pill status-pill--<?= e(status_tone((string) $booking['status'])) ?>" data-status-badge data-status="<?= e($booking['status']) ?>">
                    <?= e(status_label((string) $booking['status'])) ?>
                </span>
                <h1 style="margin-top:.8rem"><?= e($reference) ?></h1>
                <?php if (!empty($booking['pms_booking_reference']) || !empty($booking['pms_reservation_id'])): ?>
                    <p class="muted" style="margin-top:.2rem">Hotel system reference: <span class="mono"><?= e((string) ($booking['pms_booking_reference'] ?: $booking['pms_reservation_id'])) ?></span></p>
                <?php endif; ?>
                <p class="muted">
                    <?php if ($isConfirmed): ?>
                        Your stay is confirmed. Please carry a photo ID for every adult guest.
                    <?php elseif ($booking['status'] === BookingStatus::PENDING_HOTEL_CONFIRMATION): ?>
                        Your request has reached the hotel. No online payment was collected. We will confirm availability and contact you.
                    <?php elseif ($booking['status'] === BookingStatus::EXPIRED): ?>
                        This request expired because it was not confirmed in time. You can start a new booking at any time.
                    <?php elseif ($booking['status'] === BookingStatus::RECONCILIATION_REQUIRED): ?>
                        A payment was received but the room could not be confirmed automatically. Our team is resolving it and will contact you.
                    <?php else: ?>
                        Keep this page for your records. We will email you at <?= e($booking['guest_email']) ?> with every update.
                    <?php endif; ?>
                </p>
            </div>
            <div class="doc-list">
                <?php foreach ($documents as $type => $label): ?>
                    <?php $typeKey = is_array($label) ? (string) ($label['type'] ?? $type) : (string) $type; ?>
                    <?php $typeLabel = is_array($label) ? (string) ($label['label'] ?? $typeKey) : (string) $label; ?>
                    <a class="btn btn--outline btn--sm" href="<?= e(url('booking/' . $reference . '/document/' . $typeKey) . $tokenQuery) ?>">
                        <?= e(is_string($typeLabel) ? ucfirst(str_replace('_', ' ', $typeLabel)) : ucfirst($typeKey)) ?> PDF
                    </a>
                <?php endforeach; ?>
            </div>
        </div>
    </div>
</section>

<div class="container booking-layout" data-poll-status="<?= e(url('booking/' . $reference . '/status') . $tokenQuery) ?>">
    <div>
        <div class="form-card">
            <h2>Your stay</h2>
            <div class="split" style="gap:1.5rem">
                <ul class="summary-list">
                    <li><span>Room</span><span><?= e($booking['room_type_name']) ?></span></li>
                    <li><span>Check-in</span><span><?= e(date('D, d M Y', strtotime((string) $booking['check_in']))) ?> · <?= e($hotel['checkin_time'] ?? '14:00') ?></span></li>
                    <li><span>Check-out</span><span><?= e(date('D, d M Y', strtotime((string) $booking['check_out']))) ?> · <?= e($hotel['checkout_time'] ?? '11:00') ?></span></li>
                    <li><span>Nights</span><span><?= (int) $booking['nights'] ?></span></li>
                    <li><span>Guests</span><span><?= (int) $booking['adults'] ?> adults<?= (int) $booking['children'] > 0 ? ', ' . (int) $booking['children'] . ' children' : '' ?></span></li>
                    <li><span>Rooms</span><span><?= (int) $booking['rooms'] ?></span></li>
                    <?php if (!empty($booking['ac_preference'])): ?>
                        <li><span>Air conditioning</span><span><?= e(ac_option_label((string) $booking['ac_preference'])) ?></span></li>
                    <?php endif; ?>
                </ul>
                <ul class="summary-list">
                    <li><span>Guest</span><span><?= e($booking['guest_name']) ?></span></li>
                    <li><span>Email</span><span><?= e($booking['guest_email']) ?></span></li>
                    <li><span>Phone</span><span><?= e($booking['guest_phone']) ?></span></li>
                    <li><span>Booked</span><span><?= e(dt_local((string) $booking['created_at'])) ?></span></li>
                    <?php if (!empty($booking['pms_assigned_room'])): ?>
                        <li><span>Room number</span><span><?= e((string) $booking['pms_assigned_room']) ?></span></li>
                    <?php endif; ?>
                    <li><span>Source</span><span><?= e($booking['booking_source'] ?? 'Website') ?></span></li>
                </ul>
            </div>

            <div class="alert alert--info" style="margin-top:1.5rem">
                <div>
                    <p><strong>Booking references</strong></p>
                    <ul class="summary-list" style="margin-top:.5rem">
                        <li><span>Website request</span><span class="mono"><?= e((string) $booking['request_reference']) ?></span></li>
                        <li><span>Website booking number</span><span class="mono"><?= e((string) ($booking['booking_number'] ?: 'Not issued yet')) ?></span></li>
                        <li>
                            <span>Hotel system (PMS) reference</span>
                            <span class="mono"><?= e((string) ($booking['pms_booking_reference'] ?: ($booking['pms_reservation_id'] ?: 'Waiting for the hotel system'))) ?></span>
                        </li>
                        <?php if (!empty($booking['pms_assigned_room'])): ?>
                            <li><span>Room(s) assigned by hotel</span><span><?= e((string) $booking['pms_assigned_room']) ?></span></li>
                        <?php endif; ?>
                    </ul>
                    <p class="hint" style="margin-top:.5rem">
                        The hotel looks the booking up by either reference. Quote any of them when you call or email us, and both sides always point to the same reservation.
                    </p>
                </div>
            </div>

            <h2 style="margin-top:2rem">Charges &amp; payments</h2>
            <table class="table-simple">
                <thead><tr><th>Date</th><th>Method</th><th>Reference</th><th>Status</th><th style="text-align:right">Amount</th></tr></thead>
                <tbody>
                <?php foreach ($payments as $payment): ?>
                    <tr>
                        <td><?= e(dt_local((string) ($payment['paid_at'] ?? $payment['created_at']), 'd M Y')) ?></td>
                        <td><?= e(strtoupper((string) $payment['method'])) ?><?= $payment['gateway'] === 'razorpay' ? ' · Razorpay' : ' · Recorded by hotel' ?></td>
                        <td><?= e($payment['razorpay_payment_id'] ?: ($payment['transaction_ref'] ?: '—')) ?></td>
                        <td><?= e(ucfirst((string) $payment['status'])) ?></td>
                        <td style="text-align:right"><?= e(money($payment['amount'])) ?></td>
                    </tr>
                <?php endforeach; ?>
                <?php if (!$payments): ?>
                    <tr><td colspan="5" class="muted">No payment has been recorded yet.</td></tr>
                <?php endif; ?>
                </tbody>
            </table>

            <ul class="summary-list" style="margin-top:1.2rem">
                <li><span>Room charges</span><span><?= e(money($booking['room_total'])) ?></span></li>
                <?php if ((float) $booking['discount_total'] > 0): ?><li><span>Discount</span><span>− <?= e(money($booking['discount_total'])) ?></span></li><?php endif; ?>
                <li><span>GST</span><span><?= e(money($booking['tax_total'])) ?></span></li>
                <li class="total"><span>Total</span><span><?= e(money($booking['total_amount'])) ?></span></li>
                <li><span>Paid</span><span><?= e(money($booking['paid_amount'])) ?></span></li>
                <li><span>Balance</span><span><?= e(money($booking['balance_amount'])) ?></span></li>
            </ul>

            <div class="form-actions">
                <?php if ($canPay): ?>
                    <a class="btn btn--primary" href="<?= e(url('pay/' . $booking['request_reference']) . $tokenQuery) ?>">Pay <?= e(money($balance)) ?> now</a>
                <?php endif; ?>
                <a class="btn btn--outline" href="<?= e(url('contact')) ?>">Contact the hotel</a>
                <?php if ($canCancel): ?>
                    <form method="post" action="<?= e(url('booking/' . $booking['request_reference'] . '/cancel')) ?>" class="inline-form" onsubmit="return confirm('Cancel this booking?');">
                        <input type="hidden" name="_token" value="<?= e($csrf) ?>">
                        <input type="hidden" name="t" value="<?= e($token) ?>">
                        <input type="hidden" name="reason" value="Guest requested cancellation from the booking page.">
                        <button type="submit" class="btn btn--ghost">Request cancellation</button>
                    </form>
                <?php endif; ?>
            </div>
            <p class="muted" style="font-size:.78rem;margin-top:1rem">
                Private link — anyone with this page can view the booking. Do not share it publicly.
            </p>
        </div>
    </div>

    <aside class="summary-card">
        <h2>Booking activity</h2>
        <?php if ($booking['expires_at'] && !$isConfirmed && !BookingStatus::isFinal((string) $booking['status'])): ?>
            <div class="alert alert--warning">
                This request expires on <strong><?= e(dt_local((string) $booking['expires_at'])) ?></strong> unless it is confirmed.
            </div>
        <?php endif; ?>
        <ul class="timeline">
            <?php foreach ($history as $entry): ?>
                <li>
                    <strong><?= e(status_label((string) ($entry['to_status'] ?? $entry['new_status'] ?? ''))) ?></strong>
                    <time><?= e(dt_local((string) $entry['created_at'])) ?></time>
                    <?php if (!empty($entry['reason'])): ?><span class="muted"><?= e($entry['reason']) ?></span><?php endif; ?>
                </li>
            <?php endforeach; ?>
            <?php if (!$history): ?>
                <li><strong>Request created</strong><time><?= e(dt_local((string) $booking['created_at'])) ?></time></li>
            <?php endif; ?>
        </ul>
        <div class="alert alert--info" style="margin-top:1rem">
            Need this on paper? Download the PDF above, or forward the email we sent you.
        </div>
    </aside>
</div>
