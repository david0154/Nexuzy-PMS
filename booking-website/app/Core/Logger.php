<?php

declare(strict_types=1);

namespace App\Core;

/**
 * File logger and audit helpers. Log files live in storage/logs and are never
 * web-accessible on a correct installation.
 */
final class Logger
{
    public static function error(string $message, array $context = []): void
    {
        self::write('ERROR', $message, $context);
        try {
            \App\Services\DiagnosticsAgent::captureEvent([
                'eventType' => 'application',
                'category' => 'log',
                'severity' => 'high',
                'title' => mb_substr($message, 0, 240),
                'message' => $message,
                'module' => isset($context['exception']) ? (string) $context['exception'] : (isset($context['job']) ? (string) $context['job'] : null),
                'stackTrace' => isset($context['trace']) ? (string) $context['trace'] : null,
                'metadata' => array_intersect_key($context, array_flip(['reference', 'file', 'line'])),
            ]);
        } catch (\Throwable $e) {
            // Diagnostics must never block logging.
        }
    }

    public static function info(string $message, array $context = []): void
    {
        self::write('INFO', $message, $context);
    }

    public static function warning(string $message, array $context = []): void
    {
        self::write('WARN', $message, $context);
    }

    private static function write(string $level, string $message, array $context = []): void
    {
        $dir = NXB_STORAGE . '/logs';
        if (!is_dir($dir)) {
            @mkdir($dir, 0755, true);
        }
        $encoded = '';
        if ($context) {
            $json = json_encode(self::scrub($context), JSON_UNESCAPED_SLASHES);
            if ($json !== false) {
                $encoded = ' ' . $json;
            }
        }
        $line = sprintf(
            "[%s] %s: %s%s\n",
            gmdate('Y-m-d H:i:s'),
            $level,
            $message,
            $encoded
        );
        try {
            @file_put_contents($dir . '/app-' . gmdate('Y-m-d') . '.log', $line, FILE_APPEND | LOCK_EX);
        } catch (\Throwable $e) {
            error_log('Nexuzy Booking logger write failed: ' . $e->getMessage());
        }
    }

    private static function scrub(array $context): array
    {
        foreach ($context as $key => $value) {
            if (preg_match('/pass|secret|token|key|signature/i', (string) $key)) {
                $context[$key] = '***';
            }
        }
        return $context;
    }

    public static function security(string $event, ?string $email, string $ip, string $detail = ''): void
    {
        try {
            DB::insert('security_logs', [
                'event' => substr($event, 0, 80),
                'email' => $email !== null ? substr($email, 0, 190) : null,
                'ip_address' => substr($ip, 0, 45),
                'detail' => substr($detail, 0, 500),
            ]);
        } catch (\Throwable $e) {
            self::warning('Unable to write security log: ' . $e->getMessage());
        }
        try {
            \App\Services\DiagnosticsAgent::captureSecurity([
                'category' => 'security',
                'severity' => 'medium',
                'title' => $event,
                'detail' => $detail,
                'metadata' => [
                    'ipHash' => $ip !== '' ? substr(hash('sha256', $ip), 0, 32) : null,
                ],
            ]);
        } catch (\Throwable $e) {
            // Diagnostics must never block logging.
        }
    }

    public static function activity(string $action, ?string $entityType = null, $entityId = null, array $details = []): void
    {
        try {
            DB::insert('admin_activity_logs', [
                'user_id' => Auth::id(),
                'action' => substr($action, 0, 80),
                'entity_type' => $entityType,
                'entity_id' => $entityId !== null ? (string) $entityId : null,
                'details' => $details ? json_encode($details, JSON_UNESCAPED_SLASHES) : null,
                'ip_address' => (new Request())->ip(),
            ]);
        } catch (\Throwable $e) {
            self::warning('Unable to write activity log: ' . $e->getMessage());
        }
    }
}
