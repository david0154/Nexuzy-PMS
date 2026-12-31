<?php
/**
 * Public site shell. Available: $hotel, $user, $flash, $csrf, $currentPath,
 * $pmsStatus, $settings, $isStaff, $isAdmin, $content, $navRooms?,
 * $footerPages?, plus per-page $title, $metaDescription, $canonical, $robots.
 */
// The error pages render this layout outside a controller, so every shared
// variable needs a safe default.
$hotel = $hotel ?? \App\Core\App::hotel();
$user = $user ?? null;
$flash = $flash ?? [];
$csrf = $csrf ?? \App\Core\Csrf::token();
$currentPath = $currentPath ?? ('/' . ltrim((string) parse_url((string) ($_SERVER['REQUEST_URI'] ?? '/'), PHP_URL_PATH), '/'));
$isStaff = $isStaff ?? \App\Core\Auth::isStaff();
$isAdmin = $isAdmin ?? \App\Core\Auth::isAdmin();
$aiEnabled = false;
$supportChatEnabled = true;
try {
    $aiEnabled = \App\Services\AiService::enabled();
    $supportChatEnabled = $supportChatEnabled && \App\Services\AiService::chatEnabled();
} catch (\Throwable $e) {
    $aiEnabled = false;
    $supportChatEnabled = false;
}
$supportWaNumber = preg_replace('/[^0-9]/', '', (string) ($hotel['whatsapp_number'] ?? ($hotel['phone'] ?? '')));
$hotelWhatsApp = trim((string) ($hotel['whatsapp_number'] ?? ''));
$hotelWaNumber = preg_replace('/[^0-9]/', '', $hotelWhatsApp);
$supportPhone = trim((string) ($hotel['phone'] ?? ''));
$supportEmail = trim((string) ($hotel['email'] ?? ''));

