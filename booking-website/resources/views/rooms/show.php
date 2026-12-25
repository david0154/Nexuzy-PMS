<?php
/**
 * @var array<string, mixed> $room
 * @var array<int, array<string, mixed>> $others
 * @var string $checkIn
 * @var string $checkOut
 * @var int $adults
 * @var int $children
 * @var int $roomCount
 * @var bool $pmsOnline
 * @var string|null $selectedAc
 */
$media = $room['media'] ?? [];
$amenities = $room['amenity_list'] ?? [];
$ac = room_ac($room);
$selectedAc = (string) ($selectedAc ?? ($ac['options'][0] ?? ''));
if (!in_array($selectedAc, $ac['options'], true)) {
    $selectedAc = (string) ($ac['options'][0] ?? '');
}
$bookQuery = [
    'room_type' => (int) $room['id'],
    'check_in' => $checkIn,
    'check_out' => $checkOut,
    'adults' => $adults,
    'children' => $children,
    'rooms' => $roomCount,
];
if ($selectedAc !== '') {
    $bookQuery['ac_preference'] = $selectedAc;
}
$bookUrl = url('book') . '?' . http_build_query($bookQuery);
?>
<section class="page-head">
    <div class="container">
        <nav class="breadcrumbs" aria-label="Breadcrumb">
            <a href="<?= e(url('/')) ?>">Home</a><span>/</span>
            <a href="<?= e(url('rooms')) ?>">Rooms</a><span>/</span>
            <span><?= e($room['name']) ?></span>
        </nav>
        <h1><?= e($room['name']) ?></h1>
        <p><?= e($room['short_description'] ?? '') ?></p>
    </div>
</section>

