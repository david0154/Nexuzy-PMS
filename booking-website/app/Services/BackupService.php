<?php

declare(strict_types=1);

namespace App\Services;

use App\Core\Config;
use App\Core\Crypto;
use App\Core\DB;
use App\Core\Logger;
use App\Core\Settings;

/**
 * Website-owned backups: MySQL dump, uploads and configuration.
 *
 * Archives are gzip-compressed, optionally AES-256 encrypted and always carry a
 * SHA-256 checksum. Nothing is uploaded to a Nexuzy-operated service.
 */
final class BackupService
{
    public static function directory(): string
    {
        $dir = NXB_STORAGE . '/backups';
        if (!is_dir($dir)) {
            mkdir($dir, 0755, true);
        }
        return $dir;
    }

    /**
     * @return array{ok: bool, file?: string, size?: int, sha256?: string, error?: string}
     */
    public static function backupDatabase(): array
    {
        $logId = DB::insert('backup_logs', ['backup_type' => 'database', 'status' => 'running']);
        $tmp = self::directory() . '/db-' . gmdate('Ymd-His') . '-' . bin2hex(random_bytes(3)) . '.sql';
        try {
            $sql = self::dumpSql();
            if (file_put_contents($tmp, $sql) === false) {
                throw new \RuntimeException('Unable to write the temporary dump file.');
            }
            $plain = (string) gzencode((string) file_get_contents($tmp), 6);
            unlink($tmp);

            $encrypted = self::shouldEncrypt() ? self::encryptPayload($plain) : $plain;
            $file = self::directory() . '/db-' . gmdate('Ymd-His') . '.sql.gz' . ($encrypted !== $plain ? '.enc' : '');
            file_put_contents($file, $encrypted);
            $sha = hash_file('sha256', $file) ?: '';
            file_put_contents($file . '.sha256', $sha . '  ' . basename($file) . "\n");

            DB::update('backup_logs', [
                'filename' => basename($file),
                'size_bytes' => filesize($file) ?: 0,
                'sha256' => $sha,
                'status' => 'completed',
                'completed_at' => gmdate('Y-m-d H:i:s'),
            ], 'id = ?', [$logId]);

            self::prune();
            Logger::activity('backup.database', 'backup', $logId, ['file' => basename($file)]);

            return ['ok' => true, 'file' => basename($file), 'size' => filesize($file) ?: 0, 'sha256' => $sha];
        } catch (\Throwable $e) {
            @unlink($tmp);
            DB::update('backup_logs', ['status' => 'failed', 'error' => mb_substr($e->getMessage(), 0, 500)], 'id = ?', [$logId]);
            Logger::error('Database backup failed: ' . $e->getMessage());
            return ['ok' => false, 'error' => $e->getMessage()];
        }
    }

