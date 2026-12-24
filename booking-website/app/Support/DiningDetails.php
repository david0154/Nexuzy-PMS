<?php

declare(strict_types=1);

namespace App\Support;

use App\Core\Settings;

/**
 * Content for the "Dining details" section on the public restaurant page.
 * Values are edited from Admin -> Pages -> Restaurant & Bar.
 */
final class DiningDetails
{
    public const DEFAULT_EYEBROW = 'Practical';
    public const DEFAULT_HEADING = 'Dining details';
    public const MAX_ITEMS = 4;
    public const MAX_EYEBROW = 60;
    public const MAX_HEADING = 120;
    public const MAX_ICON = 8;
    public const MAX_TITLE = 120;
    public const MAX_TEXT = 240;

    /** @return array<int, array{icon: string, title: string, text: string}> */
    public static function defaults(): array
    {
        return [
            ['icon' => '🍽', 'title' => 'Breakfast', 'text' => 'Included with every room'],
            ['icon' => '🕗', 'title' => 'Hours', 'text' => '07:00 – 23:00 daily'],
            ['icon' => '🌱', 'title' => 'Dietary needs', 'text' => 'Vegetarian, vegan and gluten-free on request'],
            ['icon' => '🛎', 'title' => 'Room service', 'text' => 'Available during kitchen hours'],
        ];
    }

    public static function enabled(): bool
    {
        return Settings::bool('dining_details_enabled', true);
    }

    public static function eyebrow(): string
    {
        return self::settingText('dining_details_eyebrow', self::DEFAULT_EYEBROW, self::MAX_EYEBROW);
    }

    public static function heading(): string
    {
        return self::settingText('dining_details_heading', self::DEFAULT_HEADING, self::MAX_HEADING);
    }

    /** @return array<int, array{icon: string, title: string, text: string}> */
    public static function items(): array
    {
        $stored = Settings::get('dining_details_items');
        return is_array($stored) ? self::clean($stored) : self::defaults();
    }

    /**
     * Trim one line of admin input and limit its length.
     *
     * @param mixed $value
     */
    public static function line($value, int $limit): string
    {
        return is_scalar($value) ? mb_substr(trim((string) $value), 0, $limit) : '';
    }

    /**
     * Clean admin input and drop rows without a title and text.
     *
     * @param mixed $rows
     * @return array<int, array{icon: string, title: string, text: string}>
     */
    public static function clean($rows): array
    {
        if (!is_array($rows)) {
            return [];
        }
        $items = [];
        foreach ($rows as $row) {
            if (!is_array($row)) {
                continue;
            }
            $icon = trim((string) ($row['icon'] ?? ''));
            $title = trim((string) ($row['title'] ?? ''));
            $text = trim((string) ($row['text'] ?? ''));
            if ($title === '' && $text === '') {
                continue;
            }
            $items[] = [
                'icon' => mb_substr($icon !== '' ? $icon : '✦', 0, self::MAX_ICON),
                'title' => mb_substr($title, 0, self::MAX_TITLE),
                'text' => mb_substr($text, 0, self::MAX_TEXT),
            ];
            if (count($items) >= self::MAX_ITEMS) {
                break;
            }
        }
        return $items;
    }

    private static function settingText(string $key, string $default, int $limit): string
    {
        $value = Settings::get($key, $default);
        return is_scalar($value) ? self::line($value, $limit) : $default;
    }
}
