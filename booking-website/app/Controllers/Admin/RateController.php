<?php

declare(strict_types=1);

namespace App\Controllers\Admin;

use App\Controllers\Controller;
use App\Core\App;
use App\Core\DB;
use App\Core\Logger;
use App\Core\Request;
use App\Core\Response;
use App\Core\Session;

final class RateController extends Controller
{
    public function rates(Request $request): Response
    {
        $rules = DB::fetchAll(
            'SELECT r.*, rt.name AS room_type_name FROM rate_rules r
             LEFT JOIN room_types rt ON rt.id = r.room_type_id
             ORDER BY r.priority DESC, r.id DESC'
        );
        $roomTypes = DB::fetchAll(
            'SELECT rt.id, rt.name FROM room_types rt
             WHERE rt.is_active = 1
               AND (rt.pms_room_type_id IS NULL OR rt.id = (
                   SELECT MIN(duplicate.id) FROM room_types duplicate
                   WHERE duplicate.is_active = 1 AND duplicate.pms_room_type_id = rt.pms_room_type_id
               ))
             ORDER BY rt.name ASC'
        );
        return $this->adminView('admin/rates/index', [
            'title' => 'Rates & seasonal pricing — ' . App::hotel()['name'],
            'metaDescription' => '',
            'rules' => $rules,
            'roomTypes' => $roomTypes,
            'active' => 'rates',
        ]);
    }

    public function storeRate(Request $request): Response
    {
        $name = trim((string) $request->input('name', ''));
        if ($name === '') {
            Session::flash('error', 'Give the rate rule a name.');
            return Response::redirect('/admin/rates');
        }
        $type = (string) $request->input('rule_type', 'seasonal');
        if (!in_array($type, ['seasonal', 'weekend', 'length_of_stay'], true)) {
            $type = 'seasonal';
        }
        $start = (string) $request->input('start_date', '');
        $end = (string) $request->input('end_date', '');
        foreach ([$start, $end] as $date) {
            if ($date !== '' && (!preg_match('/^\d{4}-\d{2}-\d{2}$/', $date) || strtotime($date) === false)) {
                Session::flash('error', 'Enter valid dates for the rate rule.');
                return Response::redirect('/admin/rates');
            }
        }
        if ($start !== '' && $end !== '' && $end < $start) {
            Session::flash('error', 'The end date must be after the start date.');
            return Response::redirect('/admin/rates');
        }

        $days = array_values(array_filter(array_map('trim', (array) $request->input('days', [])), 'strlen'));
        $price = trim((string) $request->input('price', ''));
        $percent = trim((string) $request->input('adjustment_percent', ''));
        $acType = strtolower(trim((string) $request->input('ac_type', 'any')));
        if (!in_array($acType, ['any', 'ac', 'non_ac'], true)) {
            $acType = 'any';
        }

        DB::insert('rate_rules', [
            'room_type_id' => (int) $request->input('room_type_id', 0) ?: null,
            'name' => mb_substr($name, 0, 160),
            'rule_type' => $type,
            'start_date' => $start ?: null,
            'end_date' => $end ?: null,
            'days_of_week' => $days ? implode(',', array_map('intval', $days)) : null,
            'price' => $price !== '' ? max(0, (float) $price) : null,
            'adjustment_percent' => $percent !== '' ? (float) $percent : null,
            'min_nights' => max(1, (int) $request->input('min_nights', 1)),
            'is_active' => 1,
            'priority' => (int) $request->input('priority', 0),
            'ac_type' => $acType,
        ]);
        Logger::activity('rate.created', 'rate_rule', null, ['name' => $name]);
        Session::flash('success', 'Rate rule added. It applies to the website price immediately.');
        return Response::redirect('/admin/rates');
    }

    public function deleteRate(Request $request, string $id): Response
    {
        DB::run('DELETE FROM rate_rules WHERE id = ?', [(int) $id]);
        Logger::activity('rate.deleted', 'rate_rule', (int) $id);
        Session::flash('success', 'Rate rule removed.');
        return Response::redirect('/admin/rates');
    }

    public function coupons(Request $request): Response
    {
        $coupons = DB::fetchAll('SELECT * FROM coupons ORDER BY id DESC');
        return $this->adminView('admin/coupons/index', [
            'title' => 'Coupons — ' . App::hotel()['name'],
            'metaDescription' => '',
            'coupons' => $coupons,
            'active' => 'coupons',
        ]);
    }

    public function storeCoupon(Request $request): Response
    {
        $code = strtoupper(trim((string) $request->input('code', '')));
        if ($code === '') {
            $code = self::generateCouponCode();
        }
        if (!preg_match('/^[A-Z0-9\-]{3,40}$/', $code)) {
            Session::flash('error', 'Use 3–40 letters, numbers or dashes for the coupon code.');
            return Response::redirect('/admin/coupons');
        }
        if (DB::value('SELECT id FROM coupons WHERE code = ?', [$code])) {
            Session::flash('error', 'That coupon code already exists.');
            return Response::redirect('/admin/coupons');
        }
        $type = (string) $request->input('discount_type', 'percent') === 'fixed' ? 'fixed' : 'percent';
        $value = max(0, (float) $request->input('discount_value', 0));
        if ($type === 'percent' && $value > 100) {
            Session::flash('error', 'A percentage discount cannot exceed 100%.');
            return Response::redirect('/admin/coupons');
        }
        $max = trim((string) $request->input('max_discount', ''));
        DB::insert('coupons', [
            'code' => $code,
            'title' => mb_substr(trim((string) $request->input('title', '')), 0, 160) ?: null,
            'description' => mb_substr(trim((string) $request->input('description', '')), 0, 190),
            'offer_details' => trim((string) $request->input('offer_details', '')) ?: null,
            'show_on_website' => $request->boolean('show_on_website') ? 1 : 0,
            'discount_type' => $type,
            'discount_value' => $value,
            'max_discount' => $max !== '' ? max(0, (float) $max) : null,
            'min_amount' => max(0, (float) $request->input('min_amount', 0)),
            'valid_from' => ($v = (string) $request->input('valid_from', '')) !== '' ? $v : null,
            'valid_to' => ($v = (string) $request->input('valid_to', '')) !== '' ? $v : null,
            'usage_limit' => (int) $request->input('usage_limit', 0) ?: null,
            'is_active' => 1,
        ]);
        Logger::activity('coupon.created', 'coupon', null, ['code' => $code]);
        Session::flash('success', 'Coupon created.');
        return Response::redirect('/admin/coupons');
    }

    private static function generateCouponCode(): string
    {
        $alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
        for ($attempt = 0; $attempt < 20; $attempt++) {
            $suffix = '';
            for ($i = 0; $i < 6; $i++) {
                $suffix .= $alphabet[random_int(0, strlen($alphabet) - 1)];
            }
            $code = 'STAY-' . $suffix;
            if (!DB::value('SELECT id FROM coupons WHERE code = ?', [$code])) {
                return $code;
            }
        }
        return 'STAY-' . strtoupper(bin2hex(random_bytes(4)));
    }

    public function deleteCoupon(Request $request, string $id): Response
    {
        DB::run('UPDATE coupons SET is_active = 0 WHERE id = ?', [(int) $id]);
        Logger::activity('coupon.disabled', 'coupon', (int) $id);
        Session::flash('success', 'Coupon disabled. Existing bookings keep their discount.');
        return Response::redirect('/admin/coupons');
    }
}
