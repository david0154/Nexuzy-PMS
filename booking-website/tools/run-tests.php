<?php
/**
 * Nexuzy Booking — dependency-free test runner.
 *
 * Usage: php tools/run-tests.php [filter]
 *
 * No Composer or PHPUnit on the production server, so the suite is a small
 * assertion harness. Exit code 0 = every test passed.
 */

declare(strict_types=1);

use App\Core\Totp;

if (PHP_SAPI !== 'cli') {
    http_response_code(403);
    header('Content-Type: text/plain; charset=UTF-8');
    exit('Forbidden');
}

require dirname(__DIR__) . '/app/bootstrap.php';

// Fail fast with a clear message when the local PHP is missing an extension the
// suite needs, instead of showing one cryptic error per affected test.
$missingExtensions = [];
foreach (['mbstring' => extension_loaded('mbstring'), 'zip' => class_exists('ZipArchive')] as $ext => $loaded) {
    if (!$loaded) {
        $missingExtensions[] = $ext;
    }
}
if ($missingExtensions !== []) {
    fwrite(STDERR, "Nexuzy Booking test suite cannot run: PHP extension(s) missing: " . implode(', ', $missingExtensions) . "\n");
    fwrite(STDERR, "Enable them in php.ini (or run: php -d extension=mbstring -d extension=zip tools/run-tests.php).\n");
    exit(2);
}

$filter = $argv[1] ?? '';
$tests = [];
$failures = 0;
$passes = 0;
$current = '';

function test(string $name, callable $body): void
{
    $GLOBALS['tests'][$name] = $body;
}

function ok(bool $condition, string $message): void
{
    if (!$condition) {
        throw new RuntimeException($message);
    }
}

function same($expected, $actual, string $message): void
{
    if ($expected !== $actual) {
        throw new RuntimeException($message . ' (expected ' . var_export($expected, true) . ', got ' . var_export($actual, true) . ')');
    }
}

/** Builds a throwaway ZIP, returning its path. */
function make_zip(array $entries, ?string $manifest = null): string
{
    $path = sys_get_temp_dir() . '/nxb-test-' . bin2hex(random_bytes(4)) . '.zip';
    $zip = new ZipArchive();
    $zip->open($path, ZipArchive::CREATE | ZipArchive::OVERWRITE);
    if ($manifest !== null) {
        $entries['version.json'] = $manifest;
    }
    foreach ($entries as $name => $content) {
        $zip->addFromString($name, $content);
    }
    $zip->close();
    return $path;
}

function valid_manifest(array $overrides = []): string
{
    return (string) json_encode(array_merge([
        'product' => 'Nexuzy Booking',
        'version' => '1.0.1',
        'channel' => 'stable',
        'commit' => 'abcdef1234567890',
        'minimum_php' => '8.2',
        'repository' => 'david0154/nexuzy-booking',
    ], $overrides));
}

$requiredPack = static function (): array {
    $entries = [];
    foreach (App\Services\UpdatePackage::REQUIRED_FILES as $file) {
        $entries[$file] = '<?php // placeholder';
    }
    return $entries;
};

// --------------------------------------------------------------------- version

test('Version::isNewer compares semantic versions', static function (): void {
    ok(App\Core\Version::isNewer('1.0.1', '1.0.0'), '1.0.1 should be newer than 1.0.0');
    ok(App\Core\Version::isNewer('v1.2.0', '1.1.9'), 'v1.2.0 should be newer than 1.1.9');
    ok(!App\Core\Version::isNewer('1.0.0', '1.0.0'), 'equal versions are not newer');
    ok(!App\Core\Version::isNewer('1.0.0', '1.0.1'), 'older versions are not newer');
    ok(!App\Core\Version::isNewer('', '1.0.0'), 'an empty version is never newer');
});

test('PMS cumulative payment sync uses one idempotent advance ledger entry', static function (): void {
    $method = new ReflectionMethod(App\Services\BookingService::class, 'confirmFromPms');
    $source = file_get_contents($method->getFileName());
    ok(is_string($source) && strpos($source, ':advance-total') !== false, 'PMS cumulative advance references are stable for idempotency');
    ok(is_string($source) && strpos($source, 'reportedPaid - (float) $bookingBefore[\'paid_amount\']') !== false, 'only the missing cumulative balance is imported');
});

test('Queued email worker can retry recent failures after delivery configuration is repaired', static function (): void {
    $method = new ReflectionMethod(App\Services\MailService::class, 'sendQueued');
    $source = file_get_contents($method->getFileName());
    ok(is_string($source) && strpos($source, "status = 'failed'") !== false, 'recent failed emails are eligible for retry');
    ok(is_string($source) && strpos($source, 'INTERVAL 7 DAY') !== false, 'retry selection is bounded to recent failed mail');
});

test('Booking checkout controller imports loyalty pricing service', static function (): void {
    $source = (string) file_get_contents(NXB_ROOT . '/app/Controllers/BookingController.php');
    ok(str_contains($source, 'use App\\Services\\LoyaltyService;'), 'BookingController must import App\\Services\\LoyaltyService');
    ok(class_exists(App\Services\LoyaltyService::class), 'loyalty service must autoload');
});

test('Version manifest is readable and names the product', static function (): void {
    $all = App\Core\Version::all();
    same('Nexuzy Booking', $all['product'], 'manifest product');
    ok(App\Core\Version::current() !== '', 'installed version is not empty');
    ok(preg_match('#^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$#', App\Core\Version::repository()) === 1, 'repository must be owner/name');
});

// --------------------------------------------------------------- path handling

test('UpdatePackage rejects directory traversal entries', static function (): void {
    foreach (['../../etc/passwd', 'app/../../evil.php', '/etc/passwd', 'C:/windows/system32.php', "app/\0evil.php"] as $bad) {
        ok(App\Services\UpdatePackage::pathProblem($bad) !== null, 'should reject: ' . $bad);
    }
    foreach (['app/Core/View.php', 'resources/views/home/index.php', 'version.json'] as $good) {
        same(null, App\Services\UpdatePackage::pathProblem($good), 'should accept: ' . $good);
    }
});

test('UpdatePackage flags backslash archives', static function (): void {
    ok(App\Services\UpdatePackage::pathProblem('app\\Core\\View.php') !== null, 'backslash separators must be rejected');
});

test('UpdatePackage protects configuration, storage and uploads', static function (): void {
    foreach (['config/config.php', 'storage/installed.lock', 'storage/backups/x.sql', 'public/uploads/photo.jpg', 'storage/logs/app.log'] as $path) {
        ok(App\Services\UpdatePackage::isProtected($path), 'must be protected: ' . $path);
        ok(!App\Services\UpdatePackage::isInstallable($path), 'must not be installable: ' . $path);
    }
    foreach (['app/Core/View.php', 'public/assets/css/site.css', 'version.json', 'database/migrations/0003_software_updates.sql'] as $path) {
        ok(!App\Services\UpdatePackage::isProtected($path), 'must not be protected: ' . $path);
        ok(App\Services\UpdatePackage::isInstallable($path), 'must be installable: ' . $path);
    }
});

test('UpdatePackage refuses arbitrary root files', static function (): void {
    ok(!App\Services\UpdatePackage::isInstallable('evil.php'), 'a new root PHP file must not be installable');
    ok(App\Services\UpdatePackage::isInstallable('.htaccess'), 'the root .htaccess is a known file');
});

test('UpdatePackage detects the archive wrapper folder', static function (): void {
    same('', App\Services\UpdatePackage::detectRootPrefix(['version.json', 'app/bootstrap.php']), 'root archive');
    same('Nexuzy-Booking', App\Services\UpdatePackage::detectRootPrefix(['Nexuzy-Booking/version.json', 'Nexuzy-Booking/app/bootstrap.php']), 'wrapped archive');
    same(null, App\Services\UpdatePackage::detectRootPrefix(['a/version.json', 'b/version.json']), 'ambiguous archive');
    same('app/Core/View.php', App\Services\UpdatePackage::relativeName('Nexuzy-Booking/app/Core/View.php', 'Nexuzy-Booking'), 'wrapped relative path');
    same(null, App\Services\UpdatePackage::relativeName('Other/app/Core/View.php', 'Nexuzy-Booking'), 'entry outside the wrapper');
});

test('UpdatePackage parses SHA256SUMS entries', static function (): void {
    $sums = str_repeat('a', 64) . "  Nexuzy-Booking-v1.0.1-cpanel.zip\n"
        . str_repeat('b', 64) . " *Nexuzy-Booking-v1.0.1-source.zip\n";
    same(str_repeat('a', 64), App\Services\UpdateService::checksumFor($sums, 'Nexuzy-Booking-v1.0.1-cpanel.zip'), 'checksum lookup');
    same(str_repeat('b', 64), App\Services\UpdateService::checksumFor($sums, 'Nexuzy-Booking-v1.0.1-source.zip'), 'checksum lookup with star');
    same(null, App\Services\UpdateService::checksumFor($sums, 'other.zip'), 'unknown asset has no checksum');
});

test('GitHub asset SHA-256 digest is recognized without a sums attachment', static function (): void {
    $digest = str_repeat('a', 64);
    $asset = ['name' => 'Nexuzy-Booking-v1.1.1-cpanel.zip', 'digest' => 'sha256:' . $digest];
    $published = strtolower((string) ($asset['digest'] ?? ''));
    $matched = preg_match('/^sha256:([0-9a-f]{64})$/', $published, $match) === 1 ? $match[1] : null;
    same($digest, $matched, 'GitHub SHA-256 digest is parsed');
});

// ------------------------------------------------------------------ inspection

test('UpdatePackage accepts a complete, verified package', static function () use ($requiredPack): void {
    $zip = make_zip($requiredPack() + ['app/Core/Extra.php' => '<?php'], valid_manifest());
    try {
        $result = App\Services\UpdatePackage::inspect($zip);
        ok($result['ok'], 'valid package rejected: ' . ($result['error'] ?? ''));
        same('1.0.1', $result['meta']['version'], 'manifest version');
        ok(in_array('app/Core/Extra.php', $result['files'], true), 'payload file listed');
        ok(!in_array('version.json', $result['skipped'], true), 'version.json is installable');
    } finally {
        @unlink($zip);
    }
});

test('UpdatePackage accepts a package wrapped in one folder', static function () use ($requiredPack): void {
    $entries = [];
    foreach ($requiredPack() as $name => $content) {
        $entries['Nexuzy-Booking/' . $name] = $content;
    }
    $zip = make_zip(['Nexuzy-Booking/version.json' => valid_manifest()] + $entries);
    try {
        $result = App\Services\UpdatePackage::inspect($zip);
        ok($result['ok'], 'wrapped package rejected: ' . ($result['error'] ?? ''));
        same('Nexuzy-Booking', $result['top_folder'], 'wrapper detected');
    } finally {
        @unlink($zip);
    }
});

test('UpdatePackage rejects a package with no manifest', static function () use ($requiredPack): void {
    $zip = make_zip($requiredPack());
    try {
        $result = App\Services\UpdatePackage::inspect($zip);
        ok(!$result['ok'], 'a package without version.json must be rejected');
    } finally {
        @unlink($zip);
    }
});

test('UpdatePackage rejects a foreign product manifest', static function () use ($requiredPack): void {
    $zip = make_zip($requiredPack(), valid_manifest(['product' => 'Something Else']));
    try {
        ok(!App\Services\UpdatePackage::inspect($zip)['ok'], 'foreign product must be rejected');
    } finally {
        @unlink($zip);
    }
});

test('UpdatePackage rejects traversal inside a real archive', static function () use ($requiredPack): void {
    $zip = make_zip(['../../evil.php' => '<?php'] + $requiredPack(), valid_manifest());
    try {
        $result = App\Services\UpdatePackage::inspect($zip);
        ok(!$result['ok'], 'traversal entry must be rejected');
    } finally {
        @unlink($zip);
    }
});

