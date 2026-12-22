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
        return (string) Settings::get('dining_details_enabled', '1') !== '0';
    }

    public static function eyebrow(): string
    {
        return trim((string) Settings::get('dining_details_eyebrow', self::DEFAULT_EYEBROW));
    }

    public static function heading(): string
    {
        return trim((string) Settings::get('dining_details_heading', self::DEFAULT_HEADING));
    }

    /** @return array<int, array{icon: string, title: string, text: string}> */
    public static function items(): array
    {
        $stored = Settings::get('dining_details_items', null);
        if (!is_array($stored)) {
            return self::defaults();
        }
        return self::clean($stored);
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
                'icon' => mb_substr($icon !== '' ? $icon : '✦', 0, 8),
                'title' => mb_substr($title, 0, 120),
                'text' => mb_substr($text, 0, 240),
            ];
            if (count($items) >= self::MAX_ITEMS) {
                break;
            }
        }
        return $items;
    }
}
