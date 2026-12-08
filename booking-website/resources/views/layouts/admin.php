<?php
/**
 * Admin panel shell.
 *
 * Available: $hotel, $user, $flash, $csrf, $currentPath, $pmsStatus, $settings,
 * $isStaff, $isAdmin, $content, $active, $title, $metaDescription.
 */
$pageTitle = $title ?? ('Admin — ' . ($hotel['name'] ?? 'Nexuzy Booking'));
$active = $active ?? '';
$logo = !empty($hotel['logo_path']) ? (string) $hotel['logo_path'] : 'assets/img/logo-default.png';
$logoIsCustom = !empty($hotel['logo_path']);
$pmsOnline = !empty($pmsStatus['connected']) && !empty($pmsStatus['online']);
$pmsConnected = !empty($pmsStatus['connected']);

$navGroups = [
    'Operations' => [
        ['key' => 'dashboard', 'label' => 'Dashboard', 'href' => '/admin', 'icon' => '▦'],
        ['key' => 'reservations', 'label' => 'Reservations', 'href' => '/admin/reservations', 'icon' => '▤'],
        ['key' => 'availability', 'label' => 'Availability', 'href' => '/admin/availability', 'icon' => '▥'],
        ['key' => 'payments', 'label' => 'Payments', 'href' => '/admin/payments', 'icon' => '₹'],
        ['key' => 'refunds', 'label' => 'Refunds', 'href' => '/admin/refunds', 'icon' => '↺'],
        ['key' => 'customers', 'label' => 'Customers', 'href' => '/admin/customers', 'icon' => '☺'],
        ['key' => 'messages', 'label' => 'Guest messages', 'href' => '/admin/messages', 'icon' => '✉'],
    ],
    'Hotel & rooms' => [
        ['key' => 'rooms', 'label' => 'Room categories', 'href' => '/admin/rooms', 'icon' => '⌂'],
        ['key' => 'rates', 'label' => 'Rates & seasons', 'href' => '/admin/rates', 'icon' => '％'],
        ['key' => 'coupons', 'label' => 'Coupons', 'href' => '/admin/coupons', 'icon' => '✂'],
    ],
    'Website content' => [
        ['key' => 'pages', 'label' => 'Pages', 'href' => '/admin/pages', 'icon' => '▭'],
        ['key' => 'gallery', 'label' => 'Gallery', 'href' => '/admin/gallery', 'icon' => '▣'],
        ['key' => 'faq', 'label' => 'FAQ', 'href' => '/admin/faq', 'icon' => '?'],
        ['key' => 'testimonials', 'label' => 'Testimonials', 'href' => '/admin/testimonials', 'icon' => '❝'],
        ['key' => 'amenities', 'label' => 'Amenities', 'href' => '/admin/amenities', 'icon' => '✦'],
    ],
];

if ($isAdmin) {
    $navGroups['Administration'] = [
        ['key' => 'settings', 'label' => 'Settings', 'href' => '/admin/settings', 'icon' => '⚙'],
        ['key' => 'staff', 'label' => 'Staff & roles', 'href' => '/admin/staff', 'icon' => '☗'],
        ['key' => 'backups', 'label' => 'Backups', 'href' => '/admin/backups', 'icon' => '⇩'],
    ];
}
$navGroups['System'] = [
    ['key' => 'logs', 'label' => 'Synchronisation logs', 'href' => '/admin/logs', 'icon' => '≡'],
    ['key' => 'security', 'label' => 'Sign-in security', 'href' => '/admin/security', 'icon' => '⌘'],
];
if ($isAdmin) {
    $navGroups['System'][] = ['key' => 'updates', 'label' => 'Software updates', 'href' => '/admin/updates', 'icon' => '⇧'];
}
?>
<!doctype html>
<html lang="en" data-theme="light">
<head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <title><?= e($pageTitle) ?></title>
    <meta name="description" content="<?= e($metaDescription ?? '') ?>">
    <meta name="robots" content="noindex, nofollow">
    <?php if (!empty($hotel['favicon_path'])): ?>
        <link rel="icon" href="<?= e(media_url($hotel['favicon_path'])) ?>">
    <?php else: ?>
        <link rel="icon" href="<?= e(asset('img/favicon.ico')) ?>" sizes="any">
    <?php endif; ?>
    <link rel="preconnect" href="https://fonts.googleapis.com">
    <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
    <link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Cormorant+Garamond:wght@500;600;700&family=Inter:wght@300;400;500;600;700&display=swap">
    <link rel="stylesheet" href="<?= e(asset('css/admin.css')) ?>">
    <script>
    // Apply the chosen admin theme before first paint so the panel never flashes.
    (function () {
        try {
            var theme = localStorage.getItem('nxb_admin_theme');
            if (theme) { document.documentElement.setAttribute('data-theme', theme); }
        } catch (err) { /* storage disabled: keep the default */ }
    })();
    </script>