    /**
     * Full backup: database dump plus uploaded images, in one ZIP (encrypted
     * when a backup password is configured).
     *
     * config/config.php is deliberately excluded: it holds the master
     * encryption key, and a backup must never store the key next to the data it
     * protects. Re-enter the configuration when restoring to a new server.
     *
     * @return array{ok: bool, file?: string, size?: int, sha256?: string, error?: string}
     */
    public static function backupFiles(): array
    {
        $logId = DB::insert('backup_logs', ['backup_type' => 'full', 'status' => 'running']);
        $zipPath = self::directory() . '/full-' . gmdate('Ymd-His') . '.zip';
        try {
            if (!class_exists('ZipArchive')) {
                throw new \RuntimeException('The PHP zip extension is required for file backups.');
            }
            $zip = new \ZipArchive();
            if ($zip->open($zipPath, \ZipArchive::CREATE | \ZipArchive::OVERWRITE) !== true) {
                throw new \RuntimeException('Unable to create the backup archive.');
            }
            $zip->addFromString('database.sql', self::dumpSql());
            self::addDirectoryToZip($zip, NXB_PUBLIC . '/uploads', 'uploads');
            $zip->addFromString('manifest.json', (string) json_encode([
                'product' => 'Nexuzy Booking',
                'version' => NXB_VERSION,
                'created_at' => gmdate('c'),
                'hotel' => Settings::get('hotel_name', ''),
            ], JSON_PRETTY_PRINT));
            $zip->close();

            $bytes = (string) file_get_contents($zipPath);
            if (self::shouldEncrypt()) {
                $encFile = $zipPath . '.enc';
                file_put_contents($encFile, self::encryptPayload($bytes));
                unlink($zipPath);
                $zipPath = $encFile;
            }
            $sha = hash_file('sha256', $zipPath) ?: '';
            file_put_contents($zipPath . '.sha256', $sha . '  ' . basename($zipPath) . "\n");

            DB::update('backup_logs', [
                'filename' => basename($zipPath),
                'size_bytes' => filesize($zipPath) ?: 0,
                'sha256' => $sha,
                'status' => 'completed',
                'completed_at' => gmdate('Y-m-d H:i:s'),
            ], 'id = ?', [$logId]);

            self::prune();
            Logger::activity('backup.full', 'backup', $logId, ['file' => basename($zipPath)]);

            return ['ok' => true, 'file' => basename($zipPath), 'size' => filesize($zipPath) ?: 0, 'sha256' => $sha];
        } catch (\Throwable $e) {
            @unlink($zipPath);
            DB::update('backup_logs', ['status' => 'failed', 'error' => mb_substr($e->getMessage(), 0, 500)], 'id = ?', [$logId]);
            Logger::error('Full backup failed: ' . $e->getMessage());
            return ['ok' => false, 'error' => $e->getMessage()];
        }
    }

    /**
     * Streams a database snapshot straight to disk. Used before an update so a
     * large active website does not have to hold the full dump in memory.
     *
     * @return array{ok: bool, bytes?: int, error?: string}
     */
    public static function dumpSqlToFile(string $path): array
    {
        $handle = @fopen($path, 'wb');
        if ($handle === false) {
            return ['ok' => false, 'error' => 'The database snapshot file could not be opened.'];
        }
        try {
            $pdo = DB::pdo();
            $tables = DB::fetchAll('SHOW TABLES');
            $header = "-- Nexuzy Booking SQL dump\n-- Generated " . gmdate('c') . "\n\n";
            $header .= "SET NAMES utf8mb4;\nSET FOREIGN_KEY_CHECKS=0;\nSET SQL_MODE='NO_AUTO_VALUE_ON_ZERO';\n\n";
            if (fwrite($handle, $header) === false) {
                return ['ok' => false, 'error' => 'The database snapshot could not be written.'];
            }
            foreach ($tables as $row) {
                $table = (string) array_values($row)[0];
                if ($table === 'migrations') {
                    continue;
                }
                $create = DB::fetch('SHOW CREATE TABLE `' . str_replace('`', '', $table) . '`');
                if (!$create) {
                    continue;
                }
                $chunk = "\n-- Table `$table`\nDROP TABLE IF EXISTS `$table`;\n" . $create['Create Table'] . ";\n";
                if (fwrite($handle, $chunk) === false) {
                    return ['ok' => false, 'error' => 'The database snapshot could not be written.'];
                }
                $offset = 0;
                $batch = 200;
                do {
                    $rows = DB::fetchAll('SELECT * FROM `' . str_replace('`', '', $table) . '` LIMIT ' . $batch . ' OFFSET ' . $offset);
                    $chunk = '';
                    foreach ($rows as $data) {
                        $columns = array_map(static fn ($c) => '`' . $c . '`', array_keys($data));
                        $values = array_map(static function ($value) use ($pdo) {
                            if ($value === null) {
                                return 'NULL';
                            }
                            if (is_int($value) || is_float($value)) {
                                return (string) $value;
                            }
                            return $pdo->quote((string) $value);
                        }, array_values($data));
                        $chunk .= "INSERT INTO `$table` (" . implode(',', $columns) . ') VALUES (' . implode(',', $values) . ");\n";
                    }
                    if ($chunk !== '' && fwrite($handle, $chunk) === false) {
                        return ['ok' => false, 'error' => 'The database snapshot could not be written.'];
                    }
                    $offset += $batch;
                } while (count($rows) === $batch);
            }
            if (fwrite($handle, "\nSET FOREIGN_KEY_CHECKS=1;\n") === false) {
                return ['ok' => false, 'error' => 'The database snapshot could not be written.'];
            }
            return ['ok' => true, 'bytes' => (int) (filesize($path) ?: 0)];
        } catch (\Throwable $e) {
            return ['ok' => false, 'error' => $e->getMessage()];
        } finally {
            fclose($handle);
        }
    }