$pageTitle = $title ?? ($hotel['name'] ?? 'Nexuzy Booking');
$metaDescription = $metaDescription ?? (string) ($hotel['tagline'] ?? '');
$canonical = $canonical ?? url(ltrim((string) ($currentPath ?? '/'), '/'));
$robots = $robots ?? 'index, follow';
$bodyClass = $bodyClass ?? '';
$pageNav = $navRooms ?? [];
$footerLinks = $footerPages ?? [];
// Temporary default branding ships with the installer. The hotel replaces it
// under Admin → Settings → Branding at any time.
$logo = !empty($hotel['logo_path']) ? (string) $hotel['logo_path'] : 'assets/img/logo-default.png';
$logoIsCustom = !empty($hotel['logo_path']);
$themeDefault = (string) setting('theme_default', 'light');
// Website theme chosen by the hotel under Admin → Settings → Branding. Every
// visitor gets this look and only an administrator can change it.
$themeStyle = (string) setting('theme_style', 'luxe');
// The hotel saves one theme for the whole website. Guests and staff see it;
// only an administrator can change it, in Admin → Settings → Branding.
if (!in_array($themeStyle, ['house', 'classic', 'flat', 'professional', '3d', 'glass', 'v2', 'luxe'], true)) {
    $themeStyle = 'house';
}
$gaId = trim((string) setting('google_analytics_id', ''));
$metaKeywords = trim((string) setting('seo_keywords', ''));
if ($metaKeywords === '') {
    $keywordBits = array_filter([
        (string) ($hotel['name'] ?? ''),
        trim((string) ($hotel['city'] ?? '')),
        trim((string) ($hotel['city'] ?? '')) !== '' ? 'hotels in ' . $hotel['city'] : '',
        trim((string) ($hotel['city'] ?? '')) !== '' ? 'best hotel in ' . $hotel['city'] : '',
        trim((string) ($hotel['city'] ?? '')) !== '' ? 'book hotel in ' . $hotel['city'] : '',
        trim((string) ($hotel['state'] ?? '')) !== '' ? 'hotels in ' . $hotel['state'] : '',
        'budget hotel', 'family hotel', 'room booking', 'direct booking',
    ]);
    $metaKeywords = implode(', ', array_unique($keywordBits));
}
$ogImage = trim((string) setting('og_image', ''));
$ogImageUrl = $ogImage !== '' ? media_url($ogImage, 'img/hero.jpg') : media_url($hotel['hero_image'] ?? null, 'img/hero.jpg');
$hotelJson = [
    '@context' => 'https://schema.org',
    '@type' => 'Hotel',
    'name' => $hotel['name'] ?? '',
    'description' => strip_tags((string) ($hotel['description'] ?? '')),
    'url' => url('/'),
    'telephone' => $hotel['phone'] ?? '',
    'email' => $hotel['email'] ?? '',
    'image' => $ogImageUrl,
    'address' => [
        '@type' => 'PostalAddress',
        'streetAddress' => trim(($hotel['address_line1'] ?? '') . ' ' . ($hotel['address_line2'] ?? '')),
        'addressLocality' => $hotel['city'] ?? '',
        'addressRegion' => $hotel['state'] ?? '',
        'postalCode' => $hotel['pincode'] ?? '',
        'addressCountry' => $hotel['country'] ?? 'IN',
    ],
    'checkinTime' => $hotel['checkin_time'] ?? '14:00',
    'checkoutTime' => $hotel['checkout_time'] ?? '11:00',
];
$sameAs = array_values(array_filter([
    trim((string) ($hotel['facebook_url'] ?? '')),
    trim((string) ($hotel['instagram_url'] ?? '')),
    trim((string) ($hotel['twitter_url'] ?? '')),
]));
if ($sameAs) {
    $hotelJson['sameAs'] = $sameAs;
}
if (!empty($hotel['latitude']) && !empty($hotel['longitude'])) {
    $hotelJson['geo'] = [
        '@type' => 'GeoCoordinates',
        'latitude' => (float) $hotel['latitude'],
        'longitude' => (float) $hotel['longitude'],
    ];
}
$hotelAddressForMap = trim(implode(', ', array_filter([$hotel['address_line1'] ?? '', $hotel['address_line2'] ?? '', $hotel['city'] ?? '', $hotel['state'] ?? '', $hotel['pincode'] ?? ''])));
$hotelJson['hasMap'] = $hotelAddressForMap !== ''
    ? 'https://www.google.com/maps/search/?api=1&query=' . rawurlencode($hotelAddressForMap)
    : 'https://www.google.com/maps/search/?api=1&query=' . rawurlencode((string) ($hotel['name'] ?? ''));
