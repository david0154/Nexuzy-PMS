<?php
/**
 * Edit one page.
 *
 * @var array<string, mixed> $page
 * @var string $csrf
 */
?>
<form method="post" action="<?= e(url('admin/pages/' . $page['id'])) ?>">
    <input type="hidden" name="_token" value="<?= e($csrf) ?>">
    <div class="a-card">
        <div class="a-card__head">
            <div>
                <h2><?= e($page['title']) ?></h2>
                <p>Public URL: <span class="mono">/<?= e($page['slug']) ?></span></p>
            </div>
            <div class="row-actions">
                <a class="btn btn--ghost btn--sm" href="<?= e(url('admin/pages')) ?>">← Pages</a>
                <?php if ((int) $page['is_published'] === 1): ?>
                    <a class="btn btn--ghost btn--sm" href="<?= e(url($page['slug'])) ?>" target="_blank" rel="noopener">View page</a>
                <?php endif; ?>
            </div>
        </div>
        <div class="a-card__body">
            <div class="form-grid form-grid--full">
                <div class="field">
                    <label for="title">Page title</label>
                    <input type="text" id="title" name="title" value="<?= e($page['title']) ?>" required maxlength="190">
                </div>
                <div class="field">
                    <label for="content">Content</label>
                    <textarea id="content" name="content" rows="18" style="font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:.82rem"><?= e((string) $page['content']) ?></textarea>
                    <span class="hint">HTML is allowed and rendered on the website. Keep headings and paragraphs consistent with the hotel's tone.</span>
                </div>
            </div>

            <div class="form-section">
                <h3>Search engine metadata</h3>
                <div class="form-grid">
                    <div class="field field--full">
                        <label for="meta_title">Meta title</label>
                        <input type="text" id="meta_title" name="meta_title" value="<?= e((string) $page['meta_title']) ?>" maxlength="190">
                    </div>
                    <div class="field field--full">
                        <label for="meta_description">Meta description</label>
                        <textarea id="meta_description" name="meta_description" rows="3" maxlength="400"><?= e((string) $page['meta_description']) ?></textarea>
                    </div>
                </div>
            </div>

            <label class="checkbox" style="margin-top:1rem">
                <input type="checkbox" name="is_published" value="1" <?= (int) $page['is_published'] === 1 ? 'checked' : '' ?>>
                <span>Published — visible to guests</span>
            </label>
        </div>
        <div class="a-card__foot">
            <button class="btn btn--primary" type="submit">Save page</button>
        </div>
    </div>
</form>
