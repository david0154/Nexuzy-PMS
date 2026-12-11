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
 */
$media = $room['media'] ?? [];
$amenities = $room['amenity_list'] ?? [];
$ac = room_ac($room);
$bookUrl = url('book') . '?' . http_build_query([
    'room_type' => (int) $room['id'],
    'check_in' => $checkIn,
    'check_out' => $checkOut,
    'adults' => $adults,
    'children' => $children,
    'rooms' => $roomCount,
]);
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
            <p class="muted" style="margin:0">From</p>
            <p style="font-family:var(--font-display);font-size:2.2rem;margin:.2rem 0 .8rem"><?= e(money($room['from_price'] ?? $room['base_rate'])) ?> <span class="muted" style="font-size:.9rem;font-family:var(--font-body)">/ night</span></p>
            <?php if (count($room['ac_quotes'] ?? []) > 1): ?>
                <ul class="summary-list" style="margin-bottom:.8rem">
                    <?php foreach ($room['ac_quotes'] as $option => $optionQuote): ?>
                        <li><span><?= e(ac_option_label((string) $option)) ?></span><span><?= e(money($optionQuote['average_rate'])) ?> / night</span></li>
                    <?php endforeach; ?>
                </ul>
            <?php endif; ?>
            <ul class="summary-list">
                <li><span>Check-in</span><span><?= e($checkIn) ?></span></li>
                <li><span>Check-out</span><span><?= e($checkOut) ?></span></li>
                <li><span>Guests</span><span><?= (int) $adults ?> adults<?= (int) $children > 0 ? ', ' . (int) $children . ' children' : '' ?></span></li>
                <li><span>Rooms</span><span><?= (int) $roomCount ?></span></li>
                <li><span>Tax</span><span><?= e((float) ($room['tax_rate'] ?? 0)) ?>% GST</span></li>
                <?php if ($ac['label'] !== ''): ?><li><span>Air conditioning</span><span><?= e($ac['label']) ?></span></li><?php endif; ?>
                <?php if (!empty($room['quote']['ac_label'])): ?><li><span>Rate shown for</span><span><?= e($room['quote']['ac_label']) ?></span></li><?php endif; ?>
            </ul>
            <?php if (!$pmsOnline): ?>
                <div class="alert alert--warning" style="margin-bottom:1rem">Live availability is refreshing while the hotel system reconnects. Submit a request and we will confirm your room by phone or email — no online payment is taken.</div>
            <?php endif; ?>
            <a class="btn btn--primary btn--full btn--lg" href="<?= e($bookUrl) ?>">Continue to booking</a>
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
