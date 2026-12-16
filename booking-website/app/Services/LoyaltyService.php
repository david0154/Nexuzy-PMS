<?php

declare(strict_types=1);

namespace App\Services;

use App\Core\Settings;

/**
 * Repeat guest loyalty pricing for the public website.
 *
 * The PMS pushes the same settings and tier list (`loyalty_settings` and
 * `loyalty_tiers`) in the hotel profile event. The rules mirror
 * server/services/loyalty.js: discounts apply to room rent only, never to GST
 * or extra-guest charges. The PMS recalculates the final price of every booking
 * when it receives the reservation request.
 */
final class LoyaltyService
{
    /** @var array<int, array<string, mixed>> */
    public const DEFAULT_TIERS = [
        ['name' => 'First stay', 'metric' => 'stays', 'min_value' => 0, 'max_value' => 0, 'discount_type' => 'percent', 'discount_value' => 0, 'sort_order' => 1, 'is_active' => true],
        ['name' => '2 stays', 'metric' => 'stays', 'min_value' => 2, 'max_value' => 2, 'discount_type' => 'percent', 'discount_value' => 3, 'sort_order' => 2, 'is_active' => true],
        ['name' => '3-5 stays', 'metric' => 'stays', 'min_value' => 3, 'max_value' => 5, 'discount_type' => 'percent', 'discount_value' => 5, 'sort_order' => 3, 'is_active' => true],
        ['name' => '6-10 stays', 'metric' => 'stays', 'min_value' => 6, 'max_value' => 10, 'discount_type' => 'percent', 'discount_value' => 7, 'sort_order' => 4, 'is_active' => true],
        ['name' => 'More than 10 stays', 'metric' => 'stays', 'min_value' => 11, 'max_value' => null, 'discount_type' => 'percent', 'discount_value' => 10, 'sort_order' => 5, 'is_active' => true],
    ];

    public static function normalizePhone(?string $value, string $defaultCountry = '91'): string
    {
        $raw = trim((string) $value);
        if ($raw === '') {
            return '';
        }
        $hadPlus = str_starts_with($raw, '+');
        $digits = preg_replace('/[^0-9]/', '', $raw) ?? '';
        if ($digits === '') {
            return '';
        }
        if (!$hadPlus && str_starts_with($digits, '00')) {
            $digits = substr($digits, 2);
        }
        $cc = preg_replace('/[^0-9]/', '', $defaultCountry) ?: '91';
        if ($cc === '91') {
            if (!$hadPlus && strlen($digits) === 11 && str_starts_with($digits, '0')) {
                $digits = '91' . substr($digits, 1);
            } elseif (strlen($digits) === 10) {
                $digits = '91' . $digits;
            }
        }
        return $digits;
    }

    public static function normalizeEmail(?string $value): string
    {
        return strtolower(trim((string) $value));
    }

    public static function normalizeName(?string $value): string
    {
        return strtolower(trim(preg_replace('/\s+/', ' ', (string) $value) ?? ''));
    }

    /** @return array<string, mixed> */
    public static function settings(): array
    {
        $raw = Settings::get('loyalty_settings', []);
        if (!is_array($raw)) {
            $raw = [];
        }
        $list = static function ($value): array {
            if (is_array($value)) {
                return array_values(array_filter(array_map('strval', $value), static fn ($v) => trim($v) !== ''));
            }
            if (is_string($value) && $value !== '') {
                $decoded = json_decode($value, true);
                if (is_array($decoded)) {
                    return array_values(array_filter(array_map('strval', $decoded), static fn ($v) => trim($v) !== ''));
                }
                return array_values(array_filter(array_map('trim', explode(',', $value)), static fn ($v) => $v !== ''));
            }
            return [];
        };
        return [
            'enabled' => !empty($raw['enabled']) && $raw['enabled'] !== '0' && $raw['enabled'] !== 'false',
            'min_booking_nights' => max(1, (int) ($raw['min_booking_nights'] ?? 1)),
            'max_discount_percent' => max(0.0, min(100.0, (float) ($raw['max_discount_percent'] ?? 100))),
            'max_discount_per_booking' => max(0.0, (float) ($raw['max_discount_per_booking'] ?? 0)),
            'min_room_price' => max(0.0, (float) ($raw['min_room_price'] ?? 0)),
            'room_type_ids' => $list($raw['room_type_ids'] ?? []),
            'channels' => array_map('strtolower', $list($raw['channels'] ?? [])),
            'weekdays' => array_values(array_filter(array_map('intval', $list($raw['weekdays'] ?? [])), static fn ($d) => $d >= 0 && $d <= 6)),
            'offer_start' => !empty($raw['offer_start']) ? (string) $raw['offer_start'] : null,
            'offer_end' => !empty($raw['offer_end']) ? (string) $raw['offer_end'] : null,
            'allow_stacking' => !empty($raw['allow_stacking']) && $raw['allow_stacking'] !== '0' && $raw['allow_stacking'] !== 'false',
        ];
    }

