<?php
/**
 * Nexuzy Booking — front controller.
 *
 * Point the web server document root at this folder (or at the project root with
 * the rewrite rules in the supplied .htaccess). Private application folders are
 * never inside public/ on a correct installation.
 */

declare(strict_types=1);

use App\Core\App;
use App\Core\Auth;
use App\Core\DB;
use App\Core\Config;
use App\Core\Csrf;
use App\Core\Logger;
use App\Core\Request;
use App\Core\Response;
use App\Core\Router;
use App\Core\Session;
use App\Core\Settings;
use App\Core\View;

// Maintenance gate for software updates.
//
// UpdateService::install() writes storage/maintenance.lock before it replaces a
// single live file, so this marker is checked before the framework boots: a
// half-installed application is never served to a visitor. A lock older than
// 15 minutes is treated as abandoned (a shared host can kill a long request)
// and logged rather than keeping the site offline for an hour.
if (PHP_SAPI !== 'cli') {
    $maintenanceFile = dirname(__DIR__) . '/storage/maintenance.lock';
    if (is_file($maintenanceFile)) {
        $maintenanceAge = time() - (int) @filemtime($maintenanceFile);
        if ($maintenanceAge <= 900) {
            http_response_code(503);
            header('Retry-After: 300');
            if (strpos((string) ($_SERVER['REQUEST_URI'] ?? ''), '/api/health') === 0) {
                header('Content-Type: application/json; charset=UTF-8');
                echo '{"status":"maintenance","product":"Nexuzy Booking"}';
                exit;
            }
            header('Content-Type: text/html; charset=UTF-8');
            echo '<!doctype html><html lang="en"><head><meta charset="utf-8">'
                . '<meta name="viewport" content="width=device-width, initial-scale=1">'
                . '<meta name="robots" content="noindex, nofollow"><title>We will be right back</title></head>'
                . '<body style="font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;padding:48px;color:#1f2937">'
                . '<h1 style="font-size:22px">We will be right back</h1>'
                . '<p>The hotel website is being updated. Please try again in a few minutes.</p>'
                . '</body></html>';
            exit;
        }
        error_log('[MAINTENANCE] Ignoring a maintenance lock older than 15 minutes at ' . $maintenanceFile);
    }
}

if (!is_file(dirname(__DIR__) . '/config/config.php')) {
    $base = rtrim(str_replace('\\', '/', dirname($_SERVER['SCRIPT_NAME'] ?? '/')), '/');
    header('Location: ' . $base . '/install/');
    exit;
}

require dirname(__DIR__) . '/app/bootstrap.php';

// Block direct access to PHP files that live under public/uploads.
if (strpos((string) ($_SERVER['REQUEST_URI'] ?? ''), '/uploads/') !== false
    && preg_match('/\.(php|phtml|phar|cgi|pl|py|sh)$/i', (string) ($_SERVER['REQUEST_URI'] ?? ''))) {
    http_response_code(403);
    exit('Forbidden');
}

$request = new Request();

// Health endpoint for uptime monitors and the installer.
if ($request->path() === '/api/health') {
    $healthy = true;
    try {
        DB::value('SELECT 1');
    } catch (Throwable $e) {
        $healthy = false;
    }
    // The exact version is intentionally not published here: it helps an
    // attacker fingerprint known issues without a signed-in session.
    Response::json([
        'status' => $healthy ? 'ok' : 'degraded',
        'product' => 'Nexuzy Booking',
        'developer' => 'Nexuzy Lab',
        'time' => gmdate('c'),
    ], $healthy ? 200 : 503)->send();
    return;
}

// Installation must be complete before the site serves traffic.
if (!App::isInstalled()) {
    Response::redirect('/install/')->send();
    return;
}

