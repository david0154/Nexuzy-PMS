<?php

declare(strict_types=1);

namespace App\Services;

use App\Core\DB;
use App\Core\Logger;
use App\Models\Booking;
use App\Support\BookingStatus;

/**
 * Refunds. Razorpay payments are refunded through the gateway; payments taken
 * by hotel staff are recorded as manual refunds that the hotel pays out.
 */
final class RefundService
{
    public static function create(array $booking, float $amount, string $reason, string $actorType, ?string $actorId): int
    {
        $amount = round(min($amount, (float) $booking['paid_amount']), 2);
        if ($amount <= 0) {
            throw new \RuntimeException('There is no paid amount to refund.');
        }

        $payment = DB::fetch(
            "SELECT * FROM payments WHERE booking_id = ? AND status IN ('paid','partially_refunded') ORDER BY id ASC LIMIT 1",
            [(int) $booking['id']]
        );

        $refundId = DB::insert('refunds', [
            'booking_id' => (int) $booking['id'],
            'payment_id' => $payment['id'] ?? null,
            'amount' => $amount,
            'status' => 'pending',
            'reason' => mb_substr($reason, 0, 500),
            'created_by' => $actorId !== null ? mb_substr($actorId, 0, 120) : null,
        ]);

        $current = Booking::find((int) $booking['id']);
        if ($current && !in_array($current['status'], [BookingStatus::REFUND_PENDING, BookingStatus::PARTIALLY_REFUNDED, BookingStatus::REFUNDED], true)) {
            BookingService::transition($current, BookingStatus::REFUND_PENDING, $actorType, $actorId, 'Refund requested: ' . $reason);
        }

        // A Razorpay refund can be issued immediately with the original payment
        // reference; cash/UPI refunds stay pending until staff mark them paid.
        if ($payment && $payment['gateway'] === 'razorpay' && $payment['razorpay_payment_id'] && RazorpayService::enabled()) {
            try {
                $result = RazorpayService::refund((string) $payment['razorpay_payment_id'], $amount, [
                    'booking' => $booking['booking_number'] ?: $booking['request_reference'],
                    'reason' => $reason,
                ]);
                DB::run(
                    "UPDATE refunds SET status = 'processed', gateway_refund_id = ?, processed_at = UTC_TIMESTAMP() WHERE id = ?",
                    [$result['id'] ?? null, $refundId]
                );
            } catch (\Throwable $e) {
                DB::run("UPDATE refunds SET status = 'failed' WHERE id = ?", [$refundId]);
                Logger::error('Razorpay refund failed: ' . $e->getMessage(), ['refund' => $refundId]);
            }
        }

        self::applyTotals((int) $booking['id']);
        MailService::queue('refund_update', (string) $booking['guest_email'], ['booking_id' => (int) $booking['id'], 'refund_id' => $refundId]);
        Logger::activity('refund.created', 'booking', (int) $booking['id'], ['amount' => $amount, 'refund' => $refundId]);

        return $refundId;
    }

    public static function markProcessed(int $refundId, string $actor): void
    {
        $refund = DB::fetch('SELECT * FROM refunds WHERE id = ?', [$refundId]);
        if (!$refund) {
            return;
        }
        DB::run("UPDATE refunds SET status = 'processed', processed_at = UTC_TIMESTAMP() WHERE id = ?", [$refundId]);
        self::applyTotals((int) $refund['booking_id']);
        Logger::activity('refund.processed', 'refund', $refundId, ['by' => $actor]);
    }

    public static function applyTotals(int $bookingId): void
    {
        $booking = BookingService::recalculatePayments($bookingId);
        $refunded = (float) DB::value(
            "SELECT COALESCE(SUM(amount),0) FROM refunds WHERE booking_id = ? AND status = 'processed'",
            [$bookingId]
        );
        $paid = (float) $booking['paid_amount'];

        $target = null;
        if ($refunded > 0 && $refunded + 0.009 >= $paid) {
            $target = BookingStatus::REFUNDED;
        } elseif ($refunded > 0) {
            $target = BookingStatus::PARTIALLY_REFUNDED;
        } elseif ($booking['status'] === BookingStatus::REFUND_PENDING) {
            $target = BookingStatus::REFUND_PENDING;
        }

        if ($target !== null && $target !== $booking['status'] && BookingStatus::canTransition((string) $booking['status'], $target)) {
            BookingService::transition($booking, $target, 'system', 'refund-service', 'Refund totals updated.');
        }
    }
}
