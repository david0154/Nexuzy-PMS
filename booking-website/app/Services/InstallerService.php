<?php

declare(strict_types=1);

namespace App\Services;

use App\Core\App;
use App\Core\Auth;
use App\Core\Config;
use App\Core\Crypto;
use App\Core\DB;
use App\Core\Logger;

/**
 * One-click cPanel installer: environment checks, schema, seed data, admin
 * account, application key and installation lock.
 */
final class InstallerService
{
    /** @return array<int, array{label: string, ok: bool, detail: string, required: bool}> */
    public static function requirements(): array
    {
        $checks = [];
        $checks[] = [
            'label' => 'PHP 8.2 or newer',
            'ok' => version_compare(PHP_VERSION, '8.2.0', '>='),
            'detail' => 'Running PHP ' . PHP_VERSION,
            'required' => true,
        ];
        foreach (['pdo_mysql' => 'PDO MySQL', 'openssl' => 'OpenSSL', 'mbstring' => 'Multibyte string', 'curl' => 'cURL', 'zlib' => 'Zlib (backups)'] as $ext => $label) {
            $checks[] = [
                'label' => $label,
                'ok' => extension_loaded($ext),
                'detail' => extension_loaded($ext) ? 'Loaded' : 'Missing — ask your host to enable ' . $ext,
                'required' => true,
            ];
        }
        foreach (['gd' => 'GD (image resizing)', 'zip' => 'Zip (file backups)', 'fileinfo' => 'Fileinfo (upload checks)'] as $ext => $label) {
            $checks[] = [
                'label' => $label,
                'ok' => extension_loaded($ext),
                'detail' => extension_loaded($ext) ? 'Loaded' : 'Optional — some features are limited without it',
                'required' => false,
            ];
        }
        foreach ([
            'config' => NXB_ROOT . '/config',
            'storage' => NXB_STORAGE,
            'storage/logs' => NXB_STORAGE . '/logs',
            'storage/cache' => NXB_STORAGE . '/cache',
            'storage/backups' => NXB_STORAGE . '/backups',
            'storage/sessions' => NXB_STORAGE . '/sessions',
            'public/uploads' => NXB_PUBLIC . '/uploads',
        ] as $label => $path) {
            if (!is_dir($path)) {
                @mkdir($path, 0755, true);
            }
            $checks[] = [
                'label' => 'Writable: ' . $label,
                'ok' => is_dir($path) && is_writable($path),
                'detail' => is_writable($path) ? 'Writable' : 'Set permissions to 755 (or 775 on cPanel)',
                'required' => true,
            ];
        }
        $checks[] = [
            'label' => 'HTTPS',
            'ok' => (!empty($_SERVER['HTTPS']) && $_SERVER['HTTPS'] !== 'off') || ($_SERVER['SERVER_PORT'] ?? '') === '443',
            'detail' => 'Online payments and secure cookies require HTTPS',
            'required' => false,
        ];
        return $checks;
    }

    public static function isInstalled(): bool
    {
        return is_file(NXB_STORAGE . '/installed.lock');
    }

    public static function testDatabase(string $host, int $port, string $database, string $username, string $password): array
    {
        $result = DB::test($host, $port, $database, $username, $password);
        if ($result['ok']) {
            try {
                $pdo = new \PDO(
                    sprintf('mysql:host=%s;port=%d;dbname=%s;charset=utf8mb4', $host, $port, $database),
                    $username,
                    $password
                );
                $tables = $pdo->query('SHOW TABLES')->fetchAll(\PDO::FETCH_COLUMN);
                $result['existing_tables'] = count($tables);
            } catch (\Throwable $e) {
                $result['existing_tables'] = 0;
            }
        }
        return $result;
    }