test('UpdatePackage rejects an incomplete package', static function (): void {
    $zip = make_zip(['app/bootstrap.php' => '<?php'], valid_manifest());
    try {
        $result = App\Services\UpdatePackage::inspect($zip);
        ok(!$result['ok'], 'a package missing required files must be rejected');
        ok(str_contains((string) ($result['error'] ?? ''), 'incomplete'), 'error should mention incompleteness');
    } finally {
        @unlink($zip);
    }
});

test('UpdatePackage skips protected paths while keeping the rest', static function () use ($requiredPack): void {
    $zip = make_zip([
        'config/config.php' => '<?php return [];',
        'public/uploads/hotel.jpg' => 'x',
        'storage/logs/app.log' => 'x',
    ] + $requiredPack(), valid_manifest());
    try {
        $result = App\Services\UpdatePackage::inspect($zip);
        ok($result['ok'], 'package with protected entries should still be accepted');
        foreach (['config/config.php', 'public/uploads/hotel.jpg', 'storage/logs/app.log'] as $protected) {
            ok(!in_array($protected, $result['files'], true), 'protected file must not be installable: ' . $protected);
            ok(in_array($protected, $result['skipped'], true), 'protected file must be reported as skipped: ' . $protected);
        }
    } finally {
        @unlink($zip);
    }
});

test('UpdatePackage extraction never writes protected paths', static function () use ($requiredPack): void {
    $zip = make_zip([
        'app/Core/New.php' => '<?php // new',
        'config/config.php' => '<?php return ["app" => ["key" => "hacked"]];',
    ] + $requiredPack(), valid_manifest());
    $dir = sys_get_temp_dir() . '/nxb-extract-' . bin2hex(random_bytes(4));
    try {
        $inspection = App\Services\UpdatePackage::inspect($zip);
        ok($inspection['ok'], 'package should validate');
        $result = App\Services\UpdatePackage::extract($zip, $dir, $inspection['files'], (string) ($inspection['top_folder'] ?? ''));
        ok($result['ok'], 'extraction failed: ' . ($result['error'] ?? ''));
        ok(is_file($dir . '/app/Core/New.php'), 'installable file extracted');
        ok(!is_file($dir . '/config/config.php'), 'protected config must never be extracted');
    } finally {
        @unlink($zip);
        App\Services\UpdateService::removeDirectory($dir);
    }
});

// ---------------------------------------------------------------- download URLs

test('GitHubClient refuses non-HTTPS and non-GitHub download URLs', static function (): void {
    $client = new App\Services\GitHubClient();
    $target = sys_get_temp_dir() . '/nxb-dl-' . bin2hex(random_bytes(4)) . '.zip';

    $http = $client->download('http://github.com/david0154/nexuzy-booking/releases/download/v1/x.zip', $target);
    ok(!$http['ok'], 'plain HTTP must be refused');

    $foreign = $client->download('https://evil.example.com/payload.zip', $target);
    ok(!$foreign['ok'], 'a non-GitHub host must be refused');

    $schemeRelative = $client->download('//evil.example.com/x.zip', $target);
    ok(!$schemeRelative['ok'], 'a scheme-relative URL must be refused');
    @unlink($target);
});

// -------------------------------------------------------------- compatibility

test('UpdateService rejects a package that requires a newer PHP', static function (): void {
    $result = App\Services\UpdateService::compatibility([
        'product' => 'Nexuzy Booking',
        'version' => '99.0.0',
        'minimum_php' => '99.0',
    ]);
    ok(!$result['ok'], 'a package requiring a newer PHP must be rejected');
});

test('UpdateService rejects a downgrade', static function (): void {
    $installed = App\Core\Version::current();
    $result = App\Services\UpdateService::compatibility([
        'product' => 'Nexuzy Booking',
        'version' => '0.0.1',
        'minimum_php' => '8.2',
    ]);
    ok(!$result['ok'], 'a downgrade from ' . $installed . ' must be rejected');
});

test('UpdateService accepts a compatible newer package', static function (): void {
    // Derived from the manifest so the test keeps working after every version bump.
    $installed = App\Core\Version::current();
    $parts = explode('.', $installed);
    $newer = ((int) $parts[0] + 1) . '.0.0';
    $result = App\Services\UpdateService::compatibility([
        'product' => 'Nexuzy Booking',
        'version' => $newer,
        'minimum_php' => '8.2',
    ]);
    ok($result['ok'], 'a compatible package (' . $newer . ' over ' . $installed . ') must be accepted: ' . $result['message']);
});

test('UpdateService rejects a package for another product', static function (): void {
    $result = App\Services\UpdateService::compatibility([
        'product' => 'Nexuzy PMS',
        'version' => '1.0.1',
        'minimum_php' => '8.2',
    ]);
    ok(!$result['ok'], 'another product must be rejected');
});

// -------------------------------------------------------------- global safety

test('Updater state directory stays inside storage', static function (): void {
    $dir = App\Services\UpdateService::dir();
    $root = rtrim(str_replace('\\', '/', NXB_STORAGE), '/') . '/';
    ok(str_starts_with(str_replace('\\', '/', $dir) . '/', $root), 'updates must live under storage/');
    same(NXB_STORAGE . '/maintenance.lock', App\Services\UpdateService::maintenanceFile(), 'maintenance marker path');
});

test('Release builder refuses to package a live configuration', static function (): void {
    $script = (string) file_get_contents(NXB_ROOT . '/tools/build-release.php');
    ok(str_contains($script, "'config/config.php'"), 'the packager must explicitly exclude config/config.php');
    ok(str_contains($script, "strpos(\$n, '\\\\') !== false"), 'the packager must reject backslash entries');
});

// ------------------------------------------------------------------ run them

test('Totp matches the RFC 6238 test vectors', static function (): void {
    $secret = App\Core\Totp::base32Encode('12345678901234567890');
    same('GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ', $secret, 'SHA1 test key should encode to the RFC base32 form');
    same('94287082', App\Core\Totp::code($secret, 1, 8), 'RFC vector at 59s');
    same('07081804', App\Core\Totp::code($secret, 37037036, 8), 'RFC vector at 1111111109s');
    same('89005924', App\Core\Totp::code($secret, 41152263, 8), 'RFC vector at 1234567890s');
});

test('Totp verifies the current code and rejects wrong ones', static function (): void {
    $secret = App\Core\Totp::generateSecret();
    $now = time();
    ok(Totp::verify($secret, App\Core\Totp::code($secret, intdiv($now, 30)), $now), 'current code must verify');
    ok(Totp::verify($secret, App\Core\Totp::code($secret, intdiv($now, 30) - 1), $now), 'one step of clock drift is tolerated');
    ok(!Totp::verify($secret, '000000', $now) || App\Core\Totp::code($secret, intdiv($now, 30)) === '000000', 'a wrong code must not verify');
    ok(!Totp::verify($secret, '12345', $now), 'short codes are rejected');
    ok(!Totp::verify($secret, '', $now), 'empty codes are rejected');
    $formatted = implode(' ', str_split(Totp::code($secret, intdiv($now, 30)), 3));
    ok(Totp::verify($secret, $formatted, $now), 'codes typed with spaces are accepted');
});

test('Totp secrets round-trip through base32', static function (): void {
    $raw = random_bytes(20);
    same($raw, App\Core\Totp::base32Decode(Totp::base32Encode($raw)), 'base32 must be lossless');
    same('', App\Core\Totp::base32Decode('!!!!'), 'invalid base32 decodes to nothing');
    ok(preg_match('/^[0-9A-F]{4}(-[0-9A-F]{4}){3}$/', App\Core\Totp::recoveryCodes(1)[0]) === 1, 'recovery codes look like XXXX-XXXX-XXXX-XXXX');
});

test('Recovery codes are hashed case- and separator-insensitively', static function (): void {
    same(Totp::hashRecoveryCode('abcd-ef01-2345'), App\Core\Totp::hashRecoveryCode('ABCD EF01 2345'), 'the same code typed differently must hash alike');
    ok(Totp::hashRecoveryCode('aaaa-bbbb') !== App\Core\Totp::hashRecoveryCode('aaaa-bbbc'), 'different codes must differ');
    $codes = App\Core\Totp::recoveryCodes(8);
    same(8, count($codes), 'eight recovery codes are generated');
    same(count($codes), count(array_unique($codes)), 'recovery codes must be unique');
});

test('Razorpay receives the contact as digits only', static function (): void {
    same('+919876543210', App\Services\PaymentService::razorpayContact('+91 98765 43210'), 'spaces and the country code must be normalised');
    same('9876543210', App\Services\PaymentService::razorpayContact('98765-43210'), 'dashes must be stripped');
    same('9876543210', App\Services\PaymentService::razorpayContact('(0) 98765 43210'), 'brackets and the trunk zero are stripped');
    same('', App\Services\PaymentService::razorpayContact('12345'), 'a number too short to be real is left out instead of sent');
});

test('AI service builds OpenAI-compatible endpoints for providers and custom URLs', static function (): void {
    same(
        'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions',
        App\Services\AiService::endpointFor(App\Services\AiService::PROVIDERS['gemini']['base']),
        'Gemini uses the OpenAI-compatible chat endpoint'
    );
    same(
        'https://api.openai.com/v1/chat/completions',
        App\Services\AiService::endpointFor(App\Services\AiService::PROVIDERS['openai']['base']),
        'OpenAI endpoint'
    );
    same(
        'https://api.groq.com/openai/v1/chat/completions',
        App\Services\AiService::endpointFor(App\Services\AiService::PROVIDERS['groq']['base']),
        'Groq endpoint'
    );
    same(
        'https://example.com/v1',
        App\Services\AiService::sanitizeBaseUrl(' https://example.com/v1/ '),
        'HTTPS custom base URL is accepted'
    );
    same(
        'https://example.com/v1/chat/completions',
        App\Services\AiService::endpointFor('https://example.com/v1'),
        'custom base URL endpoint'
    );
    same(
        'http://localhost:11434/v1',
        App\Services\AiService::sanitizeBaseUrl('http://localhost:11434/v1/'),
        'local Ollama URL is accepted'
    );
    same('', App\Services\AiService::sanitizeBaseUrl('javascript:alert(1)'), 'unsafe custom URL is rejected');
    same('', App\Services\AiService::sanitizeBaseUrl('http://evil.example.com/v1'), 'remote plain HTTP is rejected');
    ok(!in_array('gemini-4-carbon', array_column(App\Services\AiService::PROVIDERS, 'model'), true), 'the old invalid model is gone');
    same('gemini-2.5-flash', App\Services\AiService::defaultModelFor('gemini'), 'Gemini default model is valid');
});

test('On-site PHP support bot replies without an API key', static function (): void {
    $hello = App\Services\SupportBotService::reply('Hello');
    ok(stripos($hello, 'welcome') !== false, 'greeting gets a welcome reply');
    $contact = App\Services\SupportBotService::reply('What is your phone number?');
    ok(stripos($contact, 'contact') !== false || stripos($contact, 'phone') !== false, 'contact question gets contact guidance');
    $unknown = App\Services\SupportBotService::reply('xyzzy nonsense question');
    ok(stripos($unknown, 'contact') !== false || stripos($unknown, 'hotel team') !== false, 'unknown question points to the hotel team');
    $source = (string) file_get_contents(NXB_ROOT . '/resources/views/layouts/public.php');
    ok(strpos($source, '<?php if ($aiEnabled): ?>\n            <form') === false, 'support chat form is shown even when external AI is off');
    $controller = (string) file_get_contents(NXB_ROOT . '/app/Controllers/AiController.php');
    ok(str_contains($controller, 'SupportBotService::reply'), 'AI controller falls back to the local support bot');
    ok(str_contains($source, 'supportChatEnabled'), 'support chat has an on/off switch in the public layout');
    ok(str_contains($controller, 'AiService::chatEnabled()'), 'AI endpoint rejects requests when support chat is off');
});

