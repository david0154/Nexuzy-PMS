<?php
/**
 * @var array<string, mixed> $booking
 * @var array<int, array<string, mixed>> $payments
 * @var array<int, array<string, mixed>> $history
 * @var array<int, array<string, mixed>> $refunds
 * @var string $token
 * @var bool $canCancel
 * @var array<string, mixed> $documents
 * @var string $csrf
 */
use App\Support\BookingStatus;
use App\Services\RazorpayService;

$isConfirmed = BookingStatus::isConfirmed((string) $booking['status']);
$refunds = $refunds ?? [];
$refundedTotal = (float) ($booking['refunded_amount'] ?? 0);
if ($refundedTotal <= 0 && $refunds) {
    foreach ($refunds as $refundRow) {
        if (($refundRow['status'] ?? '') === 'processed') {
            $refundedTotal += (float) $refundRow['amount'];
        }
    }
}
$reference = $booking['booking_number'] ?: $booking['request_reference'];
$tokenQuery = '?t=' . urlencode($token);
$balance = (float) $booking['balance_amount'];
$razorpayEnabled = !empty($razorpayEnabled);
$canPay = $razorpayEnabled && $balance > 0.009 && in_array($booking['status'], ['AWAITING_ADVANCE_PAYMENT', 'AWAITING_FULL_PAYMENT', 'CONFIRMED', 'PARTIALLY_PAID', 'BALANCE_DUE'], true);
$needsConfirmation = !$isConfirmed && !BookingStatus::isFinal((string) $booking['status']);
$hotelName = trim((string) ($hotel['name'] ?? 'the hotel'));
$hotelPhone = trim((string) ($hotel['phone'] ?? ''));
$hotelAltPhone = trim((string) ($hotel['alternate_phone'] ?? ''));
$hotelEmail = trim((string) ($hotel['email'] ?? ''));
$hotelWhatsAppDisplay = trim((string) ($hotel['whatsapp_number'] ?? '')) ?: $hotelPhone;
$waNumber = preg_replace('/[^0-9]/', '', $hotelWhatsAppDisplay);
$waText = rawurlencode(
    'Hello ' . $hotelName . ', I sent a reservation request on your website. '
    . 'Booking number: ' . $reference . '. '
    . 'Guest name: ' . $booking['guest_name'] . '. '
    . 'Check-in: ' . date('d M Y', strtotime((string) $booking['check_in'])) . ', '
    . 'Check-out: ' . date('d M Y', strtotime((string) $booking['check_out'])) . '. '
    . 'Room: ' . $booking['room_type_name'] . ' x ' . (int) $booking['rooms'] . '. '
    . 'Please confirm my booking.'
);
$waLink = $waNumber !== '' ? 'https://wa.me/' . $waNumber . '?text=' . $waText : '';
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
                        Your reservation request has reached the hotel, but your room is <strong>NOT confirmed yet</strong>. No online payment was collected. Please contact the hotel to confirm your room.
                    <?php elseif ($booking['status'] === BookingStatus::EXPIRED): ?>
                        This request expired because it was not confirmed in time. You can start a new booking at any time.
                    <?php elseif ($booking['status'] === BookingStatus::RECONCILIATION_REQUIRED): ?>
                        A payment was received but the room could not be confirmed automatically. Our team is resolving it and will contact you.
                    <?php elseif ($booking['status'] === BookingStatus::REFUNDED || ($booking['status'] === BookingStatus::CANCELLED && $refundedTotal > 0)): ?>
                        This booking is cancelled and the hotel has recorded your refund of <strong><?= e(money($refundedTotal)) ?></strong>. The refund is sent back through the original payment method; your bank may take a few working days to show it.
                    <?php elseif ($booking['status'] === BookingStatus::PARTIALLY_REFUNDED): ?>
                        This booking is cancelled and a partial refund of <strong><?= e(money($refundedTotal)) ?></strong> has been recorded by the hotel.
                    <?php elseif ($booking['status'] === BookingStatus::REFUND_PENDING): ?>
                        This booking is cancelled. The hotel is processing your refund of <strong><?= e(money($refundedTotal > 0 ? $refundedTotal : (float) $booking['paid_amount'])) ?></strong>.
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

