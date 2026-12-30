<?php

declare(strict_types=1);

namespace App\Services;

use App\Core\Crypto;
use App\Core\DB;
use App\Core\Logger;
use App\Core\Settings;

/**
 * Copies website backups to the hotel's own remote storage.
 *
 * Supported destinations: FTP / FTPS, Amazon S3, DigitalOcean Spaces, Oracle
 * Cloud (OCI) Object Storage, Google Cloud Storage, Google Drive and any other
 * S3-compatible endpoint. Every credential stays encrypted on this server and
 * is never printed back to the browser. No Nexuzy-operated storage is used.
 */
final class RemoteBackupService
{
    public const PROVIDERS = [
        'ftp' => 'FTP / FTPS server',
        's3' => 'Amazon S3',
        'digitalocean' => 'DigitalOcean Spaces',
        'oracle' => 'Oracle Cloud (OCI) Object Storage',
        'gcp' => 'Google Cloud Storage',
        'google_drive' => 'Google Drive',
        'custom' => 'Other S3-compatible storage',
    ];

    private const SECRET_FIELDS = [
        'ftp_password' => 'backup_remote_ftp_password',
        'access_key_secret' => 'backup_remote_secret_key',
        'drive_client_secret' => 'backup_remote_drive_client_secret',
        'drive_refresh_token' => 'backup_remote_drive_refresh_token',
    ];

    public static function provider(): string
    {
        $value = strtolower(trim((string) Settings::get('backup_remote_provider', '')));
        return isset(self::PROVIDERS[$value]) ? $value : '';
    }

    public static function autoUploadEnabled(): bool
    {
        return Settings::bool('backup_remote_auto', false);
    }

    public static function providerLabel(?string $provider = null): string
    {
        $provider = $provider ?? self::provider();
        return self::PROVIDERS[$provider] ?? 'Remote storage';
    }

    /** @return array<string, mixed> */
    public static function settingsView(): array
    {
        return [
            'provider' => self::provider(),
            'auto' => self::autoUploadEnabled(),
            'ftp_host' => trim((string) Settings::get('backup_remote_ftp_host', '')),
            'ftp_port' => (int) Settings::get('backup_remote_ftp_port', 21),
            'ftp_secure' => (string) Settings::get('backup_remote_ftp_secure', 'ftp'),
            'ftp_username' => trim((string) Settings::get('backup_remote_ftp_username', '')),
            'ftp_password_saved' => (string) Settings::get('backup_remote_ftp_password', '') !== '',
            'access_key_saved' => trim((string) Settings::get('backup_remote_access_key', '')) !== '',
            'secret_key_saved' => (string) Settings::get('backup_remote_secret_key', '') !== '',
            'bucket' => trim((string) Settings::get('backup_remote_bucket', '')),
            'region' => trim((string) Settings::get('backup_remote_region', '')),
            'endpoint' => trim((string) Settings::get('backup_remote_endpoint', '')),
            'namespace' => trim((string) Settings::get('backup_remote_namespace', '')),
            'path' => trim((string) Settings::get('backup_remote_path', 'backups')),
            'drive_client_id_saved' => trim((string) Settings::get('backup_remote_drive_client_id', '')) !== '',
            'drive_client_secret_saved' => (string) Settings::get('backup_remote_drive_client_secret', '') !== '',
            'drive_refresh_token_saved' => (string) Settings::get('backup_remote_drive_refresh_token', '') !== '',
            'drive_folder_id' => trim((string) Settings::get('backup_remote_drive_folder_id', '')),
        ];
    }