test('Legal policy pages use Indian law and hotel placeholders', static function (): void {
    $pages = App\Services\PolicyService::defaultPages();
    same(7, count($pages), 'seven policy pages are provided');
    foreach (App\Services\PolicyService::slugs() as $slug) {
        ok(isset($pages[$slug]), 'missing policy template: ' . $slug);
        ok(str_contains($pages[$slug]['content'], '{{hotel_name}}'), $slug . ' uses the hotel name placeholder');
    }
    ok(str_contains($pages['privacy']['content'], 'Digital Personal Data Protection Act, 2023'), 'privacy policy names the DPDP Act');
    ok(str_contains($pages['privacy']['content'], 'Grievance Officer'), 'privacy policy has a Grievance Officer section');
    ok(str_contains($pages['terms']['content'], 'Information Technology Act, 2000'), 'terms refer to the IT Act');
    ok(str_contains($pages['terms']['content'], 'Consumer Protection Act, 2019'), 'terms keep consumer rights');
    ok(str_contains($pages['cookie']['content'], 'local storage'), 'cookie policy explains technical storage');
    ok(str_contains($pages['cookie']['content'], 'Razorpay'), 'cookie policy covers payment gateway cookies');
    ok(str_contains($pages['refund']['content'], '5 to 7 working days'), 'refund policy gives a timeline');
    $rendered = App\Services\PolicyService::render('{{hotel_name}} at {{hotel_address}}, {{hotel_city}}', [
        'name' => 'Demo Grand',
        'legal_name' => 'Demo Hospitality Pvt Ltd',
        'address_line1' => '12 MG Road',
        'city' => 'Pune',
        'state' => 'Maharashtra',
        'phone' => '020-12345678',
        'email' => 'stay@example.com',
        'checkin_time' => '14:00',
        'checkout_time' => '11:00',
    ]);
    ok(str_contains($rendered, 'Demo Grand at 12 MG Road, Pune'), 'placeholders render hotel values');
    ok(!str_contains($rendered, '{{'), 'placeholders are replaced');
    $routes = (string) file_get_contents(NXB_ROOT . '/routes/web.php');
    ok(!str_contains($routes, '$slugArg = null'), 'policy routes no longer pass a null slug argument');
    ok(str_contains($routes, 'page($request, $slug)'), 'policy routes capture their own slug');
});

test('Google Maps reviews parse Places API responses', static function (): void {
    $sample = [
        'displayName' => ['text' => 'Demo Grand'],
        'rating' => 4.6,
        'userRatingCount' => 120,
        'googleMapsUri' => 'https://maps.google.com/?cid=123',
        'reviews' => [
            [
                'rating' => 5,
                'text' => ['text' => 'Great stay and helpful staff.'],
                'relativePublishTimeDescription' => '2 weeks ago',
                'publishTime' => '2026-12-01T10:00:00Z',
                'authorAttribution' => ['displayName' => 'Asha', 'photoUri' => 'https://example.com/a.jpg'],
            ],
            [
                'rating' => 4,
                'text' => ['text' => 'Clean rooms.'],
                'relativePublishTimeDescription' => 'a month ago',
                'authorAttribution' => ['displayName' => 'Ravi'],
            ],
            ['rating' => 0, 'text' => ['text' => 'Invalid rating should be skipped']],
        ],
    ];
    $result = App\Services\GoogleReviewsService::normalizeResponse($sample, 'ChIJ123', 5);
    ok($result['ok'], 'response is marked ok');
    same('Demo Grand', $result['place_name'], 'place name');
    same(4.6, $result['rating'], 'rating');
    same(120, $result['total'], 'review count');
    same(2, count($result['reviews']), 'invalid review is skipped');
    same('Asha', $result['reviews'][0]['author'], 'author name');
    same(5, $result['reviews'][0]['rating'], 'review rating');
    same('Google', $result['reviews'][0]['source'], 'source label');
    same(1, count(App\Services\GoogleReviewsService::normalizeResponse($sample, 'ChIJ123', 1)['reviews']), 'limit is respected');
});

test('Admin settings tabs show one section and section images are editable', static function (): void {
    $view = (string) file_get_contents(NXB_ROOT . '/resources/views/admin/settings/index.php');
    ok(str_contains($view, 'data-settings-tabs'), 'settings tabs are marked for the tab script');
    ok(str_contains($view, 'card.hidden = !on'), 'only the selected settings card is visible');
    ok(str_contains($view, 'id="google-reviews"'), 'Google reviews settings card exists');
    ok(str_contains($view, 'name="lobby_image"'), 'lobby image can be uploaded from admin');
    ok(str_contains($view, 'name="restaurant_image"'), 'restaurant image can be uploaded from admin');
    ok(str_contains($view, 'name="seo_keywords"'), 'SEO keywords field exists');
    ok(str_contains($view, 'admin/settings/policies/generate'), 'legal pages can be refreshed from admin');
    $css = (string) file_get_contents(NXB_ROOT . '/public/assets/css/admin.css');
    ok(str_contains($css, '.settings-tabs'), 'settings tabs have dedicated styles');
    $controller = (string) file_get_contents(NXB_ROOT . '/app/Controllers/Admin/SettingController.php');
    ok(str_contains($controller, "'lobby_image'") && str_contains($controller, "'restaurant_image'"), 'branding saves section images');
    ok(str_contains($controller, 'generatePolicies') && str_contains($controller, 'googleReviews'), 'new admin actions exist');
    $home = (string) file_get_contents(NXB_ROOT . '/resources/views/home/index.php');
    ok(str_contains($home, "setting('lobby_image'") && str_contains($home, "setting('restaurant_image'"), 'home uses admin-managed images');
    $reviewsView = (string) file_get_contents(NXB_ROOT . '/resources/views/content/reviews.php');
    ok(str_contains($reviewsView, 'Reviews from Google') && str_contains($reviewsView, 'googleMapsUrl'), 'reviews page shows Google reviews');
    $layout = (string) file_get_contents(NXB_ROOT . '/resources/views/layouts/public.php');
    ok(str_contains($layout, 'name="keywords"') && str_contains($layout, 'aggregateRating'), 'layout outputs keywords and rating schema');
    $homeController = (string) file_get_contents(NXB_ROOT . '/app/Controllers/HomeController.php');
    ok(str_contains($homeController, 'GoogleReviewsService::reviews'), 'homepage includes Google reviews');
});

test('Children are checked against child capacity, not adult beds', static function (): void {
    $room = ['max_occupancy' => 2, 'adult_capacity' => 2, 'child_capacity' => 1];
    $ok = App\Services\BookingService::occupancyCheck($room, 1, 2, 1);
    ok($ok['fits'] === true, '2 adults and 1 child must fit a 2 adult + 1 child room');
    same(2, $ok['adults_capacity'], 'adult capacity');
    same(1, $ok['children_capacity'], 'child capacity');
    same(3, $ok['total_capacity'], 'total sleeping capacity');
    ok(App\Services\BookingService::occupancyCheck($room, 1, 3, 0)['fits'] === false, '3 adults must not fit');
    ok(App\Services\BookingService::occupancyCheck($room, 1, 2, 2)['fits'] === false, '2 adults and 2 children must not fit');
    ok(App\Services\BookingService::occupancyCheck($room, 2, 4, 2)['fits'] === true, 'two rooms double the capacity');
    ok(App\Services\BookingService::occupancyCheck($room, 1, 1, 0)['fits'] === true, '1 adult fits');
    $noChildren = ['max_occupancy' => 2, 'adult_capacity' => 2, 'child_capacity' => 0];
    ok(App\Services\BookingService::occupancyCheck($noChildren, 1, 2, 1)['fits'] === false, 'a room with no child beds rejects a child');
    $large = ['max_occupancy' => 4, 'adult_capacity' => 2, 'child_capacity' => 1];
    ok(App\Services\BookingService::occupancyCheck($large, 1, 2, 2)['fits'] === true, 'max_occupancy above adult count allows more children');
    $service = (string) file_get_contents(NXB_ROOT . '/app/Services/BookingService.php');
    ok(str_contains($service, 'occupancyCheck($roomType, $rooms, $adults, $children)'), 'booking create uses the shared occupancy check');
    $availability = (string) file_get_contents(NXB_ROOT . '/app/Services/AvailabilityService.php');
    ok(str_contains($availability, 'BookingService::occupancyCheck($roomType, $rooms, $adults, $children)'), 'room search uses the shared occupancy check');
});

test('Checkout asks for address and shows adults and children', static function (): void {
    $view = (string) file_get_contents(NXB_ROOT . '/resources/views/booking/checkout.php');
    ok(str_contains($view, 'name="guest_address"'), 'checkout asks for the guest address');
    ok(str_contains($view, 'name="guest_city"'), 'checkout asks for the guest city');
    ok(str_contains($view, 'name="guest_email"') && str_contains($view, 'name="guest_phone"') && str_contains($view, 'name="guest_name"'), 'checkout asks for name, email and mobile');
    ok(str_contains($view, 'data-guest-count-form') && str_contains($view, 'name="adults"') && str_contains($view, 'name="children"') && str_contains($view, 'name="rooms"'), 'checkout shows adults, children and rooms');
    ok(str_contains($view, 'checkout-steps'), 'checkout shows the booking steps');
    ok(str_contains($view, 'guest_address') && str_contains($view, 'required'), 'address is required');
    $controller = (string) file_get_contents(NXB_ROOT . '/app/Controllers/BookingController.php');
    ok(str_contains($controller, "'guest_address' => 'required|min:5|max:255'"), 'address is validated on save');
    ok(str_contains($controller, 'BookingService::occupancyCheck'), 'checkout checks guest capacity');
    $service = (string) file_get_contents(NXB_ROOT . '/app/Services/BookingService.php');
    ok(str_contains($service, "\$errors['guest_address']"), 'booking service also validates the address');
    $show = (string) file_get_contents(NXB_ROOT . '/resources/views/booking/show.php');
    ok(str_contains($show, "guest_address"), 'booking page shows the address');
    $js = (string) file_get_contents(NXB_ROOT . '/public/assets/js/site.js');
    ok(str_contains($js, 'data-guest-count-form'), 'guest count change refreshes the checkout');
    ok(str_contains($js, 'data-book-submit'), 'submit button is guarded against double clicks');
    $css = (string) file_get_contents(NXB_ROOT . '/public/assets/css/site.css');
    ok(str_contains($css, '.checkout-steps'), 'booking steps have styles');
    ok(str_contains($css, '.guest-count-form'), 'guest count box has styles');
    ok(str_contains($css, 'min-height: 44px') && str_contains($css, 'font-size: 16px'), 'mobile tap targets and input zoom fix are present');
    ok(str_contains($css, '@media (max-width: 480px)'), 'small phone layout is present');
});