<?php if ($needsConfirmation): ?>
    <div class="container" style="margin-top:1.5rem">
        <div class="unconfirmed-panel" role="alert">
            <p class="eyebrow" style="margin-bottom:.3rem">Action needed</p>
            <h2 style="margin-top:0">Your room is NOT confirmed yet</h2>
            <p>
                Your reservation request has been sent. Please contact the hotel to confirm your room.
                Your booking number is <strong class="mono"><?= e($reference) ?></strong>.
            </p>
            <div class="unconfirmed-panel__actions">
                <?php if ($hotelPhone !== ''): ?>
                    <a class="btn btn--primary" href="tel:<?= e(preg_replace('/[^0-9+]/', '', $hotelPhone)) ?>">Call <?= e($hotelPhone) ?></a>
                <?php endif; ?>
                <?php if ($waLink !== ''): ?>
                    <a class="btn btn--success" href="<?= e($waLink) ?>" target="_blank" rel="noopener">Send booking details on WhatsApp</a>
                <?php endif; ?>
                <?php if ($hotelEmail !== ''): ?>
                    <a class="btn btn--outline" href="mailto:<?= e($hotelEmail) ?>?subject=<?= rawurlencode('Please confirm booking ' . $reference) ?>&amp;body=<?= rawurlencode('Hello, please confirm my booking ' . $reference . '. Guest: ' . $booking['guest_name'] . '.') ?>">Email the hotel</a>
                <?php endif; ?>
            </div>
            <ul class="unconfirmed-panel__contact">
                <?php if ($hotelPhone !== ''): ?><li><span>Phone</span><a href="tel:<?= e(preg_replace('/[^0-9+]/', '', $hotelPhone)) ?>"><?= e($hotelPhone) ?></a><?= $hotelAltPhone !== '' ? ' / ' . e($hotelAltPhone) : '' ?></li><?php endif; ?>
                <?php if ($hotelEmail !== ''): ?><li><span>Email</span><a href="mailto:<?= e($hotelEmail) ?>"><?= e($hotelEmail) ?></a></li><?php endif; ?>
                <?php if ($hotelWhatsAppDisplay !== ''): ?><li><span>WhatsApp</span><?php if ($waLink !== ''): ?><a href="<?= e($waLink) ?>" target="_blank" rel="noopener"><?= e($hotelWhatsAppDisplay) ?> — send booking details</a><?php else: ?><?= e($hotelWhatsAppDisplay) ?><?php endif; ?></li><?php endif; ?>
            </ul>
            <?php if ($waLink !== ''): ?>
                <p class="hint" style="margin-bottom:0">The WhatsApp button opens WhatsApp with your booking number, guest name, dates and room already written. Just press send and the hotel will confirm your room.</p>
            <?php endif; ?>
        </div>
    </div>
<?php elseif ($isConfirmed && ($hotelPhone !== '' || $hotelEmail !== '' || $waLink !== '')): ?>
    <div class="container" style="margin-top:1.2rem">
        <div class="alert alert--success" style="display:flex;gap:.8rem;flex-wrap:wrap;align-items:center;justify-content:space-between">
            <span>Need help with your confirmed stay? Contact the hotel team.</span>
            <span style="display:flex;gap:.5rem;flex-wrap:wrap">
                <?php if ($hotelPhone !== ''): ?><a class="btn btn--outline btn--sm" href="tel:<?= e(preg_replace('/[^0-9+]/', '', $hotelPhone)) ?>">Call <?= e($hotelPhone) ?></a><?php endif; ?>
                <?php if ($waLink !== ''): ?><a class="btn btn--success btn--sm" href="<?= e($waLink) ?>" target="_blank" rel="noopener">WhatsApp hotel</a><?php endif; ?>
                <?php if ($hotelEmail !== ''): ?><a class="btn btn--outline btn--sm" href="mailto:<?= e($hotelEmail) ?>">Email</a><?php endif; ?>
            </span>
        </div>
    </div>
