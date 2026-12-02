<?php
/**
 * @var array<string, mixed> $hotel
 */
$phone = trim((string) ($hotel['phone'] ?? ''));
$email = trim((string) ($hotel['email'] ?? ''));
?>
<div class="blank-content">
    <span class="blank-content__eyebrow">Scheduled maintenance</span>
    <h1>We are polishing things for you</h1>
    <p>
        The booking website is briefly unavailable while we update it. Your existing
        reservations are safe and your confirmation documents remain valid.
    </p>
    <?php if ($phone !== '' || $email !== ''): ?>
        <p class="muted">Need us right now?</p>
        <div class="blank-content__actions">
            <?php if ($phone !== ''): ?>
                <a class="btn btn--primary" href="tel:<?= e(preg_replace('/[^0-9+]/', '', $phone)) ?>">Call <?= e($phone) ?></a>
            <?php endif; ?>
            <?php if ($email !== ''): ?>
                <a class="btn btn--ghost" href="mailto:<?= e($email) ?>">Email the hotel</a>
            <?php endif; ?>
        </div>
    <?php endif; ?>
    <p class="muted small">Please try again in a little while.</p>
</div>
