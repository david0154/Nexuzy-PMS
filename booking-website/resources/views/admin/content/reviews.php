<?php
/**
 * Guest review moderation.
 *
 * @var array<int, array<string, mixed>> $reviews
 * @var string $csrf
 */
$sourceLabels = [
    'pms_qr' => 'Review QR',
    'room_qr' => 'Room QR',
    'website_booking' => 'Website booking',
    'website' => 'Website',
];
?>
<div class="a-card">
    <div class="a-card__head">
        <div>
            <h2>Guest reviews</h2>
            <p>Reviews from verified website bookings and valid PMS review QR scans publish straight away. Other public form entries wait for approval here. Approved reviews appear on the homepage and the public reviews page.</p>
        </div>
        <div class="row-actions">
            <?php if (!empty($isAdmin)): ?><a class="btn btn--ghost btn--sm" href="<?= e(url('admin/settings#google-reviews')) ?>">Google reviews settings</a><?php endif; ?>
            <a class="btn btn--ghost btn--sm" href="<?= e(url('reviews')) ?>" target="_blank" rel="noopener">View public page</a>
        </div>
    </div>
    <div class="a-card__body a-card__body--flush">
        <?php if (!$reviews): ?>
            <div class="table-empty">No guest reviews yet.</div>
        <?php else: ?>
            <div class="table-wrap">
                <table class="table">
                    <thead><tr><th>Guest</th><th>Source</th><th>Rating</th><th>Review</th><th>Status</th><th></th></tr></thead>
                    <tbody>
                    <?php foreach ($reviews as $review): ?>
                        <?php
                        $sourceKey = (string) ($review['source'] ?? 'website');
                        $sourceLabel = $sourceLabels[$sourceKey] ?? 'Website';
                        $ratingValue = $review['rating'] !== null && $review['rating'] !== '' ? (int) $review['rating'] : null;
                        ?>
                        <tr>
                            <td>
                                <span class="strong"><?= e((string) $review['guest_name']) ?></span>
                                <span class="sub"><?= e((string) ($review['guest_email'] ?? '') !== '' ? (string) $review['guest_email'] : 'Email not given') ?></span>
                                <span class="sub"><?= e(dt_local((string) $review['created_at'])) ?></span>
                            </td>
                            <td><span class="badge badge--outline"><?= e($sourceLabel) ?></span></td>
                            <td>
                                <?php if ($ratingValue !== null): ?>
                                    <?php $filled = max(1, min(5, $ratingValue)); ?>
                                    <span class="strong" aria-label="<?= $filled ?> out of 5 stars"><?= str_repeat('★', $filled) ?><span style="opacity:.3"><?= str_repeat('★', 5 - $filled) ?></span></span> <span class="sub"><?= $filled ?>/5</span>
                                <?php else: ?>
                                    <span class="sub">Not rated</span>
                                <?php endif; ?>
                            </td>
                            <td style="max-width:360px">
                                <?php if (!empty($review['title'])): ?><span class="strong"><?= e((string) $review['title']) ?></span><?php endif; ?>
                                <span class="sub" style="white-space:pre-wrap"><?= e((string) $review['message']) ?></span>
                                <?php if (!empty($review['photo_path'])): ?>
                                    <div style="margin-top:.4rem"><img src="<?= e(media_url((string) $review['photo_path'])) ?>" alt="Guest photo" style="max-width:120px;max-height:90px;border-radius:8px;object-fit:cover"></div>
                                <?php endif; ?>
                            </td>
                            <td>
                                <span class="badge badge--<?= $review['status'] === 'approved' ? 'success' : ($review['status'] === 'rejected' ? 'muted' : 'warning') ?>">
                                    <?= e(ucfirst((string) $review['status'])) ?>
                                </span>
                            </td>
                            <td>
                                <div class="row-actions">
                                    <?php if ($review['status'] !== 'approved'): ?>
                                        <form method="post" action="<?= e(url('admin/reviews/' . $review['id'] . '/approve')) ?>">
                                            <input type="hidden" name="_token" value="<?= e($csrf) ?>">
                                            <button class="btn btn--primary btn--sm" type="submit">Approve</button>
                                        </form>
                                    <?php endif; ?>
                                    <?php if ($review['status'] !== 'rejected'): ?>
                                        <form method="post" action="<?= e(url('admin/reviews/' . $review['id'] . '/reject')) ?>">
                                            <input type="hidden" name="_token" value="<?= e($csrf) ?>">
                                            <button class="btn btn--ghost btn--sm" type="submit">Hide</button>
                                        </form>
                                    <?php endif; ?>
                                    <?php if (!empty($isAdmin)): ?>
                                        <form method="post" action="<?= e(url('admin/reviews/' . $review['id'] . '/delete')) ?>" data-confirm="Delete this review permanently?">
                                            <input type="hidden" name="_token" value="<?= e($csrf) ?>">
                                            <button class="btn btn--ghost btn--sm" type="submit">Delete</button>
                                        </form>
                                    <?php endif; ?>
                                </div>
                            </td>
                        </tr>
                    <?php endforeach; ?>
                    </tbody>
                </table>
            </div>
        <?php endif; ?>
    </div>
</div>