test('Disabled Razorpay checkout is reserve-only and shows the full hotel amount', static function (): void {
    $controller = (string) file_get_contents(NXB_ROOT . '/app/Controllers/BookingController.php');
    $service = (string) file_get_contents(NXB_ROOT . '/app/Services/BookingService.php');
    $checkout = (string) file_get_contents(NXB_ROOT . '/resources/views/booking/checkout.php');
    $show = (string) file_get_contents(NXB_ROOT . '/resources/views/booking/show.php');

    same(['reserve'], App\Services\BookingService::availableMethods(true, false), 'disabled Razorpay offers only reserve');
    same(['full', 'advance', 'reserve'], App\Services\BookingService::availableMethods(true, true), 'enabled Razorpay offers all three methods');
    same(['reserve'], App\Services\BookingService::availableMethods(false, true), 'unsellable stay cannot use online payment');
    ok(!App\Services\BookingService::methodAvailable('full', false), 'full is rejected when Razorpay is disabled');
    ok(!App\Services\BookingService::methodAvailable('advance', false), 'advance is rejected when Razorpay is disabled');
    ok(App\Services\BookingService::methodAvailable('reserve', false), 'reserve is accepted when Razorpay is disabled');
    ok(!App\Services\BookingService::methodAvailable('other', true), 'unknown methods are rejected');
    ok(App\Services\BookingService::methodAvailable('full', true) && App\Services\BookingService::methodAvailable('advance', true), 'online methods work when Razorpay is enabled');

    $quote = ['total' => 3675.0, 'advance' => 1102.5, 'balance' => 2572.5];
    $reserve = App\Services\BookingService::paymentFields('reserve', $quote, false);
    same(3675.0, $reserve['total_amount'], 'reserve total is the full booking total');
    same(0.0, $reserve['advance_amount'], 'reserve advance amount is zero');
    same(0.0, $reserve['paid_amount'], 'reserve paid amount is zero');
    same(3675.0, $reserve['balance_amount'], 'reserve balance equals the full total');
    same('UNPAID', $reserve['payment_status'], 'reserve booking is UNPAID');
    same('reserve', $reserve['booking_method'], 'booking method is reserve');

    foreach (['full', 'advance'] as $blocked) {
        $thrown = false;
        try {
            App\Services\BookingService::paymentFields($blocked, $quote, false);
        } catch (App\Support\ValidationException $e) {
            $thrown = true;
            ok(str_contains($e->getMessage(), 'Online payments are unavailable'), 'disabled online method returns a validation error');
        }
        ok($thrown, $blocked . ' submission is rejected when Razorpay is disabled');
    }

    $advance = App\Services\BookingService::paymentFields('advance', $quote, true);
    same(1102.5, $advance['advance_amount'], 'enabled advance uses the configured advance amount');
    same(3675.0, $advance['balance_amount'], 'advance booking keeps the full balance until paid');
    same('UNPAID', $advance['payment_status'], 'new advance booking is UNPAID');
    $full = App\Services\BookingService::paymentFields('full', $quote, true);
    same(3675.0, $full['advance_amount'], 'enabled full payment records the full payable amount');
    same(3675.0, $full['balance_amount'], 'full payment starts with the full balance');
    $enabledReserve = App\Services\BookingService::paymentFields('reserve', $quote, true);
    same(0.0, $enabledReserve['advance_amount'], 'reserve stays pay-at-hotel even when Razorpay is enabled');
    same(3675.0, $enabledReserve['balance_amount'], 'enabled reserve balance is the full total');

    $controller = (string) file_get_contents(NXB_ROOT . '/app/Controllers/BookingController.php');
    ok(str_contains($controller, 'BookingService::availableMethods($sellable, PaymentService::onlineEnabled())'), 'checkout reads the live gateway setting');
    ok(str_contains($service, 'self::methodAvailable($method, PaymentService::onlineEnabled())'), 'booking creation validates the method server-side');
    ok(str_contains($service, 'self::paymentFields($method, $quote, $onlinePaymentsEnabled)'), 'booking creation stores the computed payment fields');
    ok(!str_contains($service, "\$input['total_amount']") && !str_contains($service, "\$input['paid_amount']"), 'submitted client amounts are never trusted');
    ok(str_contains($checkout, "if (!\$razorpayEnabled)"), 'checkout has a disabled-gateway branch');
    ok(str_contains($checkout, 'Online payment required') && str_contains($checkout, 'Amount payable at hotel'), 'checkout shows hotel payment rows');
    ok(!str_contains($checkout, 'Advance option</span>') || str_contains($checkout, 'if ($razorpayEnabled)'), 'advance row is conditional');
    ok(str_contains($checkout, 'No advance payment is required through this website'), 'checkout explains reserve payment');
    ok(str_contains($show, '$canPay = $razorpayEnabled &&'), 'confirmation page hides online payment when disabled');
    ok(str_contains($show, 'Balance due</span><span><?= e(money($balance)) ?>'), 'confirmation page shows the real balance due, not just the booking total');
    ok(str_contains($show, 'Balance payable at the hotel') && str_contains($show, 'Reserve Now, Pay at the Hotel'), 'confirmation page explains the balance payable at the hotel');
});

test('Checkout UI switches between reserve-only and online payment', static function (): void {
    $room = ['id' => 1, 'name' => 'Standard Room', 'slug' => 'standard-room', 'cover_image' => null, 'ac_options' => '["ac"]', 'ac_type' => 'ac'];
    $quote = [
        'nights' => 2, 'rooms' => 1, 'ac_label' => 'AC', 'rates' => [1750.0, 1750.0], 'nightly_breakdown' => [],
        'room_total' => 3500.0, 'original_room_total' => 3500.0, 'website_adjustment' => 0.0, 'has_adjustment' => false,
        'extra_adult_total' => 0.0, 'discount' => 0.0, 'coupon_code' => null, 'tax_rate' => 5.0, 'tax' => 175.0,
        'rounding' => 0.0, 'total' => 3675.0, 'advance' => 1102.5, 'balance' => 2572.5, 'subtotal' => 3500.0, 'average_rate' => 1750.0,
    ];
    $base = [
        'room' => $room, 'quote' => $quote, 'availability' => ['known' => true, 'available' => 1],
        'sellable' => true, 'pmsOnline' => true, 'availabilityMode' => 'live', 'checkIn' => '2026-12-26', 'checkOut' => '2026-12-28',
        'adults' => 2, 'children' => 0, 'roomCount' => 1, 'old' => [], 'csrf' => 'test-token',
        'occupancy' => ['fits' => true, 'message' => ''], 'acQuotes' => ['ac' => $quote], 'selectedAc' => 'ac',
        'publicOffers' => [], 'user' => null,
    ];

    $disabled = App\Core\View::capture('booking/checkout', $base + [
        'methods' => ['reserve'], 'razorpayEnabled' => false, 'old' => ['booking_method' => 'advance'],
    ]);
    same(1, substr_count($disabled, 'name="booking_method"'), 'disabled checkout renders one booking method');
    ok(str_contains($disabled, 'name="booking_method" value="reserve"'), 'disabled checkout offers reserve');
    ok(!str_contains($disabled, 'name="booking_method" value="advance"') && !str_contains($disabled, 'name="booking_method" value="full"'), 'disabled checkout hides online methods even with a manipulated old value');
    ok(str_contains($disabled, 'Room charges</span><span>₹3,500.00'), 'room charges remain unchanged');
    ok(str_contains($disabled, 'GST 5%</span><span>₹175.00'), 'GST remains unchanged');
    ok(str_contains($disabled, 'Total booking amount</span><span>₹3,675.00'), 'total booking amount is shown');
    ok(str_contains($disabled, 'Online payment required</span><span>₹0.00'), 'online payment required is zero');
    ok(str_contains($disabled, 'Amount payable at hotel</span><span>₹3,675.00'), 'full amount is payable at hotel');
    ok(str_contains($disabled, 'No advance payment is required through this website'), 'reserve notice is shown');
    ok(!str_contains($disabled, 'Advance option</span>') && !str_contains($disabled, 'Balance at hotel</span>'), 'advance and balance split are hidden');
    ok(!str_contains($disabled, '₹1,102.50') && !str_contains($disabled, '₹2,572.50'), 'optional advance amounts are not shown');
    ok(!str_contains($disabled, "payment gateway's secure checkout") && !str_contains($disabled, 'data-method-note="advance"'), 'online payment instructions are hidden');

    $enabled = App\Core\View::capture('booking/checkout', $base + [
        'methods' => ['full', 'advance', 'reserve'], 'razorpayEnabled' => true,
    ]);
    same(3, substr_count($enabled, 'name="booking_method"'), 'enabled checkout renders all booking methods');
    ok(str_contains($enabled, 'name="booking_method" value="full"') && str_contains($enabled, 'name="booking_method" value="advance"'), 'enabled checkout offers full and advance');
    ok(str_contains($enabled, 'Advance option</span><span>₹1,102.50'), 'enabled checkout shows the configured advance');
    ok(str_contains($enabled, 'Balance at hotel</span><span>₹2,572.50'), 'enabled checkout shows the remaining balance');
    ok(str_contains($enabled, "payment gateway's secure checkout"), 'enabled checkout explains online payment');
    ok(!str_contains($enabled, 'No advance payment is required through this website'), 'enabled checkout does not show the disabled notice');
});

test('Confirmation page shows hotel payment only when Razorpay is disabled', static function (): void {
    $hotel = ['name' => 'Hotel Raj & Sonia', 'phone' => '', 'alternate_phone' => '', 'email' => '', 'whatsapp_number' => '', 'checkin_time' => '14:00', 'checkout_time' => '11:00'];
    $booking = [
        'id' => 1, 'status' => App\Support\BookingStatus::PENDING_HOTEL_CONFIRMATION, 'booking_number' => null,
        'request_reference' => 'NXB-REQ-TEST', 'pms_booking_reference' => null, 'pms_reservation_id' => null,
        'guest_name' => 'Test Guest', 'guest_email' => 'guest@example.com', 'guest_phone' => '9876543210',
        'guest_address' => '123 Main Street', 'guest_city' => 'Pune', 'check_in' => '2026-12-26', 'check_out' => '2026-12-28',
        'nights' => 2, 'adults' => 2, 'children' => 0, 'rooms' => 1, 'ac_preference' => 'ac',
        'created_at' => '2026-12-26 10:00:00', 'room_type_name' => 'Standard Room', 'room_total' => 3500.0,
        'discount_total' => 0.0, 'tax_total' => 175.0, 'total_amount' => 3675.0, 'paid_amount' => 0.0,
        'balance_amount' => 3675.0, 'refunded_amount' => 0.0, 'expires_at' => null, 'booking_source' => 'Website',
        'booking_method' => 'reserve', 'payment_status' => 'UNPAID',
    ];
    $data = [
        'hotel' => $hotel, 'booking' => $booking, 'payments' => [], 'refunds' => [], 'history' => [],
        'documents' => ['request' => 'Booking request'], 'token' => 'test-token', 'canCancel' => true,
        'csrf' => 'test-token', 'razorpayEnabled' => false,
    ];
    $disabled = App\Core\View::capture('booking/show', $data);
    ok(!str_contains($disabled, '/pay/NXB-REQ-TEST') && !str_contains($disabled, 'Pay ₹3,675.00 now'), 'disabled confirmation page has no online pay button');
    ok(str_contains($disabled, 'Online payment required</span><span>₹0.00'), 'confirmation page says no online payment is required');
    ok(str_contains($disabled, 'Balance due</span><span>₹3,675.00'), 'pending reserve shows the full balance due');
    ok(str_contains($disabled, 'Reserve Now, Pay at the Hotel'), 'pending reserve explains pay at hotel');
    ok(str_contains($disabled, 'NOT confirmed yet'), 'pending request is not described as confirmed');

    $partlyPaid = array_merge($booking, [
        'status' => App\Support\BookingStatus::PARTIALLY_PAID,
        'booking_number' => 'NXB-2026-000001',
        'paid_amount' => 1250.0,
        'balance_amount' => 2910.0,
    ]);
    $paidHtml = App\Core\View::capture('booking/show', array_merge($data, [
        'booking' => $partlyPaid, 'payments' => [[
            'paid_at' => '2026-12-30 06:26:00', 'created_at' => '2026-12-30 06:26:00', 'method' => 'upi',
            'gateway' => 'manual', 'razorpay_payment_id' => null, 'transaction_ref' => 'NXE-30122026-001',
            'status' => 'paid', 'amount' => 1250.0,
        ]], 'documents' => ['voucher' => 'Booking voucher'],
    ]));
    ok(str_contains($paidHtml, 'Paid</span><span>₹1,250.00'), 'confirmed page shows the recorded advance');
    ok(str_contains($paidHtml, 'Balance due</span><span>₹2,910.00'), 'confirmed page shows the reduced balance due');
    ok(str_contains($paidHtml, 'Your advance payment is recorded above'), 'confirmed page explains the remaining hotel balance');
    ok(!str_contains($paidHtml, 'Balance due</span><span>₹4,160.00'), 'confirmed page does not repeat the full total as balance due');

    $confirmed = array_merge($booking, [
        'status' => App\Support\BookingStatus::CONFIRMED,
        'booking_number' => 'NXB-2026-000001',
    ]);
    $enabled = App\Core\View::capture('booking/show', array_merge($data, [
        'booking' => $confirmed, 'documents' => ['voucher' => 'Booking voucher'], 'razorpayEnabled' => true,
    ]));
    ok(str_contains($enabled, 'Pay ₹3,675.00 now'), 'enabled confirmation page can still offer payment for an eligible booking');
});

