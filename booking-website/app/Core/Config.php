<?php

declare(strict_types=1);

namespace App\Core;

/**
 * Immutable-ish configuration repository with dot-notation lookup.
 */
final class Config
{
    /** @var array<string, mixed> */
    private static array $items = [];

    public static function load(string $path): void
    {
        if (!is_file($path)) {
            throw new \RuntimeException(
                'Configuration file is missing. Open /install/ to complete the installation.'
            );
        }
        $config = require $path;
        if (!is_array($config)) {
            throw new \RuntimeException('Configuration file is invalid.');
        }
        self::$items = $config;
    }

    /**
     * @param array<string, mixed> $items
     */
    public static function setAll(array $items): void
    {
        self::$items = $items;
    }

    public static function get(string $key, $default = null)
    {
        $segments = explode('.', $key);
        $value = self::$items;
        foreach ($segments as $segment) {
            if (!is_array($value) || !array_key_exists($segment, $value)) {
                return $default;
            }
            $value = $value[$segment];
        }
        return $value;
    }

    public static function set(string $key, $value): void
    {
        $segments = explode('.', $key);
        $target = &self::$items;
        foreach ($segments as $i => $segment) {
            if ($i === count($segments) - 1) {
                $target[$segment] = $value;
                return;
            }
            if (!isset($target[$segment]) || !is_array($target[$segment])) {
                $target[$segment] = [];
            }
            $target = &$target[$segment];
        }
    }

    public static function isInstalled(): bool
    {
        return self::$items !== [] && (bool) self::get('app.key');
    }
}
