<?php
/**
 * Frequently asked questions shown on the public FAQ page.
 *
 * @var array<int, array<string, mixed>> $faqs
 * @var string $csrf
 */
?>
<div class="a-grid a-grid--sidebar">
    <div>
        <div class="a-card">
            <div class="a-card__head"><h2>Questions &amp; answers</h2><span class="badge badge--outline"><?= e((string) count($faqs)) ?></span></div>
            <div class="a-card__body a-card__body--flush">
                <?php if (!$faqs): ?>
                    <div class="table-empty">No FAQ entries yet. Answer the questions guests ask most at the front desk.</div>
                <?php else: ?>
                    <div class="a-card__body">
                        <?php foreach ($faqs as $index => $faq): ?>
                            <details style="border-bottom:1px solid var(--line);padding:.75rem 0" <?= $index === 0 ? 'open' : '' ?>>
                                <summary style="cursor:pointer;font-weight:600;font-size:.88rem">
                                    <?= e($faq['question']) ?>
                                    <?php if ((int) $faq['is_active'] !== 1): ?><span class="badge badge--muted">Hidden</span><?php endif; ?>
                                </summary>
                                <div style="margin-top:.7rem">
                                    <form method="post" action="<?= e(url('admin/faq/' . $faq['id'])) ?>">
                                        <input type="hidden" name="_token" value="<?= e($csrf) ?>">
                                        <div class="field">
                                            <label for="q-<?= e((string) $faq['id']) ?>">Question</label>
                                            <input type="text" id="q-<?= e((string) $faq['id']) ?>" name="question" value="<?= e($faq['question']) ?>" maxlength="255" required>
                                        </div>
                                        <div class="field" style="margin-top:.4rem">
                                            <label for="a-<?= e((string) $faq['id']) ?>">Answer</label>
                                            <textarea id="a-<?= e((string) $faq['id']) ?>" name="answer" rows="4" required><?= e((string) $faq['answer']) ?></textarea>
                                        </div>
                                        <div class="form-grid form-grid--3" style="margin-top:.4rem">
                                            <div class="field">
                                                <label for="s-<?= e((string) $faq['id']) ?>">Order</label>
                                                <input type="number" id="s-<?= e((string) $faq['id']) ?>" name="sort_order" value="<?= e((string) $faq['sort_order']) ?>">
                                            </div>
                                        </div>
                                        <div class="form-actions">
                                            <label class="checkbox"><input type="checkbox" name="is_active" value="1" <?= (int) $faq['is_active'] === 1 ? 'checked' : '' ?>> <span>Show on website</span></label>
                                            <button class="btn btn--primary btn--sm" type="submit">Save</button>
                                        </div>
                                    </form>
                                    <form method="post" action="<?= e(url('admin/faq/' . $faq['id'] . '/delete')) ?>" data-confirm="Delete this FAQ?">
                                        <input type="hidden" name="_token" value="<?= e($csrf) ?>">
                                        <button class="btn btn--ghost btn--sm" type="submit">Delete</button>
                                    </form>
                                </div>
                            </details>
                        <?php endforeach; ?>
                    </div>
                <?php endif; ?>
            </div>
        </div>
    </div>

    <div>
        <div class="a-card">
            <div class="a-card__head"><h2>Add a question</h2></div>
            <div class="a-card__body">
                <form method="post" action="<?= e(url('admin/faq')) ?>">
                    <input type="hidden" name="_token" value="<?= e($csrf) ?>">
                    <div class="field">
                        <label for="question">Question</label>
                        <input type="text" id="question" name="question" required maxlength="255" placeholder="Is parking available?">
                    </div>
                    <div class="field" style="margin-top:.5rem">
                        <label for="answer">Answer</label>
                        <textarea id="answer" name="answer" rows="5" required placeholder="Yes — secure parking is included for in-house guests."></textarea>
                    </div>
                    <button class="btn btn--primary btn--full" type="submit" style="margin-top:.6rem">Add question</button>
                </form>
            </div>
        </div>
    </div>
</div>
