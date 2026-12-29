<?php

declare(strict_types=1);

namespace App\Services;

use App\Core\Version;

/**
 * Minimal GitHub REST client for the public update source.
 *
 * - HTTPS only, fixed api.github.com origin (a request can never supply a URL).
 * - Short timeouts so a shared-hosting request never hangs.
 * - Rate-limit aware: a 403/429 with no quota left is reported as "rate_limited"
 *   together with the reset time instead of a generic failure.
 * - No customer credentials: the repository is public and an optional token can
 *   only come from config/config.php, never from the browser.
 */
final class GitHubClient
{
    private const API_ORIGIN = 'https://api.github.com';
    private const TIMEOUT = 20;

    /** Hosts a release asset download may be redirected to. */
    private const DOWNLOAD_HOSTS = [
        'api.github.com',
        'github.com',
        'objects.githubusercontent.com',
        'github-releases.githubusercontent.com',
        'codeload.github.com',
    ];

    private string $repository;

    /** Seconds a successful API response may be reused. */
    private const CACHE_TTL = 300;

    public function __construct(?string $repository = null)
    {
        $this->repository = $repository ?? Version::repository();
    }

    /**
     * HTTP status of the most recent request, so a caller can tell "there is no
     * release yet" (404 / empty list) from "GitHub could not be reached" (0 or
     * an error status).
     */
    public function lastStatus(): int
    {
        return $this->lastStatus;
    }

    public function repository(): string
    {
        return $this->repository;
    }

    /**
     * @return array{ok: bool, status: int, data: mixed, error: ?string, headers: array<string, string>, rate: array{remaining: ?int, reset: ?int}}
     */
    public function request(string $path, bool $fresh = false): array
    {
        $url = self::API_ORIGIN . $path;
        return $this->http($url, null, 2000000, $fresh);
    }

    /**
     * Latest GitHub release (stable channel).
     *
     * @return array<string, mixed>|null
     */
    public function latestRelease(bool $fresh = false): ?array
    {
        $result = $this->request('/repos/' . $this->repository . '/releases/latest', $fresh);
        if (!$result['ok'] || !is_array($result['data'])) {
            return null;
        }
        return $result['data'];
    }

    /**
     * @return array<int, array<string, mixed>>
     */
    public function releases(int $limit = 10, bool $fresh = false): array
    {
        $result = $this->request('/repos/' . $this->repository . '/releases?per_page=' . max(1, min(30, $limit)), $fresh);
        if (!$result['ok'] || !is_array($result['data'])) {
            return [];
        }
        return array_values(array_filter($result['data'], 'is_array'));
    }

    /**
     * Latest commit on the main branch.
     *
     * @return array<string, mixed>|null
     */
    public function latestCommit(string $branch = 'main'): ?array
    {
        $result = $this->request('/repos/' . $this->repository . '/commits/' . rawurlencode($branch));
        if (!$result['ok'] || !is_array($result['data'])) {
            return null;
        }
        return $result['data'];
    }

    /**
     * How far main is ahead of the installed commit. Returns null when the
     * comparison is unavailable (unknown SHA, shallow history, rate limit).
     */
    public function commitsBehind(string $installedCommit, string $branch = 'main'): ?int
    {
        $installedCommit = trim($installedCommit);
        if ($installedCommit === '' || preg_match('/^[0-9a-f]{7,40}$/i', $installedCommit) !== 1) {
            return null;
        }
        $result = $this->request('/repos/' . $this->repository . '/compare/' . $installedCommit . '...' . rawurlencode($branch));
        if (!$result['ok'] || !is_array($result['data'])) {
            return null;
        }
        $ahead = $result['data']['ahead_by'] ?? null;
        return is_numeric($ahead) ? (int) $ahead : null;
    }

    /**
     * Last error from the most recent request, for diagnostics.
     */
    public function lastError(): ?string
    {
        return $this->lastError;
    }

    private ?string $lastError = null;
    private int $lastStatus = 0;

