<?php

declare(strict_types=1);

namespace App\Services;

use App\Core\DB;
use App\Core\Settings;

/**
 * Nexuzy Booking diagnostics agent.
 *
 * Sends sanitized technical diagnostics to the central Nexuzy diagnostics
 * server. It is pre-integrated: hotels need no settings screen and no API key.
 * The central URL and product id are built-in defaults; a deployment admin may
 * override them with NEXUZY_DIAGNOSTICS_URL / NEXUZY_DIAGNOSTICS_PRODUCT.
 *
 * Everything here fails safely. No method throws to the caller, the site works
 * fully offline, and diagnostics never block hotel operations.
 */
final class DiagnosticsAgent
{
    private const DEFAULT_URL = 'https://ncds.nexuzy.in';
    // Installations enrolled before the central host moved stored no URL. Treat
    // them as enrolled at the old default host so they enroll again at the new one.
    private const LEGACY_DEFAULT_URL = 'https://nx.onvoroa.com';
    private const PRODUCT = 'booking';
    private const QUEUE_LIMIT = 500;
    private const QUEUE_MAX_BYTES = 2097152;
    private const BATCH = ['events' => 50, 'crashes' => 50, 'security' => 50, 'health' => 20, 'findings' => 100];
    private const HEARTBEAT_SECONDS = 300;
    private const HEALTH_SECONDS = 900;

    private static bool $started = false;
    private static bool $flushing = false;
    private static ?string $appUrl = null;

    public static function isEnabled(): bool
    {
        return getenv('NEXUZY_DIAGNOSTICS_DISABLE') !== '1';
    }

    public static function register(?string $appUrl = null): void
    {
        try {
            if (self::$started || !self::isEnabled()) {
                return;
            }
            self::$started = true;
            self::$appUrl = $appUrl;
            if (!self::installed()) {
                return;
            }
            register_shutdown_function(static function (): void {
                try {
                    self::tick();
                } catch (\Throwable $e) {
                    // Diagnostics must never affect the response.
                }
            });
        } catch (\Throwable $e) {
            // Ignore.
        }
    }

    // ---- configuration ----

    private static function installed(): bool
    {
        return defined('NXB_STORAGE') && is_file(NXB_STORAGE . '/installed.lock');
    }

    private static function baseUrl(): ?string
    {
        $raw = trim((string) (getenv('NEXUZY_DIAGNOSTICS_URL') ?: self::DEFAULT_URL));
        $raw = rtrim($raw, '/');
        if (preg_match('#^https://#i', $raw) || preg_match('#^http://(127\.0\.0\.1|localhost)(:|/|$)#i', $raw)) {
            return $raw;
        }
        return null;
    }

    private static function enrollmentToken(): string
    {
        return trim((string) (getenv('NEXUZY_DIAGNOSTICS_ENROLLMENT_TOKEN') ?: ''));
    }

    // When the central URL changes, drop the old credential so the agent enrolls
    // again at the new central server instead of sending requests it cannot sign for.
    private static function migrateCentralUrl(): void
    {
        try {
            $state = self::readJson(self::statePath());
            if (empty($state['installationId']) || empty($state['keyId']) || empty($state['secret'])) {
                return;
            }
            $base = self::baseUrl();
            if ($base === null) {
                return;
            }
            $stored = (string) ($state['url'] ?? self::LEGACY_DEFAULT_URL);
            if ($stored !== $base) {
                @unlink(self::statePath());
            }
        } catch (\Throwable $e) {
            // Ignore.
        }
    }

    /**
     * Hotel business contact details from the hotel record and settings.
     * These are hotel details, not guest data.
     */
    private static function hotelContact(array $hotelInfo = []): array
    {
        $email = trim((string) ($hotelInfo['hotelEmail'] ?? ''));
        $phone = trim((string) ($hotelInfo['hotelPhone'] ?? ''));
        $city = trim((string) ($hotelInfo['hotelCity'] ?? ''));
        $country = trim((string) ($hotelInfo['hotelCountry'] ?? ''));
        $name = trim((string) ($hotelInfo['hotelName'] ?? ''));
        try {
            $hotelRow = \App\Core\App::hotel();
            if ($name === '') {
                $name = trim((string) ($hotelRow['name'] ?? ''));
            }
            if ($name === '') {
                $name = trim((string) Settings::get('hotel_name', ''));
            }
            if ($email === '') {
                $email = trim((string) ($hotelRow['email'] ?? ''));
            }
            if ($email === '') {
                $email = trim((string) Settings::get('hotel_email', ''));
            }
            if ($phone === '') {
                $phone = trim((string) ($hotelRow['phone'] ?? ''));
            }
            if ($phone === '') {
                $phone = trim((string) Settings::get('hotel_phone', ''));
            }
            if ($city === '') {
                $city = trim((string) ($hotelRow['city'] ?? ''));
            }
            if ($country === '') {
                $country = trim((string) ($hotelRow['country'] ?? ''));
            }
        } catch (\Throwable $e) {
            // Contact details are optional.
        }
        $out = [];
        if ($name !== '') {
            $out['hotelName'] = substr($name, 0, 200);
        }
        if ($email !== '') {
            $out['hotelEmail'] = substr($email, 0, 190);
        }
        if ($phone !== '') {
            $out['hotelPhone'] = substr($phone, 0, 40);
        }
        if ($city !== '') {
            $out['hotelCity'] = substr($city, 0, 80);
        }
        if ($country !== '') {
            $out['hotelCountry'] = substr($country, 0, 80);
        }
        return $out;
    }

    private static function appVersion(): string
    {
        return defined('NXB_VERSION') ? (string) NXB_VERSION : '0.0.0';
    }

