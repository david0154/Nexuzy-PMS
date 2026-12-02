<?php

declare(strict_types=1);

namespace App\Core;

/**
 * Small file-based rate limiter for shared hosting (no Redis required).
 */
final class RateLimit
{
    /**
     * Records a hit and returns true when the caller is still within the limit.
     */
    public static function hit(string $key, int $maxAttempts, int $windowSeconds): bool
    {
        $dir = NXB_STORAGE . '/cache/ratelimit';
        if (!is_dir($dir)) {
            @mkdir($dir, 0755, true);
        }
        $file = $dir . '/' . hash('sha256', $key) . '.json';
        $now = time();
        $data = ['count' => 0, 'reset' => $now + $windowSeconds];

        $handle = @fopen($file, 'c+');
        if ($handle === false) {
            return true;
        }
        try {
            if (flock($handle, LOCK_EX)) {
                $content = stream_get_contents($handle);
                if ($content) {
                    $decoded = json_decode($content, true);
                    if (is_array($decoded) && isset($decoded['count'], $decoded['reset']) && $decoded['reset'] > $now) {
                        $data = $decoded;
                    }
                }
                $data['count']++;
                ftruncate($handle, 0);
                rewind($handle);
                fwrite($handle, (string) json_encode($data));
                fflush($handle);
                flock($handle, LOCK_UN);
            }
        } finally {
            fclose($handle);
        }

        return $data['count'] <= $maxAttempts;
    }

    public static function tooManyAttempts(string $key, int $maxAttempts, int $windowSeconds): bool
    {
        return !self::hit($key, $maxAttempts, $windowSeconds);
    }

    public static function clear(string $key): void
    {
        $file = NXB_STORAGE . '/cache/ratelimit/' . hash('sha256', $key) . '.json';
        if (is_file($file)) {
            @unlink($file);
        }
    }

    public static function retryAfter(string $key): int
    {
        $file = NXB_STORAGE . '/cache/ratelimit/' . hash('sha256', $key) . '.json';
        if (!is_file($file)) {
            return 0;
        }
        $data = json_decode((string) @file_get_contents($file), true);
        if (!is_array($data) || !isset($data['reset'])) {
            return 0;
        }
        return max(0, (int) $data['reset'] - time());
    }
}
