<?php
/**
 * Nexuzy Booking — configuration example.
 *
 * The installer writes config/config.php automatically. Copy this file only if
 * you are configuring the application by hand.
 *
 * Keep this file outside the public document root, or (on shared hosting that
 * requires public_html) use the protected layout described in INSTALLATION.md.
 */

return [
    'app' => [
        // Public product name. The hotel name is stored in the database.
        'name' => 'Nexuzy Booking',
        // Full public URL without a trailing slash. Used in emails and PDF links.
        'url' => 'https://www.yourhotel.com',
        // 32 random bytes, base64 encoded. Generate with:
        //   php -r "echo base64_encode(random_bytes(32));"
        'key' => 'REPLACE_WITH_A_32_BYTE_BASE64_KEY',
        'timezone' => 'Asia/Kolkata',
        'location' => 'Asia/Kolkata',
        'debug' => false,
        // Only enable when the site runs behind a trusted reverse proxy/CDN.
        'trust_proxy' => false,
        // Optional: base64 Ed25519 public key used to verify downloaded update
        // packages. When set, an update without a valid <package>.zip.sig is
        // refused. See SECURITY.md ("Release authenticity").
        'update_public_key' => '',
    ],
    'db' => [
        'host' => 'localhost',
        'port' => 3306,
        'database' => 'nexuzy_booking',
        'username' => 'nexuzy_user',
        'password' => 'change-me',
        'charset' => 'utf8mb4',
    ],
    'session' => [
        'name' => 'nxb_session',
    ],
];