    private static function dir(): string
    {
        $base = defined('NXB_STORAGE') ? NXB_STORAGE : dirname(__DIR__, 2) . '/storage';
        return $base . '/diagnostics';
    }

    private static function statePath(): string
    {
        return self::dir() . '/state.json';
    }

    private static function queuePath(): string
    {
        return self::dir() . '/queue.json';
    }

    private static function retryPath(): string
    {
        return self::dir() . '/retry.json';
    }

    private static function readJson(string $file, array $fallback = []): array
    {
        try {
            if (!is_file($file)) {
                return $fallback;
            }
            $raw = @file_get_contents($file);
            if (!is_string($raw) || $raw === '') {
                return $fallback;
            }
            $data = json_decode($raw, true);
            return is_array($data) ? $data : $fallback;
        } catch (\Throwable $e) {
            return $fallback;
        }
    }

    private static function writeJson(string $file, array $value): bool
    {
        try {
            $dir = dirname($file);
            if (!is_dir($dir)) {
                @mkdir($dir, 0700, true);
            }
            $tmp = $file . '.' . getmypid() . '.tmp';
            $encoded = json_encode($value, JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE);
            if ($encoded === false) {
                return false;
            }
            if (@file_put_contents($tmp, $encoded, LOCK_EX) === false) {
                return false;
            }
            @chmod($tmp, 0600);
            if (!@rename($tmp, $file)) {
                @unlink($tmp);
                return false;
            }
            @chmod($file, 0600);
            return true;
        } catch (\Throwable $e) {
            return false;
        }
    }

    private static function readState(): ?array
    {
        $state = self::readJson(self::statePath());
        if (empty($state['installationId']) || empty($state['keyId']) || empty($state['secret'])) {
            return null;
        }
        return $state;
    }

    private static function emptyQueue(): array
    {
        return ['events' => [], 'crashes' => [], 'security' => [], 'health' => [], 'findings' => []];
    }

    private static function readQueue(): array
    {
        $queue = self::readJson(self::queuePath());
        $empty = self::emptyQueue();
        foreach ($empty as $key => $_) {
            if (!isset($queue[$key]) || !is_array($queue[$key])) {
                $queue[$key] = [];
            }
        }
        return $queue;
    }

    private static function trimQueue(array &$queue): void
    {
        $total = 0;
        foreach ($queue as $items) {
            $total += count($items);
        }
        while ($total > self::QUEUE_LIMIT) {
            $removed = false;
            foreach (array_keys($queue) as $key) {
                if ($total <= self::QUEUE_LIMIT) {
                    break;
                }
                if (count($queue[$key]) > 0) {
                    array_shift($queue[$key]);
                    $total--;
                    $removed = true;
                }
            }
            if (!$removed) {
                break;
            }
        }
        $text = (string) json_encode($queue, JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE);
        $guard = 0;
        while (strlen($text) > self::QUEUE_MAX_BYTES && $guard < self::QUEUE_LIMIT) {
            $removed = false;
            foreach (array_keys($queue) as $key) {
                if (count($queue[$key]) > 0) {
                    array_shift($queue[$key]);
                    $removed = true;
                    break;
                }
            }
            if (!$removed) {
                break;
            }
            $guard++;
            $text = (string) json_encode($queue, JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE);
        }
    }

    /**
     * PHP encodes an empty array as [] but the API expects an object for
     * metadata and evidence fields. Items read back from the queue are arrays.
     */
    private static function ensureObjects(array $item): array
    {
        foreach (['metadata', 'evidence'] as $key) {
            if (array_key_exists($key, $item) && is_array($item[$key]) && $item[$key] === []) {
                $item[$key] = new \stdClass();
            }
        }
        return $item;
    }

    private static function enqueue(string $kind, array $item, ?string $dedupeKey = null): bool
    {
        try {
            $queue = self::readQueue();
            if (!array_key_exists($kind, $queue)) {
                return false;
            }
            $key = $dedupeKey ?? ($item['idempotencyKey'] ?? null);
            if ($key !== null && $key !== '') {
                foreach ($queue[$kind] as $existing) {
                    if (($existing['idempotencyKey'] ?? null) === $key) {
                        return true;
                    }
                }
                $item['idempotencyKey'] = $key;
            }
            if (empty($item['occurredAt']) && in_array($kind, ['events', 'crashes', 'security'], true)) {
                $item['occurredAt'] = gmdate('c');
            }
            $queue[$kind][] = $item;
            self::trimQueue($queue);
            return self::writeJson(self::queuePath(), $queue);
        } catch (\Throwable $e) {
            return false;
        }
    }

    // ---- sanitization (runs before data leaves the server) ----

    private static function sanitizeText($value, int $max = 4000): ?string
    {
        if ($value === null) {
            return null;
        }
        $text = (string) $value;
        $text = (string) preg_replace('/(Bearer|Basic)\s+[A-Za-z0-9._~+\/=-]+/i', '$1 [redacted]', $text);
        $text = (string) preg_replace('/eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{4,}/', '[redacted-jwt]', $text);
        $text = (string) preg_replace('/\b(?:sk|pk|api|key|tok)[_-][A-Za-z0-9_-]{12,}\b/i', '[redacted-secret]', $text);
        $text = (string) preg_replace('/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/', '[redacted-email]', $text);
        $text = (string) preg_replace_callback('/(?<![A-Za-z0-9-])(?:\+?\d[\d\s().-]{7,}\d)/', static function (array $m): string {
            $digits = preg_replace('/\D/', '', $m[0]);
            $len = strlen((string) $digits);
            return ($len >= 8 && $len <= 15) ? '[redacted-phone]' : $m[0];
        }, $text);
        $text = (string) preg_replace('/([A-Za-z]:\\\\Users\\\\)[^\\\\\/\s]+/i', '$1[user]', $text);
        $text = (string) preg_replace('/(\/(?:home|Users)\/)[^\/\s]+/', '$1[user]', $text);
        if (strlen($text) > $max) {
            $text = substr($text, 0, $max) . '…';
        }
        return $text;
    }