    /** @return array<int, string> */
    public static function missingFields(?string $provider = null): array
    {
        $provider = $provider ?? self::provider();
        $missing = [];
        if ($provider === '') {
            return ['destination'];
        }
        if ($provider === 'ftp') {
            if (trim((string) Settings::get('backup_remote_ftp_host', '')) === '') {
                $missing[] = 'FTP host';
            }
            if (trim((string) Settings::get('backup_remote_ftp_username', '')) === '') {
                $missing[] = 'FTP username';
            }
            if ((string) Settings::get('backup_remote_ftp_password', '') === '') {
                $missing[] = 'FTP password';
            }
            return $missing;
        }
        if ($provider === 'google_drive') {
            if (trim((string) Settings::get('backup_remote_drive_client_id', '')) === '') {
                $missing[] = 'Google OAuth client ID';
            }
            if ((string) Settings::get('backup_remote_drive_client_secret', '') === '') {
                $missing[] = 'Google OAuth client secret';
            }
            if ((string) Settings::get('backup_remote_drive_refresh_token', '') === '') {
                $missing[] = 'Google Drive refresh token';
            }
            return $missing;
        }
        if (trim((string) Settings::get('backup_remote_bucket', '')) === '') {
            $missing[] = 'Bucket / container name';
        }
        if (trim((string) Settings::get('backup_remote_access_key', '')) === '') {
            $missing[] = 'Access key';
        }
        if ((string) Settings::get('backup_remote_secret_key', '') === '') {
            $missing[] = 'Secret key';
        }
        if ($provider === 'custom' && trim((string) Settings::get('backup_remote_endpoint', '')) === '') {
            $missing[] = 'Endpoint URL';
        }
        if ($provider === 'oracle'
            && trim((string) Settings::get('backup_remote_endpoint', '')) === ''
            && (trim((string) Settings::get('backup_remote_namespace', '')) === '' || trim((string) Settings::get('backup_remote_region', '')) === '')) {
            $missing[] = 'Oracle namespace and region (or an S3 endpoint URL)';
        }
        return $missing;
    }

    public static function configured(?string $provider = null): bool
    {
        return self::missingFields($provider) === [];
    }

    /**
     * Saves the destination settings. Secrets are encrypted and left untouched
     * when the field is submitted empty.
     *
     * @param array<string, mixed> $input
     * @return array{ok: bool, message: string}
     */
    public static function save(array $input): array
    {
        $provider = strtolower(trim((string) ($input['provider'] ?? '')));
        if (!isset(self::PROVIDERS[$provider])) {
            $provider = '';
        }
        $port = (int) ($input['ftp_port'] ?? 21);
        if ($port < 1 || $port > 65535) {
            $port = 21;
        }
        $secure = (string) ($input['ftp_secure'] ?? 'ftp');
        if (!in_array($secure, ['ftp', 'ftps', 'ftps_implicit'], true)) {
            $secure = 'ftp';
        }
        $path = trim((string) ($input['path'] ?? ''), " /\\");
        $path = mb_substr($path, 0, 200);

        Settings::setMany([
            'backup_remote_provider' => $provider,
            'backup_remote_auto' => !empty($input['auto']) ? '1' : '0',
            'backup_remote_ftp_host' => mb_substr(trim((string) ($input['ftp_host'] ?? '')), 0, 190),
            'backup_remote_ftp_port' => (string) $port,
            'backup_remote_ftp_secure' => $secure,
            'backup_remote_ftp_username' => mb_substr(trim((string) ($input['ftp_username'] ?? '')), 0, 190),
            'backup_remote_access_key' => mb_substr(trim((string) ($input['access_key'] ?? '')), 0, 190),
            'backup_remote_bucket' => mb_substr(trim((string) ($input['bucket'] ?? '')), 0, 190),
            'backup_remote_region' => mb_substr(trim((string) ($input['region'] ?? '')), 0, 80),
            'backup_remote_endpoint' => mb_substr(trim((string) ($input['endpoint'] ?? '')), 0, 255),
            'backup_remote_namespace' => mb_substr(trim((string) ($input['namespace'] ?? '')), 0, 120),
            'backup_remote_path' => $path,
            'backup_remote_drive_client_id' => mb_substr(trim((string) ($input['drive_client_id'] ?? '')), 0, 255),
            'backup_remote_drive_folder_id' => mb_substr(trim((string) ($input['drive_folder_id'] ?? '')), 0, 190),
        ]);

        foreach (self::SECRET_FIELDS as $field => $setting) {
            $value = trim((string) ($input[$field] ?? ''));
            if ($value !== '') {
                Settings::set($setting, Crypto::encrypt($value));
            }
        }
        Logger::activity('backup.remote_saved', 'backup', null, ['provider' => $provider]);

        if ($provider === '') {
            return ['ok' => true, 'message' => 'Remote backup destination cleared. Local backups keep working.'];
        }
        $missing = self::missingFields($provider);
        if ($missing !== []) {
            return ['ok' => false, 'message' => 'Saved, but ' . self::providerLabel($provider) . ' is not ready yet. Missing: ' . implode(', ', $missing) . '.'];
        }
        return ['ok' => true, 'message' => 'Remote destination saved: ' . self::providerLabel($provider) . '.'];
    }

