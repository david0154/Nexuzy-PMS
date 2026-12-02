<?php
/**
 * @var array<string, mixed> $room
 * @var string|null $checkIn
 * @var string|null $checkOut
 * @var int|null $adults
 * @var int|null $children
 * @var int|null $roomCount
 */
$query = array_filter([
    'check_in' => $checkIn ?? null,
    'check_out' => $checkOut ?? null,
    'adults' => $adults ?? null,
    'children' => ($children ?? 0) ?: null,
    'rooms' => ($roomCount ?? 1) > 1 ? $roomCount : null,
], static fn ($value) => $value !== null && $value !== '');
$href = url('rooms/' . $room['slug']) . ($query ? '?' . http_build_query($query) : '');
$available = $room['available'] ?? null;
$amenities = [];
if (!empty($room['amenities'])) {
    $decoded = json_decode((string) $room['amenities'], true);
    $amenities = is_array($decoded) ? array_slice($decoded, 0, 3) : [];
}
?>
<article class="room-card">
    <a class="room-card__media" href="<?= e($href) ?>">
        <img src="<?= e(media_url($room['cover_image'] ?? null)) ?>" alt="<?= e($room['name']) ?>" loading="lazy" width="640" height="420">
        <?php if (!empty($room['is_featured'])): ?><span class="badge badge--gold">Guest favourite</span><?php endif; ?>
        <?php if ($available !== null): ?>
            <span class="badge badge--<?= (int) $available > 0 ? 'success' : 'muted' ?>">
                <?= (int) $available > 0 ? e((int) $available) . ' left for your dates' : 'Sold out for these dates' ?>
            </span>
        <?php endif; ?>
    </a>
    <div class="room-card__body">
        <div class="room-card__head">
            <h3><a href="<?= e($href) ?>"><?= e($room['name']) ?></a></h3>
            <p class="room-card__price">
                <span class="muted">from</span>
                <strong><?= e(money($room['base_rate'])) ?></strong>
                <span class="muted">/ night</span>
            </p>
        </div>
        <p class="room-card__desc"><?= e($room['short_description'] ?? '') ?></p>
        <ul class="room-card__meta">
            <li><?= (int) ($room['max_occupancy'] ?? 2) ?> guests</li>
            <?php if (!empty($room['bed_type'])): ?><li><?= e($room['bed_type']) ?></li><?php endif; ?>
            <?php if (!empty($room['room_size'])): ?><li><?= e($room['room_size']) ?></li><?php endif; ?>
        </ul>
        <?php if ($amenities): ?>
            <p class="room-card__amenities"><?= e(implode(' · ', array_map('strval', $amenities))) ?></p>
        <?php endif; ?>
        <a class="btn btn--outline btn--full" href="<?= e($href) ?>">View room &amp; book</a>
    </div>
</article>
