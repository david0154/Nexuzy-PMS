<?php
/**
 * Seasonal and weekend rate rules applied on top of the PMS base rate.
 *
 * @var array<int, array<string, mixed>> $rules
 * @var array<int, array<string, mixed>> $roomTypes
 * @var string $csrf
 */
$dayNames = [1 => 'Mon', 2 => 'Tue', 3 => 'Wed', 4 => 'Thu', 5 => 'Fri', 6 => 'Sat', 7 => 'Sun'];
?>
<div class="alert alert--info">
    <span aria-hidden="true">i</span>
    <p>
        Rate rules change the <strong>website selling price only</strong> for matching dates. Higher priority rules win.
        Use <strong>Fixed amount adjustment</strong> to add (or subtract) an amount per night, for example +₹500 on 24 Dec 2026.
        The rule applies only on the matching dates. On other nights of the same stay, the normal price applies.
        The PMS room rate is never changed: normal PMS bookings and walk-in bookings keep the hotel rate.
    </p>
</div>

<div class="a-grid a-grid--sidebar">
    <div>
        <div class="a-card">
            <div class="a-card__head"><h2>Active rate rules</h2><span class="badge badge--outline"><?= e((string) count($rules)) ?></span></div>
            <div class="a-card__body a-card__body--flush">
                <?php if (!$rules): ?>
                    <div class="table-empty">No seasonal pricing yet. Base rates from the PMS apply to every date.</div>
                <?php else: ?>
                    <div class="table-wrap">
                        <table class="table">
                            <thead><tr><th>Rule</th><th>Applies to</th><th>Dates</th><th>Adjustment</th><th class="num">Priority</th><th>Status</th><th></th></tr></thead>
                            <tbody>
                            <?php foreach ($rules as $rule): ?>
                                <tr>
                                    <td>
                                        <span class="strong"><?= e($rule['name']) ?></span>
                                        <span class="sub"><?= e(ucwords(str_replace('_', ' ', (string) $rule['rule_type']))) ?></span>
                                        <?php if ((int) ($rule['is_active'] ?? 1) !== 1): ?><span class="badge badge--muted">Disabled</span><?php endif; ?>
                                    </td>
                                    <td><?= e((string) ($rule['room_type_name'] ?: 'All room categories')) ?></td>
                                    <td>
                                        <?php if (!empty($rule['start_date']) || !empty($rule['end_date'])): ?>
                                            <?= $rule['start_date'] ? e(date('d M Y', strtotime((string) $rule['start_date']))) : 'Anytime' ?>
                                            →
                                            <?= $rule['end_date'] ? e(date('d M Y', strtotime((string) $rule['end_date']))) : 'Open'
                                            ?>
                                        <?php else: ?>
                                            <span class="muted">Any date</span>
                                        <?php endif; ?>
                                        <?php if (!empty($rule['days_of_week'])): ?>
                                            <span class="sub">
                                                <?php
                                                $days = array_filter(array_map('intval', explode(',', (string) $rule['days_of_week'])));
                                                echo e(implode(', ', array_map(static fn ($d) => $dayNames[$d] ?? $d, $days)));
                                                ?>
                                            </span>
                                        <?php endif; ?>
                                        <?php if ((int) $rule['min_nights'] > 1): ?>
                                            <span class="sub">Min <?= e((string) $rule['min_nights']) ?> nights</span>
                                        <?php endif; ?>
                                        <?php if (!empty($rule['ac_type']) && $rule['ac_type'] !== 'any'): ?>
                                            <span class="sub"><?= e(ac_option_label((string) $rule['ac_type'])) ?> only</span>
                                        <?php endif; ?>
                                    </td>
                                    <td>
                                        <?php if ($rule['price'] !== null): ?>
                                            <span class="strong"><?= e(money((float) $rule['price'])) ?></span> per night
                                        <?php else: ?>
                                            <?php $parts = [];
                                            if (($rule['adjustment_amount'] ?? null) !== null) {
                                                $amt = (float) $rule['adjustment_amount'];
                                                $parts[] = '<span class="badge badge--' . ($amt >= 0 ? 'warning' : 'success') . '">' . ($amt >= 0 ? '+' : '−') . e(money(abs($amt))) . ' / night</span>';
                                            }
                                            if ($rule['adjustment_percent'] !== null) {
                                                $pct = (float) $rule['adjustment_percent'];
                                                $parts[] = '<span class="badge badge--' . ($pct >= 0 ? 'warning' : 'success') . '">' . ($pct >= 0 ? '+' : '') . e(rtrim(rtrim(number_format($pct, 2), '0'), '.')) . '%</span>';
                                            }
                                            echo $parts ? implode(' ', $parts) : '<span class="muted">—</span>';
                                            ?>
                                        <?php endif; ?>
                                    </td>
                                    <td class="num"><?= e((string) (int) $rule['priority']) ?></td>
                                    <td>
                                        <?php if ((int) ($rule['is_active'] ?? 1) === 1): ?>
                                            <span class="badge badge--success">Enabled</span>
                                        <?php else: ?>
                                            <span class="badge badge--muted">Disabled</span>
                                        <?php endif; ?>
                                    </td>
                                    <td>
                                        <form method="post" action="<?= e(url('admin/rates/' . $rule['id'] . '/toggle')) ?>" style="display:inline">
                                            <input type="hidden" name="_token" value="<?= e($csrf) ?>">
                                            <button class="btn btn--ghost btn--sm" type="submit"><?= (int) ($rule['is_active'] ?? 1) === 1 ? 'Disable' : 'Enable' ?></button>
                                        </form>
                                        <form method="post" action="<?= e(url('admin/rates/' . $rule['id'] . '/delete')) ?>" data-confirm="Delete this rate rule?" style="display:inline">
                                            <input type="hidden" name="_token" value="<?= e($csrf) ?>">
                                            <button class="btn btn--ghost btn--sm" type="submit">Delete</button>
                                        </form>
                                    </td>
                                </tr>
                            <?php endforeach; ?>
                            </tbody>
                        </table>
                    </div>
                <?php endif; ?>
            </div>
        </div>
    </div>

    <div>
        <div class="a-card">
            <div class="a-card__head"><h2>Add a rate rule</h2></div>
            <div class="a-card__body">
                <form method="post" action="<?= e(url('admin/rates')) ?>">
                    <input type="hidden" name="_token" value="<?= e($csrf) ?>">
                    <div class="form-grid form-grid--full">
                        <div class="field">
                            <label for="name">Rule name</label>
                            <input type="text" id="name" name="name" required maxlength="160" placeholder="Diwali season 2027">
                        </div>
                        <div class="field">
                            <label for="rule_type">Type</label>
                            <select id="rule_type" name="rule_type">
                                <option value="seasonal">Seasonal dates</option>
                                <option value="weekend">Weekend uplift</option>
                                <option value="length_of_stay">Long stay discount</option>
                            </select>
                        </div>
                        <div class="field">
                            <label for="room_type_id">Room category</label>
                            <select id="room_type_id" name="room_type_id">
                                <option value="">All categories</option>
                                <?php foreach ($roomTypes as $room): ?>
                                    <option value="<?= e((string) $room['id']) ?>"><?= e($room['name']) ?></option>
                                <?php endforeach; ?>
                            </select>
                        </div>
                        <div class="field">
                            <label for="ac_type">Cooling type</label>
                            <select id="ac_type" name="ac_type">
                                <option value="any">AC and Non-AC</option>
                                <option value="ac">AC rooms only</option>
                                <option value="non_ac">Non-AC rooms only</option>
                            </select>
                        </div>
                        <div class="field">
                            <label for="priority">Priority</label>
                            <input type="number" id="priority" name="priority" value="0" min="-100" max="100">
                            <span class="hint">Higher numbers apply first.</span>
                        </div>
                        <div class="field">
                            <label for="start_date">Start date</label>
                            <input type="date" id="start_date" name="start_date">
                        </div>
                        <div class="field">
                            <label for="end_date">End date</label>
                            <input type="date" id="end_date" name="end_date">
                            <span class="hint">Both days are included. A 24 Dec stay night uses the 24 Dec rate.</span>
                        </div>
                        <div class="field field--full">
                            <label>Days of week (optional)</label>
                            <div class="field-row">
                                <?php foreach ($dayNames as $number => $label): ?>
                                    <label class="checkbox" style="gap:.3rem">
                                        <input type="checkbox" name="days[]" value="<?= e((string) $number) ?>">
                                        <span><?= e($label) ?></span>
                                    </label>
                                <?php endforeach; ?>
                            </div>
                        </div>
                        <div class="field">
                            <label for="price">Fixed nightly price</label>
                            <input type="number" id="price" name="price" step="0.01" min="0" placeholder="4500.00">
                            <span class="hint">Replaces the nightly rate on matching dates.</span>
                        </div>
                        <div class="field">
                            <label for="adjustment_amount">Fixed amount adjustment (₹ per night)</label>
                            <input type="number" id="adjustment_amount" name="adjustment_amount" step="0.01" placeholder="500 = +₹500 per night">
                            <span class="hint">Example: base ₹1,500 + ₹500 = website price ₹2,000. Use a minus value to reduce.</span>
                        </div>
                        <div class="field">
                            <label for="adjustment_percent">Or adjustment %</label>
                            <input type="number" id="adjustment_percent" name="adjustment_percent" step="0.01" min="-90" max="300" placeholder="15 = +15%, -10 = −10%">
                            <span class="hint">Do not combine a fixed nightly price with an adjustment.</span>
                        </div>
                        <div class="field">
                            <label for="min_nights">Minimum nights</label>
                            <input type="number" id="min_nights" name="min_nights" min="1" max="30" value="1">
                        </div>
                        <div class="field field--full">
                            <label class="checkbox"><input type="hidden" name="is_active" value="0"><input type="checkbox" name="is_active" value="1" checked> <span>Enable this adjustment</span></label>
                        </div>
                    </div>
                    <div class="form-actions"><button class="btn btn--primary btn--full" type="submit">Add rate rule</button></div>
                </form>
            </div>
        </div>
    </div>
</div>
