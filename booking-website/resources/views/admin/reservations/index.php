<?php
/**
 * Reservations list with status filters, search and pagination.
 *
 * @var array<int, array<string, mixed>> $bookings
 * @var int $total
 * @var int $page
 * @var int $pages
 * @var array<string, string> $filters
 * @var array<int, array<string, mixed>> $roomTypes
 * @var array<string, int> $counts
 */
$base = '/admin/reservations';
$query = function (array $overrides) use ($filters): string {
    $params = array_filter(array_merge([
        'status' => (string) ($filters['status'] ?? ''),
        'q' => (string) ($filters['search'] ?? ''),
        'from' => (string) ($filters['from'] ?? ''),
        'to' => (string) ($filters['to'] ?? ''),
        'room_type' => (string) ($filters['room_type_id'] ?? ''),
    ], $overrides), static fn ($value) => $value !== '' && $value !== '0');
    return $params ? '?' . http_build_query($params) : '';
};

$tabs = [
    '' => ['All', array_sum($counts)],
    'new_requests' => ['New requests', (int) (($counts['PENDING_HOTEL_CONFIRMATION'] ?? 0) + ($counts['PENDING_PMS'] ?? 0))],
    'PENDING_HOTEL_CONFIRMATION' => ['Pending confirmation', (int) ($counts['PENDING_HOTEL_CONFIRMATION'] ?? 0)],
    'awaiting_payment' => ['Awaiting payment', (int) (($counts['AWAITING_ADVANCE_PAYMENT'] ?? 0) + ($counts['AWAITING_FULL_PAYMENT'] ?? 0) + ($counts['PAYMENT_PROCESSING'] ?? 0))],
    'CONFIRMED' => ['Confirmed', (int) ($counts['CONFIRMED'] ?? 0)],
    'partially_paid' => ['Partially paid', (int) (($counts['PARTIALLY_PAID'] ?? 0) + ($counts['BALANCE_DUE'] ?? 0))],
    'fully_paid' => ['Fully paid', (int) ($counts['PAID'] ?? 0)],
    'CANCELLED' => ['Cancelled', (int) ($counts['CANCELLED'] ?? 0)],
    'EXPIRED' => ['Expired', (int) ($counts['EXPIRED'] ?? 0)],
    'REFUND_PENDING' => ['Refund pending', (int) ($counts['REFUND_PENDING'] ?? 0)],
    'RECONCILIATION_REQUIRED' => ['Reconciliation', (int) ($counts['RECONCILIATION_REQUIRED'] ?? 0)],
];
?>
<div class="tabs">
    <?php foreach ($tabs as $key => [$label, $count]): ?>
        <a href="<?= e(url($base . $query(['status' => $key, 'page' => '']))) ?>"
           class="<?= (string) ($filters['status'] ?? '') === (string) $key ? 'is-active' : '' ?>">
            <?= e($label) ?><?= $count > 0 ? ' (' . e((string) $count) . ')' : '' ?>
        </a>
    <?php endforeach; ?>
</div>

