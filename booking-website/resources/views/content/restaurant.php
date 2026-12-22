<?php
/**
 * @var array<string, mixed>|null $page
 * @var array<int, array<string, mixed>> $images
 */
use App\Support\DiningDetails;

$diningEnabled = DiningDetails::enabled();
$diningEyebrow = DiningDetails::eyebrow();
$diningHeading = DiningDetails::heading();
$diningItems = DiningDetails::items();
?>
<section class="page-head">
    <div class="container">
        <nav class="breadcrumbs" aria-label="Breadcrumb"><a href="<?= e(url('/')) ?>">Home</a><span>/</span><span>Restaurant</span></nav>
        <h1><?= e($page['title'] ?? 'The restaurant') ?></h1>
        <p><?= e($page['meta_description'] ?? 'Seasonal cooking, a considered wine list and breakfast served until late.') ?></p>
    </div>
</section>

<section class="section">
    <div class="container split">
        <div class="prose">
            <?= !empty($page['content']) ? safe_html($page['content']) : '<p>Our kitchen cooks to the season, with familiar dishes done properly and a short menu that changes through the year. Breakfast is included for every room and served until late on weekends.</p><p>Dietary requirements are happily accommodated — please tell us when you book.</p>' ?>
        </div>
        <div>
            <img src="<?= e(media_url((string) setting('restaurant_image', ''), 'img/restaurant.jpg')) ?>" alt="Dining at <?= e(\App\Core\App::hotel()['name'] ?? 'the hotel') ?>" style="border-radius:var(--radius);box-shadow:var(--shadow-md);width:100%">
            <?php if ($images): ?>
                <div class="gallery-grid" style="margin-top:.8rem;grid-template-columns:repeat(3,1fr)">
                    <?php foreach (array_slice($images, 0, 3) as $image): ?>
                        <a href="<?= e(media_url($image['image_path'] ?? $image['file_path'] ?? '')) ?>" data-lightbox data-caption="<?= e($image['caption'] ?? '') ?>">
                            <img src="<?= e(media_url($image['image_path'] ?? $image['file_path'] ?? '')) ?>" alt="<?= e($image['caption'] ?: 'Dining') ?>" style="aspect-ratio:1;object-fit:cover;border-radius:10px">
                        </a>
                    <?php endforeach; ?>
                </div>
            <?php endif; ?>
        </div>
    </div>
</section>

<?php if ($diningEnabled && ($diningHeading !== '' || $diningEyebrow !== '' || $diningItems)): ?>
<section class="section section--rooms" id="dining-details">
    <div class="container">
        <?php if ($diningHeading !== '' || $diningEyebrow !== ''): ?>
            <div class="section-head section-head--center">
                <div>
                    <?php if ($diningEyebrow !== ''): ?><p class="eyebrow"><?= e($diningEyebrow) ?></p><?php endif; ?>
                    <?php if ($diningHeading !== ''): ?><h2><?= e($diningHeading) ?></h2><?php endif; ?>
                </div>
            </div>
        <?php endif; ?>
        <?php if ($diningItems): ?>
            <div class="amenity-grid">
                <?php foreach ($diningItems as $item): ?>
                    <div class="amenity">
                        <span class="amenity__icon"><?= e($item['icon']) ?></span>
                        <div>
                            <?php if ($item['title'] !== ''): ?><strong><?= e($item['title']) ?></strong><?php endif; ?>
                            <?php if ($item['text'] !== ''): ?><span><?= e($item['text']) ?></span><?php endif; ?>
                        </div>
                    </div>
                <?php endforeach; ?>
            </div>
        <?php endif; ?>
    </div>
</section>
<?php endif; ?>
