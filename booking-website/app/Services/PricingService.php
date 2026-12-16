<?php

declare(strict_types=1);

namespace App\Services;

use App\Core\App;
use App\Core\DB;
use App\Core\Settings;
use App\Support\BookingStatus;

/**
 * Server-authoritative pricing. Browser-supplied totals are never trusted: the
 * checkout controller recomputes the quote from the room type and dates.
 */
final class PricingService
{
    /**
     * Nightly rates for a date range, honouring PMS-synced availability rates,
     * seasonal rules and weekend rules.
     *
     * @return array{dates: array<int, string>, rates: array<int, float>}
     */
    public static function nightlyRates(array $roomType, string $checkIn, string $checkOut, ?string $acType = null): array
    {
        $nights = App::nights($checkIn, $checkOut);
        $rates = [];
        $dates = [];
        $acType = self::acType($roomType, $acType);
        $rateColumn = $acType === 'non_ac' ? 'non_ac_rate' : 'ac_rate';

        $snapshotRates = [];
        foreach (DB::fetchAll(
            "SELECT stay_date, rate, {$rateColumn} AS variant_rate FROM room_availability WHERE room_type_id = ? AND stay_date >= ? AND stay_date < ?",
            [(int) $roomType['id'], $checkIn, $checkOut]
        ) as $row) {
            if ($row['variant_rate'] !== null && $row['variant_rate'] !== '') {
                $snapshotRates[$row['stay_date']] = (float) $row['variant_rate'];
            } elseif ($row['rate'] !== null) {
                $snapshotRates[$row['stay_date']] = (float) $row['rate'];
            }
        }

        $rules = DB::fetchAll(
            'SELECT * FROM rate_rules WHERE is_active = 1 AND (room_type_id = ? OR room_type_id IS NULL)
             ORDER BY priority DESC, id ASC',
            [(int) $roomType['id']]
        );

        $base = self::baseRate($roomType, $acType);
        for ($i = 0; $i < max(1, $nights); $i++) {
            $date = (new \DateTimeImmutable($checkIn))->modify('+' . $i . ' day');
            $dateString = $date->format('Y-m-d');
            $dates[] = $dateString;
            $rate = $snapshotRates[$dateString] ?? $base;

            $adjustment = 0.0;
            $override = null;
            foreach ($rules as $rule) {
                $ruleAc = strtolower(trim((string) ($rule['ac_type'] ?? 'any')));
                if ($ruleAc !== '' && $ruleAc !== 'any' && $ruleAc !== $acType) {
                    continue;
                }
                if (!self::ruleMatches($rule, $dateString, $nights)) {
                    continue;
                }
                if ($rule['price'] !== null && $rule['price'] !== '') {
                    $override = (float) $rule['price'];
                } elseif ($rule['adjustment_percent'] !== null && $rule['adjustment_percent'] !== '') {
                    $adjustment += (float) $rule['adjustment_percent'];
                }
            }
            if ($override !== null) {
                $rate = $override;
            }
            if ($adjustment !== 0.0) {
                $rate = $rate * (1 + $adjustment / 100);
            }
            $rates[] = round(max(0, $rate), 2);
        }

        return ['dates' => $dates, 'rates' => $rates];
    }

    private static function ruleMatches(array $rule, string $dateString, int $nights): bool
    {
        if (!empty($rule['min_nights']) && $nights < (int) $rule['min_nights']) {
            return false;
        }
        if (!empty($rule['start_date']) && $dateString < $rule['start_date']) {
            return false;
        }
        if (!empty($rule['end_date']) && $dateString > $rule['end_date']) {
            return false;
        }
        if (!empty($rule['days_of_week'])) {
            $allowed = array_map('intval', array_filter(explode(',', (string) $rule['days_of_week']), 'strlen'));
            $dow = (int) (new \DateTimeImmutable($dateString))->format('w');
            if ($allowed && !in_array($dow, $allowed, true)) {
                return false;
            }
        }
        return true;
    }