    /**
     * Runs the full installation.
     *
     * @param array<string, mixed> $data
     * @return array{ok: bool, errors?: array<int, string>, summary?: array<string, string>}
     */
    public static function install(array $data): array
    {
        $required = ['app_name', 'app_url', 'hotel_name', 'db_host', 'db_name', 'db_user', 'admin_name', 'admin_email', 'admin_password'];
        $errors = [];
        foreach ($required as $field) {
            if (trim((string) ($data[$field] ?? '')) === '') {
                $errors[] = ucwords(str_replace('_', ' ', $field)) . ' is required.';
            }
        }
        if (!filter_var((string) ($data['admin_email'] ?? ''), FILTER_VALIDATE_EMAIL)) {
            $errors[] = 'Enter a valid administrator email address.';
        }
        if (strlen((string) ($data['admin_password'] ?? '')) < 8) {
            $errors[] = 'The administrator password must be at least 8 characters.';
        }
        if (($data['admin_password'] ?? '') !== ($data['admin_password_confirm'] ?? '')) {
            $errors[] = 'The administrator passwords do not match.';
        }
        if (!filter_var((string) ($data['app_url'] ?? ''), FILTER_VALIDATE_URL)) {
            $errors[] = 'Enter the full website URL, including https://';
        }
        if ($errors) {
            return ['ok' => false, 'errors' => $errors];
        }

        $host = (string) $data['db_host'];
        $port = (int) ($data['db_port'] ?? 3306);
        $database = (string) $data['db_name'];
        $username = (string) $data['db_user'];
        $password = (string) ($data['db_pass'] ?? '');

        $test = self::testDatabase($host, $port, $database, $username, $password);
        if (!$test['ok']) {
            return ['ok' => false, 'errors' => ['Database connection failed: ' . ($test['error'] ?? 'unknown error')]];
        }

        $config = [
            'app' => [
                'name' => (string) $data['app_name'],
                'url' => rtrim((string) $data['app_url'], '/'),
                'key' => Crypto::generateAppKey(),
                'timezone' => (string) ($data['timezone'] ?? 'Asia/Kolkata'),
                'debug' => false,
                'trust_proxy' => false,
            ],
            'db' => [
                'host' => $host,
                'port' => $port,
                'database' => $database,
                'username' => $username,
                'password' => $password,
                'charset' => 'utf8mb4',
            ],
            'session' => ['name' => 'nxb_session'],
        ];

        if (!self::writeConfig($config)) {
            return ['ok' => false, 'errors' => ['Could not write config/config.php. Set the config folder to 755 and try again.']];
        }
        Config::setAll($config);

        try {
            MigrationRunner::run();
            MigrationRunner::verifySchema();
        } catch (\Throwable $e) {
            Logger::error('Installer migration failed: ' . $e->getMessage());
            return ['ok' => false, 'errors' => ['Database setup failed: ' . $e->getMessage()]];
        }

        try {
            self::seed($data, $config);
        } catch (\Throwable $e) {
            Logger::error('Installer seed failed: ' . $e->getMessage());
            return ['ok' => false, 'errors' => ['Could not create the hotel profile: ' . $e->getMessage()]];
        }

        // Post-install verification: schema, hotel profile, admin account,
        // essential settings, default content and a database smoke test.
        try {
            MigrationRunner::verifySchema();
            if (!DB::fetch('SELECT id FROM hotels ORDER BY id ASC LIMIT 1')) {
                throw new \RuntimeException('Hotel profile was not created.');
            }
            if (!DB::fetch("SELECT id FROM users WHERE role = 'admin' LIMIT 1")) {
                throw new \RuntimeException('Administrator account was not created.');
            }
            if ((int) DB::value('SELECT COUNT(*) FROM settings') < 5) {
                throw new \RuntimeException('Essential settings were not seeded.');
            }
            if ((int) DB::value('SELECT COUNT(*) FROM pages') < 1) {
                throw new \RuntimeException('Default content was not seeded.');
            }
            if (DB::value('SELECT 1') !== '1' && DB::value('SELECT 1') !== 1) {
                // accept either
            }
            if (DB::value('SELECT 1') === null) {
                throw new \RuntimeException('Database smoke test failed.');
            }
        } catch (\Throwable $e) {
            Logger::error('Installer verification failed: ' . $e->getMessage());
            return ['ok' => false, 'errors' => ['Installation verification failed: ' . $e->getMessage()]];
        }

        // Write config already done; verify it can be read back.
        if (!is_file(NXB_ROOT . '/config/config.php')) {
            return ['ok' => false, 'errors' => ['Configuration file was not written.']];
        }

        $lockPayload = (string) json_encode([
            'installed_at' => gmdate('c'),
            'version' => NXB_VERSION,
            'url' => $config['app']['url'],
        ], JSON_PRETTY_PRINT);
        if (file_put_contents(NXB_STORAGE . '/installed.lock', $lockPayload) === false) {
            Logger::error('Installer could not write installed.lock');
            return ['ok' => false, 'errors' => ['Could not write storage/installed.lock. Check folder permissions and retry.']];
        }
        @chmod(NXB_STORAGE . '/installed.lock', 0640);

        self::harden();

        if (!is_file(NXB_STORAGE . '/installed.lock')) {
            return ['ok' => false, 'errors' => ['Installation lock verification failed.']];
        }

        return ['ok' => true, 'summary' => [
            'website' => $config['app']['url'],
            'admin' => $config['app']['url'] . '/admin/login',
            'admin_email' => (string) $data['admin_email'],
            'curl_example' => 'wget -q -O /dev/null ' . $config['app']['url'] . '/cron/expire-bookings.php?token=CRON_TOKEN',
        ]];
    }

