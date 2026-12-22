<?php

declare(strict_types=1);

namespace App\Core;

/**
 * HTTP response value object.
 */
final class Response
{
    private int $status;
    private array $headers;
    private string $body;

    public function __construct(string $body = '', int $status = 200, array $headers = [])
    {
        $this->body = $body;
        $this->status = $status;
        $this->headers = $headers;
    }

    public static function html(string $body, int $status = 200): self
    {
        return new self($body, $status, ['Content-Type' => 'text/html; charset=UTF-8']);
    }

    public static function json($data, int $status = 200): self
    {
        return new self(
            (string) json_encode($data, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES),
            $status,
            ['Content-Type' => 'application/json; charset=UTF-8', 'Cache-Control' => 'no-store']
        );
    }

    public static function redirect(string $location, int $status = 302): self
    {
        return new self('', $status, ['Location' => $location]);
    }

    public static function download(string $content, string $filename, string $contentType = 'application/pdf'): self
    {
        return new self($content, 200, [
            'Content-Type' => $contentType,
            'Content-Disposition' => 'attachment; filename="' . basename($filename) . '"',
            'Cache-Control' => 'private, no-store',
            'X-Content-Type-Options' => 'nosniff',
        ]);
    }

    public static function text(string $body, int $status = 200): self
    {
        return new self($body, $status, ['Content-Type' => 'text/plain; charset=UTF-8']);
    }

    public function withHeader(string $name, string $value): self
    {
        $this->headers[$name] = $value;
        return $this;
    }

    public function status(): int
    {
        return $this->status;
    }

    public function body(): string
    {
        return $this->body;
    }

    public function header(string $name): ?string
    {
        foreach ($this->headers as $key => $value) {
            if (strcasecmp($key, $name) === 0) {
                return $value;
            }
        }
        return null;
    }

    public function send(): void
    {
        if (!headers_sent()) {
            http_response_code($this->status);
            // Security headers for every response, including hosts where
            // .htaccess is not read (nginx, PHP built-in server). Values set by
            // the caller win; these only fill what is missing.
            $defaults = [
                'X-Content-Type-Options' => 'nosniff',
                'X-Frame-Options' => 'SAMEORIGIN',
                'Referrer-Policy' => 'no-referrer',
                'Permissions-Policy' => 'geolocation=(), microphone=(), camera=()',
                'Cross-Origin-Opener-Policy' => 'same-origin',
                'Content-Security-Policy' => "frame-ancestors 'self'",
            ];
            $https = (!empty($_SERVER['HTTPS']) && $_SERVER['HTTPS'] !== 'off')
                || (($_SERVER['SERVER_PORT'] ?? null) === '443')
                || strtolower((string) ($_SERVER['HTTP_X_FORWARDED_PROTO'] ?? '')) === 'https';
            if ($https) {
                $defaults['Strict-Transport-Security'] = 'max-age=31536000; includeSubDomains';
            }
            foreach ($defaults as $name => $value) {
                if ($this->header($name) === null) {
                    header($name . ': ' . $value, true);
                }
            }
            foreach ($this->headers as $name => $value) {
                header($name . ': ' . $value, true);
            }
            if (!isset($this->headers['Content-Type'])) {
                header('Content-Type: text/html; charset=UTF-8');
            }
        }
        echo $this->body;
    }
}