    /**
     * Builds a complete quote for the booking checkout.
     *
     * @return array<string, mixed>
     */
    public static function quote(array $roomType, string $checkIn, string $checkOut, int $rooms = 1, int $adults = 1, int $children = 0, ?string $couponCode = null, ?string $acType = null, ?array $loyaltyProfile = null): array
    {
        $rooms = max(1, $rooms);
        $nights = max(1, App::nights($checkIn, $checkOut));
        $selectedAc = self::acType($roomType, $acType);
        $pricing = self::nightlyRates($roomType, $checkIn, $checkOut, $selectedAc);
        $rates = $pricing['rates'] ?: array_fill(0, $nights, self::baseRate($roomType, $selectedAc));

        $roomTotal = 0.0;
        foreach ($rates as $rate) {
            $roomTotal += $rate * $rooms;
        }

        $adultCapacity = (int) ($roomType['adult_capacity'] ?: $roomType['max_occupancy'] ?: 2);
        $extraAdults = max(0, $adults - ($adultCapacity * $rooms));
        $extraAdultRate = (float) ($roomType['extra_adult_rate'] ?? 0);
        $extraAdultTotal = round($extraAdults * $extraAdultRate * $nights, 2);

        $subtotal = round($roomTotal + $extraAdultTotal, 2);

        $coupon = null;
        $discount = 0.0;
        if ($couponCode) {
            $coupon = CouponService::findValid($couponCode, $subtotal);
            if ($coupon) {
                $discount = CouponService::discountFor($coupon, $subtotal);
            }
        }

        $taxable = max(0.0, round($subtotal - $discount, 2));
        $taxRate = (float) ($roomType['tax_rate'] ?? 0);
        $tax = round($taxable * $taxRate / 100, 2);
        $total = round($taxable + $tax, 2);

        // Round the total to whole rupees only when the hotel enables it.
        $rounding = Settings::bool('round_total', false);
        $rounded = $rounding ? round($total) : $total;

        $advance = self::advanceAmount($rounded, $adults + $children);
        $averageRate = round($roomTotal / $nights, 2);

        // Repeat guest loyalty discount. It applies to room rent only and is
        // calculated after GST, exactly like the PMS reservation calculation.
        $loyaltySettings = LoyaltyService::settings();
        $loyaltyResult = ['eligible' => false, 'discount_amount' => 0.0, 'loyalty_tier' => null, 'reason' => 'no_profile'];
        $loyaltyDiscount = 0.0;
        if ($loyaltyProfile !== null) {
            $loyaltyResult = LoyaltyService::discountFor(
                $loyaltyProfile, $loyaltySettings, $roomTotal, $nights, $checkIn, 'website', (int) ($roomType['id'] ?? 0), $rooms
            );
            $loyaltyDiscount = (float) ($loyaltyResult['discount_amount'] ?? 0);
            // Coupons and loyalty do not stack unless the hotel allows it.
            if ($coupon !== null && !$loyaltySettings['allow_stacking'] && $discount > $loyaltyDiscount) {
                $loyaltyDiscount = 0.0;
                $loyaltyResult = array_merge($loyaltyResult, ['eligible' => false, 'discount_amount' => 0.0, 'reason' => 'coupon_better_non_stacking']);
            }
        }
        $totalWithLoyalty = round(max(0.0, $rounded - $loyaltyDiscount), 2);
        $rounded = $totalWithLoyalty;
        $advance = self::advanceAmount($rounded, $adults + $children);

        return [
            'nights' => $nights,
            'rooms' => $rooms,
            'ac_type' => $selectedAc,
            'ac_label' => $selectedAc === 'non_ac' ? 'Non-AC' : 'AC',
            'rates' => $rates,
            'average_rate' => $averageRate,
            'rate_per_night' => $rates[0] ?? self::baseRate($roomType, $selectedAc),
            'room_total' => round($roomTotal, 2),
            'extra_adults' => $extraAdults,
            'extra_adult_total' => $extraAdultTotal,
            'subtotal' => $subtotal,
            'discount' => round($discount, 2),
            'coupon' => $coupon,
            'coupon_code' => $coupon['code'] ?? null,
            'tax_rate' => $taxRate,
            'tax' => $tax,
            'loyalty_discount' => round($loyaltyDiscount, 2),
            'loyalty_tier' => $loyaltyResult['loyalty_tier'] ?? null,
            'loyalty' => $loyaltyResult,
            'repeat_guest' => $loyaltyProfile !== null && ($loyaltyProfile['status'] ?? '') === 'REPEAT_GUEST',
            'completed_stays' => (int) ($loyaltyProfile['completed_stays'] ?? 0),
            'total_before_loyalty' => $total,
            'total' => $rounded,
            'rounding' => $rounding ? round($rounded - $total, 2) : 0.0,
            'advance' => $advance,
            'balance' => round($rounded - $advance, 2),
            'currency' => (string) Settings::get('currency_code', 'INR'),
        ];
    }

