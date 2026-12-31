<?php
/**
 * Minimal shell for pages that must render without the public navigation
 * (maintenance mode, standalone confirmations).
 *
 * Available: $content, $hotel, $title, $metaDescription.
 */
$pageTitle = $title ?? ($hotel['name'] ?? 'Nexuzy Booking');
$metaDescription = $metaDescription ?? '';
$logo = !empty($hotel['logo_path']) ? (string) $hotel['logo_path'] : 'assets/img/logo-default.png';
$logoIsCustom = !empty($hotel['logo_path']);
?>
<!doctype html>
<html lang="en" data-theme="light">
<head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <title><?= e($pageTitle) ?></title>
    <meta name="description" content="<?= e($metaDescription) ?>">
    <meta name="robots" content="noindex, nofollow">
    <?php if (!empty($hotel['favicon_path'])): ?>
        <link rel="icon" href="<?= e(media_url($hotel['favicon_path'])) ?>">
    <?php else: ?>
        <link rel="icon" href="<?= e(asset('img/favicon.ico')) ?>" sizes="any">
    <?php endif; ?>
    <link rel="preconnect" href="https://fonts.googleapis.com">
    <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
    <link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Cormorant+Garamond:wght@500;600;700&family=Inter:wght@300;400;500;600;700&display=swap">
    <link rel="stylesheet" href="<?= e(asset('css/site.css')) ?>">
</head>
<body class="page-blank">
<main id="main" class="blank-shell">
    <div class="blank-shell__card">
        <a class="brand brand--center" href="<?= e(url('/')) ?>">
            <?php if ($logo !== ''): ?>
                <img src="<?= e($logoIsCustom ? media_url($logo) : url($logo)) ?>" alt="<?= e($hotel['name'] ?? 'Hotel') ?>" class="brand__logo">
            <?php else: ?>
                <span class="brand__mark" aria-hidden="true">N</span>
            <?php endif; ?>
            <span class="brand__text">
                <span class="brand__name"><?= e($hotel['name'] ?? 'Nexuzy Booking') ?></span>
                <span class="brand__tag"><?= e($hotel['tagline'] ?? 'Book direct · Best rate') ?></span>
            </span>
        </a>
        <?= $content ?>
    </div>
    <p class="blank-shell__credit">
        Developed by <a href="https://nexuzy.in" rel="noopener" target="_blank">Nexuzy Lab</a>
        <span aria-hidden="true">·</span> Powered by Nexuzy PMS
    </p>
</main>
</body>
</html>
