<?php
/**
 * Edit one page.
 *
 * @var array<string, mixed> $page
 * @var string $csrf
 */
use App\Support\DiningDetails;

$isRestaurant = (string) $page['slug'] === 'restaurant';
$diningRows = $isRestaurant ? DiningDetails::items() : [];
while (count($diningRows) < DiningDetails::MAX_ITEMS) {
    $diningRows[] = ['icon' => '', 'title' => '', 'text' => ''];
}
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

            <?php if ($isRestaurant): ?>
                <div class="form-section" id="dining-details">
                    <input type="hidden" name="dining_details_form" value="1">
                    <h3>Dining details section</h3>
                    <p class="hint">Controls the “Dining details” block on the public restaurant page.</p>
                    <label class="checkbox">
                        <input type="checkbox" name="dining_details_enabled" value="1" <?= DiningDetails::enabled() ? 'checked' : '' ?>>
                        <span>Show the Dining details section</span>
                    </label>
                    <div class="form-grid" style="margin-top:1rem">
                        <div class="field">
                            <label for="dining_details_eyebrow">Small label</label>
                            <input type="text" id="dining_details_eyebrow" name="dining_details_eyebrow" value="<?= e(DiningDetails::eyebrow()) ?>" maxlength="<?= DiningDetails::MAX_EYEBROW ?>">
                        </div>
                        <div class="field">
                            <label for="dining_details_heading">Section heading</label>
                            <input type="text" id="dining_details_heading" name="dining_details_heading" value="<?= e(DiningDetails::heading()) ?>" maxlength="<?= DiningDetails::MAX_HEADING ?>">
                        </div>
                    </div>
                    <h3 style="margin-top:1.2rem">Detail items</h3>
                    <?php foreach ($diningRows as $i => $item): ?>
                        <div class="form-grid" style="margin-top:.6rem">
                            <div class="field" style="max-width:120px">
                                <label for="dining_item_<?= $i ?>_icon">Icon <?= $i + 1 ?></label>
                                <input type="text" id="dining_item_<?= $i ?>_icon" name="dining_items[<?= $i ?>][icon]" value="<?= e($item['icon']) ?>" maxlength="<?= DiningDetails::MAX_ICON ?>">
                            </div>
                            <div class="field">
                                <label for="dining_item_<?= $i ?>_title">Title <?= $i + 1 ?></label>
                                <input type="text" id="dining_item_<?= $i ?>_title" name="dining_items[<?= $i ?>][title]" value="<?= e($item['title']) ?>" maxlength="<?= DiningDetails::MAX_TITLE ?>">
                            </div>
                            <div class="field field--full">
                                <label for="dining_item_<?= $i ?>_text">Text <?= $i + 1 ?></label>
                                <input type="text" id="dining_item_<?= $i ?>_text" name="dining_items[<?= $i ?>][text]" value="<?= e($item['text']) ?>" maxlength="<?= DiningDetails::MAX_TEXT ?>">
                            </div>
                        </div>
                    <?php endforeach; ?>
                    <span class="hint">Up to 4 items are shown. Leave both title and text blank to hide an item.</span>
                </div>
            <?php endif; ?>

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
