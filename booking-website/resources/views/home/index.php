<?php
/**
 * @var array<string, mixed> $hotel
 * @var array<int, array<string, mixed>> $rooms
 * @var array<int, array<string, mixed>> $gallery
 * @var array<int, array<string, mixed>> $amenities
 * @var array<int, array<string, mixed>> $testimonials
 * @var array<int, array<string, mixed>> $faqs
 * @var array<string, mixed>|null $restaurant
 * @var bool $pmsOnline
 */
$heroImage = media_url($hotel['hero_image'] ?? null, 'img/hero.jpg');
?>
<section class="hero" style="--hero-image:url('<?= e($heroImage) ?>')">
    <div class="hero__overlay"></div>
    <div class="container hero__content">
        <p class="eyebrow"><?= e($hotel['city'] ?? '') ?><?= !empty($hotel['city']) ? ' · ' : '' ?>Direct booking, best rate</p>
        <h1><?= e($hotel['name']) ?></h1>
        <p class="hero__lead"><?= e($hotel['tagline'] ?? ($hotel['description'] ?? '')) ?></p>
        <div class="hero__actions">
            <a class="btn btn--primary btn--lg" href="<?= e(url('rooms')) ?>">Explore rooms</a>
            <a class="btn btn--ghost-light btn--lg" href="#rooms">Check availability</a>
        </div>
    </div>
    <div class="container hero__search" id="rooms">
        <?php $variant = 'hero'; require NXB_ROOT . '/resources/views/partials/search-form.php'; ?>
        <?php if (!$pmsOnline): ?>
            <p class="search-form__note">The hotel system is offline, so availability is based on its last sync. You can still book and pay online — the hotel confirms your room when the connection returns.</p>
        <?php endif; ?>
    </div>
</section>

<section class="section section--intro">
    <div class="container split">
        <div>
            <p class="eyebrow">Welcome</p>
            <h2>A calm base for your time in <?= e($hotel['city'] ?? 'the city') ?></h2>
            <div class="prose">
                <?= $hotel['description'] ? nl2br(e($hotel['description'])) : '<p>Book directly with us for the best available rate, flexible policies and a room ready when you arrive.</p>' ?>
            </div>
            <div class="stat-row">
                <div class="stat"><strong><?= count($rooms) ?></strong><span>Room categories</span></div>
                <div class="stat"><strong><?= e($hotel['checkin_time'] ?? '14:00') ?></strong><span>Check-in</span></div>
                <div class="stat"><strong><?= e($hotel['checkout_time'] ?? '11:00') ?></strong><span>Check-out</span></div>
            </div>
        </div>
        <div class="intro-media">
            <img src="<?= e(media_url('img/lobby.jpg')) ?>" alt="Lobby at <?= e($hotel['name']) ?>" loading="lazy" width="640" height="760">
            <div class="intro-media__quote">
                <p>&ldquo;Warm service, quiet rooms, and an easy walk to everything.&rdquo;</p>
                <span>Guest review</span>
            </div>
        </div>
    </div>
</section>

<section class="section section--rooms">
    <div class="container">
        <div class="section-head">
            <div>
                <p class="eyebrow">Stay with us</p>
                <h2>Rooms &amp; suites</h2>
            </div>
            <a class="link-arrow" href="<?= e(url('rooms')) ?>">View all rooms</a>
        </div>
        <div class="room-grid">
            <?php foreach ($rooms as $room): ?>
                <?php require NXB_ROOT . '/resources/views/partials/room-card.php'; ?>
            <?php endforeach; ?>
            <?php if (!$rooms): ?>
                <p class="muted">Room information will appear here once the hotel publishes its categories.</p>
            <?php endif; ?>
        </div>
    </div>
</section>

<section class="section section--facilities">
    <div class="container">
        <div class="section-head">
            <div>
                <p class="eyebrow">Everyday comfort</p>
                <h2>Hotel facilities</h2>
            </div>
            <a class="link-arrow" href="<?= e(url('facilities')) ?>">All facilities</a>
        </div>
        <ul class="amenity-grid">
            <?php foreach (array_slice($amenities, 0, 8) as $amenity): ?>
                <li class="amenity">
                    <span class="amenity__icon" aria-hidden="true">✦</span>
                    <div>
                        <strong><?= e($amenity['name']) ?></strong>
                        <?php if (!empty($amenity['description'])): ?><span><?= e($amenity['description']) ?></span><?php endif; ?>
                    </div>
                </li>
            <?php endforeach; ?>
        </ul>
    </div>
</section>

<?php if ($restaurant || (string) setting('show_restaurant', '1') === '1'): ?>
<section class="section section--dining">
    <div class="container split split--reverse">
        <div class="dining-media">
            <img src="<?= e(media_url('img/restaurant.jpg')) ?>" alt="Restaurant at <?= e($hotel['name']) ?>" loading="lazy" width="640" height="480">
        </div>
        <div>
            <p class="eyebrow">At the table</p>
            <h2><?= e($restaurant['title'] ?? 'The restaurant') ?></h2>
            <div class="prose">
                <?= !empty($restaurant['content']) ? nl2br(e(strip_tags((string) $restaurant['content']))) : '<p>Seasonal menus, a considered wine list and breakfast served until late — all a short walk from your room.</p>' ?>
            </div>
            <a class="btn btn--outline" href="<?= e(url('restaurant')) ?>">Discover dining</a>
        </div>
    </div>