<section class="section" style="padding-top:2.5rem">
    <div class="container split" style="align-items:start">
        <div>
            <div class="hero" style="min-height:420px;border-radius:var(--radius);overflow:hidden;background-image:url('<?= e(media_url($room['cover_image'] ?? null)) ?>');background-size:cover;background-position:center;padding:0"></div>
            <?php if ($media): ?>
                <div class="gallery-grid" style="margin-top:.8rem;grid-template-columns:repeat(auto-fill,minmax(140px,1fr))">
                    <?php foreach ($media as $item): ?>
                        <a href="<?= e(media_url($item['file_path'])) ?>" data-lightbox data-caption="<?= e($item['caption'] ?? $room['name']) ?>">
                            <img src="<?= e(media_url($item['file_path'])) ?>" alt="<?= e($item['caption'] ?: $room['name']) ?>" loading="lazy" style="aspect-ratio:1;object-fit:cover;border-radius:10px">
                        </a>
                    <?php endforeach; ?>
                </div>
            <?php endif; ?>

            <h2 style="margin-top:2.2rem">The room</h2>
            <div class="prose">
                <?= !empty($room['description']) ? nl2br(e($room['description'])) : '<p>' . e($room['short_description'] ?? '') . '</p>' ?>
            </div>

            <div class="amenity-grid" style="margin-top:1.6rem">
                <div class="amenity"><span class="amenity__icon">👥</span><div><strong>Sleeps <?= (int) ($room['max_occupancy'] ?? 2) ?></strong><span><?= (int) ($room['adult_capacity'] ?? 2) ?> adults<?= (int) ($room['child_capacity'] ?? 0) > 0 ? ', ' . (int) $room['child_capacity'] . ' children' : '' ?></span></div></div>
                <?php if (!empty($room['bed_type'])): ?><div class="amenity"><span class="amenity__icon">🛏</span><div><strong><?= e($room['bed_type']) ?></strong><span>Bed configuration</span></div></div><?php endif; ?>
                <?php if (!empty($room['room_size'])): ?><div class="amenity"><span class="amenity__icon">📐</span><div><strong><?= e($room['room_size']) ?></strong><span>Room size</span></div></div><?php endif; ?>
                <?php if (!empty($room['view_type'])): ?><div class="amenity"><span class="amenity__icon">🌅</span><div><strong><?= e($room['view_type']) ?></strong><span>View</span></div></div><?php endif; ?>
                <?php if ($ac['label'] !== ''): ?><div class="amenity"><span class="amenity__icon">❄</span><div><strong><?= e($ac['label']) ?></strong><span><?= count($ac['options']) > 1 ? 'Choose your type when booking' : 'Room type' ?></span></div></div><?php endif; ?>
                <?php foreach ($amenities as $amenity): ?>
                    <div class="amenity"><span class="amenity__icon">✦</span><div><strong><?= e($amenity) ?></strong><span>Included</span></div></div>
                <?php endforeach; ?>
            </div>
        </div>

        <aside class="summary-card">
            <?php
            $roomQuote = is_array($room['quote'] ?? null) ? $room['quote'] : null;
            $roomNightly = (float) ($roomQuote['average_rate'] ?? $room['from_price'] ?? $room['base_rate']);
            $roomOriginal = (float) ($roomQuote['original_average_rate'] ?? $roomNightly);
            $roomDateAdjusted = $roomQuote !== null && !empty($roomQuote['has_adjustment']) && abs($roomNightly - $roomOriginal) >= 0.005;
            $roomNights = max(1, (int) ($roomQuote['nights'] ?? 1));
            ?>
            <p class="muted" style="margin:0"><?= $roomDateAdjusted ? 'Average for your dates · ' . $roomNights . ' night' . ($roomNights === 1 ? '' : 's') : 'From' ?></p>
            <p style="font-family:var(--font-display);font-size:2.2rem;margin:.2rem 0 .4rem"><?= e(money($roomNightly)) ?> <span class="muted" style="font-size:.9rem;font-family:var(--font-body)">/ night</span></p>
            <?php if ($roomDateAdjusted): ?>
                <p class="muted" style="margin:0 0 .6rem;font-size:.85rem">Standard rate <?= e(money($roomOriginal)) ?> / night · Room charges <?= e(money($roomQuote['room_total'])) ?></p>
                <div class="alert alert--info" style="padding:.6rem .8rem;font-size:.8rem">The website price changes only on the dates listed below. Other nights keep the standard rate. The hotel PMS room rate is unchanged.</div>
            <?php endif; ?>
            <form method="get" action="<?= e(url('book')) ?>" class="cooling-form" style="margin-bottom:1rem">
                <input type="hidden" name="room_type" value="<?= (int) $room['id'] ?>">
                <input type="hidden" name="check_in" value="<?= e($checkIn) ?>">
                <input type="hidden" name="check_out" value="<?= e($checkOut) ?>">
                <input type="hidden" name="adults" value="<?= (int) $adults ?>">
                <input type="hidden" name="children" value="<?= (int) $children ?>">
                <input type="hidden" name="rooms" value="<?= (int) $roomCount ?>">
                <?php if (count($ac['options']) > 1): ?>
                    <div class="field">
                        <label for="room_ac_preference">Room cooling</label>
                        <select id="room_ac_preference" name="ac_preference" required>
                            <?php foreach ($ac['options'] as $option): ?>
                                <option value="<?= e($option) ?>" <?= $selectedAc === $option ? 'selected' : '' ?>>
                                    <?= e(ac_option_label($option)) ?><?php if (isset($room['ac_quotes'][$option])): ?> — <?= e(money($room['ac_quotes'][$option]['total'])) ?> total<?php endif; ?>
                                </option>
                            <?php endforeach; ?>
                        </select>
                    </div>
                <?php elseif ($selectedAc !== ''): ?>
                    <input type="hidden" name="ac_preference" value="<?= e($selectedAc) ?>">
                <?php endif; ?>
                <button class="btn btn--primary btn--full btn--lg" type="submit">Continue to booking</button>
            </form>
            <ul class="summary-list">
                <li><span>Check-in</span><span><?= e($checkIn) ?></span></li>
                <li><span>Check-out</span><span><?= e($checkOut) ?></span></li>
                <li><span>Guests</span><span><?= (int) $adults ?> adults<?= (int) $children > 0 ? ', ' . (int) $children . ' children' : '' ?></span></li>
                <li><span>Rooms</span><span><?= (int) $roomCount ?></span></li>
                <li><span>Tax</span><span><?= e((float) ($room['tax_rate'] ?? 0)) ?>% GST</span></li>
                <?php if ($ac['label'] !== ''): ?><li><span>Air conditioning</span><span><?= e($ac['label']) ?></span></li><?php endif; ?>
                <?php if (!empty($room['quote']['ac_label'])): ?><li><span>Rate shown for</span><span><?= e($room['quote']['ac_label']) ?></span></li><?php endif; ?>
                <?php if ($roomDateAdjusted): ?>
                    <?php foreach (($roomQuote['nightly_breakdown'] ?? []) as $night): ?>
                        <li>
                            <span><?= e(date('d M Y', strtotime((string) $night['date']))) ?></span>
                            <span>
                                <?php if (!empty($night['adjusted'])): ?><span class="muted" style="text-decoration:line-through"><?= e(money((float) $night['original_rate'])) ?></span> <?php endif; ?>
                                <?= e(money((float) $night['rate'])) ?>
                            </span>
                        </li>
                    <?php endforeach; ?>
                <?php endif; ?>
            </ul>
            <p class="muted" style="font-size:.78rem;margin:.8rem 0 0;text-align:center">No payment is taken until you choose to pay.</p>
        </aside>
    </div>
</section>

<?php if ($others): ?>
<section class="section section--rooms">
    <div class="container">
        <div class="section-head">
            <div><p class="eyebrow">Also available</p><h2>Other rooms</h2></div>
            <a class="link-arrow" href="<?= e(url('rooms')) ?>">All rooms</a>
        </div>
        <div class="room-grid">
            <?php foreach ($others as $other): $room = $other; require NXB_ROOT . '/resources/views/partials/room-card.php'; endforeach; ?>
        </div>
    </div>
</section>
<?php endif; ?>
