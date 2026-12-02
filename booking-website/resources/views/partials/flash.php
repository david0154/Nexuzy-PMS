<?php
/**
 * @var array<string, string>|null $flash
 */
$flash = $flash ?? null;
if (!empty($flash['message'])): ?>
    <div class="flash flash--<?= e($flash['type'] ?? 'info') ?>" role="status" data-flash>
        <span class="flash__icon" aria-hidden="true"><?= ($flash['type'] ?? '') === 'success' ? '✓' : ((($flash['type'] ?? '') === 'error') ? '!' : 'i') ?></span>
        <p><?= e($flash['message']) ?></p>
        <button type="button" class="flash__close" data-dismiss-flash aria-label="Dismiss message">&times;</button>
    </div>
<?php endif;
