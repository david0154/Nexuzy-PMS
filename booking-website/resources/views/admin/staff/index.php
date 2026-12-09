<?php
/**
 * Staff accounts and role management. Administrator only.
 *
 * @var array<int, array<string, mixed>> $staff
 * @var array<string, mixed> $user
 * @var string $csrf
 */
$roleHelp = [
    'admin' => 'Full access: settings, staff, refunds, backups.',
    'manager' => 'Reservations, payments, rooms, content. No settings or staff.',
    'staff' => 'Day-to-day reservations and guest support.',
];
?>
<div class="a-grid a-grid--sidebar">
    <div>
        <div class="a-card">
            <div class="a-card__head"><h2>Staff accounts</h2><span class="badge badge--outline"><?= e((string) count($staff)) ?> accounts</span></div>
            <div class="a-card__body a-card__body--flush">
                <div class="table-wrap">
                    <table class="table">
                        <thead><tr><th>Name</th><th>Email</th><th>Role</th><th>Status</th><th>Last sign-in</th><th></th></tr></thead>
                        <tbody>
                        <?php foreach ($staff as $member): ?>
                            <tr>
                                <td>
                                    <div class="field-row">
                                        <span class="avatar"><?= e(initals_of((string) $member['name'])) ?></span>
                                        <span class="strong"><?= e($member['name']) ?><?= (int) $member['id'] === (int) ($user['id'] ?? 0) ? ' <span class="chip">You</span>' : '' ?></span>
                                    </div>
                                </td>
                                <td><?= e($member['email']) ?></td>
                                <td><span class="badge badge--<?= $member['role'] === 'admin' ? 'teal' : ($member['role'] === 'manager' ? 'info' : 'muted') ?>"><?= e(ucfirst((string) $member['role'])) ?></span></td>
                                <td><span class="badge badge--<?= (int) $member['is_active'] === 1 ? 'success' : 'muted' ?>"><?= (int) $member['is_active'] === 1 ? 'Active' : 'Disabled' ?></span></td>
                                <td><?= $member['last_login_at'] ? e(dt_local((string) $member['last_login_at'], 'd M Y, H:i')) : '<span class="muted">Never</span>' ?></td>
                                <td>
                                    <details>
                                        <summary class="btn btn--ghost btn--sm" style="display:inline-flex">Edit</summary>
                                        <form method="post" action="<?= e(url('admin/staff/' . $member['id'])) ?>" style="margin-top:.6rem;min-width:240px">
                                            <input type="hidden" name="_token" value="<?= e($csrf) ?>">
                                            <div class="field">
                                                <label for="name-<?= e((string) $member['id']) ?>">Name</label>
                                                <input type="text" id="name-<?= e((string) $member['id']) ?>" name="name" value="<?= e($member['name']) ?>" required>
                                            </div>
                                            <div class="field" style="margin-top:.4rem">
                                                <label for="role-<?= e((string) $member['id']) ?>">Role</label>
                                                <select id="role-<?= e((string) $member['id']) ?>" name="role">
                                                    <?php foreach (['admin', 'manager', 'staff'] as $role): ?>
                                                        <option value="<?= e($role) ?>" <?= $member['role'] === $role ? 'selected' : '' ?>><?= e(ucfirst($role)) ?></option>
                                                    <?php endforeach; ?>
                                                </select>
                                            </div>
                                            <div class="field" style="margin-top:.4rem">
                                                <label for="pw-<?= e((string) $member['id']) ?>">New password (optional)</label>
                                                <input type="password" id="pw-<?= e((string) $member['id']) ?>" name="password" minlength="8" autocomplete="new-password">
                                            </div>
                                            <label class="checkbox" style="margin-top:.5rem">
                                                <input type="checkbox" name="is_active" value="1" <?= (int) $member['is_active'] === 1 ? 'checked' : '' ?>>
                                                <span>Account is active</span>
                                            </label>
                                            <button class="btn btn--primary btn--sm btn--full" type="submit" style="margin-top:.5rem">Save changes</button>
                                        </form>
                                        <?php if ((int) $member['id'] !== (int) ($user['id'] ?? 0)): ?>
                                            <form method="post" action="<?= e(url('admin/staff/' . $member['id'] . '/delete')) ?>" data-confirm="Deactivate this staff account? Sessions are ended immediately." style="margin-top:.4rem">
                                                <input type="hidden" name="_token" value="<?= e($csrf) ?>">
                                                <button class="btn btn--danger btn--sm btn--full" type="submit">Deactivate</button>
                                            </form>
                                        <?php endif; ?>
                                    </details>
                                </td>
                            </tr>
                        <?php endforeach; ?>
                        </tbody>
                    </table>
                </div>
            </div>
        </div>

        <div class="a-card">
            <div class="a-card__head"><h2>Add a staff account</h2></div>
            <div class="a-card__body">
                <form method="post" action="<?= e(url('admin/staff')) ?>">
                    <input type="hidden" name="_token" value="<?= e($csrf) ?>">
                    <div class="form-grid">
                        <div class="field">
                            <label for="staff_name">Full name</label>
                            <input type="text" id="staff_name" name="name" required maxlength="160">
                        </div>
                        <div class="field">
                            <label for="staff_email">Email</label>
                            <input type="email" id="staff_email" name="email" required maxlength="190">
                        </div>
                        <div class="field">
                            <label for="staff_phone">Phone (optional)</label>
                            <input type="tel" id="staff_phone" name="phone" maxlength="40">
                        </div>
                        <div class="field">
                            <label for="staff_role">Role</label>
                            <select id="staff_role" name="role">
                                <option value="staff">Staff</option>
                                <option value="manager">Manager</option>
                                <option value="admin">Administrator</option>
                            </select>
                        </div>
                        <div class="field field--full">
                            <label for="staff_password">Temporary password</label>
                            <input type="password" id="staff_password" name="password" required minlength="8" autocomplete="new-password">
                            <span class="hint">At least 8 characters. Share it privately; the staff member can change it later.</span>
                        </div>
                    </div>
                    <div class="form-actions">
                        <button class="btn btn--primary" type="submit">Create staff account</button>
                    </div>
                </form>
            </div>
        </div>
    </div>

    <div>
        <div class="a-card">
            <div class="a-card__head"><h2>Roles</h2></div>
            <div class="a-card__body">
                <dl class="kv kv--tight">
                    <?php foreach ($roleHelp as $role => $help): ?>
                        <div>
                            <dt><?= e(ucfirst($role)) ?></dt>
                            <dd><?= e($help) ?></dd>
                        </div>
                    <?php endforeach; ?>
                </dl>
                <div class="alert alert--info" style="margin-top:.9rem">
                    <p>Google sign-in can never grant staff access. Staff accounts are created here only.</p>
                </div>
                <p class="url-preview">At least one active administrator must always remain — the panel blocks removing the last one.</p>
            </div>
        </div>
    </div>
</div>