test('Payment endpoints keep Razorpay disabled server-side', static function (): void {
    $controller = (string) file_get_contents(NXB_ROOT . '/app/Controllers/PaymentController.php');
    $service = (string) file_get_contents(NXB_ROOT . '/app/Services/PaymentService.php');
    ok(str_contains($controller, 'if (!PaymentService::onlineEnabled())'), 'payment order endpoint checks enabled gateways');
    ok(str_contains($service, 'self::availableGateways()') && str_contains($service, 'Online payment is not available'), 'payment service checks enabled gateways');
    ok(str_contains($service, 'Online payment is not available'), 'disabled order creation returns a validation error');
});

test('Cashfree and Paytm gateways are secure and configurable', static function (): void {
    $cashfree = (string) file_get_contents(NXB_ROOT . '/app/Services/CashfreeService.php');
    $paytm = (string) file_get_contents(NXB_ROOT . '/app/Services/PaytmService.php');
    ok(str_contains($cashfree, 'sandbox.cashfree.com/pg') && str_contains($cashfree, 'api.cashfree.com/pg'), 'Cashfree sandbox and live hosts');
    ok(str_contains($cashfree, 'x-client-secret: ') && str_contains($cashfree, 'CURLOPT_SSL_VERIFYPEER => true'), 'Cashfree secret key stays server-side with TLS verification');
    ok(str_contains($cashfree, 'order_status') && str_contains($cashfree, "'PAID'"), 'Cashfree payment is confirmed by order status PAID');
    ok(str_contains($cashfree, "hash_hmac('sha256'"), 'Cashfree webhook uses HMAC-SHA256');

    $payload = ['orderId' => 'NXB-1-abc', 'amount' => '100.00', 'mid' => 'TESTMID', 'flag' => 'null', 'currency' => 'INR'];
    $key = 'test_merchant_key_123';
    if (function_exists('openssl_encrypt')) {
        $signature = App\Services\PaytmService::generateSignature($payload, $key);
        ok($signature !== '' && App\Services\PaytmService::verifySignature($payload, $key, $signature), 'Paytm checksum roundtrip verifies');
        ok(!App\Services\PaytmService::verifySignature(['orderId' => 'NXB-2-xyz'] + $payload, $key, $signature), 'Paytm checksum rejects a changed payload');
        ok(!App\Services\PaytmService::verifySignature($payload, 'other_key_456', $signature), 'Paytm checksum rejects a wrong key');
    } else {
        ok(method_exists(App\Services\PaytmService::class, 'generateSignature') && method_exists(App\Services\PaytmService::class, 'verifySignature'), 'Paytm checksum methods exist (OpenSSL is off on this machine, roundtrip runs on the server)');
        ok(str_contains($paytm, "openssl_encrypt(\$input, 'AES-128-CBC'"), 'Paytm checksum uses AES-128-CBC');
        ok(str_contains($paytm, "hash('sha256'"), 'Paytm checksum uses SHA-256');
    }
    ok(str_contains($paytm, 'securegw-stage.paytm.in') && str_contains($paytm, 'securegw.paytm.in'), 'Paytm staging and live hosts');
    ok(str_contains($paytm, 'TXN_SUCCESS') && str_contains($paytm, '/v3/order/status'), 'Paytm payment is confirmed with the status API');
    ok(str_contains($paytm, 'CURLOPT_SSL_VERIFYPEER => true'), 'Paytm requests verify TLS');

    $migration = (string) file_get_contents(NXB_ROOT . '/database/migrations/0012_payment_gateways.sql');
    ok(str_contains($migration, 'MODIFY COLUMN gateway VARCHAR(40)'), 'migration widens payments.gateway');
    $routes = (string) file_get_contents(NXB_ROOT . '/routes/web.php');
    ok(str_contains($routes, '/webhooks/cashfree') && str_contains($routes, '/pay/{ref}/return'), 'Cashfree webhook and return routes exist');
    $payment = (string) file_get_contents(NXB_ROOT . '/app/Controllers/PaymentController.php');
    ok(str_contains($payment, 'function return(') && str_contains($payment, 'CashfreeService::verifyPaymentForBooking') === false, 'gateway return verifies server-side through the service');
    $settings = (string) file_get_contents(NXB_ROOT . '/app/Controllers/Admin/SettingController.php');
    ok(str_contains($settings, 'function toggleCashfree') && str_contains($settings, 'function togglePaytm'), 'admin can switch Cashfree and Paytm on and off');
    ok(str_contains($settings, "'cashfree_secret_key'") && str_contains($settings, "'paytm_merchant_key'") && substr_count($settings, 'Crypto::encrypt(') >= 5, 'gateway secrets are stored encrypted');
    $updater = (string) file_get_contents(NXB_ROOT . '/app/Services/UpdateService.php');
    ok(str_contains($updater, "str_contains(\$lower, 'booking')") && str_contains($updater, 'findBookingRelease'), 'updater only picks Nexuzy Booking packages and finds the newest usable release');
    ok(str_contains($updater, 'function pickAsset(array $release, string $version): ?array'), 'asset picker is unchanged in signature');
});

test('Admin can add custom CSS design for the public website', static function (): void {
    $controller = (string) file_get_contents(NXB_ROOT . '/app/Controllers/Admin/SettingController.php');
    ok(str_contains($controller, 'function customCss'), 'custom CSS action exists');
    ok(str_contains($controller, 'function cleanCustomCss'), 'custom CSS sanitizer exists');
    ok(str_contains($controller, "Settings::set('custom_css'"), 'custom CSS setting is saved');
    ok(str_contains($controller, 'Auth::isAdmin()'), 'only an administrator can save custom CSS');
    $clean = App\Controllers\Admin\SettingController::cleanCustomCss(":root{--teal:red}</style><script>alert(1)</script>\n@import url(evil.css);\nbody{background:url(javascript:alert(1))}");
    ok(stripos($clean, '</style') === false, 'closing style tag is removed');
    ok(stripos($clean, '<script') === false, 'script tag is removed');
    ok(stripos($clean, '@import') === false, '@import is removed');
    ok(stripos($clean, 'javascript:') === false, 'javascript URL is removed');
    ok(str_contains($clean, ':root{--teal:red}'), 'normal CSS is kept');
    same('', App\Controllers\Admin\SettingController::cleanCustomCss("<?php echo 1; ?>" . "\0"), 'PHP tags and control characters are removed');
    $layout = (string) file_get_contents(NXB_ROOT . '/resources/views/layouts/public.php');
    ok(str_contains($layout, "setting('custom_css'") && str_contains($layout, 'id="nxb-custom-css"'), 'public layout prints the saved custom CSS');
    ok(strpos($layout, 'css/site.css') < strpos($layout, 'nxb-custom-css'), 'custom CSS comes after the theme stylesheet');
    $view = (string) file_get_contents(NXB_ROOT . '/resources/views/admin/settings/index.php');
    ok(str_contains($view, 'id="custom-css"') && str_contains($view, 'name="custom_css"'), 'admin settings has a custom CSS box');
    ok(str_contains($view, 'admin/settings/css'), 'custom CSS form posts to the save route');
    $routes = (string) file_get_contents(NXB_ROOT . '/routes/admin.php');
    ok(str_contains($routes, "/admin/settings/css") && str_contains($routes, "'customCss'"), 'custom CSS route is admin and CSRF protected');
    ok(str_contains($routes, "[SettingController::class, 'customCss'], ['csrf', 'admin']"), 'custom CSS route requires CSRF and admin role');
    $manifest = App\Core\Version::all();
    ok(version_compare((string) $manifest['version'], '1.3.4', '>='), 'version is 1.3.4 or newer');
});

test('PDF shows guest address and checkout has room cooling choice', static function (): void {
    $docs = (string) file_get_contents(NXB_ROOT . '/app/Services/DocumentService.php');
    ok(str_contains($docs, "\$booking['guest_address']"), 'PDF documents read the guest address');
    ok(str_contains($docs, "\$booking['guest_city']"), 'PDF documents read the guest city');
    ok(str_contains($docs, "'Address: ' . \$guestAddress"), 'PDF documents print the guest address');
    ok(str_contains($docs, 'wrap(' . "'Address: ' . \$guestAddress"), 'long guest addresses wrap inside the guest column');
    $search = (string) file_get_contents(NXB_ROOT . '/resources/views/partials/search-form.php');
    ok(str_contains($search, 'name="ac_preference"') && str_contains($search, 'value="non_ac"'), 'search form has AC and Non-AC choice');
    $room = (string) file_get_contents(NXB_ROOT . '/resources/views/rooms/show.php');
    ok(str_contains($room, 'name="ac_preference"') && str_contains($room, 'room_ac_preference'), 'room page has cooling choice before booking');
    $controller = (string) file_get_contents(NXB_ROOT . '/app/Controllers/BookingController.php');
    ok(str_contains($controller, "query('ac_preference'"), 'checkout reads the cooling choice from the first step');
    $roomController = (string) file_get_contents(NXB_ROOT . '/app/Controllers/RoomController.php');
    ok(str_contains($roomController, "query('ac_preference'") && str_contains($roomController, 'ac_quotes'), 'room search and room page use the cooling choice');
    $checkout = (string) file_get_contents(NXB_ROOT . '/resources/views/booking/checkout.php');
    ok(str_contains($checkout, 'name="ac_preference"') && str_contains($checkout, 'data-guest-count'), 'checkout step 1 has the cooling selector');
    ok(str_contains($checkout, 'co_ac_preference') && str_contains($checkout, 'acQuotes'), 'cooling selector shows each rate');
    $card = (string) file_get_contents(NXB_ROOT . '/resources/views/partials/room-card.php');
    ok(str_contains($card, "'ac_preference'") && str_contains($card, 'ac_quotes'), 'room cards keep the cooling choice');
});

test('Booking create transaction captures every variable it uses', static function (): void {
    $source = (string) file_get_contents(NXB_ROOT . '/app/Services/BookingService.php');
    $start = strpos($source, '$booking = DB::transaction(function () use (');
    ok($start !== false, 'create transaction closure exists');
    $bodyStart = strpos($source, ') {', $start);
    $bodyEnd = strpos($source, 'return Booking::find($id);', $bodyStart);
    ok($bodyStart !== false && $bodyEnd !== false, 'create transaction closure body is found');
    $useList = substr($source, $start, $bodyStart - $start);
    $body = substr($source, $bodyStart, $bodyEnd - $bodyStart);
    ok(str_contains($useList, '$address'), 'closure captures $address');
    ok(str_contains($useList, '$availability'), 'closure captures $availability');
    preg_match_all('/\$[A-Za-z_][A-Za-z0-9_]*/', $useList, $useMatches);
    $captured = array_flip($useMatches[0]);
    // Variables assigned inside the body are local. Every other variable must
    // come from the use list, or PHP raises an undefined-variable error that the
    // error handler turns into the 500 "unexpected problem" page.
    $assigned = [];
    preg_match_all('/(?:^|[\s;,({])(\$[A-Za-z_][A-Za-z0-9_]*)\s*=(?!=)/m', $body, $assignMatches);
    foreach ($assignMatches[1] as $name) {
        $assigned[$name] = true;
    }
    $bodyVars = [];
    preg_match_all('/\$[A-Za-z_][A-Za-z0-9_]*/', $body, $bodyMatches);
    foreach ($bodyMatches[0] as $name) {
        if (!isset($captured[$name]) && !isset($assigned[$name])) {
            $bodyVars[$name] = true;
        }
    }
    same([], array_keys($bodyVars), 'every variable used in the create transaction is captured or local');
});

