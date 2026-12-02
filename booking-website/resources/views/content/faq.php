<?php
/** @var array<int, array<string, mixed>> $faqs */
?>
<section class="page-head">
    <div class="container">
        <nav class="breadcrumbs" aria-label="Breadcrumb"><a href="<?= e(url('/')) ?>">Home</a><span>/</span><span>FAQ</span></nav>
        <h1>Frequently asked questions</h1>
        <p>Booking, payments, arrival and everything in between.</p>
    </div>
</section>

<section class="section">
    <div class="container narrow">
        <?php if (!$faqs): ?>
            <div class="empty-state"><h2>No questions published yet</h2><p>Contact the hotel and we will help directly.</p></div>
        <?php else: ?>
            <div class="accordion" data-accordion>
                <?php foreach ($faqs as $index => $faq): ?>
                    <details class="accordion__item" <?= $index === 0 ? 'open' : '' ?>>
                        <summary><?= e($faq['question']) ?></summary>
                        <div class="accordion__body"><?= nl2br(e($faq['answer'])) ?></div>
                    </details>
                <?php endforeach; ?>
            </div>
        <?php endif; ?>
        <div class="alert alert--info" style="margin-top:2rem">
            Still unsure? <a href="<?= e(url('contact')) ?>">Send us a message</a> or call the front desk.
        </div>
    </div>
</section>
