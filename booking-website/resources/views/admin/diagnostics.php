<section class="section">
    <div class="container">
        <h1>Diagnostics</h1>
        <p class="muted"><?= $allOk ? 'All required checks passed.' : 'Some required checks failed.' ?></p>
        <ul class="checks">
            <?php foreach ($checks as $check): ?>
                <li>
                    <span><?= e($check['label']) ?><br><span class="hint"><?= e($check['detail']) ?></span></span>
                    <span class="<?= $check['ok'] ? 'ok' : ($check['required'] ? 'bad' : 'warn') ?>">
                        <?= $check['ok'] ? 'OK' : ($check['required'] ? 'FAIL' : 'Optional') ?>
                    </span>
                </li>
            <?php endforeach; ?>
        </ul>
    </div>
</section>
PY
echo created