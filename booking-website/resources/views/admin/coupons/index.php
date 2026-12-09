<?php
/**
 * Discount coupons for direct website bookings.
 *
 * @var array<int, array<string, mixed>> $coupons
 * @var string $csrf
 */
?>
<div class="a-grid a-grid--sidebar">
    <div>
        <div class="a-card">
            <div class="a-card__head"><h2>Coupons</h2><span class="badge badge--outline"><?= e((string) count($coupons)) ?></span></div>
            <div class="a-card__body a-card__body--flush">
                <?php if (!$coupons): ?>
                    <div class="table-empty">No coupons yet. Create one to reward direct bookings.</div>
                <?php else: ?>
                    <div class="table-wrap">
                        <table class="table">
                            <thead><tr><th>Code</th><th>Discount</th><th>Conditions</th><th>Validity</th><th class="num">Used</th><th>Status</th><th></th></tr></thead>
                            <tbody>
                            <?php foreach ($coupons as $coupon): ?>
                                <tr>
                                    <td>
                                        <span class="strong mono"><?= e($coupon['code']) ?></span>
                                        <?php if (!empty($coupon['description'])): ?><span class="sub"><?= e($coupon['description']) ?></span><?php endif; ?>
                                    </td>
                                    <td>
                                        <?php if ($coupon['discount_type'] === 'percent'): ?>
                                            <span class="strong"><?= e(rtrim(rtrim(number_format((float) $coupon['discount_value'], 2), '0'), '.')) ?>% off</span>
                                        <?php else: ?>
                                            <span class="strong"><?= e(money((float) $coupon['discount_value'])) ?> off</span>
                                        <?php endif; ?>
                                        <?php if ($coupon['max_discount'] !== null): ?><span class="sub">Max <?= e(money((float) $coupon['max_discount'])) ?></span><?php endif; ?>
                                    </td>
                                    <td>
                                        <?php if ((float) $coupon['min_amount'] > 0): ?>
                                            <span class="sub">Min spend <?= e(money((float) $coupon['min_amount'])) ?></span>
                                        <?php else: ?>
                                            <span class="muted">No minimum</span>
                                        <?php endif; ?>
                                        <?php if ($coupon['usage_limit'] !== null): ?><span class="sub">Limit <?= e((string) $coupon['usage_limit']) ?> uses</span><?php endif; ?>
                                    </td>
                                    <td>
                                        <?php if ($coupon['valid_from'] || $coupon['valid_to']): ?>
                                            <?= $coupon['valid_from'] ? e(date('d M Y', strtotime((string) $coupon['valid_from']))) : 'Any' ?>
                                            →
                                            <?= $coupon['valid_to'] ? e(date('d M Y', strtotime((string) $coupon['valid_to']))) : 'Open' ?>
                                        <?php else: ?>
                                            <span class="muted">Always</span>
                                        <?php endif; ?>
                                    </td>
                                    <td class="num"><?= e((string) (int) $coupon['used_count']) ?></td>
                                    <td><span class="badge badge--<?= (int) $coupon['is_active'] === 1 ? 'success' : 'muted' ?>"><?= (int) $coupon['is_active'] === 1 ? 'Active' : 'Disabled' ?></span></td>
                                    <td>
                                        <?php if ((int) $coupon['is_active'] === 1): ?>
                                            <form method="post" action="<?= e(url('admin/coupons/' . $coupon['id'] . '/delete')) ?>" data-confirm="Disable this coupon? Existing bookings keep their discount.">
                                                <input type="hidden" name="_token" value="<?= e($csrf) ?>">
                                                <button class="btn btn--ghost btn--sm" type="submit">Disable</button>
                                            </form>
                                        <?php endif; ?>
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
            <div class="a-card__head"><h2>Create a coupon</h2></div>
            <div class="a-card__body">
                <form method="post" action="<?= e(url('admin/coupons')) ?>">
                    <input type="hidden" name="_token" value="<?= e($csrf) ?>">
                    <div class="form-grid form-grid--full">
                        <div class="field">
                            <label for="code">Coupon code</label>
                            <input type="text" id="code" name="code" required maxlength="40" pattern="[A-Za-z0-9\-]{3,40}" placeholder="WELCOME10" style="text-transform:uppercase">
                            <span class="hint">Letters, numbers and dashes. Guests enter it at checkout.</span>
                        </div>
                        <div class="field">
                            <label for="description">Description (internal)</label>
                            <input type="text" id="description" name="description" maxlength="190" placeholder="Festive direct-booking offer">
                        </div>
                        <div class="field">
                            <label for="discount_type">Discount type</label>
                            <select id="discount_type" name="discount_type">
                                <option value="percent">Percentage</option>
                                <option value="fixed">Fixed amount</option>
                            </select>
                        </div>
                        <div class="field">
                            <label for="discount_value">Discount value</label>
                            <input type="number" id="discount_value" name="discount_value" step="0.01" min="0" required>
                        </div>
                        <div class="field">
                            <label for="max_discount">Maximum discount</label>
                            <input type="number" id="max_discount" name="max_discount" step="0.01" min="0" placeholder="Optional cap">
                        </div>
                        <div class="field">
                            <label for="min_amount">Minimum booking amount</label>
                            <input type="number" id="min_amount" name="min_amount" step="0.01" min="0" value="0">
                        </div>
                        <div class="field">
                            <label for="valid_from">Valid from</label>
                            <input type="date" id="valid_from" name="valid_from">
                        </div>
                        <div class="field">
                            <label for="valid_to">Valid to</label>
                            <input type="date" id="valid_to" name="valid_to">
                        </div>
                        <div class="field">
                            <label for="usage_limit">Usage limit</label>
                            <input type="number" id="usage_limit" name="usage_limit" min="1" placeholder="Unlimited">
                        </div>
                    </div>
                    <div class="form-actions"><button class="btn btn--primary btn--full" type="submit">Create coupon</button></div>
                </form>
            </div>
        </div>
    </div>
</div>