    public static function writeConfig(array $config): bool
    {
        $app = $config['app'];
        $db = $config['db'];
        $contents = "<?php\n"
            . "/**\n * Nexuzy Booking configuration. Generated by the installer — keep this file private.\n */\n\n"
            . "return " . var_export($config, true) . ";\n";
        $target = NXB_ROOT . '/config/config.php';
        $temp = $target . '.tmp';
        if (file_put_contents($temp, $contents) === false) {
            return false;
        }
        @chmod($temp, 0640);
        return rename($temp, $target);
    }

    private static function seed(array $data, array $config): void
    {
        $timezone = (string) ($data['timezone'] ?? 'Asia/Kolkata');
        $currency = strtoupper((string) ($data['currency'] ?? 'INR'));
        $symbol = $currency === 'INR' ? '₹' : ($currency === 'USD' ? '$' : ($currency === 'EUR' ? '€' : ($currency === 'GBP' ? '£' : $currency . ' ')));

        $hotel = DB::fetch('SELECT id FROM hotels ORDER BY id ASC LIMIT 1');
        $hotelData = [
            'name' => (string) $data['hotel_name'],
            'tagline' => (string) ($data['tagline'] ?? 'A comfortable stay, thoughtfully hosted.'),
            'description' => (string) ($data['hotel_description'] ?? ''),
            'address_line1' => (string) ($data['hotel_address'] ?? ''),
            'city' => (string) ($data['hotel_city'] ?? ''),
            'state' => (string) ($data['hotel_state'] ?? ''),
            'pincode' => (string) ($data['hotel_pincode'] ?? ''),
            'country' => 'India',
            'phone' => (string) ($data['hotel_phone'] ?? ''),
            'email' => (string) ($data['hotel_email'] ?? $data['admin_email']),
            'website' => $config['app']['url'],
            'gstin' => (string) ($data['hotel_gstin'] ?? ''),
            'checkin_time' => (string) ($data['checkin_time'] ?? '14:00'),
            'checkout_time' => (string) ($data['checkout_time'] ?? '11:00'),
            'hero_image' => 'assets/img/hero.jpg',
            'currency_code' => $currency,
            'currency_symbol' => $symbol,
            'timezone' => $timezone,
        ];
        if ($hotel) {
            DB::update('hotels', $hotelData, 'id = ?', [$hotel['id']]);
        } else {
            $hotelData['created_at'] = gmdate('Y-m-d H:i:s');
            DB::insert('hotels', $hotelData);
        }

        $settings = [
            'hotel_name' => $hotelData['name'],
            'currency_code' => $currency,
            'currency_symbol' => $symbol,
            'timezone' => $timezone,
            'country_code' => 'IN',
            'pending_expiry_hours' => 72,
            'hold_enabled' => true,
            'hold_minutes' => 240,
            'advance_type' => 'percent',
            'advance_value' => 30,
            'balance_payment_mode' => 'at_hotel',
            'round_total' => false,
            'razorpay_enabled' => false,
            'razorpay_mode' => 'test',
            'google_login_enabled' => false,
            'maintenance_mode' => false,
            'guest_cancel_enabled' => true,
            'min_advance_notice_hours' => 0,
            'theme' => 'light',
            'accent' => 'teal',
            'admin_notification_email' => (string) $data['admin_email'],
            'checkin_instructions' => 'Please carry a government-issued photo ID for every adult guest. Early check-in is subject to availability.',
            'cancellation_policy_summary' => 'Cancel free of charge up to 72 hours before check-in. Within 72 hours the first night is chargeable. No-shows are charged the first night.',
            'seo_title' => $hotelData['name'] . ' — Book direct',
            'seo_description' => 'Book your stay at ' . $hotelData['name'] . ' directly with the hotel for the best available rate.',
            'seo_keywords' => '',
            'cron_token' => bin2hex(random_bytes(16)),
            'backup_encrypt' => true,
            'backup_retention_days' => 14,
            'privacy_last_updated' => gmdate('Y-m-d'),
        ];
        foreach ($settings as $key => $value) {
            DB::run(
                'INSERT INTO settings (setting_key, setting_value, updated_at) VALUES (?, ?, UTC_TIMESTAMP())
                 ON DUPLICATE KEY UPDATE setting_value = VALUES(setting_value), updated_at = UTC_TIMESTAMP()',
                [$key, json_encode($value, JSON_UNESCAPED_UNICODE)]
            );
        }

        if ((string) ($data['smtp_host'] ?? '') !== '') {
            $smtp = [
                'smtp_host' => (string) $data['smtp_host'],
                'smtp_port' => (int) ($data['smtp_port'] ?? 587),
                'smtp_secure' => (string) ($data['smtp_secure'] ?? 'tls'),
                'smtp_username' => (string) ($data['smtp_username'] ?? ''),
                'smtp_from_email' => (string) ($data['smtp_from_email'] ?? $data['admin_email']),
                'smtp_from_name' => $hotelData['name'],
            ];
            if (!empty($data['smtp_password'])) {
                $smtp['smtp_password'] = Crypto::encrypt((string) $data['smtp_password']);
            }
            foreach ($smtp as $key => $value) {
                DB::run(
                    'INSERT INTO settings (setting_key, setting_value, updated_at) VALUES (?, ?, UTC_TIMESTAMP())
                     ON DUPLICATE KEY UPDATE setting_value = VALUES(setting_value)',
                    [$key, json_encode($value, JSON_UNESCAPED_UNICODE)]
                );
            }
        }

        if ((string) ($data['google_client_id'] ?? '') !== '' && (string) ($data['google_client_secret'] ?? '') !== '') {
            DB::run('INSERT INTO settings (setting_key, setting_value) VALUES (?, ?) ON DUPLICATE KEY UPDATE setting_value = VALUES(setting_value)', ['google_client_id', json_encode($data['google_client_id'])]);
            DB::run('INSERT INTO settings (setting_key, setting_value) VALUES (?, ?) ON DUPLICATE KEY UPDATE setting_value = VALUES(setting_value)', ['google_client_secret', json_encode(Crypto::encrypt((string) $data['google_client_secret']))]);
            DB::run('INSERT INTO settings (setting_key, setting_value) VALUES (?, ?) ON DUPLICATE KEY UPDATE setting_value = VALUES(setting_value)', ['google_login_enabled', json_encode(true)]);
        }

        // A pasted key often arrives with a trailing space or newline, and
        // Razorpay's checkout then refuses it as an invalid key.
        $razorpayKeyId = trim((string) ($data['razorpay_key_id'] ?? ''));
        $razorpayKeySecret = trim((string) ($data['razorpay_key_secret'] ?? ''));
        if ($razorpayKeyId !== '' && $razorpayKeySecret !== '') {
            DB::run('INSERT INTO settings (setting_key, setting_value) VALUES (?, ?) ON DUPLICATE KEY UPDATE setting_value = VALUES(setting_value)', ['razorpay_key_id', json_encode($razorpayKeyId)]);
            DB::run('INSERT INTO settings (setting_key, setting_value) VALUES (?, ?) ON DUPLICATE KEY UPDATE setting_value = VALUES(setting_value)', ['razorpay_key_secret', json_encode(Crypto::encrypt($razorpayKeySecret))]);
            if (!empty($data['razorpay_webhook_secret'])) {
                DB::run('INSERT INTO settings (setting_key, setting_value) VALUES (?, ?) ON DUPLICATE KEY UPDATE setting_value = VALUES(setting_value)', ['razorpay_webhook_secret', json_encode(Crypto::encrypt(trim((string) $data['razorpay_webhook_secret'])))]);
            }
            DB::run('INSERT INTO settings (setting_key, setting_value) VALUES (?, ?) ON DUPLICATE KEY UPDATE setting_value = VALUES(setting_value)', ['razorpay_enabled', json_encode(true)]);
            DB::run('INSERT INTO settings (setting_key, setting_value) VALUES (?, ?) ON DUPLICATE KEY UPDATE setting_value = VALUES(setting_value)', ['razorpay_mode', json_encode($data['razorpay_mode'] ?? 'test')]);
        }

        $adminEmail = strtolower((string) $data['admin_email']);
        $existing = DB::fetch('SELECT id FROM users WHERE email = ?', [$adminEmail]);
        if ($existing) {
            DB::update('users', [
                'name' => (string) $data['admin_name'],
                'password_hash' => Auth::hashPassword((string) $data['admin_password']),
                'role' => 'admin',
                'is_active' => 1,
                'email_verified_at' => gmdate('Y-m-d H:i:s'),
            ], 'id = ?', [$existing['id']]);
        } else {
            DB::insert('users', [
                'name' => (string) $data['admin_name'],
                'email' => $adminEmail,
                'password_hash' => Auth::hashPassword((string) $data['admin_password']),
                'role' => 'admin',
                'is_active' => 1,
                'email_verified_at' => gmdate('Y-m-d H:i:s'),
            ]);
        }

        self::seedContent($hotelData);
    }

