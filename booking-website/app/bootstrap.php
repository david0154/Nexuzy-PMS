<?php
/**
 * Nexuzy Booking — application bootstrap.
 *
 * Loads configuration, registers the PSR-4 style autoloader, prepares the
 * database connection and starts a hardened session for web requests.
 *
 * Developed by Nexuzy Lab · Powered by Nexuzy PMS · https://nexuzy.in
 */

declare(strict_types=1);

define('NXB_START', microtime(true));
define('NXB_ROOT', dirname(__DIR__));

// Installed version and build commit come from version.json, which the release
// packaging writes from the exact source commit. The literal below is only a
// fallback for a tree whose manifest was stripped: the updater must never rely
// on a hardcoded string alone.
$nxbManifest = [];
$nxbManifestPath = NXB_ROOT . '/version.json';
if (is_file($nxbManifestPath)) {
    $nxbManifestRaw = @file_get_contents($nxbManifestPath);
    if (is_string($nxbManifestRaw) && $nxbManifestRaw !== '') {
        $nxbManifestDecoded = json_decode($nxbManifestRaw, true);
        if (is_array($nxbManifestDecoded)) {
            $nxbManifest = $nxbManifestDecoded;
        }
    }
}
define(
    'NXB_VERSION',
    isset($nxbManifest['version']) && is_scalar($nxbManifest['version']) && (string) $nxbManifest['version'] !== ''
        ? (string) $nxbManifest['version']
        : '1.1.0'
);
define('NXB_COMMIT', isset($nxbManifest['commit']) && is_scalar($nxbManifest['commit']) ? (string) $nxbManifest['commit'] : '');
unset($nxbManifest, $nxbManifestPath, $nxbManifestRaw, $nxbManifestDecoded);

define('NXB_APP', NXB_ROOT . '/app');
define('NXB_STORAGE', NXB_ROOT . '/storage');
define('NXB_PUBLIC', NXB_ROOT . '/public');
// Templates live beside app/ at the project root — never inside public/ or app/.
define('NXB_VIEWS', NXB_ROOT . '/resources/views');

// The website can be installed with public_html as the document root. Private
// files must never be served directly in that layout.
if (PHP_SAPI !== 'cli' && isset($_SERVER['SCRIPT_FILENAME'])) {
    $script = str_replace('\\', '/', (string) $_SERVER['SCRIPT_FILENAME']);
    $privateDirs = ['/app/', '/config/', '/database/', '/storage/', '/resources/', '/vendor/', '/integrations/', '/cron/'];
    foreach ($privateDirs as $dir) {
        if (strpos($script . '/', $dir) !== false) {
            http_response_code(403);
            exit('Forbidden');
        }
    }
}

spl_autoload_register(static function (string $class): void {
    $prefix = 'App\\';
    if (strncmp($class, $prefix, strlen($prefix)) !== 0) {
        return;
    }
    $relative = substr($class, strlen($prefix));
    $file = NXB_APP . '/' . str_replace('\\', '/', $relative) . '.php';
    if (is_file($file)) {
        require_once $file;
    }
});

// Bundled third-party libraries (PHPMailer ships inside vendor/ in the release
// ZIP, so shared hosting never needs Composer).
$composer = NXB_ROOT . '/vendor/autoload.php';
if (is_file($composer)) {
    require_once $composer;
}

// The installer runs before config/config.php exists, so a missing file is not
// fatal here: the front controller already redirects to /install/.
if (is_file(NXB_ROOT . '/config/config.php')) {
    App\Core\Config::load(NXB_ROOT . '/config/config.php');
}

date_default_timezone_set(App\Core\Config::get('app.timezone', 'Asia/Kolkata'));

if (App\Core\Config::get('app.debug', false)) {
    error_reporting(E_ALL);
    ini_set('display_errors', '1');
} else {
    error_reporting(E_ALL & ~E_DEPRECATED & ~E_NOTICE);
    ini_set('display_errors', '0');
    ini_set('log_errors', '1');
    ini_set('error_log', NXB_STORAGE . '/logs/php-error.log');
}

foreach (['logs', 'cache', 'backups', 'private', 'sessions', 'uploads'] as $dir) {
    $path = NXB_STORAGE . '/' . $dir;
    if (!is_dir($path)) {
        @mkdir($path, 0755, true);
    }
}

set_exception_handler(static function (Throwable $e): void {
    $reference = 'ERR-' . strtoupper(bin2hex(random_bytes(6)));
    $logDir = NXB_STORAGE . '/logs';
    try {
        App\Services\DiagnosticsAgent::captureThrowable($e);
    } catch (\Throwable $diagError) {
        // Diagnostics must never affect error handling.
    }
    try {
        App\Core\Logger::error('Unhandled exception [' . $reference . ']: ' . $e->getMessage(), [
            'reference' => $reference,
            'exception' => get_class($e),
            'file' => $e->getFile(),
            'line' => $e->getLine(),
            'path' => (string) ($_SERVER['REQUEST_URI'] ?? ''),
            'trace' => $e->getTraceAsString(),
        ]);
    } catch (\Throwable $logError) {
        error_log('Nexuzy Booking [' . $reference . '] logger failed: ' . $logError->getMessage());
    }
    if (!is_dir($logDir) || !is_writable($logDir)) {
        error_log('Nexuzy Booking [' . $reference . '] log directory not writable: ' . $logDir);
    }
    if (PHP_SAPI === 'cli') {
        fwrite(STDERR, 'Error: ' . $e->getMessage() . PHP_EOL);
        exit(1);
    }
    if (App\Core\Config::get('app.debug', false)) {
        http_response_code(500);
        echo '<h1>Application error</h1><pre>' . htmlspecialchars($e->getMessage() . "\n" . $e->getTraceAsString(), ENT_QUOTES) . '</pre>';
    } else {
        http_response_code(500);
        echo '<!doctype html><html><head><meta charset="utf-8"><title>Something went wrong</title></head><body style="font-family:system-ui;padding:48px;color:#1f2937">'
            . '<h1 style="font-size:22px">Something went wrong</h1>'
            . '<p>The request could not be completed. The hotel has been notified. Please try again in a moment.</p>'
            . '<p style="font-family:ui-monospace,monospace;font-size:.85rem;color:#64726f">Reference: ' . htmlspecialchars($reference, ENT_QUOTES) . '</p>'
            . '<p><a href="/" style="color:#0f766e">Return to the hotel website</a> · <a href="/contact" style="color:#0f766e">Contact the hotel</a></p></body></html>';
    }
    exit;
});