    /**
     * @return array{ok: bool, message: string}
     */
    public static function test(): array
    {
        $provider = self::provider();
        if ($provider === '') {
            return ['ok' => false, 'message' => 'Choose a remote backup destination first.'];
        }
        $missing = self::missingFields($provider);
        if ($missing !== []) {
            return ['ok' => false, 'message' => 'Missing: ' . implode(', ', $missing) . '.'];
        }
        try {
            if ($provider === 'ftp') {
                return self::ftpTest();
            }
            if ($provider === 'google_drive') {
                return self::driveTest();
            }
            return self::s3Test();
        } catch (\Throwable $e) {
            return ['ok' => false, 'message' => self::providerLabel($provider) . ' test failed: ' . $e->getMessage()];
        }
    }

    /**
     * Uploads one backup file (and its .sha256 checksum, when present).
     *
     * @return array{ok: bool, message: string, remote?: string}
     */
    public static function uploadFile(string $path, ?string $provider = null): array
    {
        $provider = $provider ?? self::provider();
        if (!is_file($path)) {
            return ['ok' => false, 'message' => 'The backup file was not found on this server.'];
        }
        if ($provider === '') {
            return ['ok' => false, 'message' => 'Choose a remote backup destination first.'];
        }
        $missing = self::missingFields($provider);
        if ($missing !== []) {
            return ['ok' => false, 'message' => 'Missing: ' . implode(', ', $missing) . '.'];
        }
        try {
            $result = self::uploadAsProvider($provider, $path, basename($path));
            if ($result['ok'] && is_file($path . '.sha256')) {
                self::uploadAsProvider($provider, $path . '.sha256', basename($path) . '.sha256');
            }
            return $result;
        } catch (\Throwable $e) {
            return ['ok' => false, 'message' => $e->getMessage()];
        }
    }

    /**
     * Called after a local backup finishes. Returns null when remote uploads are
     * switched off, otherwise the upload result.
     *
     * @return array{ok: bool, provider: string, label: string, message: string, remote?: string}|null
     */
    public static function autoUpload(string $backupFile): ?array
    {
        $provider = self::provider();
        if ($provider === '' || !self::autoUploadEnabled()) {
            return null;
        }
        $path = BackupService::directory() . '/' . basename($backupFile);
        $result = self::uploadFile($path, $provider);
        $label = self::providerLabel($provider);
        self::record($backupFile, $provider, (string) ($result['remote'] ?? ''), (bool) $result['ok'], $result['ok'] ? null : (string) $result['message']);
        return [
            'ok' => (bool) $result['ok'],
            'provider' => $provider,
            'label' => $label,
            'remote' => (string) ($result['remote'] ?? ''),
            'message' => $result['ok']
                ? 'Copied to ' . $label . '.'
                : 'Local backup is saved, but the copy to ' . $label . ' failed: ' . $result['message'],
        ];
    }

    /**
     * Uploads an existing local backup from the admin screen and records it.
     *
     * @return array{ok: bool, message: string}
     */
    public static function uploadExisting(string $backupFile): array
    {
        $provider = self::provider();
        $result = self::uploadFile(BackupService::directory() . '/' . basename($backupFile), $provider);
        self::record($backupFile, $provider, (string) ($result['remote'] ?? ''), (bool) $result['ok'], $result['ok'] ? null : (string) $result['message']);
        return [
            'ok' => (bool) $result['ok'],
            'message' => $result['ok']
                ? basename($backupFile) . ' copied to ' . self::providerLabel($provider) . '.'
                : 'Upload failed: ' . $result['message'],
        ];
    }

    /** @return array{ok: bool, message: string, remote?: string} */
    private static function uploadAsProvider(string $provider, string $path, string $name): array
    {
        if ($provider === 'ftp') {
            return self::ftpUpload($path, $name);
        }
        if ($provider === 'google_drive') {
            return self::driveUpload($path, $name);
        }
        return self::s3Put($path, self::objectKey($name));
    }

    private static function objectKey(string $name): string
    {
        $prefix = trim((string) Settings::get('backup_remote_path', 'backups'), " /\\");
        return ($prefix !== '' ? $prefix . '/' : '') . $name;
    }

    /** @return array<int, array<string, mixed>> */
    public static function logs(int $limit = 15): array
    {
        try {
            self::ensureLogTable();
            return DB::fetchAll('SELECT * FROM backup_remote_logs ORDER BY id DESC LIMIT ' . max(1, min(100, $limit)));
        } catch (\Throwable $e) {
            return [];
        }
    }

