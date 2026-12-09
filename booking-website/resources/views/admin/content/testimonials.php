<?php
/**
 * Guest testimonials shown on the homepage.
 *
 * @var array<int, array<string, mixed>> $testimonials
 * @var string $csrf
 */
?>
<div class="a-grid a-grid--sidebar">
    <div>
        <div class="a-card">
            <div class="a-card__head"><h2>Testimonials</h2><span class="badge badge--outline"><?= e((string) count($testimonials)) ?></span></div>
            <div class="a-card__body a-card__body--flush">
                <?php if (!$testimonials): ?>
                    <div class="table-empty">No testimonials yet. Add reviews you have permission to publish.</div>
                <?php else: ?>
                    <div class="table-wrap">
                        <table class="table">
                            <thead><tr><th>Guest</th><th>Rating</th><th>Testimonial</th><th>Status</th><th></th></tr></thead>
                            <tbody>
                            <?php foreach ($testimonials as $item): ?>
                                <tr>
                                    <td>
                                        <span class="strong"><?= e($item['guest_name']) ?></span>
                                        <?php if (!empty($item['location'])): ?><span class="sub"><?= e($item['location']) ?></span><?php endif; ?>
                                        <?php if (!empty($item['stay_date'])): ?><span class="sub">Stayed <?= e($item['stay_date']) ?></span><?php endif; ?>
                                    </td>
                                    <td><?= str_repeat('★', max(1, min(5, (int) $item['rating']))) ?><span class="sub"><?= e((string) $item['rating']) ?>/5</span></td>
                                    <td><?= e(mb_substr((string) $item['message'], 0, 160)) ?><?= mb_strlen((string) $item['message']) > 160 ? '…' : '' ?></td>
                                    <td><span class="badge badge--<?= (int) $item['is_active'] === 1 ? 'success' : 'muted' ?>"><?= (int) $item['is_active'] === 1 ? 'Published' : 'Hidden' ?></span></td>
                                    <td>
                                        <form method="post" action="<?= e(url('admin/testimonials/' . $item['id'] . '/delete')) ?>" data-confirm="Delete this testimonial?">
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
            <div class="a-card__head"><h2>Add a testimonial</h2></div>
            <div class="a-card__body">
                <form method="post" action="<?= e(url('admin/testimonials')) ?>">
                    <input type="hidden" name="_token" value="<?= e($csrf) ?>">
                    <div class="form-grid form-grid--full">
                        <div class="field">
                            <label for="guest_name">Guest name</label>
                            <input type="text" id="guest_name" name="guest_name" required maxlength="120" placeholder="Ananya R.">
                        </div>
                        <div class="field">
                            <label for="guest_location">Guest location</label>
                            <input type="text" id="guest_location" name="guest_location" maxlength="120" placeholder="Bengaluru">
                        </div>
                        <div class="field">
                            <label for="rating">Rating</label>
                            <select id="rating" name="rating">
                                <?php for ($i = 5; $i >= 1; $i--): ?>
                                    <option value="<?= e((string) $i) ?>"><?= e((string) $i) ?> star<?= $i > 1 ? 's' : '' ?></option>
                                <?php endfor; ?>
                            </select>
                        </div>
                        <div class="field">
                            <label for="stay_date">Stay date (optional)</label>
                            <input type="text" id="stay_date" name="stay_date" maxlength="40" placeholder="February 2027">
                        </div>
                        <div class="field">
                            <label for="body">Testimonial</label>
                            <textarea id="body" name="body" rows="5" required placeholder="What did the guest appreciate most?"></textarea>
                        </div>
                    </div>
                    <div class="form-actions"><button class="btn btn--primary btn--full" type="submit">Add testimonial</button></div>
                </form>
            </div>
        </div>
    </div>
</div>
