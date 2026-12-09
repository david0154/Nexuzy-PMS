<?php

declare(strict_types=1);

namespace App\Services;

use App\Core\DB;
use App\Core\Logger;

/**
 * Guest message inbox storage.
 *
 * Releases are often uploaded over an existing installation, where the new
 * migration never runs. Creating the table lazily means the contact form keeps
 * working and the admin inbox appears as soon as the files are uploaded.
 */
final class SupportInbox
{
    private static bool $ready = false;

    public static function ensureSchema(): void
    {
        if (self::$ready) {
            return;
        }
        self::$ready = true;
        try {
            DB::pdo()->exec(
                "CREATE TABLE IF NOT EXISTS support_messages (
                    id INT UNSIGNED NOT NULL AUTO_INCREMENT,
                    name VARCHAR(160) NOT NULL,
                    email VARCHAR(190) NOT NULL,
                    phone VARCHAR(40) NULL,
                    subject VARCHAR(190) NULL,
                    message TEXT NOT NULL,
                    status ENUM('new','replied','closed') NOT NULL DEFAULT 'new',
                    reply TEXT NULL,
                    replied_at DATETIME NULL,
                    replied_by INT UNSIGNED NULL,
                    ip VARCHAR(45) NULL,
                    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
                    PRIMARY KEY (id),
                    KEY idx_support_status (status, created_at),
                    KEY idx_support_email (email)
                ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci"
            );
        } catch (\Throwable $e) {
            Logger::warning('support_messages could not be ensured: ' . $e->getMessage());
        }
    }

    /**
     * Stores an enquiry. Never throws: a guest message must not be answered with
     * an error page because the database rejected one row.
     *
     * @param array<string, mixed> $data
     */
    public static function store(array $data): ?int
    {
        self::ensureSchema();
        try {
            return DB::insert('support_messages', $data);
        } catch (\Throwable $e) {
            Logger::warning('Guest message could not be stored: ' . $e->getMessage());
            return null;
        }
    }
}
