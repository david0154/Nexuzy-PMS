<?php
/**
 * @var array<string, mixed> $room
 * @var array<string, mixed> $quote
 * @var array<string, mixed> $availability
 * @var array<int, string> $methods
 * @var bool $sellable
 * @var bool $pmsOnline
 * @var string $availabilityMode
 * @var string $checkIn
 * @var string $checkOut
 * @var int $adults
 * @var int $children
 * @var int $roomCount
 * @var array<string, mixed> $old
 * @var string $csrf
 * @var array<string, mixed>|null $occupancy
 * @var bool $razorpayEnabled
 */
$razorpayEnabled = !empty($razorpayEnabled);
$selectedMethod = (string) ($old['booking_method'] ?? ($methods[0] ?? 'reserve'));
if (!in_array($selectedMethod, $methods, true)) {
    $selectedMethod = (string) ($methods[0] ?? 'reserve');
}
$occupancy = $occupancy ?? ['fits' => true, 'message' => ''];
$fitsGuests = !empty($occupancy['fits']);
$step = (!$fitsGuests || $availabilityMode === 'none') ? 1 : 2;
$ac = room_ac($room);
$selectedAc = (string) ($old['ac_preference'] ?? ($selectedAc ?? ($ac['options'][0] ?? '')));
if (!in_array($selectedAc, $ac['options'], true)) {
    $selectedAc = (string) ($ac['options'][0] ?? '');
}
$methodCopy = [
    'full' => ['Pay in full now', 'Pay the full ' . money($quote['total']) . ' securely online. Your booking is confirmed as soon as the hotel system validates the room.'],
    'advance' => ['Pay ' . money($quote['advance']) . ' advance', 'Reserve with an advance and pay the remaining ' . money($quote['balance']) . ' at the hotel.'],
    'reserve' => ['Reserve now, pay at the hotel', 'Send a reservation request. No online payment is collected; the hotel will contact you to confirm availability.'],
];
?>
<section class="page-head">
    <div class="container">
        <nav class="breadcrumbs" aria-label="Breadcrumb">
            <a href="<?= e(url('/')) ?>">Home</a><span>/</span>
            <a href="<?= e(url('rooms')) ?>">Rooms</a><span>/</span>
            <span>Checkout</span>
        </nav>
        <h1>Complete your booking</h1>
        <p><?= e($room['name']) ?> · <?= e(date('d M', strtotime($checkIn))) ?> — <?= e(date('d M Y', strtotime($checkOut))) ?> · <?= (int) $quote['nights'] ?> night<?= (int) $quote['nights'] === 1 ? '' : 's' ?></p>
    </div>
</section>

<div class="container">
    <ol class="checkout-steps" aria-label="Booking steps">
        <li class="is-done"><span>1</span><div><strong>Choose stay</strong><small>Room, dates and guests</small></div></li>
        <li class="<?= $step === 2 ? 'is-current' : '' ?>"><span>2</span><div><strong>Guest details</strong><small>Name, contact and address</small></div></li>
        <li><span>3</span><div><strong>Confirm booking</strong><small>Payment or request</small></div></li>
    </ol>
</div>