    private static function ensureLogTable(): void
    {
        try {
            DB::pdo()->exec(
                "CREATE TABLE IF NOT EXISTS backup_remote_logs (
                    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
                    backup_file VARCHAR(255) NULL,
                    provider VARCHAR(40) NOT NULL DEFAULT '',
                    remote_path VARCHAR(500) NULL,
                    status ENUM('uploaded','failed') NOT NULL DEFAULT 'uploaded',
                    error VARCHAR(500) NULL,
                    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
                    PRIMARY KEY (id),
                    KEY idx_backup_remote_created (created_at)
                ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci"
            );
        } catch (\Throwable $e) {
            // Logging table is optional; it must never fail a backup.
        }
    }

    private static function record(string $backupFile, string $provider, string $remotePath, bool $ok, ?string $error): void
    {
        try {
            self::ensureLogTable();
            DB::insert('backup_remote_logs', [
                'backup_file' => mb_substr(basename($backupFile), 0, 250),
                'provider' => $provider,
                'remote_path' => mb_substr($remotePath, 0, 490),
                'status' => $ok ? 'uploaded' : 'failed',
                'error' => $error !== null ? mb_substr($error, 0, 490) : null,
            ]);
        } catch (\Throwable $e) {
            Logger::warning('Remote backup log could not be saved: ' . $e->getMessage());
        }
    }

    private static function secret(string $setting): string
    {
        $encrypted = (string) Settings::get($setting, '');
        if ($encrypted === '') {
            return '';
        }
        $plain = Crypto::decrypt($encrypted);
        return $plain === null ? '' : trim($plain);
    }

    // ------------------------------------------------------------------- FTP

    /**
     * @return array{ok: bool, message: string, remote?: string}
     */
    private static function ftpUpload(string $localPath, string $name): array
    {
        $host = trim((string) Settings::get('backup_remote_ftp_host', ''));
        $port = (int) Settings::get('backup_remote_ftp_port', 21);
        if ($port < 1) {
            $port = 21;
        }
        $secure = (string) Settings::get('backup_remote_ftp_secure', 'ftp');
        $user = trim((string) Settings::get('backup_remote_ftp_username', ''));
        $pass = self::secret('backup_remote_ftp_password');
        $dir = trim((string) Settings::get('backup_remote_path', 'backups'), " /\\");
        $scheme = $secure === 'ftps_implicit' ? 'ftps' : 'ftp';
        $url = $scheme . '://' . $host . ':' . $port . '/' . ($dir !== '' ? $dir . '/' : '') . rawurlencode($name);

        $handle = @fopen($localPath, 'rb');
        if ($handle === false) {
            return ['ok' => false, 'message' => 'The backup file could not be read.'];
        }
        $ch = curl_init($url);
        $options = [
            CURLOPT_RETURNTRANSFER => true,
            CURLOPT_USERPWD => $user . ':' . $pass,
            CURLOPT_UPLOAD => true,
            CURLOPT_INFILE => $handle,
            CURLOPT_INFILESIZE => (int) filesize($localPath),
            CURLOPT_FTP_CREATE_MISSING_DIRS => defined('CURLFTP_CREATE_DIR_RETRY') ? CURLFTP_CREATE_DIR_RETRY : 3,
            CURLOPT_CONNECTTIMEOUT => 15,
            CURLOPT_TIMEOUT => 300,
            CURLOPT_SSL_VERIFYPEER => true,
            CURLOPT_SSL_VERIFYHOST => 2,
        ];
        if ($secure === 'ftps' && defined('CURLFTPSSL_TRY')) {
            $options[CURLOPT_FTP_SSL] = CURLFTPSSL_TRY;
        }
        curl_setopt_array($ch, $options);
        $response = curl_exec($ch);
        $status = (int) curl_getinfo($ch, CURLINFO_HTTP_CODE);
        $error = curl_error($ch);
        curl_close($ch);
        fclose($handle);
        if ($response === false) {
            Logger::warning('FTP backup upload failed', ['host' => $host, 'error' => $error]);
            return ['ok' => false, 'message' => 'FTP upload failed: ' . ($error !== '' ? $error : 'could not reach the FTP server') . '.'];
        }
        // cURL reports the FTP reply code through CURLINFO_RESPONSE_CODE / HTTP_CODE.
        if ($status >= 400) {
            return ['ok' => false, 'message' => 'FTP server answered with code ' . $status . '.'];
        }
        return ['ok' => true, 'message' => 'Uploaded to FTP.', 'remote' => $url];
    }

    /** @return array{ok: bool, message: string} */
    private static function ftpTest(): array
    {
        $host = trim((string) Settings::get('backup_remote_ftp_host', ''));
        $port = (int) Settings::get('backup_remote_ftp_port', 21);
        if ($port < 1) {
            $port = 21;
        }
        $secure = (string) Settings::get('backup_remote_ftp_secure', 'ftp');
        $user = trim((string) Settings::get('backup_remote_ftp_username', ''));
        $pass = self::secret('backup_remote_ftp_password');
        $dir = trim((string) Settings::get('backup_remote_path', 'backups'), " /\\");
        $scheme = $secure === 'ftps_implicit' ? 'ftps' : 'ftp';
        $url = $scheme . '://' . $host . ':' . $port . '/';

        $ch = curl_init($url);
        $options = [
            CURLOPT_RETURNTRANSFER => true,
            CURLOPT_USERPWD => $user . ':' . $pass,
            CURLOPT_DIRLISTONLY => true,
            CURLOPT_CONNECTTIMEOUT => 15,
            CURLOPT_TIMEOUT => 30,
            CURLOPT_SSL_VERIFYPEER => true,
            CURLOPT_SSL_VERIFYHOST => 2,
        ];
        if ($secure === 'ftps' && defined('CURLFTPSSL_TRY')) {
            $options[CURLOPT_FTP_SSL] = CURLFTPSSL_TRY;
        }
        curl_setopt_array($ch, $options);
        $response = curl_exec($ch);
        $error = curl_error($ch);
        $status = (int) curl_getinfo($ch, CURLINFO_RESPONSE_CODE);
        curl_close($ch);
        if ($response === false) {
            return ['ok' => false, 'message' => 'FTP connection failed: ' . ($error !== '' ? $error : 'unknown error') . '.'];
        }
        if ($status >= 400) {
            return ['ok' => false, 'message' => 'FTP login or folder check failed (code ' . $status . '). Check host, port, user, password and path.'];
        }
        return ['ok' => true, 'message' => 'Connected to the FTP server' . ($dir !== '' ? ' (folder "' . $dir . '" is created on upload)' : '') . '.'];
    }

    // -------------------------------------------------------------------- S3

    /** @return array{endpoint: string, region: string, bucket: string, access: string, secret: string, provider: string} */
    private static function s3Config(): array
    {
        $provider = self::provider();
        $region = trim((string) Settings::get('backup_remote_region', ''));
        $endpoint = rtrim(trim((string) Settings::get('backup_remote_endpoint', '')), '/');
        if ($provider === 's3') {
            $region = $region !== '' ? $region : 'us-east-1';
        } elseif ($provider === 'digitalocean') {
            $region = $region !== '' ? $region : 'nyc3';
        } elseif ($provider === 'oracle') {
            $region = $region !== '' ? $region : 'us-ashburn-1';
            if ($endpoint === '') {
                $namespace = trim((string) Settings::get('backup_remote_namespace', ''));
                $endpoint = 'https://' . $namespace . '.compat.objectstorage.' . $region . '.oraclecloud.com';
            }
        } elseif ($provider === 'gcp') {
            $region = $region !== '' ? $region : 'auto';
        }
        if ($endpoint === '') {
            $endpoint = match ($provider) {
                's3' => 'https://s3.' . $region . '.amazonaws.com',
                'digitalocean' => 'https://' . $region . '.digitaloceanspaces.com',
                'gcp' => 'https://storage.googleapis.com',
                default => '',
            };
        }
        return [
            'endpoint' => $endpoint,
            'region' => $region !== '' ? $region : 'us-east-1',
            'bucket' => trim((string) Settings::get('backup_remote_bucket', '')),
            'access' => trim((string) Settings::get('backup_remote_access_key', '')),
            'secret' => self::secret('backup_remote_secret_key'),
            'provider' => $provider,
        ];
    }

    /** @return array{url: string, host: string} */
    private static function s3Url(array $config, string $key): array
    {
        $provider = $config['provider'];
        $bucket = $config['bucket'];
        $encodedKey = implode('/', array_map('rawurlencode', explode('/', $key)));
        if ($provider === 's3' && strpos($bucket, '.') === false) {
            $host = $bucket . '.s3.' . $config['region'] . '.amazonaws.com';
            return ['url' => 'https://' . $host . '/' . $encodedKey, 'host' => $host];
        }
        $base = rtrim($config['endpoint'], '/');
        $host = (string) (parse_url($base, PHP_URL_HOST) ?? '');
        $port = parse_url($base, PHP_URL_PORT);
        if ($port !== null) {
            $host .= ':' . $port;
        }
        return ['url' => $base . '/' . rawurlencode($bucket) . '/' . $encodedKey, 'host' => $host];
    }

