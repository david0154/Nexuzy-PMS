<?php
declare(strict_types=1);

namespace App\Services;

use App\Core\App;
use App\Core\Config;
use App\Core\DB;
use App\Core\View;
use App\Services\MigrationRunner;

final class DiagnosticService
{
    /**
     * @return array<int, array{label: string, ok: bool, detail: string, required: bool}>
     */
    public static function run(): array
    {
        $checks = [];

        $checks[] = [
            'label' => 'PHP 8.2 or newer',
            'ok' => version_compare(PHP_VERSION, '8.2.0', '>='),
            'detail' => 'Running PHP ' . PHP_VERSION,
            'required' => true,
        ];

        foreach (['pdo_mysql' => 'PDO MySQL', 'openssl' => 'OpenSSL', 'mbstring' => 'Multibyte string', 'curl' => 'cURL', 'zlib' => 'Zlib'] as $ext => $label) {
            $checks[] = [
                'label' => $label,
                'ok' => extension_loaded($ext),
                'detail' => extension_loaded($ext) ? 'Loaded' : 'Missing',
                'required' => true,
            ];
        }

        // Database connection
        $dbOk = false;
        try {
            DB::value('SELECT 1');
            $dbOk = true;
        } catch (\Throwable $e) {
            $dbOk = false;
        }
        $checks[] = [
            'label' => 'Database connection',
            'ok' => $dbOk,
            'detail' => $dbOk ? 'Connected' : 'Connection failed',
            'required' => true,
        ];

        // Required tables/columns
        $missingTables = [];
        $missingColumns = [];
        try {
            $missingTables = MigrationRunner::missingRequiredTables();
            $missingColumns = MigrationRunner::missingRequiredColumns();
        } catch (\Throwable $e) {
            $missingTables = ['(check failed: ' . $e->getMessage() . ')'];
        }
        $checks[] = [
            'label' => 'Required database tables',
            'ok' => $missingTables === [],
            'detail' => $missingTables === [] ? 'All present' : 'Missing: ' . implode(', ', $missingTables),
            'required' => true,
        ];
        $checks[] = [
            'label' => 'Required database columns',
            'ok' => $missingColumns === [],
            'detail' => $missingColumns === [] ? 'All present' : 'Missing: ' . implode(', ', $missingColumns),
            'required' => true,
        ];

        // Migration status
        $migrationCount = 0;
        try {
            $migrationCount = (int) DB::value('SELECT COUNT(*) FROM migrations');
        } catch (\Throwable $e) {
            $migrationCount = -1;
        }
        $checks[] = [
            'label' => 'Migration records',
            'ok' => $migrationCount >= 2,
            'detail' => $migrationCount >= 0 ? $migrationCount . ' recorded' : 'Unavailable',
            'required' => true,
        ];

        // Config and lock
        $checks[] = [
            'label' => 'Configuration file',
            'ok' => is_file(NXB_ROOT . '/config/config.php'),
            'detail' => is_file(NXB_ROOT . '/config/config.php') ? 'Present' : 'Missing',
            'required' => true,
        ];
        $checks[] = [
            'label' => 'Installation lock',
            'ok' => is_file(NXB_STORAGE . '/installed.lock'),
            'detail' => is_file(NXB_STORAGE . '/installed.lock') ? 'Present' : 'Missing',
            'required' => true,
        ];

        // Storage permissions
        foreach (['storage/logs', 'storage/cache', 'storage/sessions', 'storage/uploads', 'public/uploads'] as $rel) {
            $path = $rel === 'public/uploads' ? NXB_PUBLIC . '/uploads' : NXB_STORAGE . '/' . str_replace('storage/', '', $rel);
            // normalize
            if ($rel === 'storage/logs') {
                $path = NXB_STORAGE . '/logs';
            }
            if ($rel === 'storage/cache') {
                $path = NXB_STORAGE . '/cache';
            }
            if ($rel === 'storage/sessions') {
                $path = NXB_STORAGE . '/sessions';
            }
            if ($rel === 'storage/uploads') {
                $path = NXB_STORAGE . '/uploads';
            }
            $checks[] = [
                'label' => 'Writable: ' . $rel,
                'ok' => is_dir($path) && is_writable($path),
                'detail' => is_writable($path) ? 'Writable' : 'Not writable',
                'required' => true,
            ];
        }

        // Required files/views
        $requiredFiles = [
            'app/bootstrap.php', 'public/index.php', 'resources/views/layouts/public.php',
            'resources/views/layouts/admin.php', 'resources/views/errors/500.php',
        ];
        foreach ($requiredFiles as $file) {
            $checks[] = [
                'label' => 'File: ' . $file,
                'ok' => is_file(NXB_ROOT . '/' . $file),
                'detail' => is_file(NXB_ROOT . '/' . $file) ? 'Present' : 'Missing',
                'required' => true,
            ];
        }

        // Homepage render
        $homeOk = false;
        try {
            \App\Core\View::render('home/index', [
                'title' => 'Diagnostic',
                'metaDescription' => '',
                'canonical' => '/',
                'checkIn' => date('Y-m-d', strtotime('+1 day')),
                'checkOut' => date('Y-m-d', strtotime('+3 day')),
                'rooms' => [],
                'gallery' => [],
                'amenities' => [],
                'testimonials' => [],
                'faqs' => [],
                'restaurant' => null,
                'pmsOnline' => false,
                'bodyClass' => '',
            ], 'layouts/public');
            $homeOk = true;
        } catch (\Throwable $e) {
            $homeOk = false;
        }
        $checks[] = [
            'label' => 'Homepage render',
            'ok' => $homeOk,
            'detail' => $homeOk ? 'OK' : 'Render failed',
            'required' => true,
        ];

        // Optional integrations
        $checks[] = [
            'label' => 'Nexuzy PMS connection (optional)',
            'ok' => true,
            'detail' => \App\Services\PmsService::isConnected() ? 'Connected' : 'Not connected (optional)',
            'required' => false,
        ];

        return $checks;
    }
}