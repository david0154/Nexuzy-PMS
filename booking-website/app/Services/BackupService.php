<?php

declare(strict_types=1);

namespace App\Services;

use App\Core\Config;
use App\Core\DB;
use App\Core\Logger;
use App\Core\Settings;

/**
 * Website-owned backups: MySQL dump, uploads and configuration.
 *
 * Archives are gzip-compressed, encrypted with AES-256 when OpenSSL is
 * available, and always carry a SHA-256 checksum. The dump and compression are
 * streamed through temporary files so a large database never has to fit in PHP
 * memory (shared hosts often allow only 128M).
 */
final class BackupService
{
    public static function directory(): string
    {
        $dir = NXB_STORAGE . '/backups';
        if (!is_dir($dir)) {
            @mkdir($dir, 0755, true);
        }
        return $dir;
    }

    /**
     * @return array{ok: bool, file?: string, size?: int, sha256?: string, remote?: array<string, mixed>, error?: string}
     */
    public static function backupDatabase(): array
    {
        $logId = DB::insert('backup_logs', ['backup_type' => 'database', 'status' => 'running']);
        $stamp = gmdate('Ymd-His') . '-' . bin2hex(random_bytes(3));
        $tmpSql = self::directory() . '/db-' . $stamp . '.sql.tmp';
        $tmpGz = self::directory() . '/db-' . $stamp . '.sql.gz.tmp';
        try {
            $dump = self::dumpSqlToFile($tmpSql);
            if (empty($dump['ok'])) {
                throw new \RuntimeException((string) ($dump['error'] ?? 'The database dump failed.'));
            }
            self::gzipFile($tmpSql, $tmpGz);
            @unlink($tmpSql);

            $encrypted = self::shouldEncrypt();
            $file = self::directory() . '/db-' . $stamp . '.sql.gz' . ($encrypted ? '.enc' : '');
            if ($encrypted) {
                self::encryptFile($tmpGz, $file);
                @unlink($tmpGz);
            } elseif (!@rename($tmpGz, $file)) {
                throw new \RuntimeException('Unable to write the backup file.');
            }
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

            $result = [
                'ok' => true,
                'file' => basename($file),
                'size' => filesize($file) ?: 0,
                'sha256' => $sha,
            ];
            $remote = RemoteBackupService::autoUpload((string) $result['file']);
            if ($remote !== null) {
                $result['remote'] = $remote;
            }
            return $result;
        } catch (\Throwable $e) {
            @unlink($tmpSql);
            @unlink($tmpGz);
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
     * @return array{ok: bool, file?: string, size?: int, sha256?: string, remote?: array<string, mixed>, error?: string}
     */
    public static function backupFiles(): array
    {
        $logId = DB::insert('backup_logs', ['backup_type' => 'full', 'status' => 'running']);
        $stamp = gmdate('Ymd-His') . '-' . bin2hex(random_bytes(3));
        $tmpSql = self::directory() . '/full-' . $stamp . '.sql.tmp';
        $zipPath = self::directory() . '/full-' . $stamp . '.zip';
        $tmpZip = $zipPath . '.tmp';
        try {
            if (!class_exists('ZipArchive')) {
                throw new \RuntimeException('The PHP zip extension is required for file backups.');
            }
            $dump = self::dumpSqlToFile($tmpSql);
            if (empty($dump['ok'])) {
                throw new \RuntimeException((string) ($dump['error'] ?? 'The database dump failed.'));
            }
            $zip = new \ZipArchive();
            if ($zip->open($tmpZip, \ZipArchive::CREATE | \ZipArchive::OVERWRITE) !== true) {
                throw new \RuntimeException('Unable to create the backup archive.');
            }
            $zip->addFile($tmpSql, 'database.sql');
            self::addDirectoryToZip($zip, NXB_PUBLIC . '/uploads', 'uploads');
            $zip->addFromString('manifest.json', (string) json_encode([
                'product' => 'Nexuzy Booking',
                'version' => NXB_VERSION,
                'created_at' => gmdate('c'),
                'hotel' => Settings::get('hotel_name', ''),
            ], JSON_PRETTY_PRINT));
            $zip->close();
            @unlink($tmpSql);

            if (self::shouldEncrypt()) {
                self::encryptFile($tmpZip, $zipPath . '.enc');
                @unlink($tmpZip);
                $zipPath .= '.enc';
            } elseif (!@rename($tmpZip, $zipPath)) {
                throw new \RuntimeException('Unable to write the backup archive.');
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

            $result = [
                'ok' => true,
                'file' => basename($zipPath),
                'size' => filesize($zipPath) ?: 0,
                'sha256' => $sha,
            ];
            $remote = RemoteBackupService::autoUpload((string) $result['file']);
            if ($remote !== null) {
                $result['remote'] = $remote;
            }
            return $result;
        } catch (\Throwable $e) {
            @unlink($tmpSql);
            @unlink($tmpZip);
            if (is_file($zipPath) && str_ends_with($zipPath, '.enc')) {
                @unlink($zipPath);
            }
            DB::update('backup_logs', ['status' => 'failed', 'error' => mb_substr($e->getMessage(), 0, 500)], 'id = ?', [$logId]);
            Logger::error('Full backup failed: ' . $e->getMessage());
            return ['ok' => false, 'error' => $e->getMessage()];
        }
    }

    /**
     * Streams a database snapshot straight to disk, row by row, using an
     * unbuffered MySQL query. This is fast on large tables and keeps memory use
     * flat, so backups and update snapshots finish inside shared-host limits.
     *
     * @return array{ok: bool, bytes?: int, error?: string}
     */
    public static function dumpSqlToFile(string $path): array
    {
        $handle = @fopen($path, 'wb');
        if ($handle === false) {
            return ['ok' => false, 'error' => 'The database snapshot file could not be opened.'];
        }
        $pdo = DB::pdo();
        $bufferedAttr = defined('PDO::MYSQL_ATTR_USE_BUFFERED_QUERY') ? constant('PDO::MYSQL_ATTR_USE_BUFFERED_QUERY') : null;
        $previousBuffered = true;
        try {
            $header = "-- Nexuzy Booking SQL dump\n-- Generated " . gmdate('c') . "\n\n";
            $header .= "SET NAMES utf8mb4;\nSET FOREIGN_KEY_CHECKS=0;\nSET SQL_MODE='NO_AUTO_VALUE_ON_ZERO';\n\n";
            if (fwrite($handle, $header) === false) {
                return ['ok' => false, 'error' => 'The database snapshot could not be written.'];
            }

            $tables = [];
            foreach (DB::fetchAll('SHOW TABLES') as $row) {
                $table = (string) array_values($row)[0];
                if ($table === 'migrations') {
                    continue;
                }
                $tables[] = $table;
            }
            $creates = [];
            foreach ($tables as $table) {
                $create = DB::fetch('SHOW CREATE TABLE `' . str_replace('`', '', $table) . '`');
                if ($create) {
                    $creates[$table] = (string) $create['Create Table'];
                }
            }

            // Fetch rows unbuffered so MySQL sends them as they are read instead
            // of holding the whole result in PHP memory.
            if ($bufferedAttr !== null) {
                try {
                    $previousBuffered = (bool) $pdo->getAttribute($bufferedAttr);
                    $pdo->setAttribute($bufferedAttr, false);
                } catch (\Throwable $e) {
                    $bufferedAttr = null;
                }
            }

            foreach ($tables as $table) {
                if (!isset($creates[$table])) {
                    continue;
                }
                $safe = str_replace('`', '', $table);
                $chunk = "\n-- Table `$safe`\nDROP TABLE IF EXISTS `$safe`;\n" . $creates[$table] . ";\n";
                if (fwrite($handle, $chunk) === false) {
                    return ['ok' => false, 'error' => 'The database snapshot could not be written.'];
                }
                $statement = $pdo->query('SELECT * FROM `' . $safe . '`');
                $buffer = '';
                while (($data = $statement->fetch(\PDO::FETCH_ASSOC)) !== false) {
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
                    $buffer .= "INSERT INTO `$safe` (" . implode(',', $columns) . ') VALUES (' . implode(',', $values) . ");\n";
                    if (strlen($buffer) >= 262144) {
                        if (fwrite($handle, $buffer) === false) {
                            return ['ok' => false, 'error' => 'The database snapshot could not be written.'];
                        }
                        $buffer = '';
                    }
                }
                $statement->closeCursor();
                if ($buffer !== '' && fwrite($handle, $buffer) === false) {
                    return ['ok' => false, 'error' => 'The database snapshot could not be written.'];
                }
            }
            if ($bufferedAttr !== null) {
                try {
                    $pdo->setAttribute($bufferedAttr, $previousBuffered);
                } catch (\Throwable $e) {
                    // Connection is closing; nothing else reads from it here.
                }
            }
            if (fwrite($handle, "\nSET FOREIGN_KEY_CHECKS=1;\n") === false) {
                return ['ok' => false, 'error' => 'The database snapshot could not be written.'];
            }
            return ['ok' => true, 'bytes' => (int) (filesize($path) ?: 0)];
        } catch (\Throwable $e) {
            if ($bufferedAttr !== null) {
                try {
                    $pdo->setAttribute($bufferedAttr, true);
                } catch (\Throwable $ignored) {
                }
            }
            return ['ok' => false, 'error' => $e->getMessage()];
        } finally {
            fclose($handle);
        }
    }

    public static function dumpSql(): string
    {
        $tmp = self::directory() . '/dump-' . bin2hex(random_bytes(4)) . '.sql';
        $result = self::dumpSqlToFile($tmp);
        if (empty($result['ok']) || !is_file($tmp)) {
            @unlink($tmp);
            throw new \RuntimeException((string) ($result['error'] ?? 'The database dump failed.'));
        }
        $sql = (string) file_get_contents($tmp);
        @unlink($tmp);
        return $sql;
    }

    /**
     * Compresses a file to gzip in chunks. Never loads the whole file in memory.
     */
    private static function gzipFile(string $source, string $target): void
    {
        if (!function_exists('deflate_init')) {
            throw new \RuntimeException('The PHP zlib extension is required to compress backups.');
        }
        $in = @fopen($source, 'rb');
        $out = @fopen($target, 'wb');
        if ($in === false || $out === false) {
            if (is_resource($in)) {
                fclose($in);
            }
            if (is_resource($out)) {
                fclose($out);
            }
            throw new \RuntimeException('Unable to open files for compression.');
        }
        try {
            $context = deflate_init(ZLIB_ENCODING_GZIP, ['level' => 6]);
            while (!feof($in)) {
                $chunk = fread($in, 262144);
                if ($chunk === false) {
                    throw new \RuntimeException('Unable to read the dump file.');
                }
                if ($chunk === '') {
                    continue;
                }
                $data = deflate_add($context, $chunk, ZLIB_NO_FLUSH);
                if ($data !== '' && fwrite($out, $data) === false) {
                    throw new \RuntimeException('Unable to write the compressed backup.');
                }
            }
            $tail = deflate_add($context, '', ZLIB_FINISH);
            if ($tail !== '' && fwrite($out, $tail) === false) {
                throw new \RuntimeException('Unable to write the compressed backup.');
            }
        } finally {
            fclose($in);
            fclose($out);
        }
    }

    /**
     * Encrypts a file to the NXBENC1 format in chunks (AES-256-CBC, base64),
     * so a large archive never has to sit in memory as a single string.
     */
    private static function encryptFile(string $source, string $target): void
    {
        if (!function_exists('openssl_encrypt')) {
            throw new \RuntimeException('The PHP OpenSSL extension is required to encrypt backups. Ask your host to enable OpenSSL, or clear the backup password.');
        }
        $key = self::backupKey();
        $iv = random_bytes(16);
        $in = @fopen($source, 'rb');
        $out = @fopen($target, 'wb');
        if ($in === false || $out === false) {
            if (is_resource($in)) {
                fclose($in);
            }
            if (is_resource($out)) {
                fclose($out);
            }
            throw new \RuntimeException('Unable to open files for encryption.');
        }
        $carry = '';
        $base64Carry = '';
        $writeBase64 = static function (string $raw) use ($out, &$base64Carry): void {
            if ($raw === '') {
                return;
            }
            $data = $base64Carry . $raw;
            $usable = strlen($data) - (strlen($data) % 3);
            if ($usable > 0 && fwrite($out, base64_encode(substr($data, 0, $usable))) === false) {
                throw new \RuntimeException('Unable to write the encrypted backup.');
            }
            $base64Carry = substr($data, $usable);
        };
        try {
            if (fwrite($out, "NXBENC1\n" . base64_encode($iv) . "\n") === false) {
                throw new \RuntimeException('Unable to write the encrypted backup.');
            }
            $pending = '';
            while (!feof($in)) {
                $chunk = fread($in, 65536);
                if ($chunk === false) {
                    throw new \RuntimeException('Unable to read the backup file.');
                }
                if ($chunk === '') {
                    continue;
                }
                $pending .= $chunk;
                $blocksLength = strlen($pending) - (strlen($pending) % 16);
                if ($blocksLength > 0) {
                    $blocks = substr($pending, 0, $blocksLength);
                    $pending = substr($pending, $blocksLength);
                    $cipher = openssl_encrypt($blocks, 'aes-256-cbc', $key, OPENSSL_RAW_DATA | OPENSSL_ZERO_PADDING, $iv);
                    if ($cipher === false) {
                        throw new \RuntimeException('AES encryption failed.');
                    }
                    $iv = substr($cipher, -16);
                    $writeBase64($cipher);
                }
            }
            // Final partial block: let OpenSSL add PKCS#7 padding.
            $final = openssl_encrypt($pending, 'aes-256-cbc', $key, OPENSSL_RAW_DATA, $iv);
            if ($final === false) {
                throw new \RuntimeException('AES encryption failed.');
            }
            $writeBase64($final);
            if ($base64Carry !== '' && fwrite($out, base64_encode($base64Carry)) === false) {
                throw new \RuntimeException('Unable to write the encrypted backup.');
            }
        } finally {
            fclose($in);
            fclose($out);
        }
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
            if (is_file($file) && filemtime($file) < $cutoff && !str_ends_with($file, '.tmp')) {
                @unlink($file);
            }
        }
    }

    private static function shouldEncrypt(): bool
    {
        if (!function_exists('openssl_encrypt')) {
            return false;
        }
        return (string) Settings::get('backup_password', '') !== '' || Settings::bool('backup_encrypt', true);
    }

    private static function backupKey(): string
    {
        $password = (string) Settings::get('backup_password', '');
        $keyMaterial = $password !== '' ? $password : (string) Config::get('app.key', '');
        return hash('sha256', 'nxb-backup|' . $keyMaterial, true);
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
        if ($iv === false || $cipher === false || !function_exists('openssl_decrypt')) {
            return null;
        }
        $plain = openssl_decrypt($cipher, 'aes-256-cbc', self::backupKey(), OPENSSL_RAW_DATA, $iv);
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
