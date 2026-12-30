<?php
/**
 * @var array<string, mixed> $room
 * @var string|null $checkIn
 * @var string|null $checkOut
 * @var int|null $adults
 * @var int|null $children
 * @var int|null $roomCount
 * @var string|null $acPreference
 * @var string|null $homePriceMode
 */
$acPreference = $acPreference ?? '';
$homePriceMode = $homePriceMode ?? '';
$query = array_filter([
    'check_in' => $checkIn ?? null,
    'check_out' => $checkOut ?? null,
    'adults' => $adults ?? null,
    'children' => ($children ?? 0) ?: null,
    'rooms' => ($roomCount ?? 1) > 1 ? $roomCount : null,
    'ac_preference' => in_array($acPreference, ['ac', 'non_ac'], true) ? $acPreference : null,
], static fn ($value) => $value !== null && $value !== '');
$href = url('rooms/' . $room['slug']) . ($query ? '?' . http_build_query($query) : '');
// Availability comes from the PMS snapshot. A room the PMS has no snapshot for
// yet is neither "available" nor "sold out" — it is simply unconfirmed.
$availability = is_array($room['availability'] ?? null) ? $room['availability'] : null;
$available = null;
if ($availability !== null && !empty($availability['known'])) {
    $available = (int) $availability['available'];
} elseif (($room['available'] ?? null) !== null) {
    $available = (int) $room['available'];
}
$unconfirmed = $availability !== null && empty($availability['known']);
$roomAmenities = [];
if (!empty($room['amenities'])) {
    $decoded = json_decode((string) $room['amenities'], true);
    $roomAmenities = is_array($decoded) ? array_slice($decoded, 0, 3) : [];
}
$ac = room_ac($room);
$acQuotes = is_array($room['ac_quotes'] ?? null) ? $room['ac_quotes'] : [];
$priceMode = '';
if (in_array($homePriceMode, ['both', 'ac', 'non_ac'], true)) {
    $priceMode = $homePriceMode;
} elseif (in_array($acPreference, ['ac', 'non_ac'], true)) {
    $priceMode = $acPreference;
}
$priceFor = static function (?array $cardQuote) use ($room): array {
    $nightlyRate = (float) ($room['from_price'] ?? 0);
    if (is_array($cardQuote) && (float) ($cardQuote['average_rate'] ?? 0) > 0) {
        $nightlyRate = (float) $cardQuote['average_rate'];
    }
    if ($nightlyRate <= 0) {
        $nightlyRate = (float) ($room['base_rate'] ?? 0);
    }
    $originalNightly = (float) ($cardQuote['original_average_rate'] ?? $nightlyRate);
    $dateAdjusted = is_array($cardQuote) && !empty($cardQuote['has_adjustment']) && abs($nightlyRate - $originalNightly) >= 0.005;
    return [$nightlyRate, $dateAdjusted];
};
$priceItems = [];
if ($priceMode === 'both') {
    foreach (['ac', 'non_ac'] as $option) {
        if (isset($acQuotes[$option]) && is_array($acQuotes[$option])) {
            [$rate, $adjusted] = $priceFor($acQuotes[$option]);
            $priceItems[] = ['label' => ac_option_label($option), 'rate' => $rate, 'adjusted' => $adjusted];
        }
    }
    if (count($priceItems) < 2) {
        $priceItems = [];
    }
} elseif (in_array($priceMode, ['ac', 'non_ac'], true) && isset($acQuotes[$priceMode]) && is_array($acQuotes[$priceMode])) {
    [$rate, $adjusted] = $priceFor($acQuotes[$priceMode]);
    $priceItems[] = ['label' => ac_option_label($priceMode), 'rate' => $rate, 'adjusted' => $adjusted];
}
if (!$priceItems) {
    $fallbackQuote = in_array($acPreference, ['ac', 'non_ac'], true) && isset($acQuotes[$acPreference])
        ? $acQuotes[$acPreference]
        : ($room['quote'] ?? null);
    [$rate, $adjusted] = $priceFor(is_array($fallbackQuote) ? $fallbackQuote : null);
    $priceItems[] = ['label' => '', 'rate' => $rate, 'adjusted' => $adjusted];
}
?>
<article class="room-card">
    <a class="room-card__media" href="<?= e($href) ?>">
        <img src="<?= e(media_url($room['cover_image'] ?? null)) ?>" alt="<?= e($room['name']) ?>" loading="lazy" width="640" height="420">
        <?php if (!empty($room['is_featured'])): ?><span class="badge badge--gold">Guest favourite</span><?php endif; ?>
        <?php if ($available !== null): ?>
            <span class="badge badge--<?= $available > 0 ? 'success' : 'muted' ?>">
                <?= $available > 0 ? e((string) $available) . ' left for your dates' : 'Sold out for these dates' ?>
            </span>
        <?php elseif ($unconfirmed): ?>
            <span class="badge badge--muted">Ask us about these dates</span>
        <?php endif; ?>
    </a>
    <div class="room-card__body">
        <div class="room-card__head">
            <h3><a href="<?= e($href) ?>"><?= e($room['name']) ?></a></h3>
            <?php
            // Use the website quote for the searched dates (PMS snapshot plus
            // website-only date adjustments). Fall back to the category base rate.
            ?>
            <p class="room-card__price<?= count($priceItems) > 1 ? ' room-card__price--split' : '' ?>">
                <?php foreach ($priceItems as $item): ?>
                    <span class="room-card__price-item">
                        <?php if ($item['label'] !== ''): ?><span class="muted"><?= e($item['label']) ?><?= $item['adjusted'] ? '' : ' from' ?></span><?php elseif (!$item['adjusted']): ?><span class="muted">from</span><?php else: ?><span class="muted">Price for your dates</span><?php endif; ?>
                        <strong><?= e(money($item['rate'])) ?></strong>
                        <span class="muted">/ night</span>
                    </span>
                <?php endforeach; ?>
            </p>
        </div>
        <p class="room-card__desc"><?= e($room['short_description'] ?? '') ?></p>
        <ul class="room-card__meta">
            <li><?= (int) ($room['max_occupancy'] ?? 2) ?> guests</li>
            <?php if (!empty($room['bed_type'])): ?><li><?= e($room['bed_type']) ?></li><?php endif; ?>
            <?php if (!empty($room['room_size'])): ?><li><?= e($room['room_size']) ?></li><?php endif; ?>
            <?php if ($ac['label'] !== ''): ?><li><?= e($ac['label']) ?></li><?php endif; ?>
        </ul>
        <?php if ($roomAmenities): ?>
            <p class="room-card__amenities"><?= e(implode(' · ', array_map('strval', $roomAmenities))) ?></p>
        <?php endif; ?>
        <a class="btn btn--outline btn--full" href="<?= e($href) ?>">View room &amp; book</a>
    </div>
</article>