    public static function dumpSql(): string
    {
        $pdo = DB::pdo();
        $tables = DB::fetchAll('SHOW TABLES');
        $sql = "-- Nexuzy Booking SQL dump\n-- Generated " . gmdate('c') . "\n\n";
        $sql .= "SET NAMES utf8mb4;\nSET FOREIGN_KEY_CHECKS=0;\nSET SQL_MODE='NO_AUTO_VALUE_ON_ZERO';\n\n";

        foreach ($tables as $row) {
            $table = (string) array_values($row)[0];
            if ($table === 'migrations') {
                continue;
            }
            $create = DB::fetch('SHOW CREATE TABLE `' . str_replace('`', '', $table) . '`');
            if (!$create) {
                continue;
            }
            $sql .= "\n-- Table `$table`\nDROP TABLE IF EXISTS `$table`;\n" . $create['Create Table'] . ";\n";
            $offset = 0;
            $batch = 200;
            do {
                $rows = DB::fetchAll('SELECT * FROM `' . str_replace('`', '', $table) . '` LIMIT ' . $batch . ' OFFSET ' . $offset);
                foreach ($rows as $data) {
                    $columns = array_map(static fn ($c) => '`' . $c . '`', array_keys($data));
                    $values = array_map(static function ($value) use ($pdo) {
                        if ($value === null) {
                            return 'NULL';
                        }
                        if (is_int($value) || is_float($value)) {
                            return (string) $value;
                        }
                        return $pdo->quote((string) $value);
                    }, array_values($data));
                    $sql .= "INSERT INTO `$table` (" . implode(',', $columns) . ') VALUES (' . implode(',', $values) . ");\n";
                }
                $offset += $batch;
            } while (count($rows) === $batch);
        }
        $sql .= "\nSET FOREIGN_KEY_CHECKS=1;\n";
        return $sql;
    }

    /**
     * Restores a database dump after taking a safety backup. The caller must
     * have explicitly confirmed the destructive action.
     *
     * @return array{ok: bool, safety?: string, error?: string}
     */
    public static function restoreDatabase(string $sql): array
    {
        $safety = self::backupDatabase();
        if (!$safety['ok']) {
            return ['ok' => false, 'error' => 'Refusing to restore: the safety backup failed (' . ($safety['error'] ?? 'unknown') . ').'];
        }
        try {
            $pdo = DB::pdo();
            $pdo->exec('SET FOREIGN_KEY_CHECKS=0');
            foreach (self::splitStatements($sql) as $statement) {
                $statement = trim($statement);
                if ($statement === '' || strpos($statement, '--') === 0) {
                    continue;
                }
                $pdo->exec($statement);
            }
            $pdo->exec('SET FOREIGN_KEY_CHECKS=1');
            Logger::activity('backup.restored', 'backup', null, ['safety' => $safety['file'] ?? '']);
            return ['ok' => true, 'safety' => $safety['file'] ?? ''];
        } catch (\Throwable $e) {
            Logger::error('Database restore failed: ' . $e->getMessage());
            return ['ok' => false, 'error' => $e->getMessage(), 'safety' => $safety['file'] ?? ''];
        }
    }

