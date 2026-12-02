<?php
/**
 * Nexuzy Booking — installer entry point inside the public document root.
 *
 * Apache serves this file directly (it exists), so https://your-domain.com/install/
 * reaches the wizard even when the hosting account can only publish public/.
 * The wizard refuses to run once storage/installed.lock exists.
 */

declare(strict_types=1);

$installer = dirname(__DIR__, 2) . '/installer/index.php';

if (!is_file($installer)) {
    http_response_code(404);
    header('Content-Type: text/plain; charset=UTF-8');
    echo "The installer folder is missing. Upload booking-website/installer/ and reload this page.\n";
    exit;
}

require $installer;