    private static function sanitizeStack(?string $stack): ?string
    {
        if ($stack === null || $stack === '') {
            return null;
        }
        $lines = array_slice(preg_split('/\r?\n/', $stack) ?: [], 0, 60);
        $clean = [];
        foreach ($lines as $line) {
            $clean[] = (string) self::sanitizeText($line, 400);
        }
        $text = implode("\n", $clean);
        return strlen($text) > 12000 ? substr($text, 0, 12000) : $text;
    }

    private static function normalizeFrame(string $line): string
    {
        $line = (string) preg_replace('/0x[0-9a-f]+/i', '0xADDR', $line);
        $line = (string) preg_replace('#(?:[A-Za-z]:[\\\\/]|/)[^()\s]*[\\\\/](app|server|src|public|scripts|modules|routes|resources)[\\\\/]#i', '$1/', $line);
        $line = (string) preg_replace('/[A-Za-z]:\\\\Users\\\\[^\\\\\/\s]+/i', '[user]', $line);
        $line = (string) preg_replace('/\/(?:home|Users)\/[^\/\s]+/', '[user]', $line);
        $line = (string) preg_replace('/:\d+:\d+/', ':LINE:COL', $line);
        $line = (string) preg_replace('/\(\d+\)/', '(N)', $line);
        $line = (string) preg_replace('/\s+/', ' ', $line);
        return trim($line);
    }

    private static function fingerprint(array $parts): string
    {
        $lines = preg_split('/\r?\n/', (string) ($parts['stackTrace'] ?? '')) ?: [];
        $frames = [];
        foreach ($lines as $line) {
            $trim = trim($line);
            if ($trim !== '' && (strpos($trim, 'at ') === 0 || preg_match('/\.(?:js|php|ts|tsx|jsx):\d+/', $trim) || preg_match('/^#\d+\s/', $trim))) {
                $frames[] = self::normalizeFrame($trim);
            }
            if (count($frames) >= 8) {
                break;
            }
        }
        $title = strtolower((string) ($parts['title'] ?? $parts['errorTitle'] ?? ''));
        $title = substr((string) preg_replace('/\d+/', 'N', $title), 0, 160);
        $base = implode('::', [
            self::PRODUCT,
            strtolower((string) ($parts['eventCode'] ?? $parts['errorCode'] ?? '')),
            strtolower((string) ($parts['category'] ?? '')),
            strtolower((string) ($parts['module'] ?? '')),
            $title,
            implode('|', $frames),
        ]);
        return hash('sha256', $base);
    }

    private static function cleanMetadata($metadata): array
    {
        if (!is_array($metadata)) {
            return [];
        }
        $forbidden = '/(guest|customer|reservation|booking|room_?number|invoice|folio|payment|phone|mobile|email|password|secret|token|cookie|jwt|session)/i';
        $out = [];
        foreach (array_slice($metadata, 0, 20, true) as $key => $value) {
            $key = (string) $key;
            if (preg_match($forbidden, $key) || !preg_match('/^[a-z][a-z0-9_.-]{0,60}$/i', $key)) {
                continue;
            }
            if (is_string($value)) {
                $out[$key] = self::sanitizeText($value, 300);
            } elseif (is_int($value) || is_float($value) || is_bool($value)) {
                $out[$key] = $value;
            }
        }
        return $out;
    }

    private static function describeThrowable(\Throwable $e): array
    {
        $name = get_class($e);
        $message = strtok($e->getMessage(), "\n");
        $message = $message === false ? '' : $message;
        $title = self::sanitizeText(substr($name . ': ' . $message, 0, 240), 240) ?? 'Application error';
        $trace = $e->getFile() . ':' . $e->getLine() . "\n" . $e->getTraceAsString();
        $module = basename($e->getFile(), '.php');
        return [
            'title' => $title,
            'stack' => self::sanitizeStack($trace),
            'code' => $e->getCode() ? substr((string) $e->getCode(), 0, 60) : null,
            'module' => substr($module !== '' ? $module : 'application', 0, 60),
        ];
    }

    // ---- signed transport ----

    private static function signedHeaders(array $state, string $method, string $urlPath, string $bodyText): array
    {
        $timestamp = (string) (int) floor(microtime(true) * 1000);
        $nonce = bin2hex(random_bytes(12));
        $bodyHash = hash('sha256', $bodyText);
        $payload = strtoupper($method) . "\n" . $urlPath . "\n" . $timestamp . "\n" . $nonce . "\n" . $bodyHash;
        $signature = hash_hmac('sha256', $payload, (string) $state['secret']);
        return [
            'Content-Type: application/json',
            'X-Nexuzy-Installation: ' . $state['installationId'],
            'X-Nexuzy-Key-Id: ' . $state['keyId'],
            'X-Nexuzy-Timestamp: ' . $timestamp,
            'X-Nexuzy-Nonce: ' . $nonce,
            'X-Nexuzy-Signature: ' . $signature,
        ];
    }