$middleware = [
    'csrf' => static function (Request $request): ?Response {
        return Csrf::middleware($request);
    },
    'customer' => static function (Request $request): ?Response {
        if (!Auth::check()) {
            Session::flash('error', 'Please sign in to continue.');
            return Response::redirect('/login?next=' . urlencode($request->path()));
        }
        return null;
    },
    'guest' => static function (Request $request): ?Response {
        if (Auth::check()) {
            return Response::redirect(Auth::isStaff() ? '/admin' : '/my-bookings');
        }
        return null;
    },
    'staff' => static function (Request $request): ?Response {
        if (!Auth::isStaff()) {
            return Response::redirect('/admin/login?next=' . urlencode($request->path()));
        }
        return null;
    },
    'manager' => static function (Request $request): ?Response {
        if (!Auth::isStaff()) {
            return Response::redirect('/admin/login?next=' . urlencode($request->path()));
        }
        if (!Auth::canManage()) {
            return new Response(
                '<!doctype html><html><head><meta charset="utf-8"><title>403</title></head><body style="font-family:system-ui;padding:48px">'
                . '<h1 style="font-size:22px">Manager or administrator access required</h1>'
                . '<p>Your role does not have permission for this action.</p>'
                . '<p><a href="/admin" style="color:#0f766e">Back to dashboard</a></p></body></html>',
                403,
                ['Content-Type' => 'text/html; charset=UTF-8']
            );
        }
        return null;
    },
    'admin' => static function (Request $request): ?Response {
        if (!Auth::isStaff()) {
            return Response::redirect('/admin/login');
        }
        if (!Auth::isAdmin()) {
            return new Response(
                '<!doctype html><html><head><meta charset="utf-8"><title>403</title></head><body style="font-family:system-ui;padding:48px">'
                . '<h1 style="font-size:22px">Administrator access required</h1><p>Ask a hotel administrator to change your role.</p>'
                . '<p><a href="/admin" style="color:#0f766e">Back to dashboard</a></p></body></html>',
                403,
                ['Content-Type' => 'text/html; charset=UTF-8']
            );
        }
        return null;
    },
    'maintenance' => static function (Request $request): ?Response {
        if (Settings::bool('maintenance_mode', false) && !Auth::isStaff()) {
            $maintenanceBody = '<!doctype html><html><head><meta charset="utf-8"><title>Maintenance</title></head><body style="font-family:system-ui;padding:48px;color:#1f2937"><h1 style="font-size:22px">We will be right back</h1><p>The hotel website is temporarily undergoing maintenance. Please try again shortly.</p></body></html>';
            try {
                $maintenanceBody = View::render('errors/maintenance', ['hotel' => App::hotel()], 'layouts/blank')->body();
            } catch (\Throwable $e) {
                Logger::warning('maintenance view render failed: ' . $e->getMessage());
            }
            return new Response(
                $maintenanceBody,
                503,
                ['Content-Type' => 'text/html; charset=UTF-8', 'Retry-After' => '3600']
            );
        }
        return null;
    },
];

$router = new Router($middleware);

(require NXB_ROOT . '/routes/web.php')($router);
(require NXB_ROOT . '/routes/admin.php')($router);
(require NXB_ROOT . '/routes/api.php')($router);

$router->fallback(static function (Request $request): Response {
    try {
        $content = View::render('errors/404', [
            'hotel' => App::hotel(),
            'title' => 'Page not found',
            'metaDescription' => '',
            'currentPath' => $request->path(),
        ], 'layouts/public');
        return new Response($content->body(), 404, ['Content-Type' => 'text/html; charset=UTF-8']);
    } catch (\Throwable $viewError) {
        Logger::warning('404 view render failed: ' . $viewError->getMessage());
        $html = '<!doctype html><html><head><meta charset="utf-8"><title>Page not found</title></head>'
            . '<body style="font-family:system-ui;padding:48px;color:#1f2937">'
            . '<h1 style="font-size:22px">Page not found</h1>'
            . '<p>The page you requested does not exist.</p>'
            . '<p><a href="/" style="color:#0f766e">Return to the hotel website</a></p></body></html>';
        return new Response($html, 404, ['Content-Type' => 'text/html; charset=UTF-8']);
    }
});

try {
    $router->dispatch($request);
} catch (Throwable $e) {
    $reference = 'ERR-' . strtoupper(bin2hex(random_bytes(6)));
    Logger::error('Request failed [' . $reference . ']: ' . $e->getMessage(), [
        'reference' => $reference,
        'exception' => get_class($e),
        'file' => $e->getFile(),
        'line' => $e->getLine(),
        'path' => $request->path(),
        'trace' => $e->getTraceAsString(),
    ]);
    $message = Config::get('app.debug', false)
        ? $e->getMessage()
        : 'We could not complete that request. Please try again. Reference: ' . $reference;
    if ($request->wantsJson()) {
        Response::json(['success' => false, 'error' => $message], 500)->send();
        return;
    }
    try {
        $content = View::render('errors/500', [
            'hotel' => App::hotel(),
            'message' => $message,
            'title' => 'Something went wrong',
            'metaDescription' => '',
        ], 'layouts/public');
        (new Response($content->body(), 500, ['Content-Type' => 'text/html; charset=UTF-8']))->send();
    } catch (\Throwable $viewError) {
        Logger::warning('500 view render failed: ' . $viewError->getMessage());
        $html = '<!doctype html><html><head><meta charset="utf-8"><title>Something went wrong</title></head>'
            . '<body style="font-family:system-ui;padding:48px;color:#1f2937">'
            . '<h1 style="font-size:22px">Something went wrong</h1>'
            . '<p>The request could not be completed. The hotel has been notified. Please try again in a moment.</p>'
            . '<p style="font-family:ui-monospace,monospace;font-size:.85rem;color:#64726f">Reference: ' . htmlspecialchars($reference, ENT_QUOTES) . '</p>'
            . '<p><a href="/" style="color:#0f766e">Return to the hotel website</a> · <a href="/contact" style="color:#0f766e">Contact the hotel</a></p></body></html>';
        http_response_code(500);
        echo $html;
    }
}
