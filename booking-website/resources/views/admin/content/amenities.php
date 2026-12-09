<?php
/**
 * Hotel amenities and facilities.
 *
 * @var array<int, array<string, mixed>> $amenities
 * @var string $csrf
 */
?>
<div class="a-grid a-grid--sidebar">
    <div>
        <div class="a-card">
            <div class="a-card__head"><h2>Amenities</h2><span class="badge badge--outline"><?= e((string) count($amenities)) ?></span></div>
            <div class="a-card__body a-card__body--flush">
                <?php if (!$amenities): ?>
                    <div class="table-empty">No amenities listed yet.</div>
                <?php else: ?>
                    <div class="table-wrap">
                        <table class="table">
                            <thead><tr><th>Amenity</th><th>Icon key</th><th>Description</th><th>Status</th><th></th></tr></thead>
                            <tbody>
                            <?php foreach ($amenities as $item): ?>
                                <tr>
                                    <td class="strong"><?= e($item['name']) ?></td>
                                    <td class="mono"><?= e((string) $item['icon']) ?></td>
                                    <td><?= e((string) ($item['description'] ?: '—')) ?></td>
                                    <td><span class="badge badge--<?= (int) $item['is_active'] === 1 ? 'success' : 'muted' ?>"><?= (int) $item['is_active'] === 1 ? 'Shown' : 'Hidden' ?></span></td>
                                    <td>
                                        <form method="post" action="<?= e(url('admin/amenities/' . $item['id'] . '/delete')) ?>" data-confirm="Remove this amenity?">
                                            <input type="hidden" name="_token" value="<?= e($csrf) ?>">
                                            <button class="btn btn--ghost btn--sm" type="submit">Remove</button>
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
            <div class="a-card__head"><h2>Add an amenity</h2></div>
            <div class="a-card__body">
                <form method="post" action="<?= e(url('admin/amenities')) ?>">
                    <input type="hidden" name="_token" value="<?= e($csrf) ?>">
                    <div class="form-grid form-grid--full">
                        <div class="field">
                            <label for="name">Amenity name</label>
                            <input type="text" id="name" name="name" required maxlength="120" placeholder="Infinity pool">
                        </div>
                        <div class="field">
                            <label for="icon">Icon key</label>
                            <input type="text" id="icon" name="icon" maxlength="40" placeholder="pool" value="star">
                            <span class="hint">Short key such as wifi, coffee, car, pool, gym, plane.</span>
                        </div>
                        <div class="field">
                            <label for="description">Short description</label>
                            <input type="text" id="description" name="description" maxlength="255" placeholder="Open 6:00 – 22:00, towels provided">
                        </div>
                    </div>
                    <div class="form-actions"><button class="btn btn--primary btn--full" type="submit">Add amenity</button></div>
                </form>
            </div>
        </div>
    </div>
</div>