    /**
     * Downloads an official release asset to $destination.
     *
     * @return array{ok: bool, error?: string, bytes?: int, sha256?: string}
     */
    public function download(string $url, string $destination, int $maxBytes = 268435456): array
    {
        $parts = parse_url($url);
        if (!is_array($parts) || strtolower((string) ($parts['scheme'] ?? '')) !== 'https') {
            return ['ok' => false, 'error' => 'The download URL is not HTTPS.'];
        }
        $host = strtolower((string) ($parts['host'] ?? ''));
        if (!in_array($host, self::DOWNLOAD_HOSTS, true)) {
            return ['ok' => false, 'error' => 'The download host is not an approved GitHub host.'];
        }

        $dir = dirname($destination);
        if (!is_dir($dir) && !@mkdir($dir, 0755, true) && !is_dir($dir)) {
            return ['ok' => false, 'error' => 'Unable to create the download directory.'];
        }

        // Resume a partial download when the host supports ranges.
        $existing = is_file($destination) ? (int) filesize($destination) : 0;

        if (function_exists('curl_init')) {
            $handle = fopen($destination, $existing > 0 ? 'ab' : 'wb');
            if ($handle === false) {
                return ['ok' => false, 'error' => 'Unable to open the download file for writing.'];
            }
            $curl = curl_init($url);
            $headers = ['User-Agent: ' . self::userAgent(), 'Accept: application/octet-stream'];
            if ($existing > 0) {
                $headers[] = 'Range: bytes=' . $existing . '-';
            }
            $options = [
                CURLOPT_FILE => $handle,
                CURLOPT_FOLLOWLOCATION => true,
                CURLOPT_MAXREDIRS => 5,
                CURLOPT_CONNECTTIMEOUT => 15,
                CURLOPT_TIMEOUT => 300,
                CURLOPT_FAILONERROR => false,
                CURLOPT_HTTPHEADER => $headers,
                CURLOPT_PROTOCOLS => CURLPROTO_HTTPS,
                CURLOPT_REDIR_PROTOCOLS => CURLPROTO_HTTPS,
            ];
            $caBundle = $this->caBundle();
            if ($caBundle !== '') {
                $options[CURLOPT_CAINFO] = $caBundle;
            }
            curl_setopt_array($curl, $options);
            curl_exec($curl);
            $status = (int) curl_getinfo($curl, CURLINFO_HTTP_CODE);
            $error = curl_error($curl);
            curl_close($curl);
            fclose($handle);

            if ($status === 416) {
                // Already complete from a previous interrupted run.
            } elseif ($status !== 200 && $status !== 206) {
                @unlink($destination);
                return ['ok' => false, 'error' => 'GitHub returned HTTP ' . $status . ($error !== '' ? ' (' . $error . ')' : '') . '.'];
            }
        } else {
            $context = stream_context_create([
                'http' => [
                    'method' => 'GET',
                    'timeout' => 300,
                    'follow_location' => 1,
                    'max_redirects' => 5,
                    'header' => 'User-Agent: ' . self::userAgent() . "\r\n",
                ],
                'ssl' => $this->sslOptions(),
            ]);
            $bytes = @file_get_contents($url, false, $context);
            if ($bytes === false) {
                return ['ok' => false, 'error' => 'The update package could not be downloaded (allow_url_fopen / cURL unavailable).'];
            }
            if (file_put_contents($destination, $bytes) === false) {
                return ['ok' => false, 'error' => 'Unable to write the downloaded package.'];
            }
        }

        clearstatcache(true, $destination);
        $size = is_file($destination) ? (int) filesize($destination) : 0;
        if ($size === 0) {
            @unlink($destination);
            return ['ok' => false, 'error' => 'The downloaded package is empty.'];
        }
        if ($size > $maxBytes) {
            @unlink($destination);
            return ['ok' => false, 'error' => 'The package is larger than the allowed limit (' . $maxBytes . ' bytes).'];
        }

        return ['ok' => true, 'bytes' => $size, 'sha256' => (string) hash_file('sha256', $destination)];
    }

