<?php
/**
 * Public guest reviews, QR landing form and review submission.
 *
 * @var array<int, array<string, mixed>> $reviews
 * @var array<string, mixed>|null $googleReviews
 * @var array<string, mixed>|null $qr
 * @var string|null $qrToken
 * @var bool $qrInvalid
 * @var string $csrf
 * @var array<string, mixed> $old
 * @var array<string, mixed> $hotel
 */
$old = $old ?? [];
$googleReviews = $googleReviews ?? null;
$qr = $qr ?? null;
$qrToken = $qrToken ?? null;
$qrInvalid = $qrInvalid ?? false;
$googleList = is_array($googleReviews['reviews'] ?? null) ? $googleReviews['reviews'] : [];
$hasGoogleSummary = is_array($googleReviews) && !empty($googleReviews['ok']) && (!empty($googleReviews['rating']) || $googleList);
$googleMapsUrl = is_array($googleReviews) ? trim((string) ($googleReviews['maps_url'] ?? '')) : '';
if ($googleMapsUrl === '' && !empty($hotel['name'])) {
    $googleMapsUrl = 'https://www.google.com/maps/search/?api=1&query=' . urlencode(trim(($hotel['name'] ?? '') . ' ' . ($hotel['city'] ?? '')));
}
$oldRating = isset($old['rating']) && $old['rating'] !== '' ? (string) (int) $old['rating'] : '';
$selectedRating = $oldRating !== '' ? max(1, min(5, (int) $oldRating)) : 5;
$ratingWords = ['', 'Poor', 'Fair', 'Good', 'Very good', 'Excellent'];

// Render the review form once. On a review QR landing it comes first so the
// guest sees it immediately after scanning; otherwise it stays at the bottom.
ob_start();
?>
<section class="section" id="write-review"<?= $qr ? '' : ' style="padding-top:0"' ?>>
    <div class="container narrow">
        <div class="form-card">
            <h2><?= $qr ? 'Write your review' : 'Write a review' ?></h2>
            <p class="muted">
                <?php if ($qr): ?>
                    Your review is for <?= e((string) ($hotel['name'] ?? 'the hotel')) ?> and appears on the website after you submit. The hotel can hide it if it breaks the website rules.
                <?php else: ?>
                    Your review is checked by the hotel before it appears on the website.
                <?php endif; ?>
            </p>
            <form method="post" action="<?= e(url('reviews')) ?>" enctype="multipart/form-data">
                <input type="hidden" name="_token" value="<?= e($csrf) ?>">
                <?php if ($qrToken): ?><input type="hidden" name="qr_token" value="<?= e($qrToken) ?>"><?php endif; ?>
                <div class="form-grid">
                    <div class="field">
                        <label for="review_guest_name">Your name</label>
                        <input type="text" id="review_guest_name" name="guest_name" value="<?= e($old['guest_name'] ?? '') ?>" required minlength="2" maxlength="120">
                    </div>
                    <div class="field">
                        <label for="review_guest_email">Email address <span class="muted">(optional)</span></label>
                        <input type="email" id="review_guest_email" name="guest_email" value="<?= e($old['guest_email'] ?? '') ?>" maxlength="190">
                        <span class="hint">Not published. Used only to match a website booking or verify the review.</span>
                    </div>
                    <div class="field field--full">
                        <label for="review_rating">Your rating</label>
                        <input type="hidden" id="review_rating" name="rating" value="<?= $selectedRating ?>">
                        <div class="star-input" id="review-star-input" role="radiogroup" aria-label="Star rating">
                            <?php for ($stars = 1; $stars <= 5; $stars++): ?>
                                <button type="button" class="star-input__btn<?= $stars <= $selectedRating ? ' is-active' : '' ?>" data-star="<?= $stars ?>" role="radio" aria-checked="<?= $stars === $selectedRating ? 'true' : 'false' ?>" aria-label="<?= $stars ?> star<?= $stars === 1 ? '' : 's' ?>">★</button>
                            <?php endfor; ?>
                        </div>
                        <span class="hint" id="review-rating-text"><?= $selectedRating ?> out of 5 — <?= e($ratingWords[$selectedRating]) ?></span>
                    </div>
                    <div class="field">
                        <label for="review_location">City / country <span class="muted">(optional)</span></label>
                        <input type="text" id="review_location" name="guest_location" value="<?= e($old['guest_location'] ?? '') ?>" maxlength="120">
                    </div>
                    <div class="field field--full">
                        <label for="review_title">Review title <span class="muted">(optional)</span></label>
                        <input type="text" id="review_title" name="title" value="<?= e($old['title'] ?? '') ?>" maxlength="160">
                    </div>
                    <?php if (!$qr): ?>
                    <div class="field field--full">
                        <label for="review_booking_reference">Booking number <span class="muted">(optional)</span></label>
                        <input type="text" id="review_booking_reference" name="booking_reference" value="<?= e($old['booking_reference'] ?? '') ?>" maxlength="80">
                        <span class="hint">Add your booking number and the same email to publish your review straight away.</span>
                    </div>
                    <?php endif; ?>
                    <div class="field field--full">
                        <label for="review_message">Your review</label>
                        <textarea id="review_message" name="message" rows="5" required minlength="5" maxlength="2000"><?= e($old['message'] ?? '') ?></textarea>
                    </div>
                    <div class="field field--full">
                        <label for="review_photo">Photo <span class="muted">(optional)</span></label>
                        <input type="file" id="review_photo" name="photo" accept="image/jpeg,image/png,image/webp">
                        <span class="hint">One JPG, PNG or WebP photo up to 4 MB.</span>
                    </div>
                </div>
                <div class="form-actions"><button class="btn btn--primary" type="submit">Submit review</button></div>
            </form>
            <script>
            (function () {
                var input = document.getElementById('review_rating');
                var wrap = document.getElementById('review-star-input');
                var text = document.getElementById('review-rating-text');
                if (!input || !wrap) return;
                var words = ['', 'Poor', 'Fair', 'Good', 'Very good', 'Excellent'];
                function paint(value) {
                    value = Math.max(1, Math.min(5, Number(value) || 5));
                    input.value = String(value);
                    wrap.querySelectorAll('.star-input__btn').forEach(function (btn) {
                        var star = Number(btn.getAttribute('data-star'));
                        btn.classList.toggle('is-active', star <= value);
                        btn.setAttribute('aria-checked', star === value ? 'true' : 'false');
                    });
                    if (text) text.textContent = value + ' out of 5 — ' + words[value];
                }
                wrap.querySelectorAll('.star-input__btn').forEach(function (btn) {
                    btn.addEventListener('click', function () { paint(btn.getAttribute('data-star')); });
                });
                paint(input.value || 5);
            })();
            </script>
        </div>
    </div>