try {
    $amenityRows = \App\Core\DB::fetchAll('SELECT name FROM amenities WHERE is_active = 1 ORDER BY sort_order ASC, id ASC LIMIT 15');
    if ($amenityRows) {
        $hotelJson['amenityFeature'] = array_map(static fn (array $a): array => [
            '@type' => 'LocationFeatureSpecification',
            'name' => (string) $a['name'],
            'value' => true,
        ], $amenityRows);
    }
} catch (\Throwable $e) {
    // Amenities table may not exist on an uninstalled site.
}
try {
    $aggregate = null;
    $googleData = \App\Services\GoogleReviewsService::reviews(5);
    if (!empty($googleData['ok']) && !empty($googleData['rating']) && (int) ($googleData['total'] ?? 0) > 0) {
        $aggregate = [
            '@type' => 'AggregateRating',
            'ratingValue' => round((float) $googleData['rating'], 1),
            'reviewCount' => (int) $googleData['total'],
            'bestRating' => 5,
            'worstRating' => 1,
        ];
    }
    if ($aggregate === null) {
        $local = \App\Core\DB::fetch("SELECT COUNT(rating) AS c, AVG(rating) AS a FROM guest_reviews WHERE status = 'approved' AND rating IS NOT NULL");
        if ($local && (int) ($local['c'] ?? 0) > 0) {
            $aggregate = [
                '@type' => 'AggregateRating',
                'ratingValue' => round((float) $local['a'], 1),
                'reviewCount' => (int) $local['c'],
                'bestRating' => 5,
                'worstRating' => 1,
            ];
        }
    }
    if ($aggregate !== null) {
        $hotelJson['aggregateRating'] = $aggregate;
    }
} catch (\Throwable $e) {
    // Reviews are optional metadata.
}
?>
<!doctype html>
<html lang="en" data-theme="<?= e($themeDefault === 'system' ? 'light' : $themeDefault) ?>"<?= $themeStyle !== 'house' ? ' data-ui-theme="' . e($themeStyle) . '"' : '' ?>>
<head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <meta name="csrf-token" content="<?= e($csrf) ?>">
    <title><?= e($pageTitle) ?></title>
    <meta name="description" content="<?= e($metaDescription) ?>">
    <?php if ($metaKeywords !== ''): ?><meta name="keywords" content="<?= e($metaKeywords) ?>"><?php endif; ?>
    <meta name="robots" content="<?= e($robots) ?>">
    <link rel="canonical" href="<?= e($canonical) ?>">
    <meta property="og:type" content="website">
    <meta property="og:site_name" content="<?= e($hotel['name'] ?? '') ?>">
    <meta property="og:locale" content="en_IN">
    <meta property="og:title" content="<?= e($pageTitle) ?>">
    <meta property="og:description" content="<?= e($metaDescription) ?>">
    <meta property="og:url" content="<?= e($canonical) ?>">
    <meta property="og:image" content="<?= e($ogImageUrl) ?>">
    <meta name="twitter:card" content="summary_large_image">
    <meta name="twitter:title" content="<?= e($pageTitle) ?>">
    <meta name="twitter:description" content="<?= e($metaDescription) ?>">
    <meta name="twitter:image" content="<?= e($ogImageUrl) ?>">
    <meta name="theme-color" content="#0f3d3e">
    <?php if (!empty($hotel['latitude']) && !empty($hotel['longitude'])): ?>
        <meta name="geo.position" content="<?= e((string) $hotel['latitude']) ?>;<?= e((string) $hotel['longitude']) ?>">
        <meta name="ICBM" content="<?= e((string) $hotel['latitude']) ?>, <?= e((string) $hotel['longitude']) ?>">
    <?php endif; ?>
    <?php if (!empty($hotel['favicon_path'])): ?>
        <link rel="icon" href="<?= e(media_url($hotel['favicon_path'])) ?>">
    <?php else: ?>
        <link rel="icon" href="<?= e(asset('img/favicon.ico')) ?>" sizes="any">
    <?php endif; ?>
    <link rel="preconnect" href="https://fonts.googleapis.com">
    <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
    <?php $fontFamilies = 'family=Cormorant+Garamond:wght@500;600;700&family=Inter:wght@300;400;500;600;700' . ($themeStyle === 'luxe' ? '&family=Jost:wght@300;400;500;600' : ''); ?>
    <link rel="stylesheet" href="https://fonts.googleapis.com/css2?<?= e($fontFamilies) ?>&amp;display=swap">
    <link rel="stylesheet" href="<?= e(asset('css/site.css')) ?>">
    <?php if ($themeStyle === 'v2'): ?>
    <link rel="stylesheet" href="<?= e(asset('css/theme-v2.css')) ?>">
    <?php endif; ?>
    <?php if ($themeStyle === 'luxe'): ?>
    <link rel="stylesheet" href="<?= e(asset('css/theme-luxe.css')) ?>">
    <?php endif; ?>
    <?php $customCss = \App\Controllers\Admin\SettingController::cleanCustomCss((string) setting('custom_css', '')); ?>
    <?php if ($customCss !== ''): ?>
    <style id="nxb-custom-css"><?= $customCss ?></style>
    <?php endif; ?>
    <script type="application/ld+json"><?= json_encode($hotelJson, JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE) ?></script>
    <?php if (trim((string) setting('search_console_verification', '')) !== ''): ?>
        <meta name="google-site-verification" content="<?= e(setting('search_console_verification')) ?>">
    <?php endif; ?>
