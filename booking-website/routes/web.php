<?php

declare(strict_types=1);

use App\Controllers\AccountController;
use App\Controllers\AiController;
use App\Controllers\AuthController;
use App\Controllers\BookingController;
use App\Controllers\ContentController;
use App\Controllers\HomeController;
use App\Controllers\PaymentController;
use App\Controllers\ReviewController;
use App\Controllers\RoomController;
use App\Controllers\WebhookController;
use App\Core\Router;

return static function (Router $router): void {
    // Home and rooms
    $router->get('/', [HomeController::class, 'index']);
    $router->get('/rooms', [RoomController::class, 'index']);
    $router->get('/rooms/{slug}', [RoomController::class, 'show']);

    // Booking flow
    $router->get('/book', [BookingController::class, 'form']);
    $router->post('/book', [BookingController::class, 'store'], ['csrf']);
    $router->get('/booking/{ref}', [BookingController::class, 'show']);
    $router->get('/booking/{ref}/status', [BookingController::class, 'status']);
    $router->post('/booking/{ref}/cancel', [BookingController::class, 'cancel'], ['csrf']);
    $router->get('/booking/{ref}/document/{type}', [BookingController::class, 'document']);
    $router->get('/documents/{token}', [BookingController::class, 'documentByToken']);
    $router->get('/track', [BookingController::class, 'trackForm']);
    $router->post('/track', [BookingController::class, 'track'], ['csrf']);

    // Payments
    $router->get('/pay/{ref}', [PaymentController::class, 'show']);
    $router->post('/pay/{ref}/order', [PaymentController::class, 'order'], ['csrf']);
    $router->post('/pay/{ref}/verify', [PaymentController::class, 'verify'], ['csrf']);
    $router->get('/pay/{ref}/return', [PaymentController::class, 'return']);
    $router->post('/pay/{ref}/return', [PaymentController::class, 'return']);
    $router->post('/webhooks/razorpay', [WebhookController::class, 'razorpay']);
    $router->post('/webhooks/cashfree', [WebhookController::class, 'cashfree']);

    // Authentication
    $router->get('/login', [AuthController::class, 'loginForm'], ['guest']);
    $router->post('/login', [AuthController::class, 'login'], ['csrf', 'guest']);
    $router->get('/register', [AuthController::class, 'registerForm'], ['guest']);
    $router->post('/register', [AuthController::class, 'register'], ['csrf', 'guest']);
    $router->post('/logout', [AuthController::class, 'logout'], ['csrf']);
    $router->get('/forgot-password', [AuthController::class, 'forgotForm']);
    $router->post('/forgot-password', [AuthController::class, 'forgot'], ['csrf']);
    $router->get('/reset-password/{token}', [AuthController::class, 'resetForm']);
    $router->post('/reset-password', [AuthController::class, 'reset'], ['csrf']);
    $router->get('/verify-email/{token}', [AuthController::class, 'verifyEmail']);
    $router->get('/auth/google', [AuthController::class, 'googleRedirect']);
    $router->get('/auth/google/callback', [AuthController::class, 'googleCallback']);

    // Customer account
    $router->get('/my-bookings', [AccountController::class, 'index'], ['customer']);
    $router->get('/my-bookings/profile', [AccountController::class, 'profile'], ['customer']);
    $router->post('/my-bookings/profile', [AccountController::class, 'updateProfile'], ['csrf', 'customer']);
    $router->post('/my-bookings/password', [AccountController::class, 'changePassword'], ['csrf', 'customer']);

    // Hotel information
    $router->get('/gallery', [ContentController::class, 'gallery']);
    $router->get('/facilities', [ContentController::class, 'facilities']);
    $router->get('/restaurant', [ContentController::class, 'restaurant']);
    $router->get('/about', [ContentController::class, 'about']);
    $router->get('/faq', [ContentController::class, 'faq']);
    $router->get('/contact', [ContentController::class, 'contact']);
    $router->post('/contact', [ContentController::class, 'sendContact'], ['csrf']);
    $router->post('/feedback', [ContentController::class, 'feedback'], ['csrf']);

    // Guest reviews
    $router->get('/reviews', [ReviewController::class, 'index']);
    $router->post('/reviews', [ReviewController::class, 'store'], ['csrf']);

    // Website AI assistant
    $router->post('/ai/chat', [AiController::class, 'chat'], ['csrf']);

    // Policies and legal pages are database-managed. Each route captures its
    // own slug, because the router passes only the request to static paths.
    foreach (['terms', 'privacy', 'booking-policy', 'cancellation', 'refund', 'cookie', 'payment-policy'] as $slug) {
        $router->get('/' . $slug, static fn ($request) => (new ContentController())->page($request, $slug));
    }

    // SEO endpoints
    $router->get('/sitemap.xml', [ContentController::class, 'sitemap']);
    $router->get('/robots.txt', [ContentController::class, 'robots']);
};
