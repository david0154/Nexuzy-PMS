<?php
/**
 * Customer directory.
 *
 * @var array<int, array<string, mixed>> $customers
 * @var string $search
 * @var bool $isAdmin
 * @var string $csrf
 */
?>
<div class="a-card">
    <div class="a-card__head">
        <form class="filters" method="get" action="<?= e(url('admin/customers')) ?>" style="flex:1">
            <div class="field field--grow">
                <label for="q">Search customers</label>
                <input type="search" id="q" name="q" value="<?= e($search) ?>" placeholder="Name, email or phone">
            </div>
            <button class="btn btn--primary" type="submit">Search</button>
            <?php if ($search !== ''): ?><a class="btn btn--ghost" href="<?= e(url('admin/customers')) ?>">Clear</a><?php endif; ?>
        </form>
        <span class="badge badge--outline"><?= e((string) count($customers)) ?> shown</span>
    </div>
    <div class="a-card__body a-card__body--flush">
        <?php if (!$customers): ?>
            <div class="table-empty">No customer accounts yet. Guests can book as visitors without creating an account.</div>
        <?php else: ?>
            <div class="table-wrap">
                <table class="table">
                    <thead>
                        <tr><th>Customer</th><th>Contact</th><th>Bookings</th><th>Last booking</th><th>Joined</th><th>Status</th><th></th></tr>
                    </thead>
                    <tbody>
                    <?php foreach ($customers as $customer): ?>
                        <tr>
                            <td>
                                <div class="field-row">
                                    <span class="avatar"><?= e(initals_of((string) $customer['name'])) ?></span>
                                    <span>
                                        <a class="strong" href="<?= e(url('admin/customers/' . $customer['id'])) ?>"><?= e($customer['name']) ?></a>
                                        <span class="sub">#<?= e((string) $customer['id']) ?><?= !empty($customer['email_verified_at']) ? ' · email verified' : '' ?></span>
                                    </span>
                                </div>
                            </td>
                            <td>
                                <?= e($customer['email']) ?>
                                <span class="sub"><?= e((string) ($customer['phone'] ?: 'No phone')) ?></span>
                            </td>
                            <td><span class="badge badge--teal"><?= e((string) (int) $customer['booking_count']) ?></span></td>
                            <td><?= $customer['last_booking'] ? e(dt_local((string) $customer['last_booking'], 'd M Y')) : '<span class="muted">—</span>' ?></td>
                            <td><?= e(dt_local((string) $customer['created_at'], 'd M Y')) ?></td>
                            <td>
                                <span class="badge badge--<?= (int) $customer['is_active'] === 1 ? 'success' : 'muted' ?>"><?= (int) $customer['is_active'] === 1 ? 'Active' : 'Disabled' ?></span>
                            </td>
                            <td><a class="btn btn--ghost btn--sm" href="<?= e(url('admin/customers/' . $customer['id'])) ?>">Open</a></td>
                        </tr>
                    <?php endforeach; ?>
                    </tbody>
                </table>
            </div>
        <?php endif; ?>
    </div>
</div>
<p class="url-preview">Customer accounts are owned by this hotel website. Disabling an account signs the guest out but never deletes booking or payment history.</p>
