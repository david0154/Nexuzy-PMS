<?php
/**
 * @var array<int, array<string, mixed>> $rooms
 * @var string $checkIn
 * @var string $checkOut
 * @var int $adults
 * @var int $children
 * @var int $roomCount
 * @var int $nights
 * @var bool $pmsOnline
 */
?>
<section class="page-head">
    <div class="container">
        <nav class="breadcrumbs" aria-label="Breadcrumb"><a href="<?= e(url('/')) ?>">Home</a><span>/</span><span>Rooms</span></nav>
        <h1>Rooms &amp; suites</h1>
        <p>Choose your dates to see live availability and the best direct rate. Every rate includes taxes shown at checkout.</p>
    </div>
</section>

<section class="section" style="padding-top:2rem">
    <div class="container">
        <?php $variant = 'inline'; require NXB_ROOT . '/resources/views/partials/search-form.php'; ?>

        <div class="section-head" style="margin-top:2.5rem">
            <div>
                <p class="eyebrow"><?= e(date('d M', strtotime($checkIn))) ?> — <?= e(date('d M Y', strtotime($checkOut))) ?></p>
                <h2><?= count($rooms) ?> categor<?= count($rooms) === 1 ? 'y' : 'ies' ?> for <?= (int) $nights ?> night<?= (int) $nights === 1 ? '' : 's' ?></h2>
            </div>
            <span class="chip"><?= (int) $adults ?> adult<?= (int) $adults === 1 ? '' : 's' ?><?= (int) $children > 0 ? ', ' . (int) $children . ' child' : '' ?> · <?= (int) $roomCount ?> room<?= (int) $roomCount === 1 ? '' : 's' ?></span>
        </div>

        <?php if (!$pmsOnline): ?>
            <div class="alert alert--warning" style="margin-bottom:1.8rem">
                Availability is based on the hotel's last sync while the system reconnects. You can still book — send a reservation request and our team will confirm it; nothing is charged online.
            </div>
        <?php endif; ?>

        <?php if (!$rooms): ?>
            <div class="empty-state">
                <h2>No rooms match these dates</h2>
                <p>Try different dates or fewer rooms. Our front desk can also help by phone.</p>
                <a class="btn btn--primary" href="<?= e(url('contact')) ?>">Contact the hotel</a>
            </div>
        <?php else: ?>
            <div class="room-grid">
                <?php foreach ($rooms as $room): ?>
                    <?php require NXB_ROOT . '/resources/views/partials/room-card.php'; ?>
                <?php endforeach; ?>
            </div>
        <?php endif; ?>
    </div>
</section>

<section class="section section--facilities" style="padding-top:0">
    <div class="container">
        <div class="alert alert--info">
            <strong>Booking directly is always cheaper.</strong> You will not pay any platform commission, and cancellation terms are exactly as shown in your voucher.
        </div>
    </div>
</section>
