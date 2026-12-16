<?php
/**
 * @var array<int, array<string, mixed>> $bookings
 * @var array<string, int> $stats
 * @var array<string, mixed> $user
 */
?>
<section class="page-head">
    <div class="container">
        <div class="section-head" style="margin-bottom:0;align-items:flex-end">
            <div>
                <nav class="breadcrumbs" aria-label="Breadcrumb"><a href="<?= e(url('/')) ?>">Home</a><span>/</span><span>My bookings</span></nav>
                <h1>Hello, <?= e(explode(' ', (string) $user['name'])[0]) ?></h1>
                <p>Every stay, receipt and balance in one place.</p>
            </div>
            <div class="doc-list">
                <a class="btn btn--outline btn--sm" href="<?= e(url('my-bookings/profile')) ?>">Profile settings</a>
                <a class="btn btn--primary btn--sm" href="<?= e(url('rooms')) ?>">Book a stay</a>
            </div>
        </div>
    </div>
</section>

<section class="section" style="padding-top:2.5rem">
    <div class="container">
        <div class="stat-row" style="margin:0 0 2rem;gap:2.5rem">
            <div class="stat"><strong><?= (int) $stats['upcoming'] ?></strong><span>Upcoming</span></div>
            <div class="stat"><strong><?= (int) $stats['completed'] ?></strong><span>Completed</span></div>
            <div class="stat"><strong><?= (int) $stats['cancelled'] ?></strong><span>Cancelled</span></div>
            <div class="stat"><strong><?= (int) $stats['total'] ?></strong><span>Total bookings</span></div>
        </div>

        <?php if (!$bookings): ?>
            <div class="empty-state">
                <h2>No bookings yet</h2>
                <p>When you book directly with us, your reservation appears here.</p>
                <a class="btn btn--primary" href="<?= e(url('rooms')) ?>">Browse rooms</a>
            </div>
        <?php else: ?>
            <div style="display:grid;gap:1rem">
                <?php foreach ($bookings as $booking): ?>
                    <article class="form-card" style="display:grid;grid-template-columns:120px 1fr auto;gap:1.2rem;align-items:center">
                        <img src="<?= e(media_url($booking['cover_image'] ?? null)) ?>" alt="<?= e($booking['room_type_name']) ?>" style="width:120px;height:96px;object-fit:cover;border-radius:10px">
                        <div>
                            <div style="display:flex;gap:.6rem;align-items:center;flex-wrap:wrap">
                                <span class="status-pill status-pill--<?= e(status_tone((string) $booking['status'])) ?>"><?= e(status_label((string) $booking['status'])) ?></span>
                                <strong><?= e($booking['booking_number'] ?: $booking['request_reference']) ?></strong>
                            </div>
                            <p style="margin:.35rem 0 0"><?= e($booking['room_type_name']) ?> · <?= e(date('d M', strtotime((string) $booking['check_in']))) ?> — <?= e(date('d M Y', strtotime((string) $booking['check_out']))) ?></p>
                            <p class="muted" style="margin:.2rem 0 0;font-size:.85rem">
                                <?= (int) $booking['nights'] ?> night<?= (int) $booking['nights'] === 1 ? '' : 's' ?> ·
                                Total <?= e(money($booking['total_amount'])) ?> ·
                                <?= (float) $booking['balance_amount'] > 0 ? 'Balance ' . e(money($booking['balance_amount'])) : 'Paid in full' ?>
                            </p>
                            <?php
                            // PMS-confirmed facts, not demo data: the hotel system sends
                            // these back after it accepts the booking. They stay hidden
                            // until the PMS has actually confirmed the reservation.
                            $pmsReference = trim((string) ($booking['pms_booking_reference'] ?? ''));
                            $pmsRoom = show_room_numbers() ? trim((string) ($booking['pms_assigned_room'] ?? '')) : '';
                            ?>
                            <?php if ($pmsReference || $pmsRoom): ?>
                                <p class="muted" style="margin:.2rem 0 0;font-size:.82rem">
                                    Hotel confirmed
                                    <?php if ($pmsReference): ?> · Ref <?= e($pmsReference) ?><?php endif; ?>
                                    <?php if ($pmsRoom): ?> · Room <?= e($pmsRoom) ?><?php endif; ?>
                                </p>
                            <?php endif; ?>
                        </div>
                        <a class="btn btn--outline btn--sm" href="<?= e(url('booking/' . $booking['request_reference']) . '?t=' . urlencode((string) $booking['access_token'])) ?>">View booking</a>
                    </article>
                <?php endforeach; ?>
            </div>
        <?php endif; ?>
    </div>
</section>