<div class="a-card">
    <div class="a-card__head">
        <form class="filters" method="get" action="<?= e(url($base)) ?>" style="flex:1">
            <?php if (!empty($filters['status'])): ?>
                <input type="hidden" name="status" value="<?= e($filters['status']) ?>">
            <?php endif; ?>
            <div class="field field--grow">
                <label for="q">Search</label>
                <input type="search" id="q" name="q" value="<?= e($filters['search'] ?? '') ?>" placeholder="Booking no, request ref, guest, phone, PMS ref">
            </div>
            <div class="field">
                <label for="from">Check-in from</label>
                <input type="date" id="from" name="from" value="<?= e($filters['from'] ?? '') ?>">
            </div>
            <div class="field">
                <label for="to">Check-in to</label>
                <input type="date" id="to" name="to" value="<?= e($filters['to'] ?? '') ?>">
            </div>
            <div class="field">
                <label for="room_type">Room</label>
                <select id="room_type" name="room_type">
                    <option value="">All rooms</option>
                    <?php foreach ($roomTypes as $room): ?>
                        <option value="<?= e((string) $room['id']) ?>" <?= (int) ($filters['room_type_id'] ?? 0) === (int) $room['id'] ? 'selected' : '' ?>><?= e($room['name']) ?></option>
                    <?php endforeach; ?>
                </select>
            </div>
            <button class="btn btn--primary" type="submit">Filter</button>
            <a class="btn btn--ghost" href="<?= e(url($base)) ?>">Reset</a>
        </form>
        <a class="btn btn--ghost btn--sm" href="<?= e(url('admin/logs?tab=sync')) ?>">Sync log</a>
    </div>

    <div class="a-card__body a-card__body--flush">
        <?php if (!$bookings): ?>
            <div class="empty" style="margin:1rem">
                <h3>No reservations match this view</h3>
                <p>Try clearing the filters, or share your booking link so guests can reserve directly.</p>
            </div>
        <?php else: ?>
            <div class="table-wrap">
                <table class="table">
                    <thead>
                        <tr>
                            <th>Booking</th>
                            <th>Guest</th>
                            <th>Room &amp; stay</th>
                            <th>Status</th>
                            <th class="num">Total</th>
                            <th class="num">Paid</th>
                            <th class="num">Balance</th>
                            <th>PMS</th>
                            <th></th>
                        </tr>
                    </thead>
                    <tbody>
                    <?php foreach ($bookings as $row): ?>
                        <?php
                        $status = (string) $row['status'];
                        $expiresIn = null;
                        if (!empty($row['expires_at']) && in_array($status, ['PENDING_HOTEL_CONFIRMATION', 'AWAITING_ADVANCE_PAYMENT', 'AWAITING_FULL_PAYMENT'], true)) {
                            $diff = strtotime((string) $row['expires_at']) - time();
                            if ($diff > 0) {
                                $hours = (int) floor($diff / 3600);
                                $expiresIn = $hours >= 1 ? $hours . 'h left' : max(1, (int) floor($diff / 60)) . 'm left';
                            }
                        }
                        ?>
                        <tr>
                            <td>
                                <a class="strong mono" href="<?= e(url('admin/reservations/' . $row['id'])) ?>"><?= e($row['booking_number'] ?: $row['request_reference']) ?></a>
                                <span class="sub"><?= e(dt_local((string) $row['created_at'], 'd M Y, H:i')) ?></span>
                                <?php if (($row['source'] ?? '') === 'website'): ?>
                                    <span class="sub"><span class="chip">Online</span></span>
                                <?php endif; ?>
                            </td>
                            <td>
                                <span class="strong"><?= e($row['guest_name']) ?></span>
                                <span class="sub"><?= e($row['guest_phone']) ?></span>
                                <span class="sub"><?= e($row['guest_email']) ?></span>
                            </td>
                            <td>
                                <?= e($row['room_type_name']) ?>
                                <span class="sub"><?= e(date('d M', strtotime((string) $row['check_in']))) ?> → <?= e(date('d M Y', strtotime((string) $row['check_out']))) ?></span>
                                <span class="sub"><?= e((string) $row['rooms']) ?> room(s) · <?= e((string) $row['adults']) ?>A<?= (int) $row['children'] > 0 ? '/' . e((string) $row['children']) . 'C' : '' ?> · <?= e((string) $row['nights']) ?>N</span>
                            </td>
                            <td>
                                <span class="badge badge--<?= e(status_tone($status)) ?>"><?= e(status_label($status)) ?></span>
                                <?php if ($expiresIn !== null): ?><span class="sub">Expires in <?= e($expiresIn) ?></span><?php endif; ?>
                                <?php if ($status === 'PAID'): ?><span class="sub"><span class="badge badge--success">Balance cleared</span></span><?php endif; ?>
                            </td>
                            <td class="num"><?= e(money((float) $row['total_amount'], (string) $row['currency'])) ?></td>
                            <td class="num"><?= e(money((float) $row['paid_amount'], (string) $row['currency'])) ?></td>
                            <td class="num <?= (float) $row['balance_amount'] > 0 ? 'strong' : 'muted' ?>"><?= e(money((float) $row['balance_amount'], (string) $row['currency'])) ?></td>
                            <td>
                                <?php
                                $sync = (string) ($row['pms_sync_status'] ?? 'NOT_SENT');
                                $syncTone = match ($sync) {
                                    'CONFIRMED', 'SYNCED' => 'success',
                                    'FAILED' => 'danger',
                                    'PENDING', 'SENT' => 'warning',
                                    default => 'muted',
                                };
                                ?>
                                <span class="badge badge--<?= e($syncTone) ?>"><?= e(ucwords(strtolower(str_replace('_', ' ', $sync)))) ?></span>
                                <?php if (!empty($row['pms_assigned_room'])): ?><span class="sub">Room <?= e((string) $row['pms_assigned_room']) ?></span><?php endif; ?>
                            </td>
                            <td><a class="btn btn--primary btn--sm" href="<?= e(url('admin/reservations/' . $row['id'])) ?>">View</a></td>
                        </tr>
                    <?php endforeach; ?>
                    </tbody>
                </table>
            </div>
        <?php endif; ?>
    </div>

    <?php if ($pages > 1): ?>
        <div class="pagination">
            <span class="is-gap"><?= e((string) $total) ?> reservations</span>
            <?php if ($page > 1): ?>
                <a href="<?= e(url($base . $query(['page' => (string) ($page - 1)]))) ?>">← Previous</a>
            <?php endif; ?>
            <?php
            $start = max(1, $page - 2);
            $end = min($pages, $page + 2);
            if ($start > 1) {
                echo '<a href="' . e(url($base . $query(['page' => '1']))) . '">1</a>';
                if ($start > 2) { echo '<span class="is-gap">…</span>'; }
            }
            for ($i = $start; $i <= $end; $i++) {
                echo $i === $page
                    ? '<span class="is-current">' . e((string) $i) . '</span>'
                    : '<a href="' . e(url($base . $query(['page' => (string) $i]))) . '">' . e((string) $i) . '</a>';
            }
            if ($end < $pages) {
                if ($end < $pages - 1) { echo '<span class="is-gap">…</span>'; }
                echo '<a href="' . e(url($base . $query(['page' => (string) $pages]))) . '">' . e((string) $pages) . '</a>';
            }
            ?>
            <?php if ($page < $pages): ?>
                <a href="<?= e(url($base . $query(['page' => (string) ($page + 1)]))) ?>">Next →</a>
            <?php endif; ?>
        </div>
    <?php endif; ?>
</div>