</head>
<body class="admin" data-admin>
<a class="skip-link" href="#admin-main">Skip to content</a>

<aside class="admin__sidebar" id="admin-sidebar" data-admin-sidebar>
    <a class="admin__brand" href="<?= e(url('/admin')) ?>">
        <?php if ($logo !== ''): ?>
            <img src="<?= e($logoIsCustom ? media_url($logo) : url($logo)) ?>" alt="" class="admin__brand-logo">
        <?php else: ?>
            <span class="admin__brand-mark" aria-hidden="true">N</span>
        <?php endif; ?>
        <span class="admin__brand-text">
            <strong><?= e($hotel['name'] ?? 'Hotel') ?></strong>
            <small>Nexuzy Booking</small>
        </span>
    </a>

    <nav class="admin__nav" aria-label="Admin sections">
        <?php foreach ($navGroups as $groupLabel => $items): ?>
            <div class="admin__nav-group">
                <p class="admin__nav-title"><?= e($groupLabel) ?></p>
                <ul>
                    <?php foreach ($items as $item): ?>
                        <li>
                            <a href="<?= e(url($item['href'])) ?>"
                               class="<?= $active === $item['key'] ? 'is-active' : '' ?>"
                               <?= $active === $item['key'] ? 'aria-current="page"' : '' ?>>
                                <span class="admin__nav-icon" aria-hidden="true"><?= e($item['icon']) ?></span>
                                <span><?= e($item['label']) ?></span>
                            </a>
                        </li>
                    <?php endforeach; ?>
                </ul>
            </div>
        <?php endforeach; ?>
    </nav>

    <div class="admin__sidebar-foot">
        <div class="pms-pill pms-pill--<?= $pmsOnline ? 'online' : ($pmsConnected ? 'offline' : 'none') ?>">
            <span class="pms-pill__dot" aria-hidden="true"></span>
            <span>
                <strong><?= e($pmsStatus['label'] ?? 'Not connected') ?></strong>
                <small><?= $pmsStatus['last_sync'] ? 'Synced ' . e(dt_local((string) $pmsStatus['last_sync'], 'd M, H:i')) : 'Nexuzy PMS' ?></small>
            </span>
        </div>
        <a class="admin__site-link" href="<?= e(url('/')) ?>" target="_blank" rel="noopener">View website ↗</a>
        <p class="admin__credit">Developed by <a href="https://nexuzy.in" rel="noopener" target="_blank">Nexuzy Lab</a><br>Powered by Nexuzy PMS</p>
    </div>
</aside>

<div class="admin__scrim" data-admin-scrim hidden></div>

