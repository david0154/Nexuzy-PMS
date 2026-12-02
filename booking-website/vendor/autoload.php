<?php
/**
 * Bundled dependency autoloader for Nexuzy Booking.
 *
 * The cPanel release ZIP ships PHPMailer inside vendor/ so shared hosting never
 * needs Composer, SSH or a build step during normal installation.
 */

declare(strict_types=1);

spl_autoload_register(static function (string $class): void {
    $prefix = 'PHPMailer\\PHPMailer\\';
    if (strncmp($class, $prefix, strlen($prefix)) !== 0) {
        return;
    }
    $relative = substr($class, strlen($prefix));
    if (!preg_match('/^[A-Za-z0-9_]+$/', $relative)) {
        return;
    }
    $file = __DIR__ . '/PHPMailer/src/' . $relative . '.php';
    if (is_file($file)) {
        require_once $file;
    }
});

if (!defined('NXB_PHPMAILER_BUNDLED')) {
    define('NXB_PHPMAILER_BUNDLED', '6.9.1');
}
