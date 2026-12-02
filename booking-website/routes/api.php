<?php

declare(strict_types=1);

use App\Controllers\ApiController;
use App\Controllers\PmsApiController;
use App\Core\Router;

return static function (Router $router): void {
    // Nexuzy PMS outbound integration. Every request is HMAC-signed by the PMS.
    $router->post('/api/pms/handshake', [PmsApiController::class, 'handshake']);
    $router->post('/api/pms/pull', [PmsApiController::class, 'pull']);
    $router->post('/api/pms/ack', [PmsApiController::class, 'ack']);
    $router->post('/api/pms/push', [PmsApiController::class, 'push']);
    $router->post('/api/pms/status', [PmsApiController::class, 'status']);

    // Public availability lookup used by the booking form.
    $router->get('/api/availability', [ApiController::class, 'availability']);
};
