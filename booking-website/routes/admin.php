<?php

declare(strict_types=1);

use App\Controllers\Admin\BackupController;
use App\Controllers\Admin\ContentController;
use App\Controllers\Admin\CustomerController;
use App\Controllers\Admin\DiagnosticController;
use App\Controllers\Admin\DashboardController;
use App\Controllers\Admin\LogController;
use App\Controllers\Admin\PaymentController;
use App\Controllers\Admin\RateController;
use App\Controllers\Admin\ReservationController;
use App\Controllers\Admin\RoomController;
use App\Controllers\Admin\SecurityController;
use App\Controllers\Admin\SettingController;
use App\Controllers\Admin\StaffController;
use App\Controllers\Admin\SupportController;
use App\Controllers\Admin\UpdateController;
use App\Core\Router;

return static function (Router $router): void {
    $router->get('/admin/login', [DashboardController::class, 'loginForm']);
    $router->post('/admin/login', [DashboardController::class, 'login'], ['csrf']);
    // Second step for accounts that enabled an authenticator app.
    $router->get('/admin/login/2fa', [DashboardController::class, 'twoFactorForm']);
    $router->post('/admin/login/2fa', [DashboardController::class, 'verifyTwoFactor'], ['csrf']);

    $router->get('/admin', [DashboardController::class, 'index'], ['staff']);
    $router->post('/admin/logout', [DashboardController::class, 'logout'], ['csrf']);

    // Per-account sign-in security (authenticator app).
    $router->get('/admin/security', [SecurityController::class, 'index'], ['staff']);
    $router->post('/admin/security/setup', [SecurityController::class, 'beginSetup'], ['csrf', 'staff']);
    $router->post('/admin/security/enable', [SecurityController::class, 'enable'], ['csrf', 'staff']);
    $router->post('/admin/security/disable', [SecurityController::class, 'disable'], ['csrf', 'staff']);
    $router->post('/admin/security/recovery', [SecurityController::class, 'regenerateRecovery'], ['csrf', 'staff']);

    // Reservations
    $router->get('/admin/reservations', [ReservationController::class, 'index'], ['staff']);
    $router->get('/admin/reservations/{id}', [ReservationController::class, 'show'], ['staff']);
    $router->post('/admin/reservations/{id}/confirm', [ReservationController::class, 'confirm'], ['csrf', 'staff']);
    $router->post('/admin/reservations/{id}/reject', [ReservationController::class, 'reject'], ['csrf', 'staff']);
    $router->post('/admin/reservations/{id}/request-advance', [ReservationController::class, 'requestAdvance'], ['csrf', 'staff']);
    $router->post('/admin/reservations/{id}/cancel', [ReservationController::class, 'cancel'], ['csrf', 'staff']);
    $router->post('/admin/reservations/{id}/note', [ReservationController::class, 'note'], ['csrf', 'staff']);
    $router->post('/admin/reservations/{id}/email', [ReservationController::class, 'email'], ['csrf', 'staff']);
    $router->post('/admin/reservations/{id}/payment', [PaymentController::class, 'recordManual'], ['csrf', 'manager']);
    $router->post('/admin/reservations/{id}/refund', [PaymentController::class, 'refund'], ['csrf', 'admin']);
    $router->get('/admin/reservations/{id}/document/{type}', [ReservationController::class, 'document'], ['staff']);
    $router->post('/admin/reservations/{id}/sync', [ReservationController::class, 'resync'], ['csrf', 'staff']);

    // Customers and staff
    $router->get('/admin/customers', [CustomerController::class, 'index'], ['staff']);
    $router->get('/admin/customers/{id}', [CustomerController::class, 'show'], ['staff']);
    $router->post('/admin/customers/{id}/toggle', [CustomerController::class, 'toggle'], ['csrf', 'admin']);
    $router->get('/admin/staff', [StaffController::class, 'index'], ['admin']);
    $router->post('/admin/staff', [StaffController::class, 'store'], ['csrf', 'admin']);
    $router->post('/admin/staff/{id}', [StaffController::class, 'update'], ['csrf', 'admin']);
    $router->post('/admin/staff/{id}/delete', [StaffController::class, 'destroy'], ['csrf', 'admin']);

    // Rooms, media and rates
    $router->get('/admin/rooms', [RoomController::class, 'index'], ['staff']);
    $router->get('/admin/rooms/{id}', [RoomController::class, 'show'], ['staff']);
    $router->post('/admin/rooms/{id}', [RoomController::class, 'update'], ['csrf', 'staff']);
    $router->post('/admin/rooms/{id}/media', [RoomController::class, 'uploadMedia'], ['csrf', 'staff']);
    $router->post('/admin/rooms/{id}/media/{mediaId}/delete', [RoomController::class, 'deleteMedia'], ['csrf', 'staff']);
    $router->post('/admin/rooms/{id}/sync', [RoomController::class, 'requestSync'], ['csrf', 'staff']);
    $router->get('/admin/availability', [RoomController::class, 'availability'], ['staff']);
    $router->post('/admin/availability/sync', [RoomController::class, 'syncNow'], ['csrf', 'staff']);
    $router->get('/admin/rates', [RateController::class, 'rates'], ['manager']);
    $router->post('/admin/rates', [RateController::class, 'storeRate'], ['csrf', 'manager']);
    $router->post('/admin/rates/{id}/toggle', [RateController::class, 'toggleRate'], ['csrf', 'manager']);
    $router->post('/admin/rates/{id}/delete', [RateController::class, 'deleteRate'], ['csrf', 'manager']);
    $router->get('/admin/coupons', [RateController::class, 'coupons'], ['manager']);
    $router->post('/admin/coupons', [RateController::class, 'storeCoupon'], ['csrf', 'manager']);
    $router->post('/admin/coupons/{id}/delete', [RateController::class, 'deleteCoupon'], ['csrf', 'manager']);

    // Payments and refunds
    $router->get('/admin/payments', [PaymentController::class, 'index'], ['staff']);
    $router->get('/admin/payments/{id}', [PaymentController::class, 'show'], ['staff']);
    $router->post('/admin/payments/reconcile', [PaymentController::class, 'reconcile'], ['csrf', 'admin']);
    $router->get('/admin/refunds', [PaymentController::class, 'refunds'], ['staff']);
    $router->post('/admin/refunds/{id}/processed', [PaymentController::class, 'markRefundProcessed'], ['csrf', 'admin']);

    // Software updates (administrator only). Every POST is CSRF-protected and
    // re-checks the admin role inside the controller.
    $router->get('/admin/updates', [UpdateController::class, 'index'], ['admin']);
    $router->post('/admin/updates/check', [UpdateController::class, 'check'], ['csrf', 'admin']);
    $router->post('/admin/updates/download', [UpdateController::class, 'download'], ['csrf', 'admin']);
    $router->post('/admin/updates/install', [UpdateController::class, 'install'], ['csrf', 'admin']);
    $router->get('/admin/updates/install', [UpdateController::class, 'installHelp'], ['admin']);
    $router->post('/admin/updates/backup', [UpdateController::class, 'backup'], ['csrf', 'admin']);
    $router->post('/admin/updates/channel', [UpdateController::class, 'channel'], ['csrf', 'admin']);
    $router->post('/admin/updates/discard', [UpdateController::class, 'discard'], ['csrf', 'admin']);
    $router->post('/admin/updates/maintenance', [UpdateController::class, 'maintenanceOff'], ['csrf', 'admin']);
    $router->get('/admin/updates/release-notes', [UpdateController::class, 'releaseNotes'], ['admin']);
    $router->get('/admin/updates/history', [UpdateController::class, 'history'], ['admin']);

    // Settings modules
    $router->get('/admin/diagnostics', [DiagnosticController::class, 'index'], ['admin']);
    $router->get('/admin/settings', [SettingController::class, 'index'], ['admin']);
    $router->post('/admin/settings/hotel', [SettingController::class, 'hotel'], ['csrf', 'admin']);
    $router->post('/admin/settings/booking', [SettingController::class, 'booking'], ['csrf', 'admin']);
    $router->post('/admin/settings/payments', [SettingController::class, 'payments'], ['csrf', 'admin']);
    $router->post('/admin/settings/smtp', [SettingController::class, 'smtp'], ['csrf', 'admin']);
    $router->post('/admin/settings/smtp/test', [SettingController::class, 'testEmail'], ['csrf', 'admin']);
    $router->post('/admin/settings/smtp/check', [SettingController::class, 'testSmtp'], ['csrf', 'admin']);
    $router->post('/admin/settings/smtp/send-queue', [SettingController::class, 'sendQueuedEmails'], ['csrf', 'admin']);
    $router->post('/admin/settings/jobs/run', [SettingController::class, 'runJobs'], ['csrf', 'admin']);
    $router->post('/admin/settings/google', [SettingController::class, 'google'], ['csrf', 'admin']);
    $router->post('/admin/settings/google/test', [SettingController::class, 'testGoogle'], ['csrf', 'admin']);
    $router->post('/admin/settings/razorpay', [SettingController::class, 'razorpay'], ['csrf', 'admin']);
    $router->post('/admin/settings/razorpay/toggle', [SettingController::class, 'toggleRazorpay'], ['csrf', 'admin']);
    $router->post('/admin/settings/cashfree/toggle', [SettingController::class, 'toggleCashfree'], ['csrf', 'admin']);
    $router->post('/admin/settings/paytm/toggle', [SettingController::class, 'togglePaytm'], ['csrf', 'admin']);
    $router->post('/admin/settings/seo', [SettingController::class, 'seo'], ['csrf', 'admin']);
    $router->post('/admin/settings/google-reviews', [SettingController::class, 'googleReviews'], ['csrf', 'admin']);
    $router->post('/admin/settings/google-reviews/test', [SettingController::class, 'testGoogleReviews'], ['csrf', 'admin']);
    $router->post('/admin/settings/appearance', [SettingController::class, 'appearance'], ['csrf', 'admin']);
    $router->post('/admin/settings/pms', [SettingController::class, 'pms'], ['csrf', 'admin']);
    $router->post('/admin/settings/pms/generate', [SettingController::class, 'generatePmsCredentials'], ['csrf', 'admin']);
    $router->post('/admin/settings/pms/revoke', [SettingController::class, 'revokePms'], ['csrf', 'admin']);
    $router->post('/admin/settings/branding', [SettingController::class, 'branding'], ['csrf', 'admin']);
    $router->post('/admin/settings/css', [SettingController::class, 'customCss'], ['csrf', 'admin']);
    $router->post('/admin/settings/policies', [SettingController::class, 'policies'], ['csrf', 'admin']);
    $router->post('/admin/settings/policies/generate', [SettingController::class, 'generatePolicies'], ['csrf', 'admin']);
    $router->post('/admin/settings/website', [SettingController::class, 'website'], ['csrf', 'admin']);
    $router->post('/admin/settings/documents', [SettingController::class, 'documents'], ['csrf', 'admin']);
    $router->post('/admin/settings/ai', [SettingController::class, 'ai'], ['csrf', 'admin']);
    $router->post('/admin/settings/ai/test', [SettingController::class, 'testAi'], ['csrf', 'admin']);
    $router->post('/admin/ai/generate', [SettingController::class, 'generateAi'], ['csrf', 'manager']);

    // Content
    $router->get('/admin/pages', [ContentController::class, 'pages'], ['admin']);
    $router->get('/admin/pages/{id}', [ContentController::class, 'editPage'], ['admin']);
    $router->post('/admin/pages/{id}', [ContentController::class, 'updatePage'], ['csrf', 'admin']);
    $router->post('/admin/pages', [ContentController::class, 'createPage'], ['csrf', 'admin']);
    $router->post('/admin/pages/{id}/delete', [ContentController::class, 'deletePage'], ['csrf', 'admin']);
    $router->get('/admin/reviews', [ContentController::class, 'reviews'], ['staff']);
    $router->post('/admin/reviews/{id}/approve', [ContentController::class, 'approveReview'], ['csrf', 'staff']);
    $router->post('/admin/reviews/{id}/reject', [ContentController::class, 'rejectReview'], ['csrf', 'staff']);
    $router->post('/admin/reviews/{id}/delete', [ContentController::class, 'deleteReview'], ['csrf', 'admin']);
    $router->get('/admin/faq', [ContentController::class, 'faqs'], ['staff']);
    $router->post('/admin/faq', [ContentController::class, 'storeFaq'], ['csrf', 'staff']);
    $router->post('/admin/faq/{id}', [ContentController::class, 'updateFaq'], ['csrf', 'staff']);
    $router->post('/admin/faq/{id}/delete', [ContentController::class, 'deleteFaq'], ['csrf', 'staff']);
    $router->get('/admin/gallery', [ContentController::class, 'gallery'], ['staff']);
    $router->post('/admin/gallery', [ContentController::class, 'uploadGallery'], ['csrf', 'staff']);
    $router->post('/admin/gallery/{id}/delete', [ContentController::class, 'deleteGallery'], ['csrf', 'staff']);
    $router->get('/admin/testimonials', [ContentController::class, 'testimonials'], ['staff']);
    $router->post('/admin/testimonials', [ContentController::class, 'storeTestimonial'], ['csrf', 'staff']);
    $router->post('/admin/testimonials/{id}/delete', [ContentController::class, 'deleteTestimonial'], ['csrf', 'staff']);
    $router->get('/admin/amenities', [ContentController::class, 'amenities'], ['staff']);
    $router->post('/admin/amenities', [ContentController::class, 'storeAmenity'], ['csrf', 'staff']);
    $router->post('/admin/amenities/{id}/delete', [ContentController::class, 'deleteAmenity'], ['csrf', 'staff']);

    // Guest messages from the website contact form
    $router->get('/admin/messages', [SupportController::class, 'index'], ['staff']);
    $router->get('/admin/messages/{id}', [SupportController::class, 'show'], ['staff']);
    $router->post('/admin/messages/{id}/reply', [SupportController::class, 'reply'], ['csrf', 'staff']);
    $router->post('/admin/messages/{id}/close', [SupportController::class, 'close'], ['csrf', 'staff']);

    // Backups and logs
    $router->get('/admin/backups', [BackupController::class, 'index'], ['admin']);
    $router->post('/admin/backups/database', [BackupController::class, 'database'], ['csrf', 'admin']);
    $router->post('/admin/backups/full', [BackupController::class, 'full'], ['csrf', 'admin']);
    $router->post('/admin/backups/restore', [BackupController::class, 'restore'], ['csrf', 'admin']);
    $router->post('/admin/backups/remote', [BackupController::class, 'saveRemote'], ['csrf', 'admin']);
    $router->post('/admin/backups/remote/test', [BackupController::class, 'testRemote'], ['csrf', 'admin']);
    $router->post('/admin/backups/upload/{file}', [BackupController::class, 'uploadRemote'], ['csrf', 'admin']);
    $router->get('/admin/backups/download/{file}', [BackupController::class, 'download'], ['admin']);
    $router->get('/admin/logs', [LogController::class, 'index'], ['staff']);
    $router->post('/admin/logs/retry/{id}', [LogController::class, 'retry'], ['csrf', 'staff']);
};
