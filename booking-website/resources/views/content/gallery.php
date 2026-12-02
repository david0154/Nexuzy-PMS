<?php
/**
 * @var array<int, array<string, mixed>> $images
 * @var array<string, array<int, array<string, mixed>>> $categories
 */
$labels = ['hotel' => 'The hotel', 'rooms' => 'Rooms', 'dining' => 'Dining', 'events' => 'Events', 'surroundings' => 'Around us'];
?>
<section class="page-head">
    <div class="container">
        <nav class="breadcrumbs" aria-label="Breadcrumb"><a href="<?= e(url('/')) ?>">Home</a><span>/</span><span>Gallery</span></nav>
        <h1>Gallery</h1>
        <p>A closer look at the rooms, the restaurant and the quiet corners in between.</p>
    </div>
</section>

<section class="section">
    <div class="container">
        <?php if (!$images): ?>
            <div class="empty-state"><h2>Photographs coming soon</h2><p>Please check back shortly.</p></div>
        <?php endif; ?>
        <?php foreach ($categories as $category => $items): ?>
            <div class="section-head" style="margin-top:1rem">
                <div><p class="eyebrow"><?= e(count($items)) ?> photograph<?= count($items) === 1 ? '' : 's' ?></p><h2><?= e($labels[$category] ?? ucfirst((string) $category)) ?></h2></div>
            </div>
            <div class="gallery-grid" style="margin-bottom:2.5rem">
                <?php foreach ($items as $image): ?>
                    <figure>
                        <a href="<?= e(media_url($image['image_path'] ?? $image['file_path'] ?? '')) ?>" data-lightbox data-caption="<?= e($image['caption'] ?? '') ?>">
                            <img src="<?= e(media_url($image['image_path'] ?? $image['file_path'] ?? '')) ?>" alt="<?= e($image['caption'] ?: 'Hotel photograph') ?>" loading="lazy">
                        </a>
                        <?php if (!empty($image['caption'])): ?><figcaption><?= e($image['caption']) ?></figcaption><?php endif; ?>
                    </figure>
                <?php endforeach; ?>
            </div>
        <?php endforeach; ?>
    </div>
</section>