</section>
<?php
$reviewFormHtml = (string) ob_get_clean();
?>
<section class="page-head">
    <div class="container">
        <nav class="breadcrumbs" aria-label="Breadcrumb"><a href="<?= e(url('/')) ?>">Home</a><span>/</span><span>Reviews</span></nav>
        <h1><?= $qr ? 'Share your stay experience' : 'Guest reviews' ?></h1>
        <p><?= $qr ? 'Your review goes to ' . e((string) ($hotel['name'] ?? 'the hotel')) . ' and appears on this website.' : 'Real experiences from guests who stayed at ' . e($hotel['name'] ?? 'our hotel') . '.' ?></p>
    </div>
</section>

<?php if ($qrInvalid): ?>
<section class="section" style="padding-bottom:0">
    <div class="container narrow">
        <div class="alert alert--warning">This review QR is no longer active. Scan the current review poster at the hotel, or use the form below to write a review.</div>
    </div>
</section>
<?php endif; ?>

<?php if ($qr): ?>
<section class="section" style="padding-bottom:0">
    <div class="container narrow">
        <div class="form-card review-invite">
            <p class="eyebrow">Guest review</p>
            <h2>How was your stay at <?= e((string) ($hotel['name'] ?? 'our hotel')) ?>?</h2>
            <p class="muted">Add your star rating, name and review. Email and a photo are optional.</p>
            <a class="btn btn--primary" href="#write-review">Write a review</a>
        </div>
    </div>
</section>
<?php endif; ?>

<?php if ($qr) echo $reviewFormHtml; ?>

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
                        <span class="stars stars--graphic" aria-hidden="true"><?php $summaryFilled = max(1, min(5, (int) round((float) $googleReviews['rating']))); ?><span class="star-on"><?= str_repeat('★', $summaryFilled) ?></span><span class="star-off"><?= str_repeat('★', 5 - $summaryFilled) ?></span></span>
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
                        <div class="stars stars--graphic" aria-label="<?= (int) $review['rating'] ?> out of 5 stars"><?php $gFilled = max(1, min(5, (int) $review['rating'])); ?><span class="star-on"><?= str_repeat('★', $gFilled) ?></span><span class="star-off"><?= str_repeat('★', 5 - $gFilled) ?></span></div>
                        <blockquote><?= $review['text'] !== '' ? nl2br(e((string) $review['text'])) : 'Rated ' . (int) $review['rating'] . ' out of 5 on Google.' ?></blockquote>
                        <figcaption>
                            <strong><?= e((string) $review['author']) ?></strong>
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
                    <?php
                    $ratingValue = $review['rating'] !== null && $review['rating'] !== '' ? (int) $review['rating'] : null;
                    $filledStars = $ratingValue !== null ? max(1, min(5, $ratingValue)) : 0;
                    ?>
                    <figure class="testimonial">
                        <?php if ($ratingValue !== null): ?>
                            <div class="stars stars--graphic" aria-label="<?= $filledStars ?> out of 5 stars"><span class="star-on"><?= str_repeat('★', $filledStars) ?></span><?php if ($filledStars < 5): ?><span class="star-off"><?= str_repeat('★', 5 - $filledStars) ?></span><?php endif; ?></div>
                        <?php else: ?>
                            <span class="review-no-rating">Not rated</span>
                        <?php endif; ?>
                        <?php if (!empty($review['title'])): ?><h3 style="margin:.25rem 0 .4rem"><?= e((string) $review['title']) ?></h3><?php endif; ?>
                        <blockquote><?= nl2br(e((string) $review['message'])) ?></blockquote>
                        <?php if (!empty($review['photo_path'])): ?>
                            <img class="review-photo" src="<?= e(media_url((string) $review['photo_path'])) ?>" alt="Guest photo from <?= e((string) $review['guest_name']) ?>" loading="lazy">
                        <?php endif; ?>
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

<?php if (!$qr) echo $reviewFormHtml; ?>