test('Website date adjustment is applied per night and PDF matches the booking totals', static function (): void {
    $apply = new ReflectionMethod(App\Services\PricingService::class, 'applyRulesToNight');
    $apply->setAccessible(true);
    $rules = [
        ['name' => 'Hike 26 Dec', 'ac_type' => 'any', 'start_date' => '2026-12-26', 'end_date' => '2026-12-26',
         'days_of_week' => null, 'min_nights' => 1, 'price' => null, 'adjustment_amount' => 500,
         'adjustment_percent' => null, 'priority' => 0],
    ];
    $hike = $apply->invoke(null, 2000.0, '2026-12-26', 2, 'ac', $rules);
    $normal = $apply->invoke(null, 2000.0, '2026-12-27', 2, 'ac', $rules);
    same(2500.0, $hike['rate'], 'the hike date gets the date adjustment');
    same(2000.0, $normal['rate'], 'the normal date keeps the standard rate');
    same(4500.0, $hike['rate'] + $normal['rate'], 'room charges are the sum of each night rate');

    $charges = new ReflectionMethod(App\Services\DocumentService::class, 'chargeRows');
    $charges->setAccessible(true);
    $booking = [
        'nights' => 2, 'rooms' => 1, 'rate_per_night' => 2250.0, 'room_type_name' => 'Standard Room',
        'room_total' => 4500.0, 'original_room_total' => 4000.0, 'website_price_adjustment' => 500.0,
        'discount_total' => 0.0, 'tax_total' => 180.0, 'tax_rate' => 4.0, 'coupon_code' => null,
        'total_amount' => 4680.0, 'paid_amount' => 0.0, 'balance_amount' => 4680.0, 'status' => 'CONFIRMED',
    ];
    $rows = $charges->invoke(null, $booking, 'voucher', []);
    $map = [];
    foreach ($rows as $row) {
        $map[$row[0]] = $row[1];
    }
    ok(isset($map['Room charges — Standard Room, 2 night(s) × 1 room(s)']), 'PDF shows the final room charges');
    same('₹4,500.00', $map['Room charges — Standard Room, 2 night(s) × 1 room(s)'], 'PDF shows the final room total');
    ok(!isset($map['Website date price adjustment']), 'PDF does not expose the internal date adjustment');
    same('₹180.00', $map['GST on rooms @ 4%'] ?? null, 'GST on room charges');
    same('₹4,680.00', $map['Total booking value'] ?? null, 'total booking value');
    same('₹0.00', $map['Paid to date'] ?? null, 'paid to date');
    same('₹4,680.00', $map['Balance due'] ?? null, 'balance due');
});

test('Website booking sends the price breakdown to PMS and keeps its own total after confirmation', static function (): void {
    $pms = (string) file_get_contents(NXB_ROOT . '/app/Services/PmsService.php');
    foreach (["'room_total' => (float) (\$booking['room_total'] ?? 0)",
              "'original_room_total' =>",
              "'website_price_adjustment' =>",
              "'discount_total' =>",
              "'tax_total' =>",
              "'total_amount' => (float) \$booking['total_amount']"] as $needle) {
        ok(str_contains($pms, $needle), 'PMS reservation payload must include ' . $needle);
    }
    $bookingService = (string) file_get_contents(NXB_ROOT . '/app/Services/BookingService.php');
    ok(str_contains($bookingService, "(float) \$booking['total_amount'] <= 0"), 'PMS confirmation must not replace a stored website total');
    ok(!str_contains($bookingService, "\$extra['tax_total'] = isset(\$payload['tax_total'])"), 'PMS confirmation must not replace the website tax total');
    $paymentService = (string) file_get_contents(NXB_ROOT . '/app/Services/PaymentService.php');
    ok(str_contains($paymentService, "'room_total' => (float) (\$booking['room_total'] ?? 0)"), 'payment events also send the website price breakdown');
});

test('Booking invoice, voucher and receipt PDFs stay on one page with signature and footer', static function (): void {
    $docs = (string) file_get_contents(NXB_ROOT . '/app/Services/DocumentService.php');
    ok(!str_contains($docs, '->qr('), 'booking documents do not draw a verification QR');
    ok(!str_contains($docs, 'Scan to verify'), 'no QR scan caption is printed');
    ok(str_contains($docs, '$infoX = $left;'), 'information starts at the left edge without a QR column');
    ok(!str_contains($docs, '$pdf->addPage()'), 'documents never force a second page');
    ok(str_contains($docs, '$sigBlock = $hasSignature ? 146.0 : 0.0;'), 'policy and instructions leave a fixed column for the signature on the same row');
    ok(str_contains($docs, '$infoWidth = max(120.0, ($right - $infoX) - ($sigBlock > 0 ? $sigBlock + 10 : 0));'), 'text width keeps clear of the signature block');
    ok(str_contains($docs, 'self::drawSignature($pdf, $right, $y, true)'), 'signature is drawn in compact form beside the policy');
    ok(str_contains($docs, '$pdf->line($left, 770, $right, 770'), 'footer line stays at the bottom of the first page');
    $qrSource = (string) file_get_contents(NXB_ROOT . '/app/Services/QrCode.php');
    ok(str_contains($qrSource, '9 => [22, [[3, 36], [2, 37]], 182],'), 'QR versions 1-9 support longer signed document links');
});

test('PMS cancellation and refund show on the website booking page', static function (): void {
    $pms = (string) file_get_contents(NXB_ROOT . '/app/Services/PmsService.php');
    ok(str_contains($pms, "case 'payment.refunded':"), 'website accepts payment.refunded events from PMS');
    ok(str_contains($pms, "\$payload['refund_amount']"), 'booking.cancelled events can carry the refund amount');
    ok(str_contains($pms, 'RefundService::recordPmsRefund'), 'PMS refunds are recorded on the website');
    $refund = (string) file_get_contents(NXB_ROOT . '/app/Services/RefundService.php');
    ok(str_contains($refund, 'public static function recordPmsRefund'), 'refund service has an idempotent PMS refund method');
    ok(str_contains($refund, 'gateway_refund_id'), 'PMS refund reference is stored for duplicate protection');
    ok(str_contains($refund, "'status' => 'processed'"), 'PMS refunds are marked processed immediately');
    $controller = (string) file_get_contents(NXB_ROOT . '/app/Controllers/BookingController.php');
    ok(str_contains($controller, "'refunds' => \$refunds"), 'booking page receives refund records');
    ok(str_contains($controller, "'refunded_amount'"), 'status feed reports the refunded amount');
    $view = (string) file_get_contents(NXB_ROOT . '/resources/views/booking/show.php');
    ok(str_contains($view, '<h3 style="margin-top:1.4rem">Refunds</h3>'), 'booking page lists refunds');
    ok(str_contains($view, '<span>Refunded</span>'), 'booking summary shows the refunded total');
});

test('Every website response sends security headers', static function (): void {
    $response = (string) file_get_contents(NXB_ROOT . '/app/Core/Response.php');
    ok(str_contains($response, "'X-Content-Type-Options' => 'nosniff'"), 'nosniff header is sent');
    ok(str_contains($response, "'X-Frame-Options' => 'SAMEORIGIN'"), 'clickjacking protection is sent');
    ok(str_contains($response, "'Referrer-Policy' => 'no-referrer'"), 'referrer policy is sent');
    ok(str_contains($response, "'Content-Security-Policy' => \"frame-ancestors 'self'\""), 'frame-ancestors policy is sent');
    ok(str_contains($response, 'Strict-Transport-Security'), 'HSTS is sent on HTTPS requests');
});

test('Restaurant dining details are controlled from admin', static function (): void {
    same(4, count(App\Support\DiningDetails::defaults()), 'four default dining items');
    $clean = App\Support\DiningDetails::clean([
        ['icon' => '🍽', 'title' => ' Breakfast ', 'text' => ' Served daily '],
        ['icon' => '', 'title' => '', 'text' => ''],
        ['icon' => '', 'title' => 'No text', 'text' => ''],
        ['title' => str_repeat('x', 130), 'text' => 'ok'],
        ['title' => 'fifth', 'text' => 'item'],
        ['title' => 'sixth', 'text' => 'item'],
    ]);
    same(4, count($clean), 'blank item is skipped and list is capped at four');
    same('fifth', $clean[3]['title'], 'items after the fourth are dropped');
    same('Breakfast', $clean[0]['title'], 'title is trimmed');
    same('Served daily', $clean[0]['text'], 'text is trimmed');
    same(120, strlen($clean[2]['title']), 'long title is limited');
    same([], App\Support\DiningDetails::clean('not-an-array'), 'non-array input is rejected');
    same('', App\Support\DiningDetails::line(['bad'], 60), 'non-text input becomes blank');
    same(60, strlen(App\Support\DiningDetails::line(str_repeat('x', 100), 60)), 'line input is limited');
    $adminView = (string) file_get_contents(NXB_ROOT . '/resources/views/admin/content/page-edit.php');
    ok(str_contains($adminView, 'dining_details_heading') && str_contains($adminView, 'dining_items['), 'restaurant page editor has dining detail fields');
    ok(str_contains($adminView, 'dining_details_enabled'), 'dining section can be hidden from admin');
    ok(str_contains($adminView, 'name="dining_details_form"'), 'restaurant page form marks dining fields as present');
    $controller = (string) file_get_contents(NXB_ROOT . '/app/Controllers/Admin/ContentController.php');
    ok(str_contains($controller, "'dining_details_enabled'") && str_contains($controller, 'DiningDetails::clean'), 'controller saves dining settings for the restaurant page');
    ok(str_contains($controller, "boolean('dining_details_form')"), 'dining settings save only when the dining form is posted');
    $view = (string) file_get_contents(NXB_ROOT . '/resources/views/content/restaurant.php');
    ok(str_contains($view, 'DiningDetails::items()') && str_contains($view, 'DiningDetails::enabled()'), 'restaurant page reads admin dining details');
    ok(!str_contains($view, '07:00 – 23:00 daily') && !str_contains($view, 'Included with every room'), 'restaurant page has no hardcoded dining text');
});

