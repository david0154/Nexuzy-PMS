<?php
/**
 * Hotel photo gallery.
 *
 * @var array<int, array<string, mixed>> $images
 * @var string $csrf
 */
$categories = ['hotel' => 'Hotel', 'rooms' => 'Rooms', 'dining' => 'Dining', 'events' => 'Events', 'surroundings' => 'Surroundings'];
?>
<div class="a-grid a-grid--sidebar">
    <div>
        <div class="a-card">
            <div class="a-card__head">
                <h2>Gallery</h2>
                <div class="row-actions">
                    <span class="badge badge--outline"><?= e((string) count($images)) ?> photos</span>
                    <a class="btn btn--ghost btn--sm" href="<?= e(url('gallery')) ?>" target="_blank" rel="noopener">Public gallery</a>
                </div>
            </div>
            <div class="a-card__body">
                <?php if (!$images): ?>
                    <div class="empty"><h3>No photographs yet</h3><p>Upload the lobby, rooms, restaurant and surroundings to bring the website to life.</p></div>
                <?php else: ?>
                    <div class="media-grid">
                        <?php foreach ($images as $image): ?>
                            <div class="media-tile">
                                <img src="<?= e(media_url((string) ($image['image_path'] ?? ''))) ?>" alt="<?= e((string) ($image['caption'] ?? $image['title'] ?? '')) ?>">
                                <div class="media-tile__foot">
                                    <span>
                                        <?= e(ucfirst((string) $image['category'])) ?>
                                        <?php if ((int) $image['is_active'] !== 1): ?> · hidden<?php endif; ?>
                                    </span>
                                    <form method="post" action="<?= e(url('admin/gallery/' . $image['id'] . '/delete')) ?>" data-confirm="Remove this photograph?">
                                        <input type="hidden" name="_token" value="<?= e($csrf) ?>">
                                        <button type="submit">Remove</button>
                                    </form>
                                </div>
                            </div>
                        <?php endforeach; ?>
                    </div>
                <?php endif; ?>
            </div>
        </div>
    </div>

    <div>
        <div class="a-card">
            <div class="a-card__head"><h2>Upload a photograph</h2></div>
            <div class="a-card__body">
                <form method="post" action="<?= e(url('admin/gallery')) ?>" enctype="multipart/form-data">
                    <input type="hidden" name="_token" value="<?= e($csrf) ?>">
                    <div class="field">
                        <label for="image">Image file</label>
                        <input type="file" id="image" name="image" accept="image/jpeg,image/png,image/webp" required>
                        <span class="hint">JPEG, PNG or WebP, up to 5 MB. Landscape images look best.</span>
                    </div>
                    <div class="field" style="margin-top:.5rem">
                        <label for="title">Title</label>
                        <input type="text" id="title" name="title" maxlength="190" placeholder="Rooftop lounge">
                    </div>
                    <div class="field" style="margin-top:.5rem">
                        <label for="caption">Caption</label>
                        <input type="text" id="caption" name="caption" maxlength="255" placeholder="Sunsets over the city">
                    </div>
                    <div class="field" style="margin-top:.5rem">
                        <label for="category">Category</label>
                        <select id="category" name="category">
                            <?php foreach ($categories as $value => $label): ?>
                                <option value="<?= e($value) ?>"><?= e($label) ?></option>
                            <?php endforeach; ?>
                        </select>
                    </div>
                    <button class="btn btn--primary btn--full" type="submit" style="margin-top:.7rem">Upload photograph</button>
                </form>
            </div>
        </div>
    </div>
</div>