    private static function streamHttp(string $method, string $url, string $body, array $headers, int $timeoutMs): array
    {
        try {
            $context = stream_context_create([
                'http' => [
                    'method' => strtoupper($method),
                    'header' => implode("\r\n", $headers) . "\r\nUser-Agent: NexuzyBooking/" . self::appVersion(),
                    'content' => strtoupper($method) === 'GET' ? '' : $body,
                    'timeout' => max(1, (int) ceil($timeoutMs / 1000)),
                    'ignore_errors' => true,
                    'follow_location' => 0,
                ],
            ]);
            $raw = @file_get_contents($url, false, $context);
            $statusLine = $http_response_header[0] ?? '';
            $status = 0;
            if (preg_match('#^HTTP/\S+\s+(\d{3})#', $statusLine, $m)) {
                $status = (int) $m[1];
            }
            $data = is_string($raw) && $raw !== '' ? json_decode($raw, true) : null;
            return ['ok' => $status >= 200 && $status < 300, 'status' => $status, 'data' => is_array($data) ? $data : null];
        } catch (\Throwable $e) {
            return ['ok' => false, 'status' => 0, 'data' => null];
        }
    }

    /**
     * Finds a readable CA bundle for HTTPS. Shared hosts and Windows PHP often
     * have no curl.cainfo / openssl.cafile configured, which makes every HTTPS
     * request fail with a certificate error while plain HTTP tests still pass.
     */
    private static function caBundle(): ?string
    {
        $candidates = [
            trim((string) getenv('NEXUZY_DIAGNOSTICS_CA_BUNDLE')),
            trim((string) ini_get('curl.cainfo')),
            trim((string) ini_get('openssl.cafile')),
            '/etc/ssl/certs/ca-certificates.crt',
            '/etc/pki/tls/certs/ca-bundle.crt',
            '/etc/ssl/ca-bundle.pem',
            '/usr/local/share/certs/ca-root-nss.crt',
            '/etc/ssl/cert.pem',
        ];
        foreach ($candidates as $path) {
            if ($path !== '' && @is_readable($path)) {
                return $path;
            }
        }
        return null;
    }

    private static function http(string $method, string $url, string $body, array $headers, int $timeoutMs = 8000): array
    {
        if (!function_exists('curl_init')) {
            // Hosts without the cURL extension can still use the stream wrapper.
            return self::streamHttp($method, $url, $body, $headers, $timeoutMs);
        }
        try {
            $ch = curl_init($url);
            if ($ch === false) {
                return ['ok' => false, 'status' => 0, 'data' => null];
            }
            $opts = [
                CURLOPT_RETURNTRANSFER => true,
                CURLOPT_CUSTOMREQUEST => strtoupper($method),
                CURLOPT_HTTPHEADER => $headers,
                CURLOPT_CONNECTTIMEOUT_MS => min(3000, $timeoutMs),
                CURLOPT_TIMEOUT_MS => $timeoutMs,
                CURLOPT_SSL_VERIFYPEER => true,
                CURLOPT_SSL_VERIFYHOST => 2,
                CURLOPT_FOLLOWLOCATION => false,
                CURLOPT_USERAGENT => 'NexuzyBooking/' . self::appVersion(),
            ];
            $caBundle = self::caBundle();
            if ($caBundle !== null) {
                $opts[CURLOPT_CAINFO] = $caBundle;
            }
            if (strtoupper($method) !== 'GET') {
                $opts[CURLOPT_POSTFIELDS] = $body;
            }
            curl_setopt_array($ch, $opts);
            $raw = curl_exec($ch);
            $status = (int) curl_getinfo($ch, CURLINFO_RESPONSE_CODE);
            $errno = curl_errno($ch);
            curl_close($ch);
            if ($raw === false && $errno !== 0) {
                // Connection or TLS failure with cURL: try the stream wrapper too.
                return self::streamHttp($method, $url, $body, $headers, $timeoutMs);
            }
            $data = is_string($raw) && $raw !== '' ? json_decode($raw, true) : null;
            return ['ok' => $status >= 200 && $status < 300, 'status' => $status, 'data' => is_array($data) ? $data : null];
        } catch (\Throwable $e) {
            return self::streamHttp($method, $url, $body, $headers, $timeoutMs);
        }
    }

    private static function request(string $method, string $urlPath, ?array $payload = null, int $timeoutMs = 8000): array
    {
        $base = self::baseUrl();
        $state = self::readState();
        if ($base === null || $state === null) {
            return ['ok' => false, 'status' => 0, 'data' => null];
        }
        $body = $payload === null ? '' : (string) json_encode($payload, JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE);
        $headers = self::signedHeaders($state, $method, $urlPath, $body);
        return self::http($method, $base . $urlPath, $body, $headers, $timeoutMs);
    }

    // ---- enrollment and status ----

    /**
     * A stable UUID kept until central accepts it, so a retried enrollment
     * cannot create a second installation record.
     */
    private static function pendingInstallUuid(): string
    {
        $retry = self::readJson(self::retryPath());
        $uuid = (string) ($retry['installUuid'] ?? '');
        if (preg_match('/^[a-f0-9-]{36}$/i', $uuid)) {
            return $uuid;
        }
        $bytes = random_bytes(16);
        $bytes[6] = chr((ord($bytes[6]) & 0x0f) | 0x40);
        $bytes[8] = chr((ord($bytes[8]) & 0x3f) | 0x80);
        $hex = bin2hex($bytes);
        $uuid = substr($hex, 0, 8) . '-' . substr($hex, 8, 4) . '-' . substr($hex, 12, 4) . '-' . substr($hex, 16, 4) . '-' . substr($hex, 20, 12);
        $retry['installUuid'] = $uuid;
        self::writeJson(self::retryPath(), $retry);
        return $uuid;
    }