</head>
<body class="<?= e($bodyClass) ?>">
<a class="skip-link" href="#main">Skip to content</a>

<header class="site-header" data-header>
    <div class="container site-header__inner">
        <a class="brand" href="<?= e(url('/')) ?>" aria-label="<?= e($hotel['name'] ?? '') ?> home">
            <?php if ($logo !== '' && ($logoIsCustom || $themeStyle !== 'luxe')): ?>
                <img src="<?= e($logoIsCustom ? media_url($logo) : url($logo)) ?>" alt="<?= e($hotel['name'] ?? 'Hotel') ?> logo" class="brand__logo" width="48" height="48">
            <?php elseif ($themeStyle !== 'luxe'): ?>
                <span class="brand__mark" aria-hidden="true">N</span>
            <?php endif; ?>
            <span class="brand__text">
                <span class="brand__name"><?= e($hotel['name'] ?? 'Nexuzy Booking') ?></span>
                <span class="brand__tag"><?= e($hotel['tagline'] ?? 'Book direct · Best rate') ?></span>
            </span>
        </a>

        <button class="nav-toggle" type="button" aria-expanded="false" aria-controls="primary-nav" data-nav-toggle>
            <span class="nav-toggle__bars" aria-hidden="true"></span>
            <span class="sr-only">Menu</span>
        </button>

        <nav class="primary-nav" id="primary-nav" data-nav>
            <ul>
                <li><a href="<?= e(url('/')) ?>" <?= ($currentPath ?? '') === '/' ? 'aria-current="page"' : '' ?>>Home</a></li>
                <li><a href="<?= e(url('rooms')) ?>" <?= str_starts_with((string) ($currentPath ?? ''), '/rooms') ? 'aria-current="page"' : '' ?>>Rooms</a></li>
                <li><a href="<?= e(url('facilities')) ?>">Facilities</a></li>
                <?php if ((string) setting('show_restaurant', '1') === '1'): ?>
                    <li><a href="<?= e(url('restaurant')) ?>">Restaurant</a></li>
                <?php endif; ?>
                <li><a href="<?= e(url('gallery')) ?>">Gallery</a></li>
                <li><a href="<?= e(url('about')) ?>">About</a></li>
                <li><a href="<?= e(url('reviews')) ?>" <?= str_starts_with((string) ($currentPath ?? ''), '/reviews') ? 'aria-current="page"' : '' ?>>Reviews</a></li>
                <li><a href="<?= e(url('contact')) ?>">Contact</a></li>
            </ul>
            <div class="primary-nav__actions">
                <?php if ($user): ?>
                    <a class="btn btn--ghost btn--sm" href="<?= e($isStaff ? url('admin') : url('my-bookings')) ?>">
                        <?= e($isStaff ? 'Admin panel' : 'My bookings') ?>
                    </a>
                    <form method="post" action="<?= e(url('logout')) ?>" class="inline-form">
                        <input type="hidden" name="_token" value="<?= e($csrf) ?>">
                        <button type="submit" class="btn btn--ghost btn--sm">Sign out</button>
                    </form>
                <?php else: ?>
                    <a class="btn btn--ghost btn--sm" href="<?= e(url('login')) ?>">Sign in</a>
                <?php endif; ?>
                <a class="btn btn--primary btn--sm" href="<?= e(url('rooms')) ?>">Book now</a>
                <button type="button" class="theme-toggle" data-theme-toggle aria-label="Toggle dark mode">
                    <span class="theme-toggle__sun" aria-hidden="true">☀</span>
                    <span class="theme-toggle__moon" aria-hidden="true">☾</span>
                </button>
            </div>
        </nav>
    </div>
</header>


<main id="main">
    <div class="container flash-wrap">
        <?php require NXB_ROOT . '/resources/views/partials/flash.php'; ?>
    </div>
    <?= $content ?>