</section>
<?php endif; ?>

<?php if ($gallery && (string) setting('show_gallery', '1') === '1'): ?>
<section class="section section--gallery">
    <div class="container">
        <div class="section-head">
            <div>
                <p class="eyebrow">A closer look</p>
                <h2>Gallery</h2>
            </div>
            <a class="link-arrow" href="<?= e(url('gallery')) ?>">Open gallery</a>
        </div>
        <div class="gallery-mosaic">
            <?php foreach (array_slice($gallery, 0, 6) as $index => $image): ?>
                <a class="gallery-mosaic__item gallery-mosaic__item--<?= $index + 1 ?>" href="<?= e(media_url($image['image_path'] ?? $image['file_path'] ?? '')) ?>" data-lightbox data-caption="<?= e($image['caption'] ?? '') ?>">
                    <img src="<?= e(media_url($image['image_path'] ?? $image['file_path'] ?? '')) ?>" alt="<?= e($image['caption'] ?: $hotel['name']) ?>" loading="lazy" width="600" height="420">
                </a>
            <?php endforeach; ?>
        </div>
    </div>
</section>
<?php endif; ?>

<?php if ($testimonials && (string) setting('show_testimonials', '1') === '1'): ?>
<section class="section section--testimonials">
    <div class="container">
        <div class="section-head section-head--center">
            <div>
                <p class="eyebrow">Guest stories</p>
                <h2>What our guests say</h2>
            </div>
        </div>
        <div class="testimonial-grid">
            <?php foreach (array_slice($testimonials, 0, 3) as $testimonial): ?>
                <figure class="testimonial">
                    <div class="stars" aria-label="<?= (int) ($testimonial['rating'] ?? 5) ?> out of 5 stars"><?= str_repeat('★', (int) ($testimonial['rating'] ?? 5)) ?></div>
                    <blockquote><?= e($testimonial['body']) ?></blockquote>
                    <figcaption>
                        <strong><?= e($testimonial['guest_name']) ?></strong>
                        <?php if (!empty($testimonial['guest_location'])): ?><span><?= e($testimonial['guest_location']) ?></span><?php endif; ?>
                    </figcaption>
                </figure>
            <?php endforeach; ?>
        </div>
    </div>
</section>
<?php endif; ?>

<section class="section section--location">
    <div class="container split">
        <div>
            <p class="eyebrow">Find us</p>
            <h2>Location &amp; contact</h2>
            <?php $address = trim(implode(', ', array_filter([$hotel['address_line1'] ?? '', $hotel['address_line2'] ?? '', $hotel['city'] ?? '', $hotel['state'] ?? '', $hotel['pincode'] ?? '']))); ?>
            <?php if ($address !== ''): ?><p><?= e($address) ?></p><?php endif; ?>
            <ul class="contact-list">
                <?php if (!empty($hotel['phone'])): ?><li><span>Phone</span><a href="tel:<?= e(preg_replace('/[^0-9+]/', '', (string) $hotel['phone'])) ?>"><?= e($hotel['phone']) ?></a></li><?php endif; ?>
                <?php if (!empty($hotel['email'])): ?><li><span>Email</span><a href="mailto:<?= e($hotel['email']) ?>"><?= e($hotel['email']) ?></a></li><?php endif; ?>
                <li><span>Check-in</span><?= e($hotel['checkin_time'] ?? '14:00') ?> · Check-out <?= e($hotel['checkout_time'] ?? '11:00') ?></li>
            </ul>
            <a class="btn btn--primary" href="<?= e(url('contact')) ?>">Contact the hotel</a>
        </div>
        <div class="map-frame">
            <?php if (!empty($hotel['map_embed'])): ?>
                <?= $hotel['map_embed'] /* sanitised by the hotel administrator in settings */ ?>
            <?php else: ?>
                <div class="map-placeholder">
                    <p><?= e($address ?: 'Map location') ?></p>
                    <a class="link-arrow" href="https://www.google.com/maps/search/?api=1&amp;query=<?= urlencode($address) ?>" rel="noopener" target="_blank">Open in Google Maps</a>
                </div>
            <?php endif; ?>
        </div>
    </div>
</section>

<?php if ($faqs): ?>
<section class="section section--faq">
    <div class="container narrow">
        <div class="section-head section-head--center">
            <div>
                <p class="eyebrow">Good to know</p>
                <h2>Frequently asked</h2>
            </div>
        </div>
        <div class="accordion" data-accordion>
            <?php foreach (array_slice($faqs, 0, 5) as $index => $faq): ?>
                <details class="accordion__item" <?= $index === 0 ? 'open' : '' ?>>
                    <summary><?= e($faq['question']) ?></summary>
                    <div class="accordion__body"><?= nl2br(e($faq['answer'])) ?></div>
                </details>
            <?php endforeach; ?>
        </div>
        <p class="center"><a class="link-arrow" href="<?= e(url('faq')) ?>">All questions</a></p>
    </div>
</section>
<?php endif; ?>

<section class="cta-band">
    <div class="container cta-band__inner">
        <div>
            <h2>Ready when you are</h2>
            <p>Reserve directly for the best available rate and flexible cancellation.</p>
        </div>
        <a class="btn btn--primary btn--lg" href="<?= e(url('rooms')) ?>">Book your stay</a>
    </div>
</section>