test('Nexuzy v2.0 theme is selectable, styled and responsive', static function (): void {
    $view = (string) file_get_contents(NXB_ROOT . '/resources/views/admin/settings/index.php');
    ok(str_contains($view, "'v2' => 'Nexuzy v2.0'"), 'website theme list has the Nexuzy v2.0 option');
    $controller = (string) file_get_contents(NXB_ROOT . '/app/Controllers/Admin/SettingController.php');
    ok(str_contains($controller, "'glass', 'v2'"), 'branding save accepts the v2 theme');
    $layout = (string) file_get_contents(NXB_ROOT . '/resources/views/layouts/public.php');
    ok(str_contains($layout, "'glass', 'v2'"), 'public layout accepts the v2 theme');
    ok(str_contains($layout, "\$themeStyle === 'v2'"), 'v2 theme stylesheet is loaded conditionally');
    ok(str_contains($layout, "css/theme-v2.css"), 'v2 theme stylesheet link is present');
    ok(strpos($layout, 'css/site.css') < strpos($layout, 'css/theme-v2.css'), 'v2 stylesheet loads after the base stylesheet');
    $css = (string) file_get_contents(NXB_ROOT . '/public/assets/css/theme-v2.css');
    ok(str_contains($css, 'html[data-ui-theme="v2"]'), 'v2 styles are scoped to the v2 theme');
    ok(stripos($css, '#3b82f6') !== false && stripos($css, '#2563eb') !== false, 'v2 uses the blue palette');
    ok(str_contains($css, '@media (max-width: 640px)'), 'v2 has phone layout rules');
    ok(str_contains($css, '@media (max-width: 900px)'), 'v2 has tablet layout rules');
    ok(str_contains($css, '@media (max-width: 480px)'), 'v2 has small phone layout rules');
    ok(is_file(NXB_ROOT . '/resources/scss/nexuzy-v2.scss'), 'SCSS source for the v2 theme exists');
    $scss = (string) file_get_contents(NXB_ROOT . '/resources/scss/nexuzy-v2.scss');
    ok(str_contains($scss, '$blue: #2563eb') && str_contains($scss, '--warning: #92400e') && str_contains($scss, '@media (max-width: 640px)'), 'SCSS source has the accessible palette and responsive rules');
    $admin = (string) file_get_contents(NXB_ROOT . '/resources/views/layouts/admin.php');
    ok(str_contains($admin, "'glass', 'v2'"), 'admin layout accepts the v2 theme');
    $adminCss = (string) file_get_contents(NXB_ROOT . '/public/assets/css/admin.css');
    ok(str_contains($adminCss, 'html[data-theme="v2"]'), 'admin panel has v2 theme tokens');
    $manifest = App\Core\Version::all();
    ok(version_compare((string) $manifest['version'], '1.3.8', '>='), 'version is 1.3.8 or newer');
});

test('Review QR validates hotel name and email and stores guest photos', static function (): void {
    $hotel = ['name' => 'Grand Nexuzy Hotel', 'email' => 'stay@grandnexuzy.com'];
    ok(App\Services\ReviewQrService::hotelMatches(' grand   nexuzy hotel ', 'STAY@grandnexuzy.com', $hotel), 'matching name and email are accepted');
    ok(!App\Services\ReviewQrService::hotelMatches('Another Hotel', 'stay@grandnexuzy.com', $hotel), 'a different hotel name is rejected');
    ok(!App\Services\ReviewQrService::hotelMatches('Grand Nexuzy Hotel', 'other@grandnexuzy.com', $hotel), 'a different hotel email is rejected');
    ok(!App\Services\ReviewQrService::hotelMatches('Grand Nexuzy Hotel', '', $hotel), 'a missing hotel email is rejected');
    $migration = (string) file_get_contents(NXB_ROOT . '/database/migrations/0010_review_qr_and_guest_reviews.sql');
    ok(str_contains($migration, 'review_qr_codes') && str_contains($migration, 'photo_path') && str_contains($migration, 'source VARCHAR(30)'), 'review QR migration adds token table and guest review fields');
    ok(str_contains($migration, 'MODIFY COLUMN rating TINYINT UNSIGNED NULL'), 'review rating is optional');
    $controller = (string) file_get_contents(NXB_ROOT . '/app/Controllers/ReviewController.php');
    ok(str_contains($controller, 'ReviewQrService::findActive') && str_contains($controller, "'pms_qr'") && str_contains($controller, "'website_booking'"), 'review controller identifies QR and website booking sources');
    ok(str_contains($controller, "UploadService::image(") && str_contains($controller, "'reviews'"), 'review controller stores an optional guest photo');
    ok(str_contains($controller, "'guest_email' => 'nullable|email|max:190'") && str_contains($controller, "'rating' => 'nullable|integer|min:1|max:5'"), 'email and rating are optional on the review form');
    $view = (string) file_get_contents(NXB_ROOT . '/resources/views/content/reviews.php');
    ok(str_contains($view, 'enctype="multipart/form-data"') && str_contains($view, 'name="photo"') && str_contains($view, 'name="qr_token"'), 'public review form supports QR token and photo upload');
    ok(str_contains($view, 'review-photo') && str_contains($view, 'review-star-input') && str_contains($view, 'star-input__btn') && str_contains($view, 'stars--graphic'), 'public reviews show graphical stars, default 5-star rating form and photo');
    ok(!str_contains($view, 'No login needed') && !str_contains($view, 'No account, OTP') && !str_contains($view, 'Direct from our guests') && !str_contains($view, 'Front desk QR') && !str_contains($view, 'review-source'), 'public reviews hide login text and review source labels');
    $pmsService = (string) file_get_contents(NXB_ROOT . '/app/Services/PmsService.php');
    ok(str_contains($pmsService, "case 'review.qr.sync':") && str_contains($pmsService, 'ReviewQrService::sync'), 'PMS review QR sync event is handled');
    $pushMigration = (string) file_get_contents(NXB_ROOT . '/database/migrations/0011_pms_room_review_push.sql');
    ok(str_contains($pushMigration, 'pms_review_key') && str_contains($pushMigration, 'UNIQUE KEY'), 'room QR review push migration adds a stable PMS review key');
    ok(str_contains($pmsService, "case 'review.push':") && str_contains($pmsService, 'saveFromPmsReview'), 'website accepts room QR reviews pushed from the PMS');
    ok(str_contains((string) file_get_contents(NXB_ROOT . '/app/Services/ReviewQrService.php'), 'saveFromPmsReview') && str_contains((string) file_get_contents(NXB_ROOT . '/app/Services/ReviewQrService.php'), "'room_qr'"), 'PMS room QR reviews are stored as approved website reviews');
    $home = (string) file_get_contents(NXB_ROOT . '/resources/views/home/index.php');
    ok(str_contains($home, 'photo_path') && str_contains($home, 'stars--graphic') && !str_contains($home, 'Front desk QR') && !str_contains($home, 'Website booking') && !str_contains($home, 'review-source'), 'homepage testimonials show graphical stars without source labels');
    $queue = (string) file_get_contents(NXB_ROOT . '/app/Services/ReviewQrService.php');
    ok(str_contains($queue, "'review.submitted'") && str_contains($queue, 'review.updated'), 'website queues review submissions and status changes for the PMS');
    ok(str_contains($queue, "array_key_exists('enabled', \$payload)") && str_contains($queue, 'SET is_active = 0'), 'website deactivates the review QR when the PMS disables it in Settings');
});

test('Nexuzy Sea theme is selectable, loaded conditionally and responsive', static function (): void {
    $view = (string) file_get_contents(NXB_ROOT . '/resources/views/admin/settings/index.php');
    ok(str_contains($view, "'luxe' => 'Nexuzy Sea'"), 'website theme list has the Nexuzy Sea option');
    $controller = (string) file_get_contents(NXB_ROOT . '/app/Controllers/Admin/SettingController.php');
    ok(str_contains($controller, "'v2', 'luxe'"), 'branding save accepts the luxe theme');
    $layout = (string) file_get_contents(NXB_ROOT . '/resources/views/layouts/public.php');
    ok(str_contains($layout, "'v2', 'luxe'"), 'public layout accepts the luxe theme');
    ok(str_contains($layout, "\$themeStyle === 'luxe'"), 'luxe theme assets load conditionally');
    ok(str_contains($layout, 'css/theme-luxe.css') && str_contains($layout, 'js/theme-luxe.js'), 'luxe stylesheet and script links are present');
    ok(str_contains($layout, "setting('theme_style', 'luxe')"), 'Nexuzy Sea is the default theme when no theme is saved');
    ok(str_contains($layout, "\$logoIsCustom || \$themeStyle !== 'luxe'"), 'luxe does not show the default placeholder logo');
    ok(strpos($layout, 'css/site.css') < strpos($layout, 'css/theme-luxe.css'), 'luxe stylesheet loads after the base stylesheet');
    ok(is_file(NXB_ROOT . '/public/assets/css/theme-luxe.css'), 'luxe stylesheet exists');
    ok(is_file(NXB_ROOT . '/public/assets/js/theme-luxe.js'), 'luxe script exists');
    ok(is_file(NXB_ROOT . '/public/assets/icons/sprite.svg'), 'luxe icon sprite exists');
    $css = (string) file_get_contents(NXB_ROOT . '/public/assets/css/theme-luxe.css');
    ok(str_contains($css, 'data-ui-theme="luxe"'), 'luxe styles are scoped to the theme');
    ok(str_contains($css, '.site-header .theme-toggle{background:#ffffff14'), 'sea header theme toggle is visible');
    ok(str_contains($css, '.search-form select option{color:#fff!important;background-color:#062a3f!important}'), 'sea search form dropdown options use visible white text on a dark list');
    ok(str_contains($css, '.search-form option{color:#fff;background:#062a3f}') && !str_contains($css, '.search-form option{color:#000}'), 'sea search form no longer uses invisible black option text');
    ok(str_contains($css, '@media'), 'luxe stylesheet has responsive rules');
    ok(str_contains($css, 'room-card__price--split'), 'luxe theme styles the AC and Non-AC price rows');
    ok(str_contains($css, '[data-ui-theme="luxe"] .brand__logo{width:48px;height:48px') && str_contains($css, '[data-ui-theme="luxe"] .site-footer__brand .brand__logo'), 'sea theme gives transparent logos a visible backplate in header and footer');
    ok(str_contains($css, 'lx-shimmer') && str_contains($css, 'lx-glow'), 'sea hero has lightweight sun glow and water shimmer');
    ok(!str_contains($css, '.lx-swimmer,.lx-reef,.lx-bubble,.lx-swimmer i,.lx-jelly svg,.lx-reef svg{animation:none}') && str_contains($css, '.lx-boat{bottom:34px;width:50px;animation-duration:58s}'), 'sea life animation stays visible on mobile');
    $homeView = (string) file_get_contents(NXB_ROOT . '/resources/views/home/index.php');
    ok(str_contains($homeView, 'hero__perks') && str_contains($homeView, 'No booking fee') && str_contains($homeView, 'heroTagline'), 'home hero shows a clear tagline with direct booking benefits');
    $js = (string) file_get_contents(NXB_ROOT . '/public/assets/js/theme-luxe.js');
    ok(str_contains($js, 'prefers-reduced-motion') && str_contains($js, 'icons/sprite.svg'), 'luxe script respects reduced motion and uses the local icon sprite');
});

test('Homepage room price can show AC, Non-AC or both from admin', static function (): void {
    $view = (string) file_get_contents(NXB_ROOT . '/resources/views/admin/settings/index.php');
    ok(str_contains($view, 'name="home_price_mode"') && str_contains($view, "'both' =>") && str_contains($view, "'ac' =>") && str_contains($view, "'non_ac' =>"), 'website display settings have the homepage price mode select');
    $controller = (string) file_get_contents(NXB_ROOT . '/app/Controllers/Admin/SettingController.php');
    ok(str_contains($controller, "'home_price_mode' => \$homePriceMode") && str_contains($controller, "['both', 'ac', 'non_ac']"), 'website settings save validates the price mode');
    $home = (string) file_get_contents(NXB_ROOT . '/app/Controllers/HomeController.php');
    ok(str_contains($home, "'ac_quotes'") && str_contains($home, "'homePriceMode'"), 'home controller computes AC quotes and passes the price mode');
    ok(str_contains($home, 'AvailabilityService::acInfo') && str_contains($home, "PricingService::quote(\$roomType, \$checkIn, \$checkOut, 1, \$adults, 0, null, \$option)"), 'home controller quotes every cooling type for the searched dates');
    $card = (string) file_get_contents(NXB_ROOT . '/resources/views/partials/room-card.php');
    ok(str_contains($card, "'both', 'ac', 'non_ac'") && str_contains($card, 'room-card__price--split'), 'room card renders split or single AC/Non-AC prices');
    ok(str_contains($card, 'ac_option_label') && str_contains($card, 'ac_quotes'), 'room card labels AC and Non-AC rows from the room data');
});

