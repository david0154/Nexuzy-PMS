<?php
/**
 * Public guest reviews and review submission form.
 *
 * @var array<int, array<string, mixed>> $reviews
 * @var array<string, mixed>|null $googleReviews
 * @var string $csrf
 * @var array<string, mixed> $old
 * @var array<string, mixed> $hotel
 */
$old = $old ?? [];
$googleReviews = $googleReviews ?? null;
$googleList = is_array($googleReviews['reviews'] ?? null) ? $googleReviews['reviews'] : [];
$hasGoogleSummary = is_array($googleReviews) && !empty($googleReviews['ok']) && (!empty($googleReviews['rating']) || $googleList);
$googleMapsUrl = is_array($googleReviews) ? trim((string) ($googleReviews['maps_url'] ?? '')) : '';
if ($googleMapsUrl === '' && !empty($hotel['name'])) {
    $googleMapsUrl = 'https://www.google.com/maps/search/?api=1&query=' . urlencode(trim(($hotel['name'] ?? '') . ' ' . ($hotel['city'] ?? '')));
}
?>
<section class="page-head">
    <div class="container">
        <nav class="breadcrumbs" aria-label="Breadcrumb"><a href="<?= e(url('/')) ?>">Home</a><span>/</span><span>Reviews</span></nav>
        <h1>Guest reviews</h1>
        <p>Real experiences from guests who stayed at <?= e($hotel['name'] ?? 'our hotel') ?>.</p>
    </div>
</section>

<?php if ($hasGoogleSummary): ?>
<section class="section" id="google-reviews" style="padding-bottom:0">
    <div class="container">
        <div class="review-summary">
            <div>
                <p class="eyebrow">Verified on Google Maps</p>
                <h2>Reviews from Google</h2>
                <?php if (!empty($googleReviews['rating'])): ?>
                    <p class="review-summary__rating">
                        <strong><?= e(number_format((float) $googleReviews['rating'], 1)) ?></strong>
                        <span class="stars" aria-hidden="true"><?= str_repeat('★', max(1, min(5, (int) round((float) $googleReviews['rating'])))) ?></span>
                        <?php if ((int) ($googleReviews['total'] ?? 0) > 0): ?><span>from <?= (int) $googleReviews['total'] ?> Google review<?= (int) $googleReviews['total'] === 1 ? '' : 's' ?></span><?php endif; ?>
                    </p>
                <?php endif; ?>
            </div>
            <?php if ($googleMapsUrl !== ''): ?>
                <a class="btn btn--outline" href="<?= e($googleMapsUrl) ?>" target="_blank" rel="noopener">See all reviews on Google Maps</a>
            <?php endif; ?>
        </div>
        <?php if ($googleList): ?>
            <div class="testimonial-grid" style="margin-top:1.2rem">
                <?php foreach ($googleList as $review): ?>
                    <figure class="testimonial">
                        <div class="stars" aria-label="<?= (int) $review['rating'] ?> out of 5 stars"><?= str_repeat('★', max(1, min(5, (int) $review['rating']))) ?></div>
                        <blockquote><?= $review['text'] !== '' ? nl2br(e((string) $review['text'])) : 'Rated ' . (int) $review['rating'] . ' out of 5 on Google.' ?></blockquote>
                        <figcaption>
                            <strong><?= e((string) $review['author']) ?> <span class="review-source">Google</span></strong>
                            <span><?= e((string) (($review['relative_time'] ?? '') !== '' ? $review['relative_time'] : (($review['time'] ?? '') !== '' ? date('M Y', strtotime((string) $review['time'])) : 'Google review'))) ?></span>
                        </figcaption>
                    </figure>
                <?php endforeach; ?>
            </div>
        <?php endif; ?>
        <p class="hint" style="margin-top:.8rem">Google Places API shares up to five reviews. Open Google Maps to read every review.</p>
    </div>
</section>
<?php endif; ?>

<section class="section" id="guest-reviews">
    <div class="container">
        <div class="section-head">
            <div>
                <p class="eyebrow">Direct from our guests</p>
                <h2>Guest reviews</h2>
            </div>
        </div>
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