    /** @return array<int, array<string, mixed>> */
    public static function tiers(): array
    {
        $raw = Settings::get('loyalty_tiers', []);
        if (is_string($raw)) {
            $raw = json_decode($raw, true);
        }
        if (!is_array($raw) || !$raw) {
            return self::DEFAULT_TIERS;
        }
        $tiers = [];
        foreach ($raw as $index => $tier) {
            if (!is_array($tier)) {
                continue;
            }
            $tiers[] = [
                'name' => (string) ($tier['name'] ?? ('Tier ' . ($index + 1))),
                'metric' => in_array(($tier['metric'] ?? 'stays'), ['stays', 'nights', 'revenue'], true) ? $tier['metric'] : 'stays',
                'min_value' => (float) ($tier['min_value'] ?? 0),
                'max_value' => isset($tier['max_value']) && $tier['max_value'] !== '' ? (float) $tier['max_value'] : null,
                'discount_type' => ($tier['discount_type'] ?? 'percent') === 'fixed' ? 'fixed' : 'percent',
                'discount_value' => max(0.0, (float) ($tier['discount_value'] ?? 0)),
                'sort_order' => (int) ($tier['sort_order'] ?? $index + 1),
                'is_active' => !array_key_exists('is_active', $tier) || (bool) $tier['is_active'],
            ];
        }
        return $tiers ?: self::DEFAULT_TIERS;
    }

    /**
     * Builds the repeat guest profile from completed website bookings. Only
     * verified identities (logged-in customer or verified OTP checkout) can
     * receive a repeat guest status or a loyalty discount.
     *
     * @return array<string, mixed>
     */
    public static function profileFor(?string $name, ?string $email, ?string $phone, ?int $customerId, bool $verified): array
    {
        $base = [
            'verified' => $verified,
            'status' => 'NEW_GUEST',
            'completed_stays' => 0,
            'completed_nights' => 0,
            'lifetime_revenue' => 0.0,
            'loyalty_tier' => null,
            'discount_type' => 'percent',
            'discount_value' => 0.0,
            'reason' => $verified ? 'new_guest' : 'verification_required',
        ];
        if (!$verified) {
            return $base;
        }
        $normName = self::normalizeName($name);
        $normEmail = self::normalizeEmail($email);
        $normPhone = self::normalizePhone($phone);
        try {
            $rows = DB::fetchAll(
                "SELECT id, customer_id, guest_name, guest_email, guest_phone, check_in, check_out, nights, total_amount
                 FROM bookings
                 WHERE status IN ('PAID', 'CONFIRMED', 'PARTIALLY_PAID', 'BALANCE_DUE')
                   AND check_out <= CURDATE()"
            );
        } catch (\Throwable $e) {
            return $base;
        }
        $stays = 0;
        $nights = 0;
        $revenue = 0.0;
        foreach ($rows as $row) {
            $sameCustomer = $customerId !== null && !empty($row['customer_id']) && (int) $row['customer_id'] === $customerId;
            $sameEmail = $normEmail !== '' && self::normalizeEmail($row['guest_email'] ?? '') === $normEmail;
            $samePhone = $normPhone !== '' && self::normalizePhone($row['guest_phone'] ?? '') === $normPhone;
            if (!($sameCustomer || $sameEmail || $samePhone)) {
                continue;
            }
            // A shared family email/mobile under a different guest name is a
            // possible match and never earns loyalty automatically.
            if ($normName !== '' && self::normalizeName($row['guest_name'] ?? '') !== $normName) {
                continue;
            }
            $stays++;
            $nights += max(1, (int) ($row['nights'] ?? 1));
            $revenue += (float) ($row['total_amount'] ?? 0);
        }
        if ($stays === 0) {
            return $base;
        }
        $metrics = ['stays' => $stays, 'nights' => $nights, 'revenue' => $revenue];
        $eligible = [];
        foreach (self::tiers() as $tier) {
            if (!$tier['is_active']) {
                continue;
            }
            $value = (float) ($metrics[$tier['metric']] ?? 0);
            if ($value >= $tier['min_value'] && ($tier['max_value'] === null || $value <= $tier['max_value'])) {
                $eligible[] = $tier;
            }
        }
        usort($eligible, static fn ($a, $b) => [$b['min_value'], $b['discount_value'], $b['sort_order']] <=> [$a['min_value'], $a['discount_value'], $a['sort_order']]);
        $tier = $eligible[0] ?? null;
        return [
            'verified' => true,
            'status' => 'REPEAT_GUEST',
            'completed_stays' => $stays,
            'completed_nights' => $nights,
            'lifetime_revenue' => round($revenue, 2),
            'loyalty_tier' => $tier,
            'discount_type' => $tier['discount_type'] ?? 'percent',
            'discount_value' => (float) ($tier['discount_value'] ?? 0),
            'reason' => $tier ? 'eligible' : 'no_tier',
        ];
    }