    public static function advanceAmount(float $total, int $guests = 1): float
    {
        $mode = (string) Settings::get('advance_type', 'percent');
        $value = (float) Settings::get('advance_value', 30);
        if ($mode === 'fixed') {
            return round(min($total, max(0, $value)), 2);
        }
        // A fixed per-guest advance is a common Indian hotel policy.
        if ($mode === 'per_guest') {
            return round(min($total, max(0, $value * max(1, $guests))), 2);
        }
        $percent = max(0, min(100, $value));
        return round($total * $percent / 100, 2);
    }

    /** Default advance options offered to the administrator. */
    public static function advanceOptions(): array
    {
        return [
            '10' => '10%', '20' => '20%', '25' => '25%', '30' => '30%',
            '50' => '50%', '100' => '100%',
        ];
    }

    /**
     * Cooling type this category will sell. Keeps a single-variant category on
     * its only type and falls back to the first published option.
     */
    public static function acType(array $roomType, ?string $requested = null): string
    {
        $options = AvailabilityService::acInfo($roomType)['options'];
        $requested = strtolower(trim((string) $requested));
        if ($requested === 'non_ac' || $requested === 'ac') {
            if ($options === [] || in_array($requested, $options, true)) {
                return $requested;
            }
        }
        return (string) ($options[0] ?? 'ac');
    }

    /** Base nightly rate for one cooling type, with the legacy fallback. */
    public static function baseRate(array $roomType, ?string $acType = null): float
    {
        $selected = self::acType($roomType, $acType);
        $legacy = (float) ($roomType['base_rate'] ?? 0);
        if (empty($roomType['ac_pricing_enabled'])) {
            return $legacy;
        }
        $column = $selected === 'non_ac' ? 'non_ac_base_rate' : 'ac_base_rate';
        $variant = $roomType[$column] ?? null;
        if ($variant !== null && $variant !== '' && (float) $variant >= 0) {
            return round((float) $variant, 2);
        }
        return $legacy;
    }

    /** Minimum nightly rate to display on room cards. */
    public static function fromPrice(array $roomType): float
    {
        $rules = DB::fetchAll(
            'SELECT price FROM rate_rules WHERE is_active = 1 AND room_type_id = ? AND price IS NOT NULL ORDER BY price ASC LIMIT 1',
            [(int) $roomType['id']]
        );
        $options = AvailabilityService::acInfo($roomType)['options'];
        if ($options === []) {
            $options = ['ac'];
        }
        $rate = null;
        foreach ($options as $option) {
            $candidate = self::baseRate($roomType, $option);
            $rate = $rate === null ? $candidate : min($rate, $candidate);
        }
        if ($rules && (float) $rules[0]['price'] > 0) {
            $rate = $rate === null ? (float) $rules[0]['price'] : min($rate, (float) $rules[0]['price']);
        }
        return (float) ($rate ?? 0);
    }
}
