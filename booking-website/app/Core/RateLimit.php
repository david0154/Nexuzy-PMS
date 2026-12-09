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
            // Fail closed: an unreadable limiter must not turn into a free pass
            // for brute-force attempts.
            return false;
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

    /**
     * Deletes limiter files whose window has already expired. Run from the
     * scheduler so the cache directory does not grow forever.
     */
    public static function cleanup(int $maxAgeSeconds = 86400): int
    {
        $dir = NXB_STORAGE . '/cache/ratelimit';
        if (!is_dir($dir)) {
            return 0;
        }
        $cutoff = time() - max(60, $maxAgeSeconds);
        $removed = 0;
        foreach ((array) glob($dir . '/*.json') as $file) {
            if (!is_string($file) || !is_file($file)) {
                continue;
            }
            $data = json_decode((string) @file_get_contents($file), true);
            $expired = !is_array($data) || !isset($data['reset']) || (int) $data['reset'] < $cutoff;
            if ($expired && @unlink($file)) {
                $removed++;
            }
        }
        return $removed;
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
