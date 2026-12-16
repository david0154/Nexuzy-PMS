<?php
/**
 * Reservation detail: guest, stay, money, payments, documents, actions.
 *
 * @var array<string, mixed> $booking
 * @var array<int, array<string, mixed>> $payments
 * @var array<int, array<string, mixed>> $refunds
 * @var array<int, array<string, mixed>> $history
 * @var array<string, mixed>|null $hold
 * @var array<int, array<string, mixed>> $events
 * @var array<string, mixed> $pms
 * @var array<string, string> $user
 * @var bool $isAdmin
 * @var string $csrf
 */
$status = (string) $booking['status'];
$confirmed = \App\Support\BookingStatus::isConfirmed($status);
$paid = (float) $booking['paid_amount'];
$total = (float) $booking['total_amount'];
$balance = (float) $booking['balance_amount'];
$refunded = (float) ($booking['refunded_amount'] ?? 0);
$currency = (string) $booking['currency'];
$reference = (string) ($booking['booking_number'] ?: $booking['request_reference']);
$isRequest = in_array($status, ['PENDING_HOTEL_CONFIRMATION', 'PENDING_PMS', 'AWAITING_ADVANCE_PAYMENT', 'AWAITING_FULL_PAYMENT'], true);
$expiresAt = (string) ($booking['expires_at'] ?? '');
$expiryHoursLeft = null;
if ($expiresAt !== '' && !$confirmed) {
    $diff = strtotime($expiresAt) - time();
    if ($diff > 0) {
        $expiryHoursLeft = round($diff / 3600, 1);
    }
}
$whatsapp = preg_replace('/[^0-9]/', '', (string) $booking['guest_phone']);
?>
<div class="a-grid a-grid--sidebar">
    <div>
        <div class="a-card">
            <div class="a-card__head">
                <div>
                    <p class="badge badge--<?= e(status_tone($status)) ?>" style="margin-bottom:.4rem"><?= e(status_label($status)) ?></p>
                    <h2 class="mono" style="font-size:1.05rem"><?= e($reference) ?></h2>
                    <p>
                        <?php if ($booking['booking_number']): ?>
                            Confirmed booking number <?= e((string) $booking['booking_number']) ?>
                        <?php else: ?>
                            Website reference <?= e((string) $booking['request_reference']) ?>
                            <?php if (!empty($booking['pms_booking_reference']) || !empty($booking['pms_reservation_id'])): ?>
                                · PMS reference <?= e((string) ($booking['pms_booking_reference'] ?: $booking['pms_reservation_id'])) ?>
                            <?php else: ?>
                                — not created in the PMS yet
                            <?php endif; ?>
                        <?php endif; ?>
                    </p>
                </div>
                <div class="row-actions">
                    <a class="btn btn--ghost btn--sm" href="<?= e(url('admin/reservations')) ?>">← All reservations</a>
                    <a class="btn btn--ghost btn--sm" href="tel:<?= e((string) $booking['guest_phone']) ?>">Call guest</a>
                    <?php if ($whatsapp !== ''): ?>
                        <a class="btn btn--ghost btn--sm" href="https://wa.me/<?= e($whatsapp) ?>?text=<?= e(rawurlencode('Hello ' . $booking['guest_name'] . ', regarding your booking ' . $reference . ' at ' . ($hotel['name'] ?? ''))) ?>" target="_blank" rel="noopener">WhatsApp</a>
                    <?php endif; ?>
                </div>
            </div>
            <div class="a-card__body">
                <?php if ($booking['source'] === 'website'): ?>
                    <div class="alert alert--info">
                        <span aria-hidden="true">●</span>
                        <p><strong>ONLINE WEBSITE BOOKING.</strong> Created on the hotel website; the PMS remains authoritative for room allocation and final confirmation.</p>
                    </div>
                <?php endif; ?>

                <?php if ($status === 'PENDING_HOTEL_CONFIRMATION'): ?>
                    <div class="alert alert--warning">
                        <p>
                            <strong>Pending hotel confirmation.</strong>
                            The guest was told the booking is <em>not yet confirmed</em> and that no payment was collected online.
                            <?php if ($expiryHoursLeft !== null): ?>
                                This request expires in about <strong><?= e((string) $expiryHoursLeft) ?> hours</strong> and the temporary hold will be released automatically.
                            <?php endif; ?>
                        </p>
                    </div>
                <?php elseif ($status === 'RECONCILIATION_REQUIRED'): ?>
                    <div class="alert alert--danger">
                        <p>
                            <strong>Payment received but the hotel could not confirm availability.</strong>
                            Do not leave this unresolved: offer an alternative room, or record a refund. The guest has been emailed.
                        </p>
                    </div>
                <?php elseif ($status === 'CANCEL_REQUESTED'): ?>
                    <div class="alert alert--warning">
                        <p><strong>The guest requested cancellation.</strong> Review the cancellation policy before approving a refund.</p>
                    </div>
                <?php elseif ($status === 'REFUND_PENDING'): ?>
                    <div class="alert alert--warning">
                        <p><strong>A refund is pending.</strong> Online payments are refunded through Razorpay; cash/UPI refunds must be paid out and marked processed.</p>
                    </div>
                <?php endif; ?>

                <div class="a-grid a-grid--2">
                    <div>
                        <h3>Guest</h3>
                        <dl class="kv kv--tight">
                            <div><dt>Name</dt><dd><?= e($booking['guest_name']) ?></dd></div>
                            <div><dt>Phone</dt><dd><a href="tel:<?= e((string) $booking['guest_phone']) ?>"><?= e($booking['guest_phone']) ?></a></dd></div>
                            <div><dt>Email</dt><dd><a href="mailto:<?= e((string) $booking['guest_email']) ?>"><?= e($booking['guest_email']) ?></a></dd></div>
                            <?php if (!empty($booking['guest_city'])): ?>
                                <div><dt>City</dt><dd><?= e($booking['guest_city']) ?><?= $booking['guest_country'] ? ', ' . e((string) $booking['guest_country']) : '' ?></dd></div>
                            <?php endif; ?>
                            <?php if (!empty($booking['guest_gstin'])): ?>
                                <div><dt>GSTIN</dt><dd class="mono"><?= e($booking['guest_gstin']) ?></dd></div>
                            <?php endif; ?>
                            <div><dt>Customer account</dt><dd><?= $booking['customer_id'] ? 'Registered (# ' . e((string) $booking['customer_id']) . ')' : 'Guest checkout' ?></dd></div>
                        </dl>
                    </div>
                    <div>
                        <h3>Stay</h3>
                        <dl class="kv kv--tight">
                            <div><dt>Room category</dt><dd><?= e($booking['room_type_name']) ?></dd></div>
                            <div><dt>Check-in</dt><dd><?= e(date('D, d M Y', strtotime((string) $booking['check_in']))) ?> · <?= e((string) ($hotel['checkin_time'] ?? '14:00')) ?></dd></div>
                            <div><dt>Check-out</dt><dd><?= e(date('D, d M Y', strtotime((string) $booking['check_out']))) ?> · <?= e((string) ($hotel['checkout_time'] ?? '11:00')) ?></dd></div>
                            <div><dt>Nights</dt><dd><?= e((string) $booking['nights']) ?></dd></div>
                            <div><dt>Rooms / guests</dt><dd><?= e((string) $booking['rooms']) ?> room(s) · <?= e((string) $booking['adults']) ?> adults<?= (int) $booking['children'] > 0 ? ', ' . e((string) $booking['children']) . ' children' : '' ?></dd></div>
                            <div><dt>Assigned room</dt><dd><?= $booking['pms_assigned_room'] ? e((string) $booking['pms_assigned_room']) : '<span class="muted">Not assigned yet — assign in the PMS Room Allocation screen</span>' ?></dd></div>
                            <div><dt>Booked</dt><dd><?= e(dt_local((string) $booking['created_at'])) ?></dd></div>
                        </dl>
                    </div>
                </div>

                <?php if (!empty($booking['special_requests'])): ?>
                    <h3 style="margin-top:1rem">Guest requests</h3>
                    <div class="note-box"><?= e($booking['special_requests']) ?></div>
                <?php endif; ?>

                <?php if (!empty($hold)): ?>
                    <div class="alert alert--info" style="margin-top:1rem">
                        <p><strong>Temporary hold active</strong> until <?= e(dt_local((string) $hold['expires_at'])) ?> (status: <?= e((string) $hold['status']) ?>). It is released automatically when the request expires or is rejected.</p>
                    </div>
                <?php endif; ?>
            </div>
        </div>

        <div class="a-card">
            <div class="a-card__head">
                <h2>Payments</h2>
                <span class="badge badge--<?= $balance <= 0 ? 'success' : 'warning' ?>"><?= $balance <= 0 ? 'Fully paid' : 'Balance due' ?></span>
            </div>
            <div class="a-card__body a-card__body--flush">
                <?php if (!$payments): ?>
                    <div class="table-empty">No payments recorded. Razorpay payments and direct hotel payments both appear here.</div>
                <?php else: ?>
                    <div class="table-wrap">
                        <table class="table">
                            <thead>
                                <tr><th>Receipt</th><th>When</th><th>Type</th><th>Method</th><th>Reference</th><th class="num">Amount</th><th>Status</th></tr>
                            </thead>
                            <tbody>
                            <?php foreach ($payments as $payment): ?>
                                <tr>
                                    <td>
                                        <?php if (!empty($payment['receipt_number'])): ?>
                                            <a class="mono" href="<?= e(url('admin/payments/' . $payment['id'])) ?>"><?= e((string) $payment['receipt_number']) ?></a>
                                        <?php else: ?>
                                            <span class="mono">#<?= e((string) $payment['id']) ?></span>
                                        <?php endif; ?>
                                        <span class="sub"><?= e(ucfirst((string) $payment['gateway'])) ?></span>
                                    </td>
                                    <td><?= e(dt_local((string) ($payment['paid_at'] ?: $payment['created_at']))) ?></td>
                                    <td><?= e(ucfirst((string) $payment['payment_kind'])) ?></td>
                                    <td><?= e(ucwords(str_replace('_', ' ', (string) $payment['method']))) ?></td>
                                    <td class="mono"><?= e((string) ($payment['razorpay_payment_id'] ?: ($payment['transaction_ref'] ?: '—'))) ?></td>
                                    <td class="num"><?= e(money((float) $payment['amount'], (string) $payment['currency'])) ?></td>
                                    <td><span class="badge badge--<?= $payment['status'] === 'paid' ? 'success' : ($payment['status'] === 'failed' ? 'danger' : 'warning') ?>"><?= e(ucfirst((string) $payment['status'])) ?></span></td>
                                </tr>
                            <?php endforeach; ?>
                            </tbody>
                        </table>
                    </div>
                <?php endif; ?>
            </div>
            <div class="a-card__foot">
                <ul class="money-list">
                    <li><span>Room charges</span><span><?= e(money((float) $booking['room_total'], $currency)) ?></span></li>
                    <?php if ((float) $booking['discount_total'] > 0): ?>
                        <li><span>Discount<?= $booking['coupon_code'] ? ' (' . e((string) $booking['coupon_code']) . ')' : '' ?></span><span>− <?= e(money((float) $booking['discount_total'], $currency)) ?></span></li>
                    <?php endif; ?>
                    <li><span>GST / taxes</span><span><?= e(money((float) $booking['tax_total'], $currency)) ?></span></li>
                    <li class="is-total"><span>Total</span><span><?= e(money($total, $currency)) ?></span></li>
                    <li class="is-paid"><span>Paid</span><span><?= e(money($paid, $currency)) ?></span></li>
                    <?php if ($refunded > 0): ?><li><span>Refunded</span><span>− <?= e(money($refunded, $currency)) ?></span></li><?php endif; ?>
                    <li class="<?= $balance > 0 ? 'is-due' : '' ?>"><span><?= $balance > 0 ? 'Balance due' : 'Balance' ?></span><span><?= e(money($balance, $currency)) ?></span></li>
                </ul>
                <?php if ((float) $booking['advance_amount'] > 0): ?>
                    <p class="url-preview" style="margin-top:.6rem">Advance required at booking: <?= e(money((float) $booking['advance_amount'], $currency)) ?> · Balance payment: <?= e(ucwords(str_replace('_', ' ', (string) ($booking['balance_payment_mode'] ?? 'at_hotel')))) ?></p>
                <?php endif; ?>
            </div>
        </div>

        <?php if ($refunds): ?>
            <div class="a-card">
                <div class="a-card__head"><h2>Refunds</h2><a class="btn btn--ghost btn--sm" href="<?= e(url('admin/refunds')) ?>">All refunds</a></div>
                <div class="a-card__body a-card__body--flush">
                    <div class="table-wrap">
                        <table class="table">
                            <thead><tr><th>Created</th><th>Reason</th><th class="num">Amount</th><th>Status</th><th>Reference</th><th></th></tr></thead>
                            <tbody>
                            <?php foreach ($refunds as $refund): ?>
                                <tr>
                                    <td><?= e(dt_local((string) $refund['created_at'])) ?></td>
                                    <td><?= e((string) ($refund['reason'] ?: '—')) ?></td>
                                    <td class="num"><?= e(money((float) $refund['amount'], $currency)) ?></td>
                                    <td><span class="badge badge--<?= $refund['status'] === 'processed' ? 'success' : ($refund['status'] === 'failed' ? 'danger' : 'warning') ?>"><?= e(ucfirst((string) $refund['status'])) ?></span></td>
                                    <td class="mono"><?= e((string) ($refund['gateway_refund_id'] ?: '—')) ?></td>
                                    <td>
                                        <?php if ($refund['status'] !== 'processed' && $isAdmin): ?>
                                            <form method="post" action="<?= e(url('admin/refunds/' . $refund['id'] . '/processed')) ?>" data-confirm="Mark this refund as processed? Only do this once the money has left the hotel account.">
                                                <input type="hidden" name="_token" value="<?= e($csrf) ?>">
                                                <button class="btn btn--ghost btn--sm" type="submit">Mark processed</button>
                                            </form>
                                        <?php endif; ?>
                                    </td>
                                </tr>
                            <?php endforeach; ?>
                            </tbody>
                        </table>
                    </div>
                </div>
            </div>
        <?php endif; ?>

        <div class="a-card">
            <div class="a-card__head"><h2>Status history</h2><span class="badge badge--outline"><?= e((string) count($history)) ?> entries</span></div>
            <div class="a-card__body">
                <?php if (!$history): ?>
                    <p class="muted">No status changes recorded yet.</p>
                <?php else: ?>
                    <ul class="timeline">
                        <?php foreach (array_reverse($history) as $entry): ?>
                            <li>
                                <time><?= e(dt_local((string) $entry['created_at'])) ?></time>
                                <span class="timeline__title">
                                    <?= e(status_label((string) $entry['to_status'])) ?>
                                    <?php if (!empty($entry['from_status'])): ?>
                                        <span class="muted">(from <?= e(status_label((string) $entry['from_status'])) ?>)</span>
                                    <?php endif; ?>
                                </span>
                                <p>
                                    by <?= e(ucfirst((string) ($entry['actor_type'] ?? 'system'))) ?>
                                    <?php if (!empty($entry['reason'])): ?> — <?= e((string) $entry['reason']) ?><?php endif; ?>
                                    <?php if (!empty($entry['payment_reference'])): ?> · payment <?= e((string) $entry['payment_reference']) ?><?php endif; ?>
                                    <?php if (!empty($entry['pms_reference'])): ?> · PMS <?= e((string) $entry['pms_reference']) ?><?php endif; ?>
                                </p>
                            </li>
                        <?php endforeach; ?>
                    </ul>
                <?php endif; ?>
            </div>
        </div>
    </div>

    <div>
        <div class="a-card">
            <div class="a-card__head"><h2>Actions</h2></div>
            <div class="a-card__body">
                <?php if (!$confirmed && !\App\Support\BookingStatus::isFinal($status)): ?>
                    <form method="post" action="<?= e(url('admin/reservations/' . $booking['id'] . '/confirm')) ?>" style="margin-bottom:1rem">
                        <input type="hidden" name="_token" value="<?= e($csrf) ?>">
                        <?php if (empty($pms['connected'])): ?>
                            <div class="field" style="margin-bottom:.6rem">
                                <label for="room_number">Room number (manual confirmation)</label>
                                <input type="text" id="room_number" name="room_number" placeholder="e.g. 204" maxlength="40">
                            </div>
                            <label class="checkbox" style="margin-bottom:.6rem">
                                <input type="checkbox" name="manual_confirm" value="1" required>
                                <span>I checked physical availability at reception and confirm without Nexuzy PMS.</span>
                            </label>
                        <?php else: ?>
                            <p class="url-preview" style="margin-bottom:.6rem">Approving sends this request to Nexuzy PMS, which re-checks availability and confirms. The booking number is issued on confirmation.</p>
                        <?php endif; ?>
                        <button class="btn btn--primary btn--full" type="submit">
                            <?= empty($pms['connected']) ? 'Confirm manually' : 'Approve &amp; send to PMS' ?>
                        </button>
                    </form>
                <?php elseif ($confirmed): ?>
                    <p class="badge badge--success" style="margin-bottom:.8rem">Booking confirmed<?= $booking['confirmed_at'] ? ' on ' . e(dt_local((string) $booking['confirmed_at'], 'd M Y')) : '' ?></p>
                    <?php if (!empty($pms['connected'])): ?>
                        <form method="post" action="<?= e(url('admin/reservations/' . $booking['id'] . '/sync')) ?>" style="margin-bottom:.6rem">
                            <input type="hidden" name="_token" value="<?= e($csrf) ?>">
                            <button class="btn btn--ghost btn--full" type="submit">Re-send to Nexuzy PMS</button>
                        </form>
                    <?php endif; ?>
                <?php endif; ?>

                <?php if (!\App\Support\BookingStatus::isFinal($status)): ?>
                    <details style="margin-top:.6rem">
                        <summary style="cursor:pointer;font-size:.84rem;font-weight:600;color:var(--ink-soft)">Record a direct payment</summary>
                        <form method="post" action="<?= e(url('admin/reservations/' . $booking['id'] . '/payment')) ?>" style="margin-top:.7rem">
                            <input type="hidden" name="_token" value="<?= e($csrf) ?>">
                            <div class="form-grid form-grid--full">
                                <div class="field">
                                    <label for="amount">Amount received</label>
                                    <input type="number" id="amount" name="amount" step="0.01" min="0.01" max="<?= e((string) max(0, $balance)) ?>" value="<?= e((string) max(0, $balance)) ?>" required>
                                </div>
                                <div class="field">
                                    <label for="method">Method</label>
                                    <select id="method" name="method" required>
                                        <option value="cash">Cash</option>
                                        <option value="upi">UPI</option>
                                        <option value="bank_transfer">Bank transfer</option>
                                        <option value="card_terminal">Card terminal</option>
                                        <option value="cheque">Cheque</option>
                                        <option value="other">Other</option>
                                    </select>
                                    <span class="hint">Direct payments are recorded as hotel payments, never as Razorpay.</span>
                                </div>
                                <div class="field">
                                    <label for="transaction_ref">Transaction reference</label>
                                    <input type="text" id="transaction_ref" name="transaction_ref" maxlength="190" placeholder="Required for UPI / bank / card">
                                </div>
                                <div class="field">
                                    <label for="paid_at">Payment date &amp; time</label>
                                    <input type="datetime-local" id="paid_at" name="paid_at">
                                </div>
                                <div class="field field--full">
                                    <label for="notes">Notes</label>
                                    <input type="text" id="notes" name="notes" maxlength="500" placeholder="e.g. Received at reception by A. Sharma">
                                </div>
                            </div>
                            <button class="btn btn--primary btn--full" type="submit" style="margin-top:.7rem">Record payment &amp; issue receipt</button>
                        </form>
                    </details>
                <?php endif; ?>

                <?php if (!$confirmed && !\App\Support\BookingStatus::isFinal($status)): ?>
                    <details style="margin-top:.6rem">
                        <summary style="cursor:pointer;font-size:.84rem;font-weight:600;color:var(--ink-soft)">Request an advance instead</summary>
                        <form method="post" action="<?= e(url('admin/reservations/' . $booking['id'] . '/request-advance')) ?>" style="margin-top:.7rem">
                            <input type="hidden" name="_token" value="<?= e($csrf) ?>">
                            <div class="form-grid form-grid--full">
                                <div class="field">
                                    <label for="advance_amount">Advance amount</label>
                                    <input type="number" id="advance_amount" name="amount" step="0.01" min="1" max="<?= e((string) max(1, $total)) ?>" value="<?= e((string) round($total * 0.3, 2)) ?>" required>
                                </div>
                                <div class="field">
                                    <label for="hours">Hold for (hours)</label>
                                    <input type="number" id="hours" name="hours" min="1" max="720" value="<?= e((string) (int) setting('pending_expiry_hours', 72)) ?>">
                                </div>
                            </div>
                            <button class="btn btn--gold btn--full" type="submit" style="margin-top:.7rem">Email advance request</button>
                        </form>
                    </details>
                <?php endif; ?>

                <?php if (!\App\Support\BookingStatus::isFinal($status)): ?>
                    <details style="margin-top:.6rem">
                        <summary style="cursor:pointer;font-size:.84rem;font-weight:600;color:var(--ink-soft)">Reject this request</summary>
                        <form method="post" action="<?= e(url('admin/reservations/' . $booking['id'] . '/reject')) ?>" style="margin-top:.7rem" data-confirm="Reject this booking? The guest is notified immediately.">
                            <input type="hidden" name="_token" value="<?= e($csrf) ?>">
                            <div class="field">
                                <label for="reject_reason">Reason shared with the guest</label>
                                <textarea id="reject_reason" name="reason" maxlength="500">We are sorry, but we cannot confirm availability for these dates.</textarea>
                            </div>
                            <?php if ($paid > 0): ?>
                                <label class="checkbox" style="margin-top:.5rem">
                                    <input type="checkbox" name="refund" value="1" checked>
                                    <span>Move the amount paid to refunds and notify the guest</span>
                                </label>
                            <?php endif; ?>
                            <button class="btn btn--danger btn--full" type="submit" style="margin-top:.6rem">Reject booking</button>
                        </form>
                    </details>

                    <details style="margin-top:.6rem">
                        <summary style="cursor:pointer;font-size:.84rem;font-weight:600;color:var(--ink-soft)">Cancel this booking</summary>
                        <form method="post" action="<?= e(url('admin/reservations/' . $booking['id'] . '/cancel')) ?>" style="margin-top:.7rem" data-confirm="Cancel this booking? This cannot be undone.">
                            <input type="hidden" name="_token" value="<?= e($csrf) ?>">
                            <div class="field">
                                <label for="cancel_reason">Cancellation reason</label>
                                <textarea id="cancel_reason" name="reason" maxlength="500">Cancelled by hotel staff.</textarea>
                            </div>
                            <?php if ($paid > 0): ?>
                                <label class="checkbox" style="margin-top:.5rem">
                                    <input type="checkbox" name="refund" value="1">
                                    <span>Create a refund for the amount paid</span>
                                </label>
                            <?php endif; ?>
                            <button class="btn btn--danger btn--full" type="submit" style="margin-top:.6rem">Cancel booking</button>
                        </form>
                    </details>
                <?php endif; ?>

                <?php if ($paid > (float) ($booking['refunded_amount'] ?? 0) && $isAdmin): ?>
                    <details style="margin-top:.6rem">
                        <summary style="cursor:pointer;font-size:.84rem;font-weight:600;color:var(--ink-soft)">Record a refund</summary>
                        <form method="post" action="<?= e(url('admin/reservations/' . $booking['id'] . '/refund')) ?>" style="margin-top:.7rem" data-confirm="Create this refund? Online payments are refunded through Razorpay immediately.">
                            <input type="hidden" name="_token" value="<?= e($csrf) ?>">
                            <div class="field">
                                <label for="refund_amount">Refund amount</label>
                                <input type="number" id="refund_amount" name="amount" step="0.01" min="0.01" max="<?= e((string) ($paid - (float) ($booking['refunded_amount'] ?? 0))) ?>" value="<?= e((string) ($paid - (float) ($booking['refunded_amount'] ?? 0))) ?>" required>
                            </div>
                            <div class="field" style="margin-top:.5rem">
                                <label for="refund_reason">Reason</label>
                                <input type="text" id="refund_reason" name="reason" maxlength="500" value="Refund approved by the hotel.">
                            </div>
                            <button class="btn btn--danger btn--full" type="submit" style="margin-top:.6rem">Create refund</button>
                        </form>
                    </details>
                <?php endif; ?>
            </div>
        </div>

        <div class="a-card">
            <div class="a-card__head"><h2>Documents</h2></div>
            <div class="a-card__body">
                <div class="row-actions">
                    <?php foreach ($documentTypes as $type): ?>
                        <?php
                        $labels = ['request' => 'Booking request', 'voucher' => 'Confirmed voucher', 'receipt' => 'Payment receipt', 'cancellation' => 'Cancellation', 'refund' => 'Refund receipt'];
                        $disabled = ($type === 'voucher' && !$confirmed);
                        ?>
                        <?php if ($disabled): ?>
                            <span class="btn btn--ghost btn--sm" aria-disabled="true" title="Available after PMS confirmation"><?= e($labels[$type] ?? ucfirst($type)) ?> (locked)</span>
                        <?php else: ?>
                            <a class="btn btn--ghost btn--sm" href="<?= e(url('admin/reservations/' . $booking['id'] . '/document/' . $type)) ?>" target="_blank" rel="noopener"><?= e($labels[$type] ?? ucfirst($type)) ?> PDF</a>
                        <?php endif; ?>
                    <?php endforeach; ?>
                </div>
                <p class="hint" style="margin-top:.7rem">Documents carry the hotel letterhead, booking status and a QR code for verification. Pending requests are clearly marked NOT CONFIRMED.</p>
            </div>
        </div>

        <div class="a-card">
            <div class="a-card__head"><h2>Email the guest</h2></div>
            <div class="a-card__body">
                <form method="post" action="<?= e(url('admin/reservations/' . $booking['id'] . '/email')) ?>">
                    <input type="hidden" name="_token" value="<?= e($csrf) ?>">
                    <div class="field">
                        <label for="template">Email</label>
                        <select id="template" name="template">
                            <option value="booking_request">Booking request received</option>
                            <option value="payment_due_advance">Advance payment required</option>
                            <option value="payment_due_full">Full payment required</option>
                            <?php if ($confirmed): ?><option value="booking_confirmed">Booking confirmed (voucher attached)</option><?php endif; ?>
                            <option value="balance_reminder">Balance reminder</option>
                            <option value="booking_cancelled">Cancellation notice</option>
                            <option value="refund_update">Refund update</option>
                        </select>
                    </div>
                    <button class="btn btn--primary btn--full" type="submit" style="margin-top:.7rem">Queue email</button>
                    <p class="hint" style="margin-top:.5rem">A confirmation email cannot be sent before the booking is confirmed.</p>
                </form>
            </div>
        </div>

        <div class="a-card">
            <div class="a-card__head"><h2>Internal notes</h2></div>
            <div class="a-card__body">
                <?php if (!empty($booking['internal_notes'])): ?>
                    <div class="note-box" style="margin-bottom:.8rem"><?= e($booking['internal_notes']) ?></div>
                <?php endif; ?>
                <form method="post" action="<?= e(url('admin/reservations/' . $booking['id'] . '/note')) ?>">
                    <input type="hidden" name="_token" value="<?= e($csrf) ?>">
                    <div class="field">
                        <label for="note">Add a note (staff only)</label>
                        <textarea id="note" name="note" maxlength="1000" placeholder="Spoke to the guest; arriving late around 21:00."></textarea>
                    </div>
                    <button class="btn btn--ghost btn--full" type="submit" style="margin-top:.6rem">Save note</button>
                </form>
            </div>
        </div>

        <div class="a-card">
            <div class="a-card__head"><h2>PMS synchronisation</h2></div>
            <div class="a-card__body">
                <dl class="kv kv--tight">
                    <div><dt>Sync status</dt><dd><?= e(ucwords(strtolower(str_replace('_', ' ', (string) $booking['pms_sync_status'])))) ?></dd></div>
                    <div><dt>Website request</dt><dd class="mono"><?= e((string) $booking['request_reference']) ?></dd></div>
                    <div><dt>PMS reservation</dt><dd class="mono"><?= e((string) ($booking['pms_reservation_id'] ?: '—')) ?></dd></div>
                    <div><dt>PMS booking ref</dt><dd class="mono"><?= e((string) ($booking['pms_booking_reference'] ?: '—')) ?></dd></div>
                    <div><dt>Assigned room</dt><dd><?= e((string) ($booking['pms_assigned_room'] ?: '—')) ?></dd></div>
                </dl>
                <?php if (!empty($booking['pms_last_error'])): ?>
                    <div class="alert alert--danger" style="margin-top:.7rem"><p><?= e((string) $booking['pms_last_error']) ?></p></div>
                <?php endif; ?>
                <?php if ($events): ?>
                    <h3 style="margin-top:1rem;font-size:.85rem">Recent events</h3>
                    <ul class="money-list">
                        <?php foreach (array_slice($events, 0, 8) as $event): ?>
                            <li>
                                <span><?= e((string) $event['event_type']) ?><br><small class="muted"><?= e(dt_local((string) $event['created_at'], 'd M, H:i')) ?></small></span>
                                <span><span class="badge badge--<?= $event['status'] === 'processed' ? 'success' : ($event['status'] === 'failed' ? 'danger' : 'warning') ?>"><?= e(ucfirst((string) $event['status'])) ?></span></span>
                            </li>
                        <?php endforeach; ?>
                    </ul>
                <?php endif; ?>
            </div>
        </div>
    </div>
</div>
