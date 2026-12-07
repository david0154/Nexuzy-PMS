<?php

declare(strict_types=1);

namespace App\Core;

/**
 * Read-only HTTP request abstraction used by controllers.
 */
final class Request
{
    /** @var array<string, mixed> */
    private array $query;
    /** @var array<string, mixed> */
    private array $body;
    /** @var array<string, mixed> */
    private array $files;
    /** @var array<string, string> */
    private array $headers;
    private string $method;
    private string $path;
    private ?string $rawBody;

    public function __construct()
    {
        $this->method = strtoupper($_SERVER['REQUEST_METHOD'] ?? 'GET');
        $uri = (string) ($_SERVER['REQUEST_URI'] ?? '/');
        $path = parse_url($uri, PHP_URL_PATH) ?: '/';
        $this->path = '/' . trim(rawurldecode($path), '/');
        if ($this->path === '/') {
            $this->path = '/';
        }
        $this->query = $_GET;
        $this->body = $_POST;
        $this->files = $_FILES;
        $this->rawBody = file_get_contents('php://input') ?: null;
        $this->headers = $this->collectHeaders();

        // JSON API requests and Razorpay webhooks arrive as JSON bodies.
        $contentType = strtolower($this->header('content-type') ?? '');
        if (strpos($contentType, 'application/json') !== false && $this->rawBody) {
            $decoded = json_decode($this->rawBody, true);
            if (is_array($decoded)) {
                $this->body = $decoded;
            }
        }
    }

    /** @return array<string, string> */
    private function collectHeaders(): array
    {
        $headers = [];
        foreach ($_SERVER as $key => $value) {
            if (strncmp($key, 'HTTP_', 5) === 0) {
                $name = strtolower(str_replace('_', '-', substr($key, 5)));
                $headers[$name] = (string) $value;
            }
        }
        foreach (['CONTENT_TYPE' => 'content-type', 'CONTENT_LENGTH' => 'content-length'] as $server => $name) {
            if (!empty($_SERVER[$server])) {
                $headers[$name] = (string) $_SERVER[$server];
            }
        }
        return $headers;
    }

    public function method(): string
    {
        return $this->method;
    }

    public function path(): string
    {
        return $this->path;
    }

    public function isPost(): bool
    {
        return $this->method === 'POST';
    }

    public function query(string $key, $default = null)
    {
        return $this->query[$key] ?? $default;
    }

    public function input(string $key, $default = null)
    {
        return $this->body[$key] ?? $default;
    }

    public function string(string $key, string $default = ''): string
    {
        $value = $this->body[$key] ?? $default;
        return is_scalar($value) ? trim((string) $value) : $default;
    }

    public function int(string $key, int $default = 0): int
    {
        $value = $this->body[$key] ?? null;
        return is_numeric($value) ? (int) $value : $default;
    }

    public function boolean(string $key, bool $default = false): bool
    {
        if (!array_key_exists($key, $this->body)) {
            return $default;
        }
        return in_array(strtolower((string) $this->body[$key]), ['1', 'true', 'on', 'yes'], true);
    }

    /** @return array<string, mixed> */
    public function all(): array
    {
        return $this->body;
    }

    /** @return array<string, mixed> */
    public function only(array $keys): array
    {
        $result = [];
        foreach ($keys as $key) {
            if (array_key_exists($key, $this->body)) {
                $result[$key] = $this->body[$key];
            }
        }
        return $result;
    }

    /** @return array<string, mixed>|null */
    public function file(string $key): ?array
    {
        $file = $this->files[$key] ?? null;
        return is_array($file) && ($file['error'] ?? UPLOAD_ERR_NO_FILE) === UPLOAD_ERR_OK ? $file : null;
    }

    public function header(string $name): ?string
    {
        return $this->headers[strtolower($name)] ?? null;
    }

    public function rawBody(): ?string
    {
        return $this->rawBody;
    }

    public function ip(): string
    {
        // Only trust forwarded headers when the app is behind a known proxy.
        if (Config::get('app.trust_proxy', false)) {
            $forwarded = $this->header('x-forwarded-for');
            if ($forwarded) {
                // The right-most entry is the address the nearest proxy saw.
                // A proxy that appends (instead of overwriting) leaves the
                // client-controlled left-most value spoofable, which would let
                // a caller bypass per-IP limits.
                $parts = array_values(array_filter(array_map('trim', explode(',', $forwarded)), static fn ($v) => $v !== ''));
                if ($parts) {
                    return (string) end($parts);
                }
            }
        }
        return (string) ($_SERVER['REMOTE_ADDR'] ?? '0.0.0.0');
    }

    public function userAgent(): string
    {
        return substr((string) ($_SERVER['HTTP_USER_AGENT'] ?? ''), 0, 255);
    }

    public function isSecure(): bool
    {
        return (!empty($_SERVER['HTTPS']) && $_SERVER['HTTPS'] !== 'off')
            || (($_SERVER['SERVER_PORT'] ?? null) === '443')
            || strtolower((string) ($_SERVER['HTTP_X_FORWARDED_PROTO'] ?? '')) === 'https';
    }

    public function wantsJson(): bool
    {
        $accept = strtolower($this->header('accept') ?? '');
        return strpos($accept, 'application/json') !== false
            || strpos($this->path, '/api/') === 0
            || strpos(strtolower($this->header('content-type') ?? ''), 'application/json') !== false;
    }

    public function origin(): ?string
    {
        return $this->header('origin');
    }

    public function isSameOrigin(): bool
    {
        $origin = $this->origin();
        if (!$origin) {
            return true;
        }
        $host = (string) ($_SERVER['HTTP_HOST'] ?? '');
        $originHost = parse_url($origin, PHP_URL_HOST);
        $originPort = parse_url($origin, PHP_URL_PORT);
        $originValue = $originHost . ($originPort ? ':' . $originPort : '');
        return $host !== '' && strcasecmp($originValue, $host) === 0;
    }
}