    /**
     * Calculates the loyalty discount on room rent, matching the Node.js rules.
     *
     * @param array<string, mixed> $profile
     * @param array<string, mixed> $settings
     * @return array<string, mixed>
     */
    public static function discountFor(
        array $profile,
        array $settings,
        float $roomTotal,
        int $nights,
        string $checkIn,
        string $channel = 'website',
        ?int $roomTypeId = null,
        int $rooms = 1
    ): array {
        $base = [
            'eligible' => false,
            'reason' => 'not_eligible',
            'loyalty_tier' => $profile['loyalty_tier']['name'] ?? null,
            'discount_type' => $profile['discount_type'] ?? 'percent',
            'discount_value' => 0.0,
            'discount_amount' => 0.0,
            'applied_percent' => 0.0,
        ];
        if (($profile['status'] ?? '') !== 'REPEAT_GUEST') {
            return array_merge($base, ['reason' => 'new_guest']);
        }
        if (empty($settings['enabled'])) {
            return array_merge($base, ['reason' => 'loyalty_disabled']);
        }
        $nights = max(1, $nights);
        $rooms = max(1, $rooms);
        if ($nights < (int) $settings['min_booking_nights']) {
            return array_merge($base, ['reason' => 'minimum_nights']);
        }
        if ($roomTypeId !== null && !empty($settings['room_type_ids']) && !in_array((string) $roomTypeId, $settings['room_type_ids'], true)) {
            return array_merge($base, ['reason' => 'room_type_not_eligible']);
        }
        $channel = strtolower($channel ?: 'direct');
        if (!empty($settings['channels']) && !in_array('all', $settings['channels'], true) && !in_array($channel, $settings['channels'], true)) {
            return array_merge($base, ['reason' => 'channel_not_eligible']);
        }
        if ($checkIn !== '') {
            if (!empty($settings['offer_start']) && $checkIn < $settings['offer_start']) {
                return array_merge($base, ['reason' => 'before_offer']);
            }
            if (!empty($settings['offer_end']) && $checkIn > $settings['offer_end']) {
                return array_merge($base, ['reason' => 'after_offer']);
            }
            if (!empty($settings['weekdays'])) {
                $day = (int) (new \DateTimeImmutable($checkIn))->format('w');
                if (!in_array($day, $settings['weekdays'], true)) {
                    return array_merge($base, ['reason' => 'weekday_not_eligible']);
                }
            }
        }
        $type = ($profile['discount_type'] ?? 'percent') === 'fixed' ? 'fixed' : 'percent';
        $value = max(0.0, (float) ($profile['discount_value'] ?? 0));
        $amount = 0.0;
        if ($type === 'percent') {
            $value = min($value, (float) $settings['max_discount_percent']);
            $amount = $roomTotal * $value / 100;
        } else {
            $amount = min($value, $roomTotal * ((float) $settings['max_discount_percent'] / 100));
        }
        if ((float) $settings['max_discount_per_booking'] > 0) {
            $amount = min($amount, (float) $settings['max_discount_per_booking']);
        }
        if ((float) $settings['min_room_price'] > 0) {
            $floor = (float) $settings['min_room_price'] * $nights * $rooms;
            $amount = min($amount, max(0.0, $roomTotal - $floor));
        }
        $amount = round(max(0.0, min($roomTotal, $amount)), 2);
        return [
            'eligible' => $amount > 0,
            'reason' => $amount > 0 ? 'eligible' : 'zero_discount',
            'loyalty_tier' => $profile['loyalty_tier']['name'] ?? null,
            'discount_type' => $type,
            'discount_value' => $value,
            'discount_amount' => $amount,
            'applied_percent' => $roomTotal > 0 ? round(($amount / $roomTotal) * 100, 2) : 0.0,
        ];
    }
}