<div class="admin__main">
    <header class="admin__topbar">
        <button class="admin__menu-btn" type="button" data-admin-toggle aria-controls="admin-sidebar" aria-expanded="false">
            <span aria-hidden="true">☰</span>
            <span class="sr-only">Toggle menu</span>
        </button>
        <div class="admin__title">
            <h1><?= e($title ?? 'Dashboard') ?></h1>
            <?php if (!empty($pmsStatus['connected']) && empty($pmsStatus['online'])): ?>
                <p class="admin__title-note admin__title-note--warn">Nexuzy PMS has not synced recently<?= !empty($pmsStatus['last_contact']) ? ' (last contact ' . e(dt_local((string) $pmsStatus['last_contact'])) . ')' : '' ?> — the website is still selling from the last synced inventory. <a href="<?= e(url('admin/availability')) ?>">Details</a></p>
            <?php endif; ?>
        </div>
        <div class="admin__user">
            <label class="admin__theme">
                <span class="sr-only">Admin theme</span>
                <select data-admin-theme aria-label="Admin theme">
                    <option value="light">Classic teal</option>
                    <option value="classic">Classic blue</option>
                    <option value="flat">2D Flat</option>
                    <option value="professional">Professional</option>
                    <option value="3d">3D</option>
                    <option value="glass">Glass</option>
                </select>
            </label>
            <a class="btn btn--ghost btn--sm" href="<?= e(url('/')) ?>" target="_blank" rel="noopener">Website</a>
            <?php if ($user): ?>
                <div class="admin__user-chip">
                    <span class="avatar" aria-hidden="true"><?= e(initals_of((string) ($user['name'] ?? 'S'))) ?></span>
                    <span class="admin__user-text">
                        <strong><?= e($user['name'] ?? 'Staff') ?></strong>
                        <small><?= e(ucfirst((string) ($user['role'] ?? 'staff'))) ?></small>
                    </span>
                </div>
                <form method="post" action="<?= e(url('/admin/logout')) ?>" class="inline-form">
                    <input type="hidden" name="_token" value="<?= e($csrf) ?>">
                    <button type="submit" class="btn btn--ghost btn--sm">Sign out</button>
                </form>
            <?php endif; ?>
        </div>
    </header>

    <main id="admin-main" class="admin__content">
        <?php require NXB_ROOT . '/resources/views/partials/flash.php'; ?>
        <?= $content ?>
    </main>

    <footer class="admin__footer">
        <span>Nexuzy Booking v<?= e(NXB_VERSION) ?> · <?= e(date('Y')) ?> <?= e($hotel['name'] ?? '') ?></span>
        <span>Developed by <a href="https://nexuzy.in" rel="noopener" target="_blank">Nexuzy Lab</a> · Powered by Nexuzy PMS</span>
    </footer>
</div>

<script>
(function () {
    var body = document.body;
    var toggle = document.querySelector('[data-admin-toggle]');
    var themeSelect = document.querySelector('[data-admin-theme]');
    if (themeSelect) {
        themeSelect.value = document.documentElement.getAttribute('data-theme') || 'light';
        themeSelect.addEventListener('change', function () {
            document.documentElement.setAttribute('data-theme', themeSelect.value);
            try { localStorage.setItem('nxb_admin_theme', themeSelect.value); } catch (err) { /* ignore */ }
        });
    }
    var scrim = document.querySelector('[data-admin-scrim]');
    function close() {
        body.classList.remove('admin--nav-open');
        if (toggle) { toggle.setAttribute('aria-expanded', 'false'); }
        if (scrim) { scrim.hidden = true; }
    }
    if (toggle) {
        toggle.addEventListener('click', function () {
            var open = body.classList.toggle('admin--nav-open');
            toggle.setAttribute('aria-expanded', open ? 'true' : 'false');
            if (scrim) { scrim.hidden = !open; }
        });
    }
    if (scrim) { scrim.addEventListener('click', close); }
    document.addEventListener('keydown', function (event) {
        if (event.key === 'Escape') { close(); }
    });
    // Following a link on a phone closes the drawer, so the page behind it is
    // scrollable again straight away.
    document.querySelectorAll('.admin__nav a').forEach(function (link) {
        link.addEventListener('click', close);
    });
    // A long menu keeps the current section in view after the page loads.
    var activeLink = document.querySelector('.admin__nav a.is-active');
    if (activeLink && activeLink.scrollIntoView) {
        activeLink.scrollIntoView({ block: 'nearest' });
    }
    document.querySelectorAll('[data-confirm]').forEach(function (node) {
        node.addEventListener('submit', function (event) {
            if (!window.confirm(node.getAttribute('data-confirm') || 'Are you sure?')) {
                event.preventDefault();
            }
        });
    });
    document.querySelectorAll('[data-copy]').forEach(function (button) {
        button.addEventListener('click', function () {
            var target = document.querySelector(button.getAttribute('data-copy'));
            if (!target) { return; }
            var value = target.value || target.textContent || '';
            navigator.clipboard.writeText(value).then(function () {
                var previous = button.textContent;
                button.textContent = 'Copied';
                setTimeout(function () { button.textContent = previous; }, 1600);
            }).catch(function () {
                target.select && target.select();
            });
        });
    });
})();
</script>
</body>
</html>