</main>

<footer class="site-footer">
    <div class="container site-footer__grid">
        <div class="site-footer__brand">
            <?php if ($logo !== '' && ($logoIsCustom || $themeStyle !== 'luxe')): ?>
                <img src="<?= e($logoIsCustom ? media_url($logo) : url($logo)) ?>" alt="" class="brand__logo" width="60" height="60" loading="lazy" aria-hidden="true">
            <?php endif; ?>
            <span class="brand__name"><?= e($hotel['name'] ?? '') ?></span>
            <p><?= e($hotel['tagline'] ?? '') ?></p>
            <?php $address = trim(implode(', ', array_filter([$hotel['address_line1'] ?? '', $hotel['address_line2'] ?? '', $hotel['city'] ?? '', $hotel['state'] ?? '', $hotel['pincode'] ?? '']))); ?>
            <?php if ($address !== ''): ?><p class="muted"><?= e($address) ?></p><?php endif; ?>
            <?php if (!empty($hotel['phone'])): ?><p><a href="tel:<?= e(preg_replace('/[^0-9+]/', '', (string) $hotel['phone'])) ?>"><?= e($hotel['phone']) ?></a></p><?php endif; ?>
            <?php if ($hotelWhatsApp !== '' && $hotelWaNumber !== ''): ?><p><a href="https://wa.me/<?= e($hotelWaNumber) ?>" target="_blank" rel="noopener">WhatsApp: <?= e($hotelWhatsApp) ?></a></p><?php endif; ?>
            <?php if (!empty($hotel['email'])): ?><p><a href="mailto:<?= e($hotel['email']) ?>"><?= e($hotel['email']) ?></a></p><?php endif; ?>
            <div class="social">
                <?php foreach (['facebook_url' => 'Facebook', 'instagram_url' => 'Instagram', 'twitter_url' => 'X'] as $key => $label): ?>
                    <?php if (!empty($hotel[$key])): ?>
                        <a href="<?= e($hotel[$key]) ?>" rel="noopener" target="_blank"><?= e($label) ?></a>
                    <?php endif; ?>
                <?php endforeach; ?>
            </div>
        </div>
        <div>
            <h3>Explore</h3>
            <ul class="footer-list">
                <li><a href="<?= e(url('rooms')) ?>">Rooms &amp; suites</a></li>
                <li><a href="<?= e(url('facilities')) ?>">Facilities</a></li>
                <li><a href="<?= e(url('gallery')) ?>">Gallery</a></li>
                <li><a href="<?= e(url('restaurant')) ?>">Restaurant</a></li>
                <li><a href="<?= e(url('faq')) ?>">FAQ</a></li>
                <li><a href="<?= e(url('reviews')) ?>">Guest reviews</a></li>
                <li><a href="<?= e(url('contact')) ?>#feedback">Feedback</a></li>
            </ul>
        </div>
        <div>
            <h3>Policies</h3>
            <ul class="footer-list">
                <?php foreach ([
                    'booking-policy' => 'Booking policy',
                    'cancellation' => 'Cancellation policy',
                    'refund' => 'Refund policy',
                    'terms' => 'Terms &amp; conditions',
                    'privacy' => 'Privacy policy',
                    'cookie' => 'Cookie policy',
                ] as $slug => $label): ?>
                    <li><a href="<?= e(url($slug)) ?>"><?= $label ?></a></li>
                <?php endforeach; ?>
            </ul>
        </div>
        <div>
            <h3>Manage</h3>
            <ul class="footer-list">
                <li><a href="<?= e(url('my-bookings')) ?>">My bookings</a></li>
                <li><a href="<?= e(url('track')) ?>">Track a booking</a></li>
                <li><a href="<?= e(url('login')) ?>">Sign in</a></li>
                <li><a href="<?= e(url('register')) ?>">Create account</a></li>
                <?php foreach ($footerLinks as $page): ?>
                    <li><a href="<?= e(url($page['slug'])) ?>"><?= e($page['title']) ?></a></li>
                <?php endforeach; ?>
            </ul>
        </div>
    </div>
    <div class="container site-footer__bottom">
        <p>&copy; <?= e(date('Y')) ?> <?= e($hotel['name'] ?? '') ?>. All rights reserved.</p>
        <p class="credit">
            Developed by <a href="https://nexuzy.in" rel="noopener" target="_blank">Nexuzy Lab</a>
            <span aria-hidden="true">·</span> Powered by Nexuzy PMS
        </p>
    </div>