    /**
     * @return array{ok: bool, status: int, body: string, error: string}
     */
    private static function s3SignedRequest(string $method, string $key, ?string $filePath = null, ?string $body = null, string $contentType = 'application/octet-stream'): array
    {
        $config = self::s3Config();
        if ($config['endpoint'] === '' || $config['bucket'] === '' || $config['access'] === '' || $config['secret'] === '') {
            return ['ok' => false, 'status' => 0, 'body' => '', 'error' => 'S3 destination is not configured.'];
        }
        $target = self::s3Url($config, $key);
        $url = $target['url'];
        $host = $target['host'];
        $path = (string) (parse_url($url, PHP_URL_PATH) ?? '/');
        if ($path === '') {
            $path = '/';
        }
        $payloadHash = $filePath !== null ? (string) hash_file('sha256', $filePath) : hash('sha256', (string) ($body ?? ''));
        $amzDate = gmdate('Ymd\THis\Z');
        $date = substr($amzDate, 0, 8);
        $canonicalHeaders = "host:" . $host . "\n"
            . "x-amz-content-sha256:" . $payloadHash . "\n"
            . "x-amz-date:" . $amzDate . "\n";
        $signedHeaders = 'host;x-amz-content-sha256;x-amz-date';
        $canonicalRequest = $method . "\n" . $path . "\n\n" . $canonicalHeaders . "\n" . $signedHeaders . "\n" . $payloadHash;
        $scope = $date . '/' . $config['region'] . '/s3/aws4_request';
        $stringToSign = "AWS4-HMAC-SHA256\n" . $amzDate . "\n" . $scope . "\n" . hash('sha256', $canonicalRequest);
        $kDate = hash_hmac('sha256', $date, 'AWS4' . $config['secret'], true);
        $kRegion = hash_hmac('sha256', $config['region'], $kDate, true);
        $kService = hash_hmac('sha256', 's3', $kRegion, true);
        $kSigning = hash_hmac('sha256', 'aws4_request', $kService, true);
        $signature = hash_hmac('sha256', $stringToSign, $kSigning);
        $authorization = 'AWS4-HMAC-SHA256 Credential=' . $config['access'] . '/' . $scope
            . ', SignedHeaders=' . $signedHeaders . ', Signature=' . $signature;
        $headers = [
            'Authorization: ' . $authorization,
            'x-amz-content-sha256: ' . $payloadHash,
            'x-amz-date: ' . $amzDate,
            'Content-Type: ' . $contentType,
            'Expect:',
        ];

        $ch = curl_init($url);
        curl_setopt_array($ch, [
            CURLOPT_RETURNTRANSFER => true,
            CURLOPT_HTTPHEADER => $headers,
            CURLOPT_CONNECTTIMEOUT => 15,
            CURLOPT_TIMEOUT => 300,
            CURLOPT_SSL_VERIFYPEER => true,
            CURLOPT_SSL_VERIFYHOST => 2,
        ]);
        if ($method === 'PUT') {
            if ($filePath !== null) {
                $handle = @fopen($filePath, 'rb');
                if ($handle === false) {
                    curl_close($ch);
                    return ['ok' => false, 'status' => 0, 'body' => '', 'error' => 'The backup file could not be read.'];
                }
                curl_setopt($ch, CURLOPT_UPLOAD, true);
                curl_setopt($ch, CURLOPT_INFILE, $handle);
                curl_setopt($ch, CURLOPT_INFILESIZE, (int) filesize($filePath));
            } else {
                curl_setopt($ch, CURLOPT_CUSTOMREQUEST, 'PUT');
                curl_setopt($ch, CURLOPT_POSTFIELDS, (string) ($body ?? ''));
            }
        } elseif ($method === 'DELETE') {
            curl_setopt($ch, CURLOPT_CUSTOMREQUEST, 'DELETE');
        }
        $response = curl_exec($ch);
        $status = (int) curl_getinfo($ch, CURLINFO_HTTP_CODE);
        $error = curl_error($ch);
        curl_close($ch);
        if (isset($handle) && is_resource($handle)) {
            fclose($handle);
        }
        if ($response === false) {
            return ['ok' => false, 'status' => 0, 'body' => '', 'error' => $error !== '' ? $error : 'could not reach the storage endpoint'];
        }
        $text = (string) $response;
        $ok = $status >= 200 && $status < 300;
        $message = '';
        if (!$ok) {
            $decoded = json_decode($text, true);
            if (is_array($decoded)) {
                $message = (string) ($decoded['message'] ?? ($decoded['Message'] ?? ($decoded['error'] ?? '')));
            }
            if ($message === '') {
                $message = 'HTTP ' . $status;
            }
        }
        return ['ok' => $ok, 'status' => $status, 'body' => $text, 'error' => $message];
    }