    private static function seedContent(array $hotel): void
    {
        $name = $hotel['name'];
        $pages = [
            ['about', 'About ' . $name, '<h2>Our story</h2><p>' . $name . ' welcomes guests with warm Indian hospitality, quietly comfortable rooms and a kitchen that cooks from the market each morning.</p><p>Every booking made here goes directly to our front desk team, so the room you reserve is the room we prepare.</p>'],
            ['restaurant', 'Restaurant & Bar', '<h2>Seasonal dining</h2><p>Our restaurant serves regional favourites alongside a concise selection of grills and comfort food. Breakfast is served from 7:00 to 10:30, and the kitchen stays open until 22:30.</p><p>Room service is available for in-house guests throughout the day.</p>'],
            ['facilities', 'Facilities & Amenities', '<h2>Everything you need</h2><p>High-speed Wi-Fi, secure parking, laundry, airport transfers, a fitness corner and a rooftop lounge. Ask the front desk for anything else — we will arrange it.</p>'],
            ['contact', 'Contact us', '<h2>Talk to the front desk</h2><p>Our team answers calls from 7:00 to 23:00, and email around the clock.</p>'],
            ['terms', 'Terms and Conditions', '<h2>Terms of use</h2><p>These terms govern your use of the ' . $name . ' booking website and your stay with us.</p><h3>Bookings</h3><p>A booking request is confirmed only when the hotel confirms availability and issues a confirmed voucher. Until then the request is pending hotel confirmation.</p><h3>Identification</h3><p>Every adult guest must present a government-issued photo identity at check-in as required by law.</p><h3>Conduct and liability</h3><p>Guests are responsible for damage caused to hotel property. The hotel is not liable for valuables left unsecured.</p>'],
            ['privacy', 'Privacy Policy', '<h2>Privacy</h2><p>We collect only the information needed to process your booking: your name, contact details, stay dates and payment reference. Card details are handled entirely by our payment gateway and never reach this website.</p><h3>Who can see your data</h3><p>Your booking is visible to the hotel staff who manage reservations, and to you when signed in. We do not sell or share guest data.</p><h3>Your rights</h3><p>Write to the hotel to request a copy of your data, a correction, or deletion where the law allows.</p>'],
            ['booking-policy', 'Booking Policy', '<h2>Booking policy</h2><h3>Reservation requests</h3><p>Requests are held provisionally and expire automatically if they remain unpaid and unconfirmed after the period shown on your booking.</p><h3>Rates</h3><p>Rates are per room per night and include applicable GST unless stated otherwise. Extra adults may attract an additional charge.</p><h3>Payment</h3><p>Full payment, an advance, or pay-at-hotel may be offered. The balance for an advance booking is payable at the hotel unless paid online.</p>'],
            ['cancellation', 'Cancellation Policy', '<h2>Cancellation policy</h2><p>Cancellations more than 72 hours before check-in are free of charge. Within 72 hours, one night is chargeable. No-shows are charged one night.</p><h3>How to cancel</h3><p>Sign in to My bookings, or contact the hotel with your booking reference. Cancellations are recorded with a timestamp and a cancellation reason.</p>'],
            ['refund', 'Refund Policy', '<h2>Refund policy</h2><p>Eligible refunds are returned to the original payment method. Online payments are refunded through the payment gateway; payments made at the hotel are refunded by the hotel.</p><p>Refunds are usually completed within 5–7 working days of approval.</p>'],
            ['cookie', 'Cookie Policy', '<h2>Cookies</h2><p>This site uses a small number of cookies: a security cookie for the sign-in session, and a preference cookie for your light or dark theme. We do not use third-party advertising cookies.</p><p>You can clear cookies in your browser at any time; the site will still work.</p>'],
            ['payment-policy', 'Payment Policy', '<h2>Payment policy</h2><p>Online payments are processed by Razorpay using the hotel\'s own merchant account. This website never stores card or UPI credentials.</p><p>A booking is confirmed only after the payment is verified on our server and the hotel system confirms availability.</p>'],
        ];
        foreach ($pages as $index => $page) {
            [$slug, $title, $content] = $page;
            if (DB::value('SELECT id FROM pages WHERE slug = ?', [$slug])) {
                continue;
            }
            DB::insert('pages', [
                'slug' => $slug,
                'title' => $title,
                'content' => $content,
                'meta_title' => $title . ' — ' . $name,
                'meta_description' => mb_substr(strip_tags($content), 0, 180),
                'is_system' => 1,
                'is_published' => 1,
                'show_in_footer' => 1,
                'sort_order' => $index,
            ]);
        }

        $faqs = [
            ['What time is check-in and check-out?', 'Check-in opens at ' . $hotel['checkin_time'] . ' and check-out is by ' . $hotel['checkout_time'] . '. Early check-in and late check-out can be arranged subject to availability.'],
            ['Do you offer airport transfers?', 'Yes. Share your flight details with the front desk at least 24 hours before arrival and we will arrange a transfer.'],
            ['Is breakfast included?', 'Breakfast is included in most room rates; the room card shows exactly what is included before you pay.'],
            ['Can I pay at the hotel?', 'Yes. Choose "Reserve now, pay at hotel" and the hotel will contact you to confirm availability. No online payment is collected.'],
            ['What is your cancellation policy?', 'Cancel free of charge up to 72 hours before check-in. Within 72 hours the first night is chargeable.'],
            ['Do you accept children?', 'Children are welcome. Select the number of children when searching so we can offer a room that fits.'],
        ];
        if ((int) DB::value('SELECT COUNT(*) FROM faqs') === 0) {
            foreach ($faqs as $index => [$question, $answer]) {
                DB::insert('faqs', ['question' => $question, 'answer' => $answer, 'sort_order' => $index]);
            }
        }

        if ((int) DB::value('SELECT COUNT(*) FROM amenities') === 0) {
            $amenities = [
                ['Free high-speed Wi-Fi', 'wifi'], ['Complimentary breakfast', 'coffee'], ['Secure parking', 'car'],
                ['Air conditioning', 'snow'], ['24-hour front desk', 'bell'], ['Laundry service', 'shirt'],
                ['Airport transfer', 'plane'], ['Restaurant & bar', 'utensils'], ['Swimming pool', 'pool'],
                ['Fitness centre', 'dumbbell'], ['Room service', 'tray'], ['Daily housekeeping', 'sparkle'],
            ];
            foreach ($amenities as $index => [$amenity, $icon]) {
                DB::insert('amenities', ['name' => $amenity, 'icon' => $icon, 'sort_order' => $index]);
            }
        }

        if ((int) DB::value('SELECT COUNT(*) FROM galleries') === 0) {
            $gallery = [
                ['The lobby', 'assets/img/lobby.jpg', 'hotel'],
                ['Poolside at dusk', 'assets/img/pool.jpg', 'hotel'],
                ['The restaurant', 'assets/img/restaurant.jpg', 'dining'],
                ['Deluxe room', 'assets/img/room-deluxe.jpg', 'rooms'],
                ['Suite', 'assets/img/room-suite.jpg', 'rooms'],
            ];
            foreach ($gallery as $index => [$title, $path, $category]) {
                DB::insert('galleries', ['title' => $title, 'image_path' => $path, 'category' => $category, 'sort_order' => $index]);
            }
        }
    }