<div class="container booking-layout">
    <form method="post" action="<?= e(url('book')) ?>" class="form-card" data-checkout-form>
        <input type="hidden" name="_token" value="<?= e($csrf) ?>">
        <input type="hidden" name="room_type_id" value="<?= (int) $room['id'] ?>">
        <input type="hidden" name="check_in" value="<?= e($checkIn) ?>">
        <input type="hidden" name="check_out" value="<?= e($checkOut) ?>">
        <input type="hidden" name="adults" value="<?= (int) $adults ?>">
        <input type="hidden" name="children" value="<?= (int) $children ?>">
        <input type="hidden" name="rooms" value="<?= (int) $roomCount ?>">
        <?php if ($selectedAc !== ''): ?>
            <input type="hidden" name="ac_preference" value="<?= e($selectedAc) ?>">
        <?php endif; ?>

        <?php if (!$fitsGuests): ?>
            <div class="alert alert--warning" style="margin-bottom:1.2rem">
                <?= e((string) ($occupancy['message'] ?? 'Too many guests for this room category.')) ?>
                Change the number of adults, children or rooms in the <strong>Guest count</strong> box on the right.
            </div>
        <?php endif; ?>

        <h2>Guest details</h2>
        <?php if (!empty($user)): ?>
            <p class="hint" style="margin-bottom:.8rem">Signed in as <strong><?= e((string) $user['email']) ?></strong> — this booking is saved to your account.</p>
        <?php endif; ?>
        <div class="form-grid">
            <div class="field field--full">
                <label for="guest_name">Full name</label>
                <input type="text" id="guest_name" name="guest_name" value="<?= e($old['guest_name'] ?? ($user['name'] ?? '')) ?>" required autocomplete="name">
            </div>
            <div class="field">
                <label for="guest_email">Email address</label>
                <input type="email" id="guest_email" name="guest_email" value="<?= e($old['guest_email'] ?? ($user['email'] ?? '')) ?>" required autocomplete="email">
                <span class="hint">Your voucher and receipts are sent here.</span>
            </div>
            <div class="field">
                <label for="guest_phone">Mobile number</label>
                <input type="tel" id="guest_phone" name="guest_phone" value="<?= e($old['guest_phone'] ?? ($user['phone'] ?? '')) ?>" required autocomplete="tel" inputmode="tel" placeholder="+91 98765 43210">
                <span class="hint">Include the country code, e.g. +91.</span>
            </div>
            <div class="field field--full">
                <label for="guest_address">Address</label>
                <textarea id="guest_address" name="guest_address" rows="2" required maxlength="255" autocomplete="street-address" placeholder="House / flat, street, area, city, state, PIN code"><?= e($old['guest_address'] ?? '') ?></textarea>
                <span class="hint">Used on your booking record and tax invoice.</span>
            </div>
            <div class="field field--full">
                <label for="guest_city">City <span class="muted">(optional)</span></label>
                <input type="text" id="guest_city" name="guest_city" value="<?= e($old['guest_city'] ?? '') ?>" maxlength="120" autocomplete="address-level2" placeholder="City">
            </div>
            <div class="field field--full">
                <label for="special_requests">Special requests <span class="muted">(optional)</span></label>
                <textarea id="special_requests" name="special_requests" placeholder="Late arrival, high floor, extra bed…"><?= e($old['special_requests'] ?? '') ?></textarea>
                <span class="hint">Requests are passed to the hotel and depend on availability.</span>
            </div>
            <?php if ($ac['options']): ?>
                <div class="field field--full">
                    <p class="hint" style="margin:0"><strong>Room cooling:</strong> <?= e(ac_option_label($selectedAc)) ?>. Change it in the <strong>Guest count</strong> box on the right (step 1) before you confirm.</p>
                </div>
            <?php endif; ?>
            <div class="field field--full">
                <label for="coupon_code">Coupon code <span class="muted">(optional)</span></label>
                <input type="text" id="coupon_code" name="coupon_code" value="<?= e($old['coupon_code'] ?? '') ?>" placeholder="Enter a code">
                <span class="hint">Applied to the room charges before tax when the code is valid.</span>
                <?php if (!empty($publicOffers)): ?>
                    <div class="offer-mini-list">
                        <p class="hint" style="margin:.5rem 0 .3rem">Current website offers:</p>
                        <?php foreach ($publicOffers as $offer): ?>
                            <div class="offer-mini">
                                <strong class="mono"><?= e($offer['code']) ?></strong>
                                <span>
                                    <?= e(($offer['title'] ?? '') !== '' ? $offer['title'] : ($offer['description'] ?? 'Special offer')) ?>
                                    — <?= $offer['discount_type'] === 'percent' ? e(rtrim(rtrim(number_format((float) $offer['discount_value'], 2), '0'), '.')) . '% off' : e(money((float) $offer['discount_value'])) . ' off' ?>
                                </span>
                            </div>
                        <?php endforeach; ?>
                    </div>
                <?php endif; ?>
            </div>
        </div>

        <?php if ($availabilityMode === 'cached'): ?>
            <div class="alert alert--info" style="margin-top:1.4rem">
                You can reserve this room now and pay at the hotel. Send a reservation request and the hotel team will contact you to confirm your room.
            </div>
        <?php endif; ?>

        <h2 style="margin-top:2rem">How would you like to book?</h2>
        <div class="method-options">
            <?php foreach ($methods as $method): ?>
                <label class="method">
                    <input type="radio" name="booking_method" value="<?= e($method) ?>" data-method <?= $selectedMethod === $method ? 'checked' : '' ?> required>
                    <span>
                        <strong><?= e($methodCopy[$method][0] ?? ucfirst($method)) ?></strong>
                        <span><?= e($methodCopy[$method][1] ?? '') ?></span>
                    </span>
                </label>
            <?php endforeach; ?>
        </div>
        <?php if (!$sellable): ?>
            <div class="alert alert--warning" style="margin-top:1rem">
                No room inventory has reached us for these dates yet, so online payment is not open. Choose
                <strong>Reserve now, pay at the hotel</strong> — your request goes straight to the hotel, no payment is taken, and we confirm your room as soon as availability is published.
            </div>
        <?php endif; ?>

        <div class="checkbox" style="margin-top:1.4rem">
            <input type="checkbox" id="terms" name="terms" value="1" required <?= !empty($old['terms']) ? 'checked' : '' ?>>
            <label for="terms">I agree to the <a href="<?= e(url('booking-policy')) ?>">booking policy</a>, <a href="<?= e(url('cancellation')) ?>">cancellation policy</a> and <a href="<?= e(url('terms')) ?>">terms &amp; conditions</a>.</label>
        </div>

        <div class="form-actions">
            <button class="btn btn--primary btn--lg" type="submit" data-book-submit
                <?php if ($razorpayEnabled): ?>
                    data-label-full="Pay <?= e(money($quote['total'])) ?> securely"
                    data-label-advance="Pay <?= e(money($quote['advance'])) ?> advance"
                <?php endif; ?>
                data-label-reserve="Send reservation request">
                <?= e($methodCopy[$selectedMethod][0] ?? 'Continue') ?>
            </button>
            <a class="btn btn--ghost" href="<?= e(url('rooms/' . $room['slug'])) ?>">Back to room</a>
        </div>
        <?php if ($razorpayEnabled): ?>
            <p class="muted" style="font-size:.78rem;margin-top:.8rem">
                Card details are entered only on the payment gateway's secure checkout. We never see or store them.
            </p>
        <?php endif; ?>
    </form>

    <aside class="summary-card">
        <img src="<?= e(media_url($room['cover_image'] ?? null)) ?>" alt="<?= e($room['name']) ?>" style="border-radius:12px;aspect-ratio:16/10;object-fit:cover;width:100%;margin-bottom:1rem">
        <h2><?= e($room['name']) ?></h2>
        <form method="get" action="<?= e(url('book')) ?>" class="guest-count-form" data-guest-count-form>
            <input type="hidden" name="room_type" value="<?= (int) $room['id'] ?>">
            <input type="hidden" name="check_in" value="<?= e($checkIn) ?>">
            <input type="hidden" name="check_out" value="<?= e($checkOut) ?>">
            <p class="hint"><strong>Guest count</strong> — change it to update the rooms, cooling and total.</p>
            <div class="guest-count-grid">
                <div class="field">
                    <label for="co_adults">Adults</label>
                    <select id="co_adults" name="adults" data-guest-count>
                        <?php for ($i = 1; $i <= 12; $i++): ?>
                            <option value="<?= $i ?>" <?= $i === (int) $adults ? 'selected' : '' ?>><?= $i ?></option>
                        <?php endfor; ?>
                    </select>
                </div>
                <div class="field">
                    <label for="co_children">Children</label>
                    <select id="co_children" name="children" data-guest-count>
                        <?php for ($i = 0; $i <= 8; $i++): ?>
                            <option value="<?= $i ?>" <?= $i === (int) $children ? 'selected' : '' ?>><?= $i ?></option>
                        <?php endfor; ?>
                    </select>
                </div>
                <div class="field">
                    <label for="co_rooms">Rooms</label>
                    <select id="co_rooms" name="rooms" data-guest-count>
                        <?php for ($i = 1; $i <= 5; $i++): ?>
                            <option value="<?= $i ?>" <?= $i === (int) $roomCount ? 'selected' : '' ?>><?= $i ?></option>
                        <?php endfor; ?>
                    </select>
                </div>
            </div>
            <?php if (count($ac['options']) > 1): ?>
                <div class="field">
                    <label for="co_ac_preference">Room cooling</label>
                    <select id="co_ac_preference" name="ac_preference" data-guest-count>
                        <?php foreach ($ac['options'] as $option): ?>
                            <option value="<?= e($option) ?>" <?= $selectedAc === $option ? 'selected' : '' ?>>
                                <?= e(ac_option_label($option)) ?><?php if (isset($acQuotes[$option])): ?> — <?= e(money($acQuotes[$option]['total'])) ?> total<?php endif; ?>
                            </option>
                        <?php endforeach; ?>
                    </select>
                </div>
            <?php elseif ($selectedAc !== ''): ?>
                <input type="hidden" name="ac_preference" value="<?= e($selectedAc) ?>">
            <?php endif; ?>
            <button class="btn btn--outline btn--sm btn--full" type="submit">Update guests &amp; total</button>
        </form>
        <?php
        $quoteAdjusted = !empty($quote['has_adjustment']) || abs((float) ($quote['website_adjustment'] ?? 0)) >= 0.005;
        ?>
        <ul class="summary-list">
            <li><span>Check-in</span><span><?= e(date('D, d M Y', strtotime($checkIn))) ?></span></li>
            <li><span>Check-out</span><span><?= e(date('D, d M Y', strtotime($checkOut))) ?></span></li>
            <li><span>Guests</span><span><?= (int) $adults ?> adults<?= (int) $children > 0 ? ', ' . (int) $children . ' children' : '' ?></span></li>
            <li><span>Rooms</span><span><?= (int) $roomCount ?> × <?= (int) $quote['nights'] ?> night<?= (int) $quote['nights'] === 1 ? '' : 's' ?></span></li>
            <?php if ($ac['label'] !== ''): ?><li><span>Air conditioning</span><span><?= e($quote['ac_label'] ?? $ac['label']) ?></span></li><?php endif; ?>
            <?php if (count($acQuotes ?? []) > 1): ?>
                <?php foreach ($acQuotes as $option => $optionQuote): ?>
                    <li><span><?= e(ac_option_label((string) $option)) ?> total</span><span><?= e(money($optionQuote['total'])) ?> (incl. GST)</span></li>
                <?php endforeach; ?>
                <li><span>Selected total</span><span><strong><?= e(money($quote['total'])) ?></strong></span></li>
            <?php endif; ?>
            <?php if ($quoteAdjusted): ?>
                <?php foreach (($quote['nightly_breakdown'] ?? []) as $night): ?>
                    <li>
                        <span><?= e(date('d M Y', strtotime((string) $night['date']))) ?> room rate</span>
                        <span><?= e(money((float) $night['rate'])) ?></span>
                    </li>
                <?php endforeach; ?>
            <?php endif; ?>
            <li><span>Room charges</span><span><?= e(money($quote['room_total'])) ?></span></li>
            <?php if ((float) $quote['extra_adult_total'] > 0): ?>
                <li><span>Extra guests</span><span><?= e(money($quote['extra_adult_total'])) ?></span></li>
            <?php endif; ?>
            <?php if ((float) $quote['discount'] > 0): ?>
                <li><span>Discount <?= e($quote['coupon_code'] ?? '') ?></span><span>− <?= e(money($quote['discount'])) ?></span></li>
            <?php endif; ?>
            <li><span>GST <?= e((float) $quote['tax_rate']) ?>%</span><span><?= e(money($quote['tax'])) ?></span></li>
            <?php if ((float) $quote['rounding'] !== 0.0): ?>
                <li><span>Rounding</span><span><?= e(money($quote['rounding'])) ?></span></li>
            <?php endif; ?>
            <li class="total"><span>Total booking amount</span><span><?= e(money($quote['total'])) ?></span></li>
            <?php if (!$razorpayEnabled): ?>
                <li><span>Online payment required</span><span><?= e(money(0)) ?></span></li>
                <li><span>Amount payable at hotel</span><span><?= e(money($quote['total'])) ?></span></li>
            <?php else: ?>
                <li><span>Advance option</span><span><?= e(money($quote['advance'])) ?></span></li>
                <li><span>Balance at hotel</span><span><?= e(money($quote['balance'])) ?></span></li>
            <?php endif; ?>
        </ul>
        <?php if (!$razorpayEnabled): ?>
            <div class="alert alert--info" role="status">
                <strong>Reserve Now, Pay at the Hotel</strong><br>
                No advance payment is required through this website. Your booking request can be submitted without making an online payment. The hotel will contact you to confirm room availability. The full booking amount is payable at the hotel according to the hotel's confirmation and payment policy.
            </div>
        <?php endif; ?>
        <div class="alert alert--info" data-method-note="reserve" <?= $selectedMethod !== 'reserve' ? 'hidden' : '' ?>>
            You are sending a request, not a confirmed booking. No payment is collected now. The hotel will contact you to confirm availability.
        </div>
        <?php if ($razorpayEnabled): ?>
        <div class="alert alert--info" data-method-note="advance" <?= $selectedMethod !== 'advance' ? 'hidden' : '' ?>>
            You pay <?= e(money($quote['advance'])) ?> now and <?= e(money($quote['balance'])) ?> at the hotel.
        </div>
        <div class="alert alert--info" data-method-note="full" <?= $selectedMethod !== 'full' ? 'hidden' : '' ?>>
            You pay the full amount now. If the hotel cannot confirm the room, the payment is refunded in full.
        </div>
        <?php endif; ?>
    </aside>
</div>