    /**
     * @return array{ok: bool, status: int, data: mixed, error: ?string, headers: array<string, string>, rate: array{remaining: ?int, reset: ?int}}
     */
    private function http(string $url, ?string $body = null, int $maxBytes = 2000000, bool $fresh = false): array
    {
        $this->lastError = null;
        $this->lastStatus = 0;

        // Reuse a very recent answer: the unauthenticated GitHub quota is 60
        // requests an hour, and a few clicks on "Check for Updates" would
        // otherwise exhaust it and look like a broken updater. An update
        // download bypasses the cache so a release whose assets finished
        // uploading after the last check can be read at once.
        $cacheFile = ($body === null && !$fresh) ? $this->cacheFile($url) : null;
        if ($cacheFile !== null) {
            $cached = $this->readCache($cacheFile);
            if ($cached !== null) {
                $this->lastStatus = (int) $cached['status'];
                return $cached;
            }
        }

        $headers = [
            'User-Agent: ' . self::userAgent(),
            'Accept: application/vnd.github+json',
            'X-GitHub-Api-Version: 2022-11-28',
        ];
        $token = $this->optionalToken();
        if ($token !== '') {
            $headers[] = 'Authorization: Bearer ' . $token;
        }

        $responseHeaders = [];
        $payload = '';
        $status = 0;

        if (function_exists('curl_init')) {
            $curl = curl_init($url);
            $curlOptions = [
                CURLOPT_RETURNTRANSFER => true,
                CURLOPT_FOLLOWLOCATION => false,
                CURLOPT_CONNECTTIMEOUT => 10,
                CURLOPT_TIMEOUT => self::TIMEOUT,
                CURLOPT_HTTPHEADER => $headers,
                CURLOPT_PROTOCOLS => CURLPROTO_HTTPS,
                CURLOPT_ENCODING => '',
                CURLOPT_HEADERFUNCTION => static function ($ch, string $line) use (&$responseHeaders): int {
                    $trimmed = trim($line);
                    if (strpos($trimmed, ':') !== false) {
                        [$name, $value] = explode(':', $trimmed, 2);
                        $responseHeaders[strtolower(trim($name))] = trim($value);
                    }
                    return strlen($line);
                },
            ];
            $caBundle = $this->caBundle();
            if ($caBundle !== '') {
                $curlOptions[CURLOPT_CAINFO] = $caBundle;
            }
            curl_setopt_array($curl, $curlOptions);
            if ($body !== null) {
                curl_setopt($curl, CURLOPT_CUSTOMREQUEST, 'GET');
            }
            $payload = (string) curl_exec($curl);
            $status = (int) curl_getinfo($curl, CURLINFO_HTTP_CODE);
            $error = curl_error($curl);
            curl_close($curl);
            if ($payload === '' && $error !== '') {
                $this->lastError = $this->tlsHint($error);
                return $this->failure((string) $this->lastError);
            }
        } else {
            $context = stream_context_create([
                'http' => [
                    'method' => 'GET',
                    'timeout' => self::TIMEOUT,
                    'ignore_errors' => true,
                    'follow_location' => 0,
                    'header' => implode("\r\n", $headers) . "\r\n",
                ],
                'ssl' => $this->sslOptions(),
            ]);
            $payload = (string) @file_get_contents($url, false, $context);
            foreach ($http_response_header ?? [] as $line) {
                if (strpos($line, ':') !== false) {
                    [$name, $value] = explode(':', $line, 2);
                    $responseHeaders[strtolower(trim($name))] = trim($value);
                } elseif (preg_match('#^HTTP/\S+\s+(\d{3})#', $line, $m) === 1) {
                    $status = (int) $m[1];
                }
            }
            if ($status === 0) {
                $this->lastError = 'GitHub is unreachable from this server (no HTTPS response).';
                return $this->failure((string) $this->lastError);
            }
        }

        $remaining = isset($responseHeaders['x-ratelimit-remaining']) ? (int) $responseHeaders['x-ratelimit-remaining'] : null;
        $reset = isset($responseHeaders['x-ratelimit-reset']) ? (int) $responseHeaders['x-ratelimit-reset'] : null;
        $rate = ['remaining' => $remaining, 'reset' => $reset];
        $this->lastStatus = $status;

        if ($status === 403 || $status === 429) {
            if ($remaining === 0) {
                $when = $reset !== null ? gmdate('H:i', $reset) . ' UTC' : 'later';
                $this->lastError = 'GitHub rate limit reached. Try again after ' . $when . '.';
                return $this->failure((string) $this->lastError, $status, $responseHeaders, $rate);
            }
        }

        if ($status < 200 || $status >= 300) {
            $this->lastError = 'GitHub returned HTTP ' . $status . '.';
            return $this->failure((string) $this->lastError, $status, $responseHeaders, $rate);
        }

        $decoded = json_decode($payload, true);
        if (json_last_error() !== JSON_ERROR_NONE) {
            $this->lastError = 'GitHub returned an unexpected response.';
            return $this->failure((string) $this->lastError, $status, $responseHeaders, $rate);
        }

        $result = [
            'ok' => true,
            'status' => $status,
            'data' => $decoded,
            'error' => null,
            'headers' => $responseHeaders,
            'rate' => $rate,
        ];
        if ($cacheFile !== null) {
            $this->writeCache($cacheFile, $result);
        }

        return $result;
    }