    /** Makes the private layout harder to tamper with after installation. */
    private static function harden(): void
    {
        $htaccess = NXB_ROOT . '/.htaccess';
        if (!is_file($htaccess)) {
            file_put_contents($htaccess, <<<'HT'
# Nexuzy Booking — protect private application folders
Options -Indexes
<IfModule mod_rewrite.c>
    RewriteEngine On
    RewriteRule ^(app|config|database|storage|resources|vendor|integrations|cron)/ - [F,L]
</IfModule>
<FilesMatch "^(composer\.(json|lock)|\.env.*|.*\.sql|.*\.log)$">
    Require all denied
</FilesMatch>
HT
            );
        }
        foreach (['config', 'storage'] as $dir) {
            $file = NXB_ROOT . '/' . $dir . '/.htaccess';
            if (!is_file($file)) {
                file_put_contents($file, "Require all denied\nDeny from all\n");
            }
        }
        // Uploads live under the web root, so they need their own PHP-execution
        // block. This is the file the security documentation promises exists.
        $uploads = NXB_PUBLIC . '/uploads';
        if (!is_dir($uploads)) {
            @mkdir($uploads, 0755, true);
        }
        $uploadsHtaccess = $uploads . '/.htaccess';
        if (!is_file($uploadsHtaccess)) {
            file_put_contents($uploadsHtaccess, <<<'HT'
# Never execute scripts from the uploads folder (Apache mod_php, PHP-FPM and CGI).
Options -ExecCGI -Indexes
<IfModule mod_php.c>
    php_flag engine off
</IfModule>
<IfModule mod_php7.c>
    php_flag engine off
</IfModule>
<IfModule mod_php8.c>
    php_flag engine off
</IfModule>
<IfModule mod_fcgid.c>
    SetHandler none
</IfModule>
<IfModule mod_proxy_fcgi.c>
    SetHandler none
</IfModule>
RemoveHandler .php .phtml .phar .php3 .php4 .php5 .php7 .php8 .pht .shtml
RemoveType .php .phtml .phar
<FilesMatch "\.(php|phtml|phar|php[0-9]?|pht|shtml|cgi|pl|py|sh)$">
    Require all denied
    Deny from all
</FilesMatch>
HT
            );
        }
        @chmod(NXB_ROOT . '/config/config.php', 0640);
    }
}
