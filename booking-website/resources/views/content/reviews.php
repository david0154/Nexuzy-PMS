<?php
/**
 * Public guest reviews and review submission form.
 *
 * @var array<int, array<string, mixed>> $reviews
 * @var string $csrf
 * @var array<string, mixed> $old
 * @var array<string, mixed> $hotel
 */
$old = $old ?? [];
?>
<section class="page-head">
    <div class="container">
        <nav class="breadcrumbs" aria-label="Breadcrumb"><a href="<?= e(url('/')) ?>">Home</a><span>/</span><span>Reviews</span></nav>
        <h1>Guest reviews</h1>
        <p>Real experiences from guests who stayed at <?= e($hotel['name'] ?? 'our hotel') ?>.</p>
    </div>
</section>

<section class="section">
    <div class="container">
        <?php if (!$reviews): ?>
            <div class="form-card" style="text-align:center">
                <h2>No reviews published yet</h2>
                <p class="muted">Be the first guest to share your experience.</p>
            </div>
        <?php else: ?>
            <div class="testimonial-grid">
                <?php foreach ($reviews as $review): ?>
                    <figure class="testimonial">
                        <div class="stars" aria-label="<?= (int) $review['rating'] ?> out of 5 stars"><?= str_repeat('★', max(1, min(5, (int) $review['rating']))) ?></div>
                        <?php if (!empty($review['title'])): ?><h3 style="margin:.25rem 0 .4rem"><?= e((string) $review['title']) ?></h3><?php endif; ?>
                        <blockquote><?= nl2br(e((string) $review['message'])) ?></blockquote>
                        <figcaption>
                            <strong><?= e((string) $review['guest_name']) ?></strong>
                            <span><?= e(date('M Y', strtotime((string) $review['created_at']))) ?></span>
                        </figcaption>
                    </figure>
                <?php endforeach; ?>
            </div>
        <?php endif; ?>
    </div>
</section>

<section class="section" id="write-review" style="padding-top:0">
    <div class="container narrow">
        <div class="form-card">
            <h2>Write a review</h2>
            <p class="muted">Your review is checked by the hotel before it appears on the website.</p>
            <form method="post" action="<?= e(url('reviews')) ?>">
                <input type="hidden" name="_token" value="<?= e($csrf) ?>">
                <div class="form-grid">
                    <div class="field">
                        <label for="review_guest_name">Your name</label>
                        <input type="text" id="review_guest_name" name="guest_name" value="<?= e($old['guest_name'] ?? '') ?>" required maxlength="120">
                    </div>
                    <div class="field">
                        <label for="review_guest_email">Email address</label>
                        <input type="email" id="review_guest_email" name="guest_email" value="<?= e($old['guest_email'] ?? '') ?>" required maxlength="190">
                        <span class="hint">Not published. Used only to verify the review.</span>
                    </div>
                    <div class="field">
                        <label for="review_rating">Rating</label>
                        <select id="review_rating" name="rating" required>
                            <?php for ($stars = 5; $stars >= 1; $stars--): ?>
                                <option value="<?= $stars ?>" <?= (int) ($old['rating'] ?? 5) === $stars ? 'selected' : '' ?>><?= str_repeat('★', $stars) . str_repeat('☆', 5 - $stars) ?> <?= e(['', 'Poor', 'Fair', 'Good', 'Very good', 'Excellent'][$stars]) ?></option>
                            <?php endfor; ?>
                        </select>
                    </div>
                    <div class="field">
                        <label for="review_location">City / country <span class="muted">(optional)</span></label>
                        <input type="text" id="review_location" name="guest_location" value="<?= e($old['guest_location'] ?? '') ?>" maxlength="120">
                    </div>
                    <div class="field field--full">
                        <label for="review_title">Review title <span class="muted">(optional)</span></label>
                        <input type="text" id="review_title" name="title" value="<?= e($old['title'] ?? '') ?>" maxlength="160">
                    </div>
                    <div class="field field--full">
                        <label for="review_booking_reference">Booking number <span class="muted">(optional)</span></label>
                        <input type="text" id="review_booking_reference" name="booking_reference" value="<?= e($old['booking_reference'] ?? '') ?>" maxlength="80">
                    </div>
                    <div class="field field--full">
                        <label for="review_message">Your review</label>
                        <textarea id="review_message" name="message" rows="5" required minlength="10" maxlength="2000"><?= e($old['message'] ?? '') ?></textarea>
                    </div>
                </div>
                <div class="form-actions"><button class="btn btn--primary" type="submit">Submit review</button></div>
            </form>
        </div>
    </div>
</section>
