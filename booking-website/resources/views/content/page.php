<?php
/** @var array<string, mixed> $page */
?>
<section class="page-head">
    <div class="container">
        <nav class="breadcrumbs" aria-label="Breadcrumb"><a href="<?= e(url('/')) ?>">Home</a><span>/</span><span><?= e($page['title']) ?></span></nav>
        <h1><?= e($page['title']) ?></h1>
        <?php if (!empty($page['meta_description'])): ?><p><?= e($page['meta_description']) ?></p><?php endif; ?>
    </div>
</section>

<section class="section">
    <div class="container narrow">
        <div class="form-card prose" style="max-width:none">
            <?= $page['content'] /* stored as HTML by the hotel administrator */ ?>
            <p class="muted" style="margin-top:2rem;font-size:.8rem">Last updated <?= e(dt_local((string) ($page['updated_at'] ?? ''), 'd M Y')) ?></p>
        </div>
        <p style="margin-top:1.5rem"><a class="link-arrow" href="<?= e(url('contact')) ?>">Questions? Contact the hotel</a></p>
    </div>
</section>