set_error_handler(static function (int $severity, string $message, string $file = '', int $line = 0): bool {
    if (!(error_reporting() & $severity)) {
        return false;
    }
    throw new ErrorException($message, 0, $severity, $file, $line);
});

if (PHP_SAPI !== 'cli') {
    App\Core\Session::start();
}

/**
 * HTML-escape helper used by every view.
 */
function e($value): string
{
    return htmlspecialchars((string) ($value ?? ''), ENT_QUOTES | ENT_SUBSTITUTE, 'UTF-8');
}

/**
 * Absolute URL for a site path.
 */
function url(string $path = '/'): string
{
    return rtrim(App\Core\Config::get('app.url', ''), '/') . '/' . ltrim($path, '/');
}

/**
 * Absolute URL for a public asset.
 */
function asset(string $path): string
{
    return url('assets/' . ltrim($path, '/')) . '?v=' . NXB_VERSION;
}

function media_url(?string $path, string $fallback = 'img/room-deluxe.jpg'): string
{
    $path = trim((string) $path);
    if ($path === '') {
        return asset($fallback);
    }
    if (strpos($path, 'uploads/') === 0 || strpos($path, 'assets/') === 0) {
        return url($path);
    }
    if (preg_match('#^https?://#i', $path)) {
        return $path;
    }
    return asset($path);
}

function money($amount, ?string $symbol = null): string
{
    $symbol = $symbol ?? App\Core\Settings::get('currency_symbol', '₹');
    return $symbol . number_format((float) $amount, 2);
}

/**
 * AC choice for a room category, as published by Nexuzy PMS.
 *
 * @return array{options: array<int, string>, counts: array<string, int>, has_ac: bool, has_non_ac: bool, label: string}
 */
function room_ac(array $room): array
{
    return App\Services\AvailabilityService::acInfo($room);
}

function ac_option_label(string $option): string
{
    return App\Services\AvailabilityService::acLabel($option);
}

function setting(string $key, $default = null)
{
    return App\Core\Settings::get($key, $default);
}

/**
 * Sanitised HTML for CMS pages and hotel content. Never echo raw CMS HTML.
 */
function safe_html($value, bool $allowMapIframe = false): string
{
    return App\Services\HtmlSanitizer::clean((string) ($value ?? ''), $allowMapIframe);
}

/**
 * Room numbers are hidden on the public website by default. Administrators
 * can turn them on under Settings -> Website and documents.
 */
function show_room_numbers(): bool
{
    return App\Core\Settings::bool('show_room_numbers', false);
}

function status_label(string $status): string
{
    return App\Support\BookingStatus::label($status);
}

function status_tone(string $status): string
{
    return App\Support\BookingStatus::tone($status);
}

function initals_of(string $name): string
{
    $parts = preg_split('/\s+/', trim($name)) ?: [];
    $first = mb_substr($parts[0] ?? '', 0, 1);
    $last = count($parts) > 1 ? mb_substr((string) end($parts), 0, 1) : '';
    return mb_strtoupper($first . $last) ?: '?';
}

// Recurring background jobs (queued email, expired requests, released holds) run
// after the response is flushed. Shared hosting without a cron entry therefore
// still sends mail; when a real cron exists both paths share one job lock.
if (PHP_SAPI !== 'cli') {
    register_shutdown_function(static function (): void {
        if (function_exists('fastcgi_finish_request')) {
            @fastcgi_finish_request();
        }
        if (function_exists('ignore_user_abort')) {
            @ignore_user_abort(true);
        }
        try {
            App\Services\Scheduler::tick();
        } catch (Throwable $e) {
            error_log('Nexuzy Booking scheduler: ' . $e->getMessage());
        }
    });
}

// Central diagnostics agent. It is pre-integrated and fails safely; the site
// works fully offline when the diagnostics server is unreachable.
try {
    App\Services\DiagnosticsAgent::register();
} catch (Throwable $diagError) {
    // Diagnostics must never block the application.
}

function dt_local(?string $utc, string $format = 'd M Y, h:i A'): string
{
    if (!$utc) {
        return '—';
    }
    try {
        $date = new DateTimeImmutable($utc, new DateTimeZone('UTC'));
        return $date->setTimezone(App\Core\App::timezone())->format($format);
    } catch (Throwable $e) {
        return (string) $utc;
    }
}