    public static function enroll(array $hotelInfo = []): bool
    {
        try {
            self::migrateCentralUrl();
            if (self::readState() !== null) {
                return true;
            }
            $base = self::baseUrl();
            if ($base === null) {
                return false;
            }
            $retry = self::readJson(self::retryPath());
            if ((int) ($retry['enrollNextAt'] ?? 0) > time()) {
                return false;
            }
            $token = self::enrollmentToken();
            $payload = [
                'product' => self::PRODUCT,
                'name' => (gethostname() ?: 'server') . ' Booking',
                'environment' => 'production',
                'appVersion' => self::appVersion(),
                'runtimeVersion' => PHP_VERSION,
                'os' => PHP_OS_FAMILY,
                'arch' => php_uname('m') ?: 'unknown',
                'installationUuid' => self::pendingInstallUuid(),
            ];
            if ($token !== '') {
                $payload['enrollmentToken'] = $token;
            }
            $hotelCode = trim((string) ($hotelInfo['hotelCode'] ?? getenv('NEXUZY_DIAGNOSTICS_HOTEL_CODE') ?? ''));
            if ($hotelCode !== '') {
                $payload['hotelCode'] = substr($hotelCode, 0, 40);
            }
            // Hotel business contact details. These are not guest data. They
            // are sent on enrollment and on heartbeat so the central dashboard
            // shows the real hotel contact. Central fills only blank fields.
            $contact = self::hotelContact($hotelInfo);
            if (!empty($contact['hotelName'])) {
                $payload['hotelName'] = self::sanitizeText($contact['hotelName'], 200);
            }
            foreach (['hotelEmail', 'hotelPhone', 'hotelCity', 'hotelCountry'] as $key) {
                if (!empty($contact[$key])) {
                    $payload[$key] = $contact[$key];
                }
            }
            $domain = '';
            if (self::$appUrl) {
                $domain = (string) parse_url(self::$appUrl, PHP_URL_HOST);
            } elseif (function_exists('url')) {
                $domain = (string) parse_url((string) \App\Core\Config::get('app.url', ''), PHP_URL_HOST);
            }
            if ($domain !== '') {
                $payload['domain'] = substr($domain, 0, 200);
            }
            $body = (string) json_encode($payload, JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE);
            $res = self::http('POST', $base . '/api/v1/installations/enroll', $body, ['Content-Type: application/json'], 6000);
            $data = $res['data'];
            if (!$res['ok'] || !is_array($data) || empty($data['installationId']) || empty($data['keyId']) || empty($data['secret'])) {
                $retry = self::readJson(self::retryPath());
                if ((int) ($res['status'] ?? 0) === 409) {
                    // The UUID was already used: try a new one on the next attempt.
                    unset($retry['installUuid']);
                }
                $retry['enrollNextAt'] = time() + 60;
                self::writeJson(self::retryPath(), $retry);
                return false;
            }
            $state = [
                'installationId' => $data['installationId'],
                'keyId' => $data['keyId'],
                'secret' => $data['secret'],
                'hotelId' => $data['hotelId'] ?? null,
                'product' => self::PRODUCT,
                'url' => $base,
                'enrolledAt' => gmdate('c'),
            ];
            if (!self::writeJson(self::statePath(), $state)) {
                return false;
            }
            $retry = self::readJson(self::retryPath());
            $retry['enrollNextAt'] = 0;
            unset($retry['installUuid']);
            self::writeJson(self::retryPath(), $retry);
            return true;
        } catch (\Throwable $e) {
            return false;
        }
    }

    public static function onInstalled(?string $appUrl = null): void
    {
        try {
            if (!self::isEnabled()) {
                return;
            }
            self::$appUrl = $appUrl;
            if (self::baseUrl() === null) {
                return;
            }
            if (self::readState() === null) {
                self::enroll();
            }
            if (self::readState() !== null) {
                self::heartbeat();
                self::healthSnapshot();
                self::flush(true);
            }
        } catch (\Throwable $e) {
            // Installer must finish even when the diagnostics server is unreachable.
        }
    }

    public static function heartbeat(): bool
    {
        try {
            if (self::readState() === null) {
                return false;
            }
            $payload = [
                'appVersion' => self::appVersion(),
                'runtimeVersion' => PHP_VERSION,
                'os' => PHP_OS_FAMILY,
                'arch' => php_uname('m') ?: 'unknown',
                'status' => 'online',
            ];
            foreach (self::hotelContact() as $key => $value) {
                $payload[$key] = $value;
            }
            $domain = '';
            if (self::$appUrl) {
                $domain = (string) parse_url(self::$appUrl, PHP_URL_HOST);
            }
            if ($domain !== '') {
                $payload['domain'] = substr($domain, 0, 200);
            }
            $res = self::request('POST', '/api/v1/installations/heartbeat', $payload, 5000);
            if ($res['ok']) {
                $state = self::readState();
                if ($state !== null) {
                    $state['lastHeartbeatAt'] = time();
                    self::writeJson(self::statePath(), $state);
                }
            }
            return $res['ok'];
        } catch (\Throwable $e) {
            return false;
        }
    }

    public static function rotateCredentials(): bool
    {
        try {
            $state = self::readState();
            if ($state === null) {
                return false;
            }
            $res = self::request('POST', '/api/v1/installations/rotate-credentials', [], 6000);
            $data = $res['data'];
            if (!$res['ok'] || !is_array($data) || empty($data['keyId']) || empty($data['secret'])) {
                return false;
            }
            $state['keyId'] = $data['keyId'];
            $state['secret'] = $data['secret'];
            $state['updatedAt'] = gmdate('c');
            return self::writeJson(self::statePath(), $state);
        } catch (\Throwable $e) {
            return false;
        }
    }

    // ---- health ----

    private static function cpuCount(): int
    {
        try {
            if (@is_readable('/proc/cpuinfo')) {
                $raw = @file_get_contents('/proc/cpuinfo');
                if (is_string($raw) && $raw !== '') {
                    $count = preg_match_all('/^processor\s*:/m', $raw);
                    if ($count > 0) {
                        return $count;
                    }
                }
            }
        } catch (\Throwable $e) {
            // Ignore.
        }
        $cores = (int) getenv('NUMBER_OF_PROCESSORS');
        return $cores > 0 ? $cores : 1;
    }

