<?php

declare(strict_types=1);

namespace App\Services;

use App\Core\DB;

final class CouponService
{
    /** @return array<string, mixed>|null */
    public static function findValid(string $code, float $amount): ?array
    {
        $code = strtoupper(trim($code));
        if ($code === '') {
            return null;
        }
        $coupon = DB::fetch('SELECT * FROM coupons WHERE code = ? AND is_active = 1', [$code]);
        if (!$coupon) {
            return null;
        }
        $today = gmdate('Y-m-d');
        if (!empty($coupon['valid_from']) && $coupon['valid_from'] > $today) {
            return null;
        }
        if (!empty($coupon['valid_to']) && $coupon['valid_to'] < $today) {
            return null;
        }
        if ($coupon['usage_limit'] !== null && (int) $coupon['used_count'] >= (int) $coupon['usage_limit']) {
            return null;
        }
        if ($amount < (float) $coupon['min_amount']) {
            return null;
        }
        return $coupon;
    }

    public static function discountFor(array $coupon, float $amount): float
    {
        if ($coupon['discount_type'] === 'percent') {
            $discount = $amount * (float) $coupon['discount_value'] / 100;
            if ($coupon['max_discount'] !== null && (float) $coupon['max_discount'] > 0) {
                $discount = min($discount, (float) $coupon['max_discount']);
            }
        } else {
            $discount = (float) $coupon['discount_value'];
        }
        return round(max(0, min($discount, $amount)), 2);
    }

    /**
     * Claims one redemption. The check and the increment happen in a single
     * conditional UPDATE, so two simultaneous bookings cannot both take the
     * last redemption.
     */
    public static function consume(?int $couponId): bool
    {
        if (!$couponId) {
            return true;
        }
        $statement = DB::run(
            'UPDATE coupons SET used_count = used_count + 1
             WHERE id = ? AND is_active = 1 AND (usage_limit IS NULL OR used_count < usage_limit)',
            [$couponId]
        );
        return $statement !== null && $statement->rowCount() === 1;
    }
}
