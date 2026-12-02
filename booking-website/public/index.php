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
    Response::json([
        'status' => $healthy ? 'ok' : 'degraded',
        'product' => 'Nexuzy Booking',
        'version' => NXB_VERSION,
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
            return new Response(
                View::render('errors/maintenance', ['hotel' => App::hotel()], 'layouts/blank')->body(),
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
    $content = View::render('errors/404', [
        'hotel' => App::hotel(),
        'title' => 'Page not found',
        'metaDescription' => '',
        'currentPath' => $request->path(),
    ], 'layouts/public');
    return new Response($content->body(), 404, ['Content-Type' => 'text/html; charset=UTF-8']);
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
    $content = View::render('errors/500', [
        'hotel' => App::hotel(),
        'message' => $message,
        'title' => 'Something went wrong',
        'metaDescription' => '',
    ], 'layouts/public');
    (new Response($content->body(), 500, ['Content-Type' => 'text/html; charset=UTF-8']))->send();
}