    private static function memoryMetrics(): array
    {
        $out = ['usedMb' => null, 'totalMb' => null, 'usedPct' => null];
        try {
            $used = (int) @memory_get_usage(true);
            $total = 0;
            if (@is_readable('/proc/meminfo')) {
                $raw = @file_get_contents('/proc/meminfo');
                if (is_string($raw)) {
                    if (preg_match('/^MemTotal:\s+(\d+)\s+kB/mi', $raw, $m)) {
                        $total = ((int) $m[1]) * 1024;
                    }
                    if ($total > 0 && preg_match('/^MemAvailable:\s+(\d+)\s+kB/mi', $raw, $a)) {
                        $used = max(0, $total - ((int) $a[1]) * 1024);
                    }
                }
            }
            if ($total <= 0) {
                $rawLimit = trim((string) ini_get('memory_limit'));
                if ($rawLimit !== '' && $rawLimit !== '-1') {
                    $unit = strtolower(substr($rawLimit, -1));
                    $num = (float) $rawLimit;
                    $total = (int) match ($unit) {
                        'g' => $num * 1073741824,
                        'm' => $num * 1048576,
                        'k' => $num * 1024,
                        default => $num,
                    };
                }
            }
            if ($total > 0) {
                $out['totalMb'] = round($total / 1048576, 1);
                $out['usedMb'] = round($used / 1048576, 1);
                $out['usedPct'] = round(min(100, max(0, ($used / $total) * 100)), 1);
            }
        } catch (\Throwable $e) {
            // Ignore.
        }
        return $out;
    }

    private static function diskMetrics(): array
    {
        $out = ['freeGb' => null, 'totalGb' => null, 'usedPct' => null];
        try {
            $dir = self::dir();
            if (!is_dir($dir)) {
                @mkdir($dir, 0700, true);
            }
            $free = @disk_free_space($dir);
            $total = @disk_total_space($dir);
            if ($free !== false && $total !== false && $total > 0) {
                $out['totalGb'] = round($total / 1073741824, 1);
                $out['freeGb'] = round($free / 1073741824, 1);
                $out['usedPct'] = round(min(100, max(0, (($total - $free) / $total) * 100)), 1);
            }
        } catch (\Throwable $e) {
            // Ignore.
        }
        return $out;
    }

    private static function cpuMetrics(): array
    {
        $out = ['usagePct' => null, 'loadAvg1' => null, 'processors' => self::cpuCount()];
        try {
            if (function_exists('sys_getloadavg')) {
                $load = sys_getloadavg();
                if (is_array($load) && isset($load[0])) {
                    $out['loadAvg1'] = round((float) $load[0], 2);
                    $cores = max(1, (int) $out['processors']);
                    $out['usagePct'] = round(min(100, max(0, ((float) $load[0] / $cores) * 100)), 1);
                }
            }
        } catch (\Throwable $e) {
            // Ignore.
        }
        return $out;
    }

    private static function bandFromPercent($percent, float $warn, float $critical): string
    {
        if (!is_numeric($percent)) {
            return 'unknown';
        }
        $value = (float) $percent;
        if ($value < $warn) {
            return 'ok';
        }
        if ($value < $critical) {
            return 'warning';
        }
        return 'critical';
    }

    private static function bandMemory(array $metrics): string
    {
        return self::bandFromPercent($metrics['usedPct'] ?? null, 80, 92);
    }

    private static function bandDisk(array $metrics): string
    {
        return self::bandFromPercent($metrics['usedPct'] ?? null, 85, 93);
    }

    private static function bandCpu(array $metrics): string
    {
        return self::bandFromPercent($metrics['usagePct'] ?? null, 70, 90);
    }

    private static function databaseOk(): bool
    {
        try {
            if (!class_exists(DB::class)) {
                return true;
            }
            $value = DB::value('SELECT 1');
            return $value !== null;
        } catch (\Throwable $e) {
            return false;
        }
    }

    public static function healthSnapshot(): void
    {
        try {
            if (self::readState() === null) {
                return;
            }
            $memory = self::memoryMetrics();
            $disk = self::diskMetrics();
            $cpu = self::cpuMetrics();
            $snapshot = [
                'appVersion' => self::appVersion(),
                'runtimeVersion' => PHP_VERSION,
                'os' => PHP_OS_FAMILY,
                'arch' => php_uname('m') ?: 'unknown',
                'capturedAt' => gmdate('c'),
                'runtimeOk' => true,
                'databaseOk' => self::databaseOk(),
                'diskFreeBand' => self::bandDisk($disk),
                'memoryBand' => self::bandMemory($memory),
                'cpuBand' => self::bandCpu($cpu),
                'details' => [
                    'phpMajor' => PHP_MAJOR_VERSION,
                    'sapi' => PHP_SAPI,
                    'uptimeHours' => ((int) @file_get_contents('/proc/uptime') > 0) ? round(((float) @file_get_contents('/proc/uptime')) / 3600, 2) : null,
                    'processors' => $cpu['processors'],
                    'cpuUsagePct' => $cpu['usagePct'],
                    'loadAvg1' => $cpu['loadAvg1'],
                    'memoryUsedMb' => $memory['usedMb'],
                    'memoryTotalMb' => $memory['totalMb'],
                    'memoryUsedPct' => $memory['usedPct'],
                    'diskFreeGb' => $disk['freeGb'],
                    'diskTotalGb' => $disk['totalGb'],
                    'diskUsedPct' => $disk['usedPct'],
                ],
            ];
            if (self::enqueue('health', $snapshot)) {
                $state = self::readState();
                if ($state !== null) {
                    $state['lastHealthAt'] = time();
                    self::writeJson(self::statePath(), $state);
                }
            }
        } catch (\Throwable $e) {
            // Ignore.
        }
    }

