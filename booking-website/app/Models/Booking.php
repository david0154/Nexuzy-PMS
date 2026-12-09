<?php

declare(strict_types=1);

namespace App\Models;

use App\Core\DB;

/**
 * Read helpers for the bookings aggregate.
 */
final class Booking
{
    public const WITH = 'SELECT b.*, rt.name AS room_type_name, rt.slug AS room_type_slug, rt.cover_image,
                                rt.tax_rate, rt.pms_room_type_id';

    /** @return array<string, mixed>|null */
    public static function find(int $id): ?array
    {
        return DB::fetch(
            self::WITH . ' FROM bookings b JOIN room_types rt ON rt.id = b.room_type_id WHERE b.id = ?',
            [$id]
        );
    }

    /** @return array<string, mixed>|null */
    public static function findByReference(string $reference): ?array
    {
        return DB::fetch(
            self::WITH . ' FROM bookings b JOIN room_types rt ON rt.id = b.room_type_id WHERE b.request_reference = ?',
            [$reference]
        );
    }

    /** @return array<string, mixed>|null */
    public static function findByNumber(string $number): ?array
    {
        return DB::fetch(
            self::WITH . ' FROM bookings b JOIN room_types rt ON rt.id = b.room_type_id WHERE b.booking_number = ?',
            [$number]
        );
    }

    /** @return array<string, mixed>|null */
    public static function findByRazorpayOrder(string $orderId): ?array
    {
        return DB::fetch(
            self::WITH . " FROM bookings b JOIN room_types rt ON rt.id = b.room_type_id
             JOIN payments p ON p.booking_id = b.id
             WHERE p.razorpay_order_id = ? LIMIT 1",
            [$orderId]
        );
    }

    /** @return array<int, array<string, mixed>> */
    public static function forCustomer(int $customerId): array
    {
        return DB::fetchAll(
            self::WITH . ' FROM bookings b JOIN room_types rt ON rt.id = b.room_type_id
             WHERE b.customer_id = ? ORDER BY b.created_at DESC',
            [$customerId]
        );
    }

    /**
     * @return array{rows: array<int, array<string, mixed>>, total: int}
     */
    public static function paginate(array $filters = [], int $page = 1, int $perPage = 20): array
    {
        $where = ['1 = 1'];
        $params = [];

        if (!empty($filters['status'])) {
            if ($filters['status'] === 'new_requests') {
                $where[] = "b.status IN ('PENDING_HOTEL_CONFIRMATION','PENDING_PMS')";
            } elseif ($filters['status'] === 'awaiting_payment') {
                $where[] = "b.status IN ('AWAITING_ADVANCE_PAYMENT','AWAITING_FULL_PAYMENT','PAYMENT_PROCESSING','BALANCE_DUE')";
            } elseif ($filters['status'] === 'partially_paid') {
                $where[] = "b.status IN ('PARTIALLY_PAID','BALANCE_DUE')";
            } elseif ($filters['status'] === 'fully_paid') {
                $where[] = "b.status = 'PAID'";
            } else {
                $where[] = 'b.status = ?';
                $params[] = $filters['status'];
            }
        }
        if (!empty($filters['search'])) {
            $like = '%' . $filters['search'] . '%';
            $where[] = '(b.booking_number LIKE ? OR b.request_reference LIKE ? OR b.guest_name LIKE ?
                         OR b.guest_email LIKE ? OR b.guest_phone LIKE ? OR b.pms_booking_reference LIKE ?)';
            array_push($params, $like, $like, $like, $like, $like, $like);
        }
        if (!empty($filters['from'])) {
            $where[] = 'b.check_in >= ?';
            $params[] = $filters['from'];
        }
        if (!empty($filters['to'])) {
            $where[] = 'b.check_in <= ?';
            $params[] = $filters['to'];
        }
        if (!empty($filters['room_type_id'])) {
            $where[] = 'b.room_type_id = ?';
            $params[] = (int) $filters['room_type_id'];
        }

        $whereSql = implode(' AND ', $where);
        $total = (int) DB::value('SELECT COUNT(*) FROM bookings b WHERE ' . $whereSql, $params);

        $perPage = max(1, min(100, $perPage));
        $offset = max(0, ($page - 1) * $perPage);
        $rows = DB::fetchAll(
            self::WITH . ' FROM bookings b JOIN room_types rt ON rt.id = b.room_type_id
             WHERE ' . $whereSql . ' ORDER BY b.created_at DESC LIMIT ' . $perPage . ' OFFSET ' . $offset,
            $params
        );

        return ['rows' => $rows, 'total' => $total];
    }

    /** @return array<string, int> */
    public static function statusCounts(): array
    {
        $counts = [];
        foreach (DB::fetchAll('SELECT status, COUNT(*) AS total FROM bookings GROUP BY status') as $row) {
            $counts[$row['status']] = (int) $row['total'];
        }
        return $counts;
    }

    /** @return array<string, mixed> */
    public static function payments(int $bookingId): array
    {
        return DB::fetchAll('SELECT * FROM payments WHERE booking_id = ? ORDER BY created_at ASC', [$bookingId]);
    }

    /** @return array<string, mixed> */
    public static function refunds(int $bookingId): array
    {
        return DB::fetchAll('SELECT * FROM refunds WHERE booking_id = ? ORDER BY created_at ASC', [$bookingId]);
    }

    /** @return array<int, array<string, mixed>> */
    public static function history(int $bookingId): array
    {
        return DB::fetchAll(
            'SELECT * FROM booking_status_history WHERE booking_id = ? ORDER BY created_at ASC, id ASC',
            [$bookingId]
        );
    }

    /** @return array<string, mixed>|null */
    public static function activeHold(int $bookingId): ?array
    {
        return DB::fetch(
            "SELECT * FROM booking_holds WHERE booking_id = ? AND status = 'active' ORDER BY id DESC LIMIT 1",
            [$bookingId]
        );
    }

    /** @return array<string, mixed> */
    public static function dashboardStats(): array
    {
        $today = gmdate('Y-m-d');
        $stats = DB::fetch(
            "SELECT
                COUNT(*) AS total,
                SUM(CASE WHEN status = 'PENDING_HOTEL_CONFIRMATION' THEN 1 ELSE 0 END) AS pending_requests,
                SUM(CASE WHEN status IN ('CONFIRMED','PARTIALLY_PAID','BALANCE_DUE','PAID') THEN 1 ELSE 0 END) AS confirmed,
                SUM(CASE WHEN status = 'RECONCILIATION_REQUIRED' THEN 1 ELSE 0 END) AS reconciliation,
                SUM(CASE WHEN status = 'REFUND_PENDING' THEN 1 ELSE 0 END) AS refund_pending,
                SUM(CASE WHEN check_in = ? AND status IN ('CONFIRMED','PARTIALLY_PAID','BALANCE_DUE','PAID') THEN 1 ELSE 0 END) AS arrivals
             FROM bookings",
            [$today]
        ) ?: [];

        $revenue = DB::fetch(
            "SELECT COALESCE(SUM(amount),0) AS today_total FROM payments
             WHERE status = 'paid' AND DATE(paid_at) = ?",
            [$today]
        );

        return array_merge($stats, [
            'today_collected' => (float) ($revenue['today_total'] ?? 0),
            'pending_pms_events' => (int) DB::value(
                "SELECT COUNT(*) FROM sync_events WHERE direction = 'to_pms' AND status IN ('pending','delivered')"
            ),
            'failed_events' => (int) DB::value("SELECT COUNT(*) FROM sync_events WHERE status = 'failed'"),
        ]);
    }
}