    private function cacheFile(string $url): ?string
    {
        $dir = (defined('NXB_ROOT') ? NXB_ROOT : dirname(__DIR__, 2)) . '/storage/cache';
        if (!is_dir($dir) && !@mkdir($dir, 0755, true) && !is_dir($dir)) {
            return null;
        }
        if (!is_writable($dir)) {
            return null;
        }
        return $dir . '/github-' . sha1($url) . '.json';
    }

    /** @return array<string, mixed>|null */
    private function readCache(string $file): ?array
    {
        if (!is_file($file)) {
            return null;
        }
        if ((int) @filemtime($file) + self::CACHE_TTL < time()) {
            return null;
        }
        $raw = @file_get_contents($file);
        if ($raw === false || $raw === '') {
            return null;
        }
        $decoded = json_decode($raw, true);
        return is_array($decoded) && isset($decoded['status'], $decoded['data']) ? $decoded : null;
    }

    /** @param array<string, mixed> $result */
    private function writeCache(string $file, array $result): void
    {
        @file_put_contents($file, json_encode($result), LOCK_EX);
    }

    /**
     * @return array{ok: bool, status: int, data: mixed, error: ?string, headers: array<string, string>, rate: array{remaining: ?int, reset: ?int}}
     */
    private function failure(string $error, int $status = 0, array $headers = [], array $rate = ['remaining' => null, 'reset' => null]): array
    {
        return ['ok' => false, 'status' => $status, 'data' => null, 'error' => $error, 'headers' => $headers, 'rate' => $rate];
    }

    /**
     * Optional CA bundle for hosts whose PHP has no trust store configured
     * (a bare PHP build reports "unable to get local issuer certificate").
     * Set update.ca_bundle in config/config.php to a PEM file path.
     */
    private function caBundle(): string
    {
        $configured = trim((string) \App\Core\Config::get('update.ca_bundle', ''));
        if ($configured !== '' && is_file($configured)) {
            return $configured;
        }

        // Most shared hosts configure one of these globally; a bare PHP build
        // without any of them reports "unable to get local issuer certificate"
        // for every GitHub call, which used to read as a failed update check.
        $candidates = [
            (string) ini_get('curl.cainfo'),
            (string) ini_get('openssl.cafile'),
            (string) getenv('CURL_CA_BUNDLE'),
            (string) getenv('SSL_CERT_FILE'),
        ];
        if (function_exists('openssl_get_cert_locations')) {
            $locations = openssl_get_cert_locations();
            if (is_array($locations)) {
                $candidates[] = (string) ($locations['default_cert_file'] ?? '');
                $candidates[] = (string) ($locations['ca_file'] ?? '');
            }
        }
        $candidates[] = '/etc/ssl/certs/ca-certificates.crt';
        $candidates[] = '/etc/pki/tls/certs/ca-bundle.crt';
        $candidates[] = '/etc/ssl/cert.pem';
        $candidates[] = '/usr/local/share/ca-certificates/cacert.pem';

        foreach ($candidates as $candidate) {
            $candidate = trim($candidate);
            if ($candidate !== '' && is_file($candidate) && is_readable($candidate)) {
                return $candidate;
            }
        }
        return '';
    }

    /** @return array<string, mixed> */
    private function sslOptions(): array
    {
        $options = ['verify_peer' => true, 'verify_peer_name' => true];
        $caBundle = $this->caBundle();
        if ($caBundle !== '') {
            $options['cafile'] = $caBundle;
        }
        return $options;
    }

    /** Turns an OpenSSL verification failure into an actionable message. */
    private function tlsHint(string $error): string
    {
        if (stripos($error, 'certificate') !== false || stripos($error, 'SSL') !== false) {
            return 'TLS verification failed (' . $error . '). The server has no CA trust store configured for PHP; '
                . 'ask your host, or set update.ca_bundle to a PEM bundle path in config/config.php.';
        }
        return 'The GitHub request failed: ' . $error;
    }

    private function optionalToken(): string
    {
        // Never required, never entered by a customer. An operator may add a
        // read-only token to config/config.php to raise the API rate limit.
        $token = (string) \App\Core\Config::get('update.github_token', '');
        return trim($token);
    }

    private static function userAgent(): string
    {
        return 'Nexuzy-Booking-Updater/' . Version::current() . ' (+https://nexuzy.in)';
    }
}