<?php endif; ?>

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
                    <?php if (!empty($booking['guest_address'])): ?>
                        <li><span>Address</span><span><?= e((string) $booking['guest_address']) ?><?= !empty($booking['guest_city']) ? ', ' . e((string) $booking['guest_city']) : '' ?></span></li>
                    <?php endif; ?>
                    <li><span>Booked</span><span><?= e(dt_local((string) $booking['created_at'])) ?></span></li>
                    <?php if (show_room_numbers() && !empty($booking['pms_assigned_room'])): ?>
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
                        <?php if (show_room_numbers() && !empty($booking['pms_assigned_room'])): ?>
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

            <?php if ($refunds): ?>
                <h3 style="margin-top:1.4rem">Refunds</h3>
                <table class="table-simple">
                    <thead><tr><th>Date</th><th>Reference</th><th>Status</th><th style="text-align:right">Amount</th></tr></thead>
                    <tbody>
                    <?php foreach ($refunds as $refund): ?>
                        <tr>
                            <td><?= e(dt_local((string) ($refund['processed_at'] ?? $refund['created_at']), 'd M Y')) ?></td>
                            <td><?= e((string) ($refund['gateway_refund_id'] ?: '—')) ?></td>
                            <td><?= e(ucfirst((string) $refund['status'])) ?></td>
                            <td style="text-align:right"><?= e(money($refund['amount'])) ?></td>
                        </tr>
                    <?php endforeach; ?>
                    </tbody>
                </table>
            <?php endif; ?>

            <ul class="summary-list" style="margin-top:1.2rem">
                <li><span>Room charges</span><span><?= e(money($booking['room_total'])) ?></span></li>
                <?php if ((float) $booking['discount_total'] > 0): ?><li><span>Discount</span><span>− <?= e(money($booking['discount_total'])) ?></span></li><?php endif; ?>
                <li><span>GST</span><span><?= e(money($booking['tax_total'])) ?></span></li>
                <li class="total"><span>Total</span><span><?= e(money($booking['total_amount'])) ?></span></li>
                <li><span>Paid</span><span><?= e(money($booking['paid_amount'])) ?></span></li>
                <?php if ($refundedTotal > 0): ?><li><span>Refunded</span><span>− <?= e(money($refundedTotal)) ?></span></li><?php endif; ?>
                <li><span>Balance due</span><span><?= e(money($balance)) ?></span></li>
                <?php if (!$razorpayEnabled): ?>
                    <li><span>Online payment required</span><span><?= e(money(0)) ?></span></li>
                <?php endif; ?>
            </ul>
            <?php if (!$razorpayEnabled && !$isConfirmed): ?>
                <div class="alert alert--info" role="status">
                    <strong>Reserve Now, Pay at the Hotel</strong><br>
                    No online payment is required. This is a reservation request until the hotel confirms room availability. The full booking amount is payable at the hotel according to the hotel's confirmation and payment policy.
                </div>
            <?php elseif (!$razorpayEnabled && $balance > 0.009): ?>
                <div class="alert alert--info" role="status">
                    <strong>Balance payable at the hotel</strong><br>
                    Your advance payment is recorded above. Please pay the remaining balance of <?= e(money($balance)) ?> at the hotel.
                </div>
            <?php endif; ?>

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

<?php if ($isConfirmed): ?>
<section class="section" style="padding-top:1.5rem">
    <div class="container narrow">
        <div class="form-card">
            <h2>Share your stay experience</h2>
            <p class="muted">Your review helps other guests and our team. This booking is verified, so your review is published on the website straight away.</p>
            <form method="post" action="<?= e(url('reviews')) ?>" enctype="multipart/form-data">
                <input type="hidden" name="_token" value="<?= e($csrf) ?>">
                <input type="hidden" name="booking_reference" value="<?= e($reference) ?>">
                <div class="form-grid">
                    <div class="field">
                        <label for="review_name">Your name</label>
                        <input type="text" id="review_name" name="guest_name" value="<?= e($booking['guest_name']) ?>" required minlength="2" maxlength="120">
                    </div>
                    <div class="field">
                        <label for="review_email">Email <span class="muted">(optional)</span></label>
                        <input type="email" id="review_email" name="guest_email" value="<?= e($booking['guest_email']) ?>" maxlength="190">
                        <span class="hint">Use the same email as this booking so it publishes straight away.</span>
                    </div>
                    <div class="field">
                        <label for="review_rating">Rating <span class="muted">(optional)</span></label>
                        <select id="review_rating" name="rating">
                            <option value="">No rating</option>
                            <option value="5">★★★★★ Excellent</option>
                            <option value="4">★★★★☆ Very good</option>
                            <option value="3">★★★☆☆ Good</option>
                            <option value="2">★★☆☆☆ Fair</option>
                            <option value="1">★☆☆☆☆ Poor</option>
                        </select>
                    </div>
                    <div class="field">
                        <label for="review_title">Review title <span class="muted">(optional)</span></label>
                        <input type="text" id="review_title" name="title" maxlength="160" placeholder="A comfortable stay">
                    </div>
                    <div class="field field--full">
                        <label for="review_message">Your review</label>
                        <textarea id="review_message" name="message" rows="4" required minlength="5" maxlength="2000" placeholder="Tell us about your stay…"></textarea>
                    </div>
                    <div class="field field--full">
                        <label for="review_photo">Photo <span class="muted">(optional)</span></label>
                        <input type="file" id="review_photo" name="photo" accept="image/jpeg,image/png,image/webp">
                        <span class="hint">One JPG, PNG or WebP photo up to 4 MB.</span>
                    </div>
                </div>
                <div class="form-actions"><button class="btn btn--primary" type="submit">Submit review</button></div>
            </form>
        </div>
    </div>
</section>
<?php endif; ?>