    /**
     * @return array<int, string>
     */
    public static function splitStatements(string $sql): array
    {
        $statements = [];
        $buffer = '';
        $inString = false;
        $stringChar = '';
        $inLineComment = false;
        $inBlockComment = false;
        $length = strlen($sql);
        for ($i = 0; $i < $length; $i++) {
            $char = $sql[$i];
            $previous = $i > 0 ? $sql[$i - 1] : '';
            $next = $i + 1 < $length ? $sql[$i + 1] : '';

            // Comments are stripped before splitting so a semicolon inside a
            // comment can never cut a statement in half.
            if ($inLineComment) {
                if ($char === "\n") {
                    $inLineComment = false;
                    $buffer .= "\n";
                }
                continue;
            }
            if ($inBlockComment) {
                if ($char === '*' && $next === '/') {
                    $inBlockComment = false;
                    $i++;
                }
                continue;
            }
            if ($inString) {
                $buffer .= $char;
                if ($char === $stringChar && $previous !== '\\') {
                    $inString = false;
                }
                continue;
            }
            if ($char === '-' && $next === '-' && ($i === 0 || in_array($previous, ["\n", "\r", " ", "\t"], true))) {
                $inLineComment = true;
                $i++;
                continue;
            }
            if ($char === '#') {
                $inLineComment = true;
                continue;
            }
            if ($char === '/' && $next === '*') {
                $inBlockComment = true;
                $i++;
                continue;
            }
            if ($char === "'" || $char === '"') {
                $inString = true;
                $stringChar = $char;
                $buffer .= $char;
                continue;
            }
            if ($char === ';') {
                $statements[] = $buffer;
                $buffer = '';
                continue;
            }
            $buffer .= $char;
        }
        if (trim($buffer) !== '') {
            $statements[] = $buffer;
        }
        return $statements;
    }

    public static function listBackups(int $limit = 50): array
    {
        return DB::fetchAll('SELECT * FROM backup_logs ORDER BY id DESC LIMIT ' . max(1, min(200, $limit)));
    }

    public static function prune(): void
    {
        $retention = max(1, Settings::int('backup_retention_days', 14));
        $cutoff = time() - $retention * 86400;
        foreach (glob(self::directory() . '/*') ?: [] as $file) {
            if (is_file($file) && filemtime($file) < $cutoff) {
                @unlink($file);
            }
        }
    }

    private static function shouldEncrypt(): bool
    {
        return (string) Settings::get('backup_password', '') !== '' || Settings::bool('backup_encrypt', true);
    }

    private static function encryptPayload(string $bytes): string
    {
        $password = (string) Settings::get('backup_password', '');
        $keyMaterial = $password !== '' ? $password : (string) Config::get('app.key', '');
        $key = hash('sha256', 'nxb-backup|' . $keyMaterial, true);
        $iv = random_bytes(16);
        $cipher = openssl_encrypt($bytes, 'aes-256-cbc', $key, OPENSSL_RAW_DATA, $iv);
        if ($cipher === false) {
            throw new \RuntimeException('AES encryption is unavailable on this server.');
        }
        return "NXBENC1\n" . base64_encode($iv) . "\n" . base64_encode($cipher);
    }

    public static function decryptPayload(string $payload): ?string
    {
        if (strpos($payload, "NXBENC1\n") !== 0) {
            return $payload;
        }
        $parts = explode("\n", $payload, 3);
        if (count($parts) !== 3) {
            return null;
        }
        $iv = base64_decode($parts[1], true);
        $cipher = base64_decode($parts[2], true);
        if ($iv === false || $cipher === false) {
            return null;
        }
        $password = (string) Settings::get('backup_password', '');
        $keyMaterial = $password !== '' ? $password : (string) Config::get('app.key', '');
        $key = hash('sha256', 'nxb-backup|' . $keyMaterial, true);
        $plain = openssl_decrypt($cipher, 'aes-256-cbc', $key, OPENSSL_RAW_DATA, $iv);
        return $plain === false ? null : $plain;
    }

    private static function addDirectoryToZip(\ZipArchive $zip, string $dir, string $prefix): void
    {
        if (!is_dir($dir)) {
            return;
        }
        $iterator = new \RecursiveIteratorIterator(
            new \RecursiveDirectoryIterator($dir, \FilesystemIterator::SKIP_DOTS)
        );
        foreach ($iterator as $file) {
            if (!$file->isFile()) {
                continue;
            }
            $relative = substr($file->getPathname(), strlen($dir) + 1);
            $zip->addFile($file->getPathname(), $prefix . '/' . str_replace('\\', '/', $relative));
        }
    }
}