    /** @return array{ok: bool, message: string, remote?: string} */
    private static function s3Put(string $filePath, string $key): array
    {
        $result = self::s3SignedRequest('PUT', $key, $filePath, null, 'application/octet-stream');
        if (!$result['ok']) {
            $message = 'Storage upload failed: ' . ($result['error'] !== '' ? $result['error'] : 'unknown error') . '.';
            Logger::warning('S3 backup upload failed', ['provider' => self::provider(), 'status' => $result['status'], 'error' => $result['error']]);
            return ['ok' => false, 'message' => $message];
        }
        $config = self::s3Config();
        return [
            'ok' => true,
            'message' => 'Uploaded to ' . self::providerLabel($config['provider']) . '.',
            'remote' => $config['bucket'] . '/' . $key,
        ];
    }

    /** @return array{ok: bool, message: string} */
    private static function s3Test(): array
    {
        $key = self::objectKey('.nexuzy-backup-test-' . bin2hex(random_bytes(4)) . '.txt');
        $payload = 'Nexuzy Booking backup test ' . gmdate('c');
        $put = self::s3SignedRequest('PUT', $key, null, $payload, 'text/plain');
        if (!$put['ok']) {
            $hint = $put['status'] === 403
                ? ' Check the access key, secret key, bucket name, region and that the key may write to this bucket.'
                : '';
            return ['ok' => false, 'message' => self::providerLabel() . ' upload test failed: ' . ($put['error'] !== '' ? $put['error'] : 'unknown error') . '.' . $hint];
        }
        $delete = self::s3SignedRequest('DELETE', $key, null, null);
        return ['ok' => true, 'message' => self::providerLabel() . ' connection works: the test file was written' . ($delete['ok'] ? ' and removed.' : '.') . ''];
    }

    // ---------------------------------------------------------- Google Drive

    /** @return array{ok: bool, token?: string, message?: string} */
    private static function driveToken(): array
    {
        $clientId = trim((string) Settings::get('backup_remote_drive_client_id', ''));
        $clientSecret = self::secret('backup_remote_drive_client_secret');
        $refresh = self::secret('backup_remote_drive_refresh_token');
        if ($clientId === '' || $clientSecret === '' || $refresh === '') {
            return ['ok' => false, 'message' => 'Google Drive credentials are incomplete.'];
        }
        $ch = curl_init('https://oauth2.googleapis.com/token');
        curl_setopt_array($ch, [
            CURLOPT_RETURNTRANSFER => true,
            CURLOPT_POST => true,
            CURLOPT_POSTFIELDS => http_build_query([
                'client_id' => $clientId,
                'client_secret' => $clientSecret,
                'refresh_token' => $refresh,
                'grant_type' => 'refresh_token',
            ]),
            CURLOPT_HTTPHEADER => ['Content-Type: application/x-www-form-urlencoded', 'Accept: application/json'],
            CURLOPT_CONNECTTIMEOUT => 15,
            CURLOPT_TIMEOUT => 30,
        ]);
        $response = curl_exec($ch);
        $error = curl_error($ch);
        curl_close($ch);
        if ($response === false) {
            return ['ok' => false, 'message' => 'Could not reach Google sign-in: ' . $error];
        }
        $decoded = json_decode((string) $response, true);
        if (!is_array($decoded) || empty($decoded['access_token'])) {
            $reason = is_array($decoded) ? (string) ($decoded['error_description'] ?? ($decoded['error'] ?? 'token request rejected')) : 'invalid response';
            return ['ok' => false, 'message' => 'Google did not grant access: ' . $reason];
        }
        return ['ok' => true, 'token' => (string) $decoded['access_token']];
    }