test('Booking diagnostics uses the PHP agent with safe HTTPS transport', static function (): void {
    $agent = (string) file_get_contents(NXB_ROOT . '/app/Services/DiagnosticsAgent.php');
    ok(str_contains($agent, "namespace App\\Services") && str_contains($agent, "PRODUCT = 'booking'"), 'booking diagnostics agent is PHP');
    ok(str_contains($agent, 'caBundle') && str_contains($agent, 'CURLOPT_CAINFO') && str_contains($agent, 'CURLOPT_SSL_VERIFYPEER => true'), 'agent finds a CA bundle while keeping TLS verification on');
    ok(str_contains($agent, 'streamHttp') && str_contains($agent, 'curl_errno'), 'agent falls back to the stream transport when cURL fails');
    $boot = (string) file_get_contents(NXB_ROOT . '/app/bootstrap.php');
    ok(str_contains($boot, 'DiagnosticsAgent::register()'), 'bootstrap registers the PHP diagnostics agent');
    $scheduler = (string) file_get_contents(NXB_ROOT . '/app/Services/Scheduler.php');
    ok(str_contains($scheduler, 'DiagnosticsAgent::tick()'), 'background scheduler ticks the diagnostics agent');
    ok(is_file(NXB_ROOT . '/cron/diagnostics.php'), 'diagnostics cron worker exists');
});

test('Guest login hides staff link and shows Google sign-in first with the Google logo', static function (): void {
    $login = (string) file_get_contents(NXB_ROOT . '/resources/views/auth/login.php');
    $register = (string) file_get_contents(NXB_ROOT . '/resources/views/auth/register.php');
    ok(!str_contains($login, 'admin/login') && !str_contains($login, 'Staff sign in') && !str_contains($login, 'Hotel staff?'), 'public login has no staff sign-in link');
    ok(strpos($login, "auth/google") < strpos($login, "action=\"<?= e(url('login')) ?>") , 'login shows Google button above the email form');
    ok(str_contains($login, 'google-icon') && str_contains($login, '#EA4335') && str_contains($login, '#4285F4') && str_contains($login, '#FBBC05') && str_contains($login, '#34A853'), 'login Google button uses the four-colour Google G logo');
    ok(str_contains($login, 'Continue with Google') && str_contains($login, 'or continue with email'), 'login Google option has clear wording');
    ok(strpos($register, "auth/google") < strpos($register, "action=\"<?= e(url('register')) ?>"), 'register shows Google button above the email form');
    ok(str_contains($register, 'google-icon') && str_contains($register, '#EA4335'), 'register Google button uses the Google logo');
    $css = (string) file_get_contents(NXB_ROOT . '/public/assets/css/site.css');
    ok(str_contains($css, '.btn--google') && str_contains($css, '.google-icon'), 'Google button has prominent layout styles');
    $admin = (string) file_get_contents(NXB_ROOT . '/resources/views/admin/login.php');
    ok(str_contains($admin, 'admin/login') && str_contains($admin, 'Staff access'), 'admin login remains the separate staff entry at /admin');
});

test('Admin settings opens and every payment gateway check exists', static function (): void {
    foreach ([App\Services\RazorpayService::class, App\Services\CashfreeService::class, App\Services\PaytmService::class] as $service) {
        ok(method_exists($service, 'configProblems'), $service . ' must provide configProblems() for the settings screen');
    }
    $controller = (string) file_get_contents(NXB_ROOT . '/app/Controllers/Admin/SettingController.php');
    $view = (string) file_get_contents(NXB_ROOT . '/resources/views/admin/settings/index.php');
    ok(str_contains($controller, 'PaytmService::configProblems()') && str_contains($view, 'PaytmService::configProblems()'), 'settings page and save action use the Paytm config check');
    same([], App\Services\PaytmService::configProblems(), 'Paytm config check is safe when no Paytm key is saved');
    $hotel = array_fill_keys([
        'name', 'legal_name', 'tagline', 'description', 'address_line1', 'address_line2', 'city', 'state',
        'pincode', 'country', 'phone', 'alternate_phone', 'email', 'website', 'gstin', 'checkin_time',
        'checkout_time', 'whatsapp_number', 'facebook_url', 'instagram_url', 'twitter_url', 'map_embed',
        'latitude', 'longitude', 'logo_path', 'favicon_path', 'hero_image',
    ], '');
    $hotel['name'] = 'Test Hotel';
    $hotel['checkin_time'] = '14:00';
    $hotel['checkout_time'] = '11:00';
    $settings = [];
    $pms = ['label' => 'Not connected', 'online' => false, 'connected' => false, 'last_sync' => null, 'last_error' => null];
    $connection = null;
    $connections = [];
    $apiBaseUrl = 'https://hotel.example';
    $detectedBaseUrl = 'https://hotel.example';
    $policyPages = [];
    $googleReviewsCache = null;
    $mailSummary = ['queued' => 0, 'failed' => 0, 'sent' => 0];
    $mailFailure = null;
    $smtpStatus = ['configured' => false, 'missing' => [], 'host' => '', 'from' => ''];
    $scheduler = ['last_run' => null, 'last_attempt' => null, 'last_result' => [], 'last_error' => null, 'enabled' => true];
    $csrf = 'test-token';
    $isAdmin = true;
    ob_start();
    try {
        require NXB_ROOT . '/resources/views/admin/settings/index.php';
        $html = (string) ob_get_clean();
    } catch (Throwable $e) {
        ob_end_clean();
        throw $e;
    }
    ok(str_contains($html, 'Payments &amp; gateways'), 'admin settings screen renders the payments section without a fatal error');
    ok(str_contains($html, 'name="home_price_mode"'), 'admin settings screen renders the homepage price setting');
});

test('Guest booking page and voucher PDF show recorded advance and correct balance', static function (): void {
    $show = (string) file_get_contents(NXB_ROOT . '/resources/views/booking/show.php');
    ok(str_contains($show, '<span>Balance due</span><span><?= e(money($balance)) ?>'), 'guest booking page shows balance due from the booking balance');
    ok(!str_contains($show, "Amount payable at hotel</span><span><?= e(money(\$booking['total_amount'])) ?>"), 'guest booking page no longer shows the full total as payable after an advance');
    ok(str_contains($show, 'Your advance payment is recorded above'), 'guest booking page explains the remaining hotel balance');
    $docs = (string) file_get_contents(NXB_ROOT . '/app/Services/DocumentService.php');
    ok(str_contains($docs, 'self::paymentTotals($booking)'), 'voucher and invoice PDFs use the payment ledger totals');
    ok(str_contains($docs, "Booking::payments(\$bookingId)") && str_contains($docs, "=== 'paid'"), 'PDF payment totals sum only paid ledger rows');
    ok(str_contains($docs, 'Balance due') && str_contains($docs, "money(\$paid)"), 'PDF prints paid to date and balance due');
    $payment = (string) file_get_contents(NXB_ROOT . '/app/Services/PaymentService.php');
    ok(str_contains($payment, 'BookingService::recalculatePayments($bookingId);'), 'an existing PMS payment sync also refreshes booking totals');
    $bookingService = (string) file_get_contents(NXB_ROOT . '/app/Services/BookingService.php');
    ok(str_contains($bookingService, 'function () use ($bookingId, $payload, $reportedPaid)'), 'PMS confirmation passes the advance amount into its transaction');
});

test('Nexuzy Sea script avoids unsafe HTML insertion', static function (): void {
    $js = (string) file_get_contents(NXB_ROOT . '/public/assets/js/theme-luxe.js');
    ok(!preg_match('/\.innerHTML\s*=|insertAdjacentHTML\s*\(/', $js), 'theme-luxe.js has no innerHTML or insertAdjacentHTML sinks');
    ok(str_contains($js, 'createElementNS') && str_contains($js, 'DOMParser'), 'theme icons and decorations are built with DOM APIs');
    ok(str_contains($js, 'replaceChildren') && str_contains($js, 'prefers-reduced-motion') && str_contains($js, 'icons/sprite.svg'), 'theme keeps its icons, accessibility and reduced-motion behaviour');
});

test('Nexuzy Sea scroll, availability and performance improvements', static function (): void {
    $themeJs = (string) file_get_contents(NXB_ROOT . '/public/assets/js/theme-luxe.js');
    ok(!str_contains($themeJs, 'cdn.jsdelivr.net'), 'Sea theme does not load third-party CDN scripts');
    ok(!preg_match('/\b(gsap|ScrollTrigger|Lenis|THREE)\b/', $themeJs), 'Sea theme does not use blocking GSAP, Lenis or Three.js motion');
    ok(str_contains($themeJs, 'svgCache') && str_contains($themeJs, 'small?'), 'Sea decorations reuse SVG nodes and reduce mobile elements');
    $themeCss = (string) file_get_contents(NXB_ROOT . '/public/assets/css/theme-luxe.css');
    ok(!str_contains($themeCss, 'body{overflow-x:clip}'), 'Sea theme does not clip scroll on html/body');
    ok(str_contains($themeCss, 'scroll-margin-top') && str_contains($themeCss, 'min-width:0'), 'Sea theme has anchor scroll offset and search field width guards');
    $siteJs = (string) file_get_contents(NXB_ROOT . '/public/assets/js/site.js');
    ok(str_contains($siteJs, 'Date.UTC') && str_contains($siteJs, 'setUTCDate'), 'search date sync uses UTC calendar dates');
    ok(!str_contains($siteJs, 'min.setDate('), 'search date sync does not shift checkout dates with local time zone');
    ok(str_contains($siteJs, "form.addEventListener('submit'"), 'search form repairs an invalid checkout date before submit');
});

test('Guest-facing pages show the hotel WhatsApp number', static function (): void {
    $layout = (string) file_get_contents(NXB_ROOT . '/resources/views/layouts/public.php');
    $home = (string) file_get_contents(NXB_ROOT . '/resources/views/home/index.php');
    ok(str_contains($layout, 'whatsapp_number') && str_contains($layout, '$hotelWaNumber'), 'public layout reads the hotel WhatsApp number');
    ok(str_contains($layout, 'WhatsApp: ') && str_contains($layout, 'https://wa.me/'), 'public footer shows a clickable WhatsApp number');
    ok(str_contains($home, 'homeWhatsApp') && str_contains($home, '<span>WhatsApp</span>'), 'home contact section shows the WhatsApp number');
});

test('Nexuzy Booking v1.4.8 release checks', static function (): void {
    $manifest = json_decode((string) file_get_contents(NXB_ROOT . '/version.json'), true);
    ok(is_array($manifest) && version_compare((string) $manifest['version'], '1.4.8', '>='), 'version is 1.4.8 or newer');
    $layout = (string) file_get_contents(NXB_ROOT . '/resources/views/layouts/public.php');
    ok(substr_count($layout, 'fonts.googleapis.com/css2') === 1, 'public layout uses one Google Fonts stylesheet request');
    ok(str_contains($layout, 'family=Jost:wght@300;400;500;600'), 'Sea theme font is included in the shared font request');
});

echo "Nexuzy Booking test suite\n";
echo "=========================\n";

foreach ($tests as $name => $body) {
    if ($filter !== '' && stripos($name, $filter) === false) {
        continue;
    }
    try {
        $body();
        $passes++;
        echo "  PASS  $name\n";
    } catch (Throwable $e) {
        $failures++;
        echo "  FAIL  $name\n        " . $e->getMessage() . "\n";
    }
}

printf("\n%d passed, %d failed\n", $passes, $failures);
exit($failures === 0 ? 0 : 1);