    // ---- capture API ----

    public static function captureThrowable(\Throwable $e): void
    {
        self::captureCrash($e);
    }

    public static function captureCrash($error): void
    {
        try {
            if (!self::isEnabled()) {
                return;
            }
            if ($error instanceof \Throwable) {
                $info = self::describeThrowable($error);
                $module = $info['module'];
                $title = $info['title'];
                $stack = $info['stack'];
                $code = $info['code'];
            } else {
                $text = (string) $error;
                $title = self::sanitizeText(strtok($text, "\n") ?: 'Application crash', 240) ?? 'Application crash';
                $module = 'application';
                $stack = null;
                $code = null;
            }
            $payload = [
                'errorTitle' => $title,
                'errorCode' => $code,
                'module' => $module,
                'stackTrace' => $stack,
                'appVersion' => self::appVersion(),
                'runtimeVersion' => PHP_VERSION,
                'os' => PHP_OS_FAMILY,
                'arch' => php_uname('m') ?: 'unknown',
                'count' => 1,
                'severity' => 'high',
                'occurredAt' => gmdate('c'),
                'idempotencyKey' => 'crash-' . bin2hex(random_bytes(10)),
                'metadata' => (object) [],
            ];
            $payload['fingerprint'] = self::fingerprint([
                'errorTitle' => $title,
                'errorCode' => $code,
                'category' => 'crash',
                'module' => $module,
                'stackTrace' => $stack,
            ]);
            self::enqueue('crashes', $payload);
        } catch (\Throwable $e) {
            // Never throw from diagnostics.
        }
    }

    public static function captureEvent(array $item): void
    {
        try {
            if (!self::isEnabled()) {
                return;
            }
            $allowed = ['critical', 'high', 'medium', 'low', 'info'];
            $severity = strtolower((string) ($item['severity'] ?? 'medium'));
            if (!in_array($severity, $allowed, true)) {
                $severity = 'medium';
            }
            $payload = [
                'eventType' => self::sanitizeText($item['eventType'] ?? $item['category'] ?? 'application', 80) ?? 'application',
                'category' => self::sanitizeText($item['category'] ?? $item['eventType'] ?? 'application', 80) ?? 'application',
                'severity' => $severity,
                'errorCode' => isset($item['errorCode']) ? self::sanitizeText($item['errorCode'], 80) : null,
                'title' => self::sanitizeText($item['title'] ?? 'Application error', 280) ?? 'Application error',
                'message' => isset($item['message']) ? self::sanitizeText($item['message'], 3500) : null,
                'module' => isset($item['module']) ? self::sanitizeText($item['module'], 120) : null,
                'stackTrace' => isset($item['stackTrace']) ? self::sanitizeStack((string) $item['stackTrace']) : null,
                'appVersion' => self::appVersion(),
                'runtimeVersion' => PHP_VERSION,
                'os' => PHP_OS_FAMILY,
                'arch' => php_uname('m') ?: 'unknown',
                'count' => max(1, min(100000, (int) ($item['count'] ?? 1))),
                'occurredAt' => $item['occurredAt'] ?? gmdate('c'),
                'metadata' => (object) self::cleanMetadata($item['metadata'] ?? []),
                'idempotencyKey' => $item['idempotencyKey'] ?? ('evt-' . bin2hex(random_bytes(10))),
            ];
            $payload['fingerprint'] = self::fingerprint($payload);
            self::enqueue('events', $payload, $payload['idempotencyKey']);
        } catch (\Throwable $e) {
            // Never throw from diagnostics.
        }
    }

    public static function captureSecurity(array $item): void
    {
        try {
            if (!self::isEnabled()) {
                return;
            }
            $allowed = ['critical', 'high', 'medium', 'low', 'info'];
            $severity = strtolower((string) ($item['severity'] ?? 'medium'));
            if (!in_array($severity, $allowed, true)) {
                $severity = 'medium';
            }
            $payload = [
                'category' => self::sanitizeText($item['category'] ?? 'security', 80) ?? 'security',
                'severity' => $severity,
                'title' => self::sanitizeText($item['title'] ?? 'Security event', 280) ?? 'Security event',
                'detail' => isset($item['detail']) ? self::sanitizeText($item['detail'], 3000) : null,
                'occurredAt' => $item['occurredAt'] ?? gmdate('c'),
                'count' => max(1, min(100000, (int) ($item['count'] ?? 1))),
                'metadata' => (object) self::cleanMetadata($item['metadata'] ?? []),
                'idempotencyKey' => $item['idempotencyKey'] ?? ('sec-' . bin2hex(random_bytes(10))),
            ];
            self::enqueue('security', $payload, $payload['idempotencyKey']);
        } catch (\Throwable $e) {
            // Never throw from diagnostics.
        }
    }