</footer>

<?php if ($supportChatEnabled): ?>
<div class="support-widget" data-support-widget>
    <button type="button" class="support-widget__toggle" data-support-toggle aria-expanded="false" aria-controls="support-panel">
        <span aria-hidden="true">💬</span> Support
    </button>
    <section class="support-panel" id="support-panel" data-support-panel hidden aria-label="Hotel support">
        <div class="support-panel__head">
            <strong>How can we help?</strong>
            <button type="button" class="support-panel__close" data-support-close aria-label="Close support chat">×</button>
        </div>
        <div class="support-panel__messages" data-support-messages>
            <div class="support-msg support-msg--bot">
                <?php if ($aiEnabled): ?>
                    Hello! Ask me about rooms, facilities or your stay. For booking confirmation or payment help, please contact the hotel team directly.
                <?php else: ?>
                    Hello! I am the hotel support assistant. Ask about rooms, check-in time, location or policies. For booking confirmation, contact the hotel team.
                <?php endif; ?>
            </div>
        </div>
        <div class="support-panel__chips" aria-label="Quick questions">
            <button type="button" class="support-chip" data-support-chip="What are the check-in and check-out times?">Check-in times</button>
            <button type="button" class="support-chip" data-support-chip="Which room types are available and what are the prices?">Rooms &amp; prices</button>
            <button type="button" class="support-chip" data-support-chip="What is the cancellation and refund policy?">Cancellation</button>
            <button type="button" class="support-chip" data-support-chip="How can I pay for my booking?">Payment help</button>
        </div>
        <form class="support-panel__form" data-ai-form data-ai-endpoint="<?= e(url('ai/chat')) ?>">
            <input type="text" name="message" maxlength="1500" placeholder="Type your question…" autocomplete="off" required aria-label="Your question">
            <button type="submit" class="btn btn--primary btn--sm">Send</button>
        </form>
        <p class="support-panel__note">Answers can be wrong. For room confirmation, contact the hotel.</p>
        <div class="support-panel__contact">
            <?php if ($supportPhone !== ''): ?><a href="tel:<?= e(preg_replace('/[^0-9+]/', '', $supportPhone)) ?>">Call hotel</a><?php endif; ?>
            <?php if ($supportWaNumber !== ''): ?><a href="https://wa.me/<?= e($supportWaNumber) ?>" target="_blank" rel="noopener">WhatsApp</a><?php endif; ?>
            <?php if ($supportEmail !== ''): ?><a href="mailto:<?= e($supportEmail) ?>">Email</a><?php endif; ?>
            <a href="<?= e(url('contact')) ?>#feedback">Feedback</a>
        </div>
    </section>
</div>
<?php endif; ?>

<script src="<?= e(asset('js/site.js')) ?>" defer></script>
<?php if ($themeStyle === 'luxe'): ?>
<script src="<?= e(asset('js/theme-luxe.js')) ?>" defer></script>
<?php endif; ?>
<?php if ($gaId !== ''): ?>
<script async src="https://www.googletagmanager.com/gtag/js?id=<?= e($gaId) ?>"></script>
<script>
window.dataLayer = window.dataLayer || [];
function gtag(){dataLayer.push(arguments);}
gtag('js', new Date());
gtag('config', <?= json_encode($gaId) ?>);
</script>
<?php endif; ?>
</body>
</html>
