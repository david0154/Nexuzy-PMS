<?php
/**
 * Edit one room category's website presentation and photographs.
 *
 * @var array<string, mixed> $room
 * @var array<int, array<string, mixed>> $availability
 * @var array<string, mixed> $pms
 * @var string $csrf
 */
$amenities = is_array($room['amenity_list'] ?? null) ? $room['amenity_list'] : [];
$media = is_array($room['media'] ?? null) ? $room['media'] : [];
?>
<div class="a-grid a-grid--sidebar">
    <div>
        <form method="post" action="<?= e(url('admin/rooms/' . $room['id'])) ?>" enctype="multipart/form-data">
            <input type="hidden" name="_token" value="<?= e($csrf) ?>">
            <div class="a-card">
                <div class="a-card__head">
                    <div>
                        <h2><?= e($room['name']) ?></h2>
                        <p>PMS room type ID: <span class="mono"><?= e((string) ($room['pms_room_type_id'] ?: 'not linked')) ?></span></p>
                    </div>
                    <a class="btn btn--ghost btn--sm" href="<?= e(url('admin/rooms')) ?>">← All rooms</a>
                </div>
                <div class="a-card__body">
                    <div class="form-section">
                        <h3>Website details</h3>
                        <div class="form-grid">
                            <div class="field">
                                <label for="pms_connection_id">Hotel / Nexuzy PMS</label>
                                <select id="pms_connection_id" name="pms_connection_id">
                                    <option value="0">Default hotel connection</option>
                                    <?php foreach (($connections ?? []) as $conn): ?>
                                        <option value="<?= (int) $conn['id'] ?>" <?= (int) ($room['pms_connection_id'] ?? 0) === (int) $conn['id'] ? 'selected' : '' ?>>
                                            <?= e((string) ($conn['hotel_name'] ?: $conn['label'] ?: $conn['key_id'])) ?>
                                        </option>
                                    <?php endforeach; ?>
                                </select>
                                <span class="hint">Bookings for this category are sent only to this hotel's PMS.</span>
                            </div>
                            <div class="field">
                                <label for="name">Category name</label>
                                <input type="text" id="name" name="name" value="<?= e($room['name']) ?>" required maxlength="160">
                            </div>
                            <div class="field">
                                <label for="slug">URL slug</label>
                                <input type="text" id="slug" name="slug" value="<?= e($room['slug']) ?>" maxlength="190" pattern="[a-z0-9\-]+">
                                <span class="hint">Public address: /rooms/<em>slug</em></span>
                            </div>
                            <div class="field field--full">
                                <label for="short_description">Short description</label>
                                <input type="text" id="short_description" name="short_description" value="<?= e((string) $room['short_description']) ?>" maxlength="380" placeholder="Shown on room cards and search results">
                            </div>
                            <div class="field field--full">
                                <label for="description">Full description</label>
                                <textarea id="description" name="description" rows="7"><?= e((string) $room['description']) ?></textarea>
                                <span class="hint">Plain text with blank lines between paragraphs.</span>
                            </div>
                            <div class="field field--full">
                                <label for="amenities">Amenities shown on the website</label>
                                <input type="text" id="amenities" name="amenities" value="<?= e(implode(', ', $amenities)) ?>" placeholder="Air conditioning, Balcony, Mini bar">
                                <span class="hint">Comma separated. These describe the website listing, not PMS inventory.</span>
                            </div>
                        </div>
                    </div>

                    <div class="form-section">
                        <h3>Room facts</h3>
                        <div class="form-grid form-grid--3">
                            <div class="field">
                                <label for="bed_type">Bed type</label>
                                <input type="text" id="bed_type" name="bed_type" value="<?= e((string) $room['bed_type']) ?>" maxlength="60" placeholder="King">
                            </div>
                            <div class="field">
                                <label for="room_size">Room size</label>
                                <input type="text" id="room_size" name="room_size" value="<?= e((string) $room['room_size']) ?>" maxlength="60" placeholder="32 sq m">
                            </div>
                            <div class="field">
                                <label for="view_type">View</label>
                                <input type="text" id="view_type" name="view_type" value="<?= e((string) $room['view_type']) ?>" maxlength="60" placeholder="Garden view">
                            </div>
                            <div class="field">
                                <label for="base_rate">Website base rate</label>
                                <input type="number" id="base_rate" name="base_rate" step="0.01" min="0" value="<?= e((string) $room['base_rate']) ?>">
                                <span class="hint">Used when the PMS has not published a rate.</span>
                            </div>
                            <div class="field">
                                <label for="tax_rate">GST %</label>
                                <input type="number" id="tax_rate" name="tax_rate" step="0.01" min="0" max="28" value="<?= e((string) $room['tax_rate']) ?>">
                            </div>
                            <div class="field">
                                <label for="sort_order">Display order</label>
                                <input type="number" id="sort_order" name="sort_order" value="<?= e((string) $room['sort_order']) ?>">
                            </div>
                        </div>
                        <div class="field-row" style="margin-top:.8rem;gap:1.2rem">
                            <label class="checkbox"><input type="checkbox" name="is_active" value="1" <?= (int) $room['is_active'] === 1 ? 'checked' : '' ?>> <span>Bookable on the website</span></label>
                            <label class="checkbox"><input type="checkbox" name="is_featured" value="1" <?= (int) $room['is_featured'] === 1 ? 'checked' : '' ?>> <span>Feature on the homepage</span></label>
                        </div>
                    </div>

                    <div class="form-section">
                        <h3>Photographs</h3>
                        <div class="form-grid">
                            <div class="field">
                                <label for="cover_image">Cover photograph</label>
                                <input type="file" id="cover_image" name="cover_image" accept="image/jpeg,image/png,image/webp">
                                <span class="hint">Recommended 1600×1000, under 5 MB. JPEG, PNG or WebP.</span>
                            </div>
                            <div class="field">
                                <label>Current cover</label>
                                <img src="<?= e(media_url($room['cover_image'] ?? null)) ?>" alt="" style="width:100%;max-width:220px;border-radius:10px;border:1px solid var(--line)">
                            </div>
                        </div>
                    </div>

                    <div class="form-section">
                        <h3>Search engine preview</h3>
                        <div class="form-grid">
                            <div class="field field--full">
                                <label for="seo_title">SEO title</label>
                                <input type="text" id="seo_title" name="seo_title" value="<?= e((string) $room['seo_title']) ?>" maxlength="190">
                            </div>
                            <div class="field field--full">
                                <label for="seo_description">Meta description</label>
                                <textarea id="seo_description" name="seo_description" maxlength="400" rows="3"><?= e((string) $room['seo_description']) ?></textarea>
                            </div>
                        </div>
                    </div>
                </div>
                <div class="a-card__foot">
                    <div class="form-actions" style="margin:0">
                        <button class="btn btn--primary" type="submit">Save room category</button>
                        <a class="btn btn--ghost" href="<?= e(url('rooms/' . $room['slug'])) ?>" target="_blank" rel="noopener">Preview on website</a>
                    </div>
                </div>
            </div>
        </form>

        <div class="a-card">
            <div class="a-card__head"><h2>Gallery photographs</h2><span class="badge badge--outline"><?= e((string) count($media)) ?> photos</span></div>
            <div class="a-card__body">
                <?php if (!$media): ?>
                    <p class="muted">No gallery photographs yet. Add a few to help guests choose this room.</p>
                <?php else: ?>
                    <div class="media-grid">
                        <?php foreach ($media as $image): ?>
                            <div class="media-tile">
                                <img src="<?= e(media_url((string) $image['file_path'])) ?>" alt="<?= e((string) ($image['caption'] ?? '')) ?>">
                                <div class="media-tile__foot">
                                    <span><?= e((string) ($image['caption'] ?: 'Room photo')) ?></span>
                                    <form method="post" action="<?= e(url('admin/rooms/' . $room['id'] . '/media/' . $image['id'] . '/delete')) ?>" data-confirm="Remove this photograph?">
                                        <input type="hidden" name="_token" value="<?= e($csrf) ?>">
                                        <button type="submit">Remove</button>
                                    </form>
                                </div>
                            </div>
                        <?php endforeach; ?>
                    </div>
                <?php endif; ?>

                <form method="post" action="<?= e(url('admin/rooms/' . $room['id'] . '/media')) ?>" enctype="multipart/form-data" style="margin-top:1rem">
                    <input type="hidden" name="_token" value="<?= e($csrf) ?>">
                    <div class="form-grid">
                        <div class="field">
                            <label for="image">Add a photograph</label>
                            <input type="file" id="image" name="image" accept="image/jpeg,image/png,image/webp" required>
                        </div>
                        <div class="field">
                            <label for="caption">Caption</label>
                            <input type="text" id="caption" name="caption" maxlength="190" placeholder="Deluxe room — garden wing">
                        </div>
                    </div>
                    <div class="form-actions"><button class="btn btn--primary" type="submit">Upload photograph</button></div>
                </form>
            </div>
        </div>
    </div>

    <div>
        <div class="a-card">
            <div class="a-card__head"><h2>Inventory &amp; rates</h2></div>
            <div class="a-card__body">
                <dl class="kv kv--tight">
                    <div><dt>Physical rooms</dt><dd><?= e((string) $room['total_rooms']) ?> (from PMS)</dd></div>
                    <div><dt>Max occupancy</dt><dd><?= e((string) $room['max_occupancy']) ?> guests</dd></div>
                    <div><dt>Extra adult rate</dt><dd><?= e(money((float) $room['extra_adult_rate'])) ?></dd></div>
                    <div><dt>Last PMS sync</dt><dd><?= $room['synced_at'] ? e(dt_local((string) $room['synced_at'])) : 'Never' ?></dd></div>
                </dl>
                <p class="url-preview" style="margin-top:.7rem">
                    Changing rooms, inventory or allocation happens in Nexuzy PMS. The website only displays what the PMS publishes.
                </p>
                <?php if (!empty($pms['connected'])): ?>
                    <form method="post" action="<?= e(url('admin/rooms/' . $room['id'] . '/sync')) ?>">
                        <input type="hidden" name="_token" value="<?= e($csrf) ?>">
                        <button class="btn btn--ghost btn--full" type="submit">Ask PMS to re-publish this category</button>
                    </form>
                <?php else: ?>
                    <div class="alert alert--warning" style="margin-top:.7rem"><p>Nexuzy PMS is not connected, so inventory cannot be refreshed.</p></div>
                <?php endif; ?>
            </div>
        </div>

        <div class="a-card">
            <div class="a-card__head"><h2>Next 14 days</h2><a class="btn btn--ghost btn--sm" href="<?= e(url('admin/availability')) ?>">Full grid</a></div>
            <div class="a-card__body a-card__body--flush">
                <?php if (!$availability): ?>
                    <div class="table-empty">No availability published for this category yet.</div>
                <?php else: ?>
                    <div class="table-wrap">
                        <table class="table" style="min-width:0">
                            <thead><tr><th>Date</th><th class="num">Free</th><th class="num">Rate</th></tr></thead>
                            <tbody>
                            <?php foreach (array_slice($availability, 0, 14) as $day): ?>
                                <tr>
                                    <td><?= e(date('D, d M', strtotime((string) $day['stay_date']))) ?></td>
                                    <td class="num">
                                        <span class="badge badge--<?= (int) $day['available_count'] > 0 ? 'success' : 'danger' ?>"><?= e((string) (int) $day['available_count']) ?></span>
                                    </td>
                                    <td class="num"><?= $day['rate'] !== null ? e(money((float) $day['rate'])) : '<span class="muted">—</span>' ?></td>
                                </tr>
                            <?php endforeach; ?>
                            </tbody>
                        </table>
                    </div>
                <?php endif; ?>
            </div>
        </div>
    </div>
</div>