    /** @return array{ok: bool, message: string, remote?: string} */
    private static function driveUpload(string $path, string $name): array
    {
        $token = self::driveToken();
        if (empty($token['ok'])) {
            return ['ok' => false, 'message' => (string) ($token['message'] ?? 'Google Drive sign-in failed.')];
        }
        $folder = trim((string) Settings::get('backup_remote_drive_folder_id', ''));
        $metadata = ['name' => $name];
        if ($folder !== '') {
            $metadata['parents'] = [$folder];
        }
        $ch = curl_init('https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&supportsAllDrives=true');
        $location = '';
        curl_setopt_array($ch, [
            CURLOPT_RETURNTRANSFER => true,
            CURLOPT_POST => true,
            CURLOPT_POSTFIELDS => (string) json_encode($metadata),
            CURLOPT_HTTPHEADER => [
                'Authorization: Bearer ' . $token['token'],
                'Content-Type: application/json; charset=UTF-8',
                'Accept: application/json',
            ],
            CURLOPT_HEADERFUNCTION => static function ($curl, string $line) use (&$location): int {
                if (stripos($line, 'location:') === 0) {
                    $location = trim(substr($line, 9));
                }
                return strlen($line);
            },
            CURLOPT_CONNECTTIMEOUT => 15,
            CURLOPT_TIMEOUT => 60,
        ]);
        $response = curl_exec($ch);
        $status = (int) curl_getinfo($ch, CURLINFO_HTTP_CODE);
        $error = curl_error($ch);
        curl_close($ch);
        if ($response === false || $status >= 400 || $location === '') {
            return ['ok' => false, 'message' => 'Google Drive refused the upload: ' . ($error !== '' ? $error : 'HTTP ' . $status) . '.'];
        }

        $handle = @fopen($path, 'rb');
        if ($handle === false) {
            return ['ok' => false, 'message' => 'The backup file could not be read.'];
        }
        $ch = curl_init($location);
        curl_setopt_array($ch, [
            CURLOPT_RETURNTRANSFER => true,
            CURLOPT_UPLOAD => true,
            CURLOPT_INFILE => $handle,
            CURLOPT_INFILESIZE => (int) filesize($path),
            CURLOPT_HTTPHEADER => [
                'Content-Type: application/octet-stream',
                'Accept: application/json',
            ],
            CURLOPT_CONNECTTIMEOUT => 15,
            CURLOPT_TIMEOUT => 600,
        ]);
        $response = curl_exec($ch);
        $status = (int) curl_getinfo($ch, CURLINFO_HTTP_CODE);
        $error = curl_error($ch);
        curl_close($ch);
        fclose($handle);
        if ($response === false || $status >= 400) {
            return ['ok' => false, 'message' => 'Google Drive upload failed: ' . ($error !== '' ? $error : 'HTTP ' . $status) . '.'];
        }
        $decoded = json_decode((string) $response, true);
        $id = is_array($decoded) ? (string) ($decoded['id'] ?? '') : '';
        return [
            'ok' => true,
            'message' => 'Uploaded to Google Drive.',
            'remote' => $id !== '' ? 'drive://' . $id : 'Google Drive',
        ];
    }

    /** @return array{ok: bool, message: string} */
    private static function driveTest(): array
    {
        $token = self::driveToken();
        if (empty($token['ok'])) {
            return ['ok' => false, 'message' => (string) ($token['message'] ?? 'Google Drive sign-in failed.')];
        }
        $ch = curl_init('https://www.googleapis.com/drive/v3/about?fields=user,emailAddress');
        curl_setopt_array($ch, [
            CURLOPT_RETURNTRANSFER => true,
            CURLOPT_HTTPHEADER => ['Authorization: Bearer ' . $token['token'], 'Accept: application/json'],
            CURLOPT_CONNECTTIMEOUT => 15,
            CURLOPT_TIMEOUT => 30,
        ]);
        $response = curl_exec($ch);
        $status = (int) curl_getinfo($ch, CURLINFO_HTTP_CODE);
        $error = curl_error($ch);
        curl_close($ch);
        if ($response === false || $status >= 400) {
            return ['ok' => false, 'message' => 'Google Drive check failed: ' . ($error !== '' ? $error : 'HTTP ' . $status) . '.'];
        }
        $folder = trim((string) Settings::get('backup_remote_drive_folder_id', ''));
        if ($folder !== '') {
            $ch = curl_init('https://www.googleapis.com/drive/v3/files/' . rawurlencode($folder) . '?fields=id,name&supportsAllDrives=true');
            curl_setopt_array($ch, [
                CURLOPT_RETURNTRANSFER => true,
                CURLOPT_HTTPHEADER => ['Authorization: Bearer ' . $token['token'], 'Accept: application/json'],
                CURLOPT_CONNECTTIMEOUT => 15,
                CURLOPT_TIMEOUT => 30,
            ]);
            $folderResponse = curl_exec($ch);
            $folderStatus = (int) curl_getinfo($ch, CURLINFO_HTTP_CODE);
            curl_close($ch);
            if ($folderResponse === false || $folderStatus >= 400) {
                return ['ok' => false, 'message' => 'Google Drive connected, but the folder ID was not found or is not shared with this account.'];
            }
        }
        return ['ok' => true, 'message' => 'Google Drive connection works. Backups will upload to ' . ($folder !== '' ? 'the chosen folder' : 'My Drive') . '.'];
    }
}
