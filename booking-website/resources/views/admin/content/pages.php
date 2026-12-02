<?php
/**
 * Website pages: hotel story, legal policies and custom content.
 *
 * @var array<int, array<string, mixed>> $pages
 * @var string $csrf
 */
?>
<div class="a-grid a-grid--sidebar">
    <div>
        <div class="a-card">
            <div class="a-card__head">
                <div>
                    <h2>Pages</h2>
                    <p>Policy pages are pre-written and can be edited safely; they are linked in the website footer.</p>
                </div>
                <a class="btn btn--ghost btn--sm" href="<?= e(url('/')) ?>" target="_blank" rel="noopener">View website</a>
            </div>
            <div class="a-card__body a-card__body--flush">
                <?php if (!$pages): ?>
                    <div class="table-empty">No pages yet.</div>
                <?php else: ?>
                    <div class="table-wrap">
                        <table class="table">
                            <thead><tr><th>Title</th><th>URL</th><th>Updated</th><th>Visibility</th><th></th></tr></thead>
                            <tbody>
                            <?php foreach ($pages as $page): ?>
                                <tr>
                                    <td>
                                        <a class="strong" href="<?= e(url('admin/pages/' . $page['id'])) ?>"><?= e($page['title']) ?></a>
                                        <?php if ((int) $page['is_system'] === 1): ?><span class="sub"><span class="chip">Policy</span></span><?php endif; ?>
                                    </td>
                                    <td class="mono">/<?= e($page['slug']) ?></td>
                                    <td><?= e(dt_local((string) $page['updated_at'], 'd M Y')) ?></td>
                                    <td>
                                        <span class="badge badge--<?= (int) $page['is_published'] === 1 ? 'success' : 'muted' ?>"><?= (int) $page['is_published'] === 1 ? 'Published' : 'Hidden' ?></span>
                                        <?php if ((int) $page['show_in_footer'] === 1): ?><span class="sub">In footer</span><?php endif; ?>
                                    </td>
                                    <td>
                                        <div class="row-actions">
                                            <a class="btn btn--ghost btn--sm" href="<?= e(url('admin/pages/' . $page['id'])) ?>">Edit</a>
                                            <a class="btn btn--ghost btn--sm" href="<?= e(url($page['slug'])) ?>" target="_blank" rel="noopener">View</a>
                                            <?php if ((int) $page['is_system'] !== 1): ?>
                                                <form method="post" action="<?= e(url('admin/pages/' . $page['id'] . '/delete')) ?>" data-confirm="Delete this page permanently?">
                                                    <input type="hidden" name="_token" value="<?= e($csrf) ?>">
                                                    <button class="btn btn--ghost btn--sm" type="submit">Delete</button>
                                                </form>
                                            <?php endif; ?>
                                        </div>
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
            <div class="a-card__head"><h2>New page</h2></div>
            <div class="a-card__body">
                <form method="post" action="<?= e(url('admin/pages')) ?>">
                    <input type="hidden" name="_token" value="<?= e($csrf) ?>">
                    <div class="form-grid form-grid--full">
                        <div class="field">
                            <label for="title">Page title</label>
                            <input type="text" id="title" name="title" required maxlength="190" placeholder="Airport transfers">
                        </div>
                        <div class="field">
                            <label for="slug">URL slug</label>
                            <input type="text" id="slug" name="slug" maxlength="120" pattern="[a-z0-9\-]+" placeholder="airport-transfers">
                            <span class="hint">Leave blank to build it from the title.</span>
                        </div>
                        <div class="field">
                            <label for="content">Content</label>
                            <textarea id="content" name="content" rows="8" placeholder="Basic HTML is allowed (<h2>, <p>, <ul>)."></textarea>
                        </div>
                    </div>
                    <div class="form-actions"><button class="btn btn--primary btn--full" type="submit">Create page</button></div>
                </form>
            </div>
        </div>
    </div>
</div>
