<?php
/**
 * @var array<string, mixed>|null $page
 * @var array<string, mixed> $hotel
 */
?>
<section class="page-head">
    <div class="container">
        <nav class="breadcrumbs" aria-label="Breadcrumb"><a href="<?= e(url('/')) ?>">Home</a><span>/</span><span>About</span></nav>
        <h1>About <?= e($hotel['name']) ?></h1>
        <p><?= e($hotel['tagline'] ?? '') ?></p>
    </div>
</section>

<section class="section">
    <div class="container split">
        <div class="prose">
            <?= !empty($page['content']) ? safe_html($page['content']) : ('<p>' . nl2br(e((string) ($hotel['description'] ?? ''))) . '</p>') ?>
        </div>
        <div>
            <img src="<?= e(media_url((string) setting('lobby_image', ''), 'img/lobby.jpg')) ?>" alt="Lobby at <?= e($hotel['name'] ?? 'the hotel') ?>" style="border-radius:var(--radius);box-shadow:var(--shadow-md);width:100%">
        </div>
    </div>
</section>

<section class="section section--facilities">
    <div class="container">
        <div class="section-head section-head--center"><div><p class="eyebrow">At a glance</p><h2>Good to know</h2></div></div>
        <ul class="amenity-grid">
            <li class="amenity"><span class="amenity__icon">📍</span><div><strong><?= e($hotel['city'] ?? 'Location') ?></strong><span><?= e(trim(($hotel['address_line1'] ?? '') . ' ' . ($hotel['pincode'] ?? ''))) ?></span></div></li>
            <li class="amenity"><span class="amenity__icon">🕑</span><div><strong>Check-in / out</strong><span><?= e($hotel['checkin_time'] ?? '14:00') ?> / <?= e($hotel['checkout_time'] ?? '11:00') ?></span></div></li>
            <?php if (!empty($hotel['gstin'])): ?><li class="amenity"><span class="amenity__icon">🧾</span><div><strong>GSTIN</strong><span><?= e($hotel['gstin']) ?></span></div></li><?php endif; ?>
            <?php if (!empty($hotel['phone'])): ?><li class="amenity"><span class="amenity__icon">📞</span><div><strong>Front desk</strong><span><?= e($hotel['phone']) ?></span></div></li><?php endif; ?>
        </ul>
    </div>
</section>