    public static function reportFindings(array $list): void
    {
        try {
            if (!self::isEnabled()) {
                return;
            }
            $types = ['malware', 'dependency', 'secret', 'config', 'website', 'vulnerability'];
            foreach ($list as $finding) {
                if (!is_array($finding)) {
                    continue;
                }
                $type = strtolower((string) ($finding['findingType'] ?? ''));
                if (!in_array($type, $types, true)) {
                    continue;
                }
                $payload = [
                    'findingType' => $type,
                    'engine' => self::sanitizeText($finding['engine'] ?? 'unknown', 60) ?? 'unknown',
                    'title' => self::sanitizeText($finding['title'] ?? 'Finding', 280) ?? 'Finding',
                    'description' => isset($finding['description']) ? self::sanitizeText($finding['description'], 3500) : null,
                    'severity' => strtolower((string) ($finding['severity'] ?? 'medium')),
                    'confidence' => strtolower((string) ($finding['confidence'] ?? 'medium')),
                    'filePath' => isset($finding['filePath']) ? self::sanitizeText($finding['filePath'], 450) : null,
                    'fileHash' => isset($finding['fileHash']) && preg_match('/^[a-f0-9]{32,128}$/i', (string) $finding['fileHash']) ? strtolower((string) $finding['fileHash']) : null,
                    'ruleId' => isset($finding['ruleId']) ? self::sanitizeText($finding['ruleId'], 100) : null,
                    'packageName' => isset($finding['packageName']) ? self::sanitizeText($finding['packageName'], 180) : null,
                    'installedVersion' => isset($finding['installedVersion']) ? self::sanitizeText($finding['installedVersion'], 60) : null,
                    'fixedVersion' => isset($finding['fixedVersion']) ? self::sanitizeText($finding['fixedVersion'], 60) : null,
                    'cve' => isset($finding['cve']) ? self::sanitizeText($finding['cve'], 60) : null,
                    'remediation' => isset($finding['remediation']) ? self::sanitizeText($finding['remediation'], 900) : null,
                    'evidence' => (object) self::cleanMetadata($finding['evidence'] ?? []),
                ];
                self::enqueue('findings', $payload);
            }
        } catch (\Throwable $e) {
            // Never throw from diagnostics.
        }
    }

    // ---- flush ----

    private static function backoff(): array
    {
        $data = self::readJson(self::retryPath(), ['failures' => 0, 'nextAt' => 0]);
        return ['failures' => (int) ($data['failures'] ?? 0), 'nextAt' => (int) ($data['nextAt'] ?? 0)];
    }

    private static function saveBackoff(int $failures): void
    {
        $data = self::readJson(self::retryPath());
        $delay = $failures > 0 ? min(30 * (int) pow(2, $failures - 1), 3600) : 0;
        $data['failures'] = $failures;
        $data['nextAt'] = time() + $delay;
        self::writeJson(self::retryPath(), $data);
    }

    public static function flush(bool $force = false): void
    {
        if (self::$flushing || !self::isEnabled()) {
            return;
        }
        try {
            if (self::readState() === null || self::baseUrl() === null) {
                return;
            }
            $backoff = self::backoff();
            if (!$force && $backoff['nextAt'] > time()) {
                return;
            }
            self::$flushing = true;
            $paths = [
                'events' => '/api/v1/diagnostics/events',
                'crashes' => '/api/v1/diagnostics/crashes',
                'security' => '/api/v1/security/events',
                'health' => '/api/v1/health/snapshots',
                'findings' => '/api/v1/findings',
            ];
            $anyFailure = false;
            foreach ($paths as $kind => $path) {
                $queue = self::readQueue();
                $batchSize = self::BATCH[$kind];
                $guard = 0;
                while (count($queue[$kind]) > 0 && $guard < 50) {
                    $guard++;
                    $slice = array_slice($queue[$kind], 0, $batchSize);
                    $batch = array_map([self::class, 'ensureObjects'], $slice);
                    $payload = $kind === 'health' ? ['snapshots' => $batch]
                        : ($kind === 'security' ? ['events' => $batch] : [$kind => $batch]);
                    $res = self::request('POST', $path, $payload, 8000);
                    if (!$res['ok']) {
                        if ((int) ($res['status'] ?? 0) === 400) {
                            // A rejected batch can never succeed. Drop it so later items and other queues send.
                            $queue = self::readQueue();
                            $bad = [];
                            foreach ($slice as $item) {
                                $bad[serialize($item)] = true;
                            }
                            $remaining = [];
                            foreach ($queue[$kind] as $item) {
                                if (!isset($bad[serialize($item)])) {
                                    $remaining[] = $item;
                                }
                            }
                            $queue[$kind] = $remaining;
                            self::writeJson(self::queuePath(), $queue);
                            continue;
                        }
                        // Network or auth failure: stop this queue, but still try the other ones.
                        $anyFailure = true;
                        break;
                    }
                    $queue = self::readQueue();
                    $sent = [];
                    foreach ($slice as $item) {
                        $sent[serialize($item)] = true;
                    }
                    $remaining = [];
                    foreach ($queue[$kind] as $item) {
                        if (!isset($sent[serialize($item)])) {
                            $remaining[] = $item;
                        }
                    }
                    $queue[$kind] = $remaining;
                    self::writeJson(self::queuePath(), $queue);
                }
            }
            if ($anyFailure) {
                self::saveBackoff($backoff['failures'] + 1);
            } elseif ($backoff['failures'] > 0) {
                self::saveBackoff(0);
            }
        } catch (\Throwable $e) {
            // Ignore.
        } finally {
            self::$flushing = false;
        }
    }

    /**
     * Cheap recurring work called after a response or from cron.
     */
    public static function tick(): void
    {
        try {
            if (!self::isEnabled() || !self::installed() || self::baseUrl() === null) {
                return;
            }
            self::migrateCentralUrl();
            if (self::readState() === null) {
                if (!self::enroll()) {
                    return;
                }
            }
            $state = self::readState();
            $now = time();
            if ($state !== null && ($now - (int) ($state['lastHeartbeatAt'] ?? 0)) >= self::HEARTBEAT_SECONDS) {
                self::heartbeat();
            }
            if ($state !== null && ($now - (int) ($state['lastHealthAt'] ?? 0)) >= self::HEALTH_SECONDS) {
                self::healthSnapshot();
            }
            self::flush();
        } catch (\Throwable $e) {
            // Ignore.
        }
    }
}
