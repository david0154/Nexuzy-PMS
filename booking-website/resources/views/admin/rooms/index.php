<?php
/**
 * Room categories, published from Nexuzy PMS and enriched on the website.
 *
 * @var array<int, array<string, mixed>> $roomTypes
 * @var array<string, mixed> $pms
 */
?>
<div class="alert alert--info">
    <span aria-hidden="true">i</span>
    <p>
        Room names, occupancy, inventory and base rates come from Nexuzy PMS. On this page you control the
        <strong>website presentation</strong> — photographs, descriptions and which categories are bookable online.
        Physical room records in the PMS are never overwritten by the website.
    </p>
</div>

<div class="a-card">
    <div class="a-card__head">
        <h2>Room categories</h2>
        <div class="row-actions">
            <a class="btn btn--ghost btn--sm" href="<?= e(url('admin/availability')) ?>">Availability grid</a>
            <a class="btn btn--ghost btn--sm" href="<?= e(url('rooms')) ?>" target="_blank" rel="noopener">View public rooms</a>
        </div>
    </div>
    <div class="a-card__body a-card__body--flush">
        <?php if (!$roomTypes): ?>
            <div class="empty" style="margin:1rem">
                <h3>No room categories yet</h3>
                <p>
                    <?php if (!empty($pms['connected'])): ?>
                        Categories appear automatically the next time Nexuzy PMS publishes its room list. You can force a sync from Availability.
                    <?php else: ?>
                        Connect Nexuzy PMS to import your room categories, or add them by connecting the hotel system.
                    <?php endif; ?>
                </p>
                <a class="btn btn--primary" href="<?= e(url('admin/availability')) ?>">Go to availability</a>
            </div>
        <?php else: ?>
            <div class="table-wrap">
                <table class="table">
                    <thead>
                        <tr>
                            <th>Category</th>
                            <th>PMS ID</th>
                            <th>Occupancy</th>
                            <th class="num">Base rate</th>
                            <th class="num">GST</th>
                            <th class="num">Photos</th>
                            <th>Availability</th>
                            <th>Website</th>
                            <th></th>
                        </tr>
                    </thead>
                    <tbody>
                    <?php foreach ($roomTypes as $room): ?>
                        <?php $availability = is_array($room['availability'] ?? null) ? $room['availability'] : []; ?>
                        <tr>
                            <td>
                                <div class="field-row">
                                    <img class="thumb" src="<?= e(media_url($room['cover_image'] ?? null)) ?>" alt="">
                                    <span>
                                        <a class="strong" href="<?= e(url('admin/rooms/' . $room['id'])) ?>"><?= e($room['name']) ?></a>
                                        <span class="sub">/<?= e($room['slug']) ?></span>
                                    </span>
                                </div>
                            </td>
                            <td class="mono"><?= e((string) ($room['pms_room_type_id'] ?: '—')) ?></td>
                            <td><?= e((string) $room['max_occupancy']) ?> max<span class="sub"><?= e((string) $room['adult_capacity']) ?> adults · <?= e((string) $room['child_capacity']) ?> child</span></td>
                            <td class="num"><?= e(money((float) $room['base_rate'])) ?></td>
                            <td class="num"><?= e(rtrim(rtrim(number_format((float) $room['tax_rate'], 2), '0'), '.')) ?>%</td>
                            <td class="num"><?= e((string) (int) ($room['media_count'] ?? 0)) ?></td>
                            <td>
                                <?php if (isset($availability['minimum']) && $availability['minimum'] !== null): ?>
                                    <span class="badge badge--<?= (int) $availability['minimum'] > 0 ? 'success' : 'danger' ?>"><?= e((string) (int) $availability['minimum']) ?> rooms</span>
                                    <span class="sub">updated <?= e(dt_local((string) ($availability['updated_at'] ?? ''), 'd M, H:i')) ?></span>
                                <?php else: ?>
                                    <span class="badge badge--muted">Not synced</span>
                                <?php endif; ?>
                            </td>
                            <td>
                                <span class="badge badge--<?= (int) $room['is_active'] === 1 ? 'success' : 'muted' ?>"><?= (int) $room['is_active'] === 1 ? 'Live' : 'Hidden' ?></span>
                                <?php if ((int) $room['is_featured'] === 1): ?><span class="sub"><span class="badge badge--gold" style="background:var(--gold-soft);color:var(--gold);border-color:#eeddba">Featured</span></span><?php endif; ?>
                            </td>
                            <td><a class="btn btn--primary btn--sm" href="<?= e(url('admin/rooms/' . $room['id'])) ?>">Manage</a></td>
                        </tr>
                    <?php endforeach; ?>
                    </tbody>
                </table>
            </div>
        <?php endif; ?>
    </div>
</div>
