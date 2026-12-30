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

        // An online refund can be issued immediately through the gateway that
        // took the payment (Razorpay, Cashfree or Paytm); cash/UPI refunds stay
        // pending until staff mark them paid.
        if ($payment && in_array((string) $payment['gateway'], ['razorpay', 'cashfree', 'paytm'], true)) {
            $gateway = (string) $payment['gateway'];
            try {
                $gatewayRefundId = null;
                if ($gateway === 'razorpay') {
                    if (!RazorpayService::enabled() || empty($payment['razorpay_payment_id'])) {
                        throw new \RuntimeException('Razorpay is not enabled for automatic refunds.');
                    }
                    $result = RazorpayService::refund((string) $payment['razorpay_payment_id'], $amount, [
                        'booking' => $booking['booking_number'] ?: $booking['request_reference'],
                        'reason' => $reason,
                    ]);
                    $gatewayRefundId = $result['id'] ?? null;
                } elseif ($gateway === 'cashfree') {
                    if (!CashfreeService::enabled() || empty($payment['razorpay_order_id'])) {
                        throw new \RuntimeException('Cashfree is not enabled for automatic refunds.');
                    }
                    $result = CashfreeService::refund(
                        (string) $payment['razorpay_order_id'],
                        'NXRREF' . $refundId,
                        $amount,
                        $reason
                    );
                    $gatewayRefundId = $result['cf_refund_id'] ?? ($result['refund_id'] ?? ('NXRREF' . $refundId));
                } else {
                    if (!PaytmService::enabled() || empty($payment['razorpay_order_id']) || empty($payment['razorpay_payment_id'])) {
                        throw new \RuntimeException('Paytm is not enabled for automatic refunds.');
                    }
                    $result = PaytmService::refund(
                        (string) $payment['razorpay_order_id'],
                        (string) $payment['razorpay_payment_id'],
                        'NXRREF' . $refundId,
                        $amount,
                        $reason
                    );
                    $gatewayRefundId = $result['body']['refundId'] ?? ('NXRREF' . $refundId);
                }
                DB::run(
                    "UPDATE refunds SET status = 'processed', gateway_refund_id = ?, processed_at = UTC_TIMESTAMP() WHERE id = ?",
                    [$gatewayRefundId, $refundId]
                );
            } catch (\Throwable $e) {
                DB::run("UPDATE refunds SET status = 'failed' WHERE id = ?", [$refundId]);
                Logger::error(ucfirst($gateway) . ' refund failed: ' . $e->getMessage(), ['refund' => $refundId]);
            }
        }

        self::applyTotals((int) $booking['id']);
        MailService::queue('refund_update', (string) $booking['guest_email'], ['booking_id' => (int) $booking['id'], 'refund_id' => $refundId]);
        Logger::activity('refund.created', 'booking', (int) $booking['id'], ['amount' => $amount, 'refund' => $refundId]);

        return $refundId;
    }

    /**
     * Records a refund that the hotel already paid out in Nexuzy PMS.
     * Idempotent: repeated PMS events with the same refund reference are ignored.
     *
     * @return array<string, mixed>|null
     */
    public static function recordPmsRefund(int $bookingId, array $payload): ?array
    {
        $amount = round((float) ($payload['refund_amount'] ?? $payload['amount'] ?? 0), 2);
        if ($amount <= 0) {
            return null;
        }
        $booking = Booking::find($bookingId);
        if (!$booking) {
            return null;
        }
        $reference = trim((string) ($payload['refund_reference'] ?? $payload['reference'] ?? $payload['receipt_number'] ?? ''));
        if ($reference === '') {
            $reference = 'PMS-REFUND:' . $bookingId . ':' . number_format($amount, 2, '.', '');
        }
        $gatewayId = mb_substr('pms:' . $reference, 0, 120);
        $existing = DB::fetch('SELECT * FROM refunds WHERE booking_id = ? AND gateway_refund_id = ?', [$bookingId, $gatewayId]);
        if ($existing) {
            return $existing;
        }
        $payment = DB::fetch(
            "SELECT * FROM payments WHERE booking_id = ? AND status IN ('paid','partially_refunded') ORDER BY id ASC LIMIT 1",
            [$bookingId]
        );
        $reason = mb_substr((string) ($payload['refund_reason'] ?? $payload['reason'] ?? 'Refunded by the hotel in Nexuzy PMS.'), 0, 500);
        $refundId = DB::insert('refunds', [
            'booking_id' => $bookingId,
            'payment_id' => $payment['id'] ?? null,
            'amount' => $amount,
            'status' => 'processed',
            'gateway_refund_id' => $gatewayId,
            'reason' => $reason,
            'created_by' => 'nexuzy-pms',
            'processed_at' => gmdate('Y-m-d H:i:s'),
        ]);

        // Keep the payment row in step with its refunded total.
        $refundedTotal = (float) DB::value(
            "SELECT COALESCE(SUM(amount),0) FROM refunds WHERE booking_id = ? AND status = 'processed'",
            [$bookingId]
        );
        $paidPayments = DB::fetchAll("SELECT id, amount FROM payments WHERE booking_id = ? AND status IN ('paid','partially_refunded','refunded')", [$bookingId]);
        $run = 0.0;
        foreach ($paidPayments as $row) {
            $run += (float) $row['amount'];
            $rowStatus = $refundedTotal + 0.009 >= $run ? 'refunded' : ($refundedTotal > 0 ? 'partially_refunded' : 'paid');
            DB::run('UPDATE payments SET status = ?, updated_at = UTC_TIMESTAMP() WHERE id = ?', [$rowStatus, (int) $row['id']]);
        }

        self::applyTotals($bookingId);

        // Bridge statuses that cannot jump straight to a refund state (for
        // example CANCEL_REQUESTED or PENDING_PMS).
        $after = Booking::find($bookingId);
        $paid = (float) ($after['paid_amount'] ?? 0);
        $desired = $refundedTotal + 0.009 >= $paid ? BookingStatus::REFUNDED : BookingStatus::PARTIALLY_REFUNDED;
        $current = (string) ($after['status'] ?? '');
        if ($current !== $desired) {
            if (!BookingStatus::canTransition($current, $desired) && BookingStatus::canTransition($current, BookingStatus::REFUND_PENDING)) {
                $after = BookingService::transition($after, BookingStatus::REFUND_PENDING, 'pms', $reference, 'Refund recorded in Nexuzy PMS.');
                $current = (string) $after['status'];
            }
            if (BookingStatus::canTransition($current, $desired)) {
                BookingService::transition($after, $desired, 'pms', $reference, 'Refund recorded in Nexuzy PMS: ' . $reason);
            }
        }

        MailService::queue('refund_update', (string) $booking['guest_email'], [
            'booking_id' => $bookingId,
            'refund_id' => $refundId,
        ]);
        Logger::activity('refund.pms_recorded', 'booking', $bookingId, [
            'amount' => $amount,
            'refund' => $refundId,
            'reference' => $reference,
        ]);

        return DB::fetch('SELECT * FROM refunds WHERE id = ?', [$refundId]);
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
