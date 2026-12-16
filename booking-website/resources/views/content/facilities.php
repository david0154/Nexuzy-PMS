<?php
/**
 * @var array<int, array<string, mixed>> $amenities
 * @var array<string, mixed>|null $page
 */
?>
<section class="page-head">
    <div class="container">
        <nav class="breadcrumbs" aria-label="Breadcrumb"><a href="<?= e(url('/')) ?>">Home</a><span>/</span><span>Facilities</span></nav>
        <h1>Facilities &amp; amenities</h1>
        <p>Everything included with your stay, from the essentials to the small comforts.</p>
    </div>
</section>

<section class="section">
    <div class="container">
        <ul class="amenity-grid">
            <?php foreach ($amenities as $amenity): ?>
                <li class="amenity">
                    <span class="amenity__icon" aria-hidden="true">✦</span>
                    <div>
                        <strong><?= e($amenity['name']) ?></strong>
                        <?php if (!empty($amenity['description'])): ?><span><?= e($amenity['description']) ?></span><?php endif; ?>
                    </div>
                </li>
            <?php endforeach; ?>
        </ul>
        <?php if (!$amenities): ?>
            <div class="empty-state"><h2>Facility details coming soon</h2><p>Please contact the front desk for current facilities.</p></div>
        <?php endif; ?>

        <?php if (!empty($page['content'])): ?>
            <div class="prose" style="margin-top:3rem;max-width:80ch"><?= safe_html($page['content'] ?? '') ?></div>
        <?php endif; ?>
    </div>
</section>

<section class="cta-band">
    <div class="container cta-band__inner">
        <div><h2>Questions about the hotel?</h2><p>Our front desk replies within a few hours.</p></div>
        <a class="btn btn--primary btn--lg" href="<?= e(url('contact')) ?>">Contact us</a>
    </div>
</section>
