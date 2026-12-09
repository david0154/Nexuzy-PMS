<?php

declare(strict_types=1);

namespace App\Controllers;

use App\Core\DB;
use App\Core\Logger;
use App\Core\Request;
use App\Core\Response;
use App\Services\BookingService;
use App\Services\PaymentService;
use App\Services\RazorpayService;

final class WebhookController extends Controller
{
    /**
     * Razorpay calls this endpoint. The signature is verified over the raw body
     * and every event is stored once, so a retried webhook is a no-op.
     */
    public function razorpay(Request $request): Response
    {
        $raw = (string) ($request->rawBody() ?? '');
        $signature = (string) ($request->header('x-razorpay-signature') ?? '');

        if (!RazorpayService::verifyWebhook($raw, $signature)) {
            Logger::security('razorpay_webhook_invalid_signature', null, $request->ip(), '');
            return $this->json(['success' => false, 'error' => 'invalid_signature'], 400);
        }

        $payload = json_decode($raw, true);
        if (!is_array($payload)) {
            return $this->json(['success' => false, 'error' => 'invalid_payload'], 400);
        }

        $eventId = (string) ($request->header('x-razorpay-event-id') ?? ($payload['id'] ?? ''));
        $eventType = (string) ($payload['event'] ?? '');
        if ($eventId === '') {
            $eventId = hash('sha256', $raw);
        }

        $existing = DB::fetch('SELECT id, status FROM webhook_events WHERE gateway = ? AND event_id = ?', ['razorpay', $eventId]);
        if ($existing) {
            // Only a completed event is a duplicate. A failed (or never
            // completed) event must be reprocessed, otherwise Razorpay's
            // retry is swallowed and a paid booking stays unsettled.
            if (in_array((string) $existing['status'], ['processed', 'ignored'], true)) {
                return $this->json(['success' => true, 'duplicate' => true]);
            }
            $rowId = (int) $existing['id'];
            DB::run(
                "UPDATE webhook_events SET status = 'received', payload = ?, event_type = ?, error = NULL, processed_at = NULL WHERE id = ?",
                [$raw, mb_substr($eventType, 0, 80), $rowId]
            );
        } else {
            $rowId = DB::insert('webhook_events', [
                'gateway' => 'razorpay',
                'event_id' => mb_substr($eventId, 0, 190),
                'event_type' => mb_substr($eventType, 0, 80),
                'payload' => $raw,
                'status' => 'received',
            ]);
        }

        try {
            $handled = $this->apply($eventType, $payload, $request);
            DB::update('webhook_events', [
                'status' => $handled ? 'processed' : 'ignored',
                'processed_at' => gmdate('Y-m-d H:i:s'),
            ], 'id = ?', [$rowId]);
        } catch (\Throwable $e) {
            DB::update('webhook_events', [
                'status' => 'failed',
                'error' => mb_substr($e->getMessage(), 0, 500),
            ], 'id = ?', [$rowId]);
            Logger::error('Razorpay webhook failed: ' . $e->getMessage(), ['event' => $eventType, 'id' => $eventId]);
            // A 500 asks Razorpay to retry; the unique event id keeps the retry
            // from double-posting anything.
            return $this->json(['success' => false, 'error' => 'processing_error'], 500);
        }

        return $this->json(['success' => true, 'processed' => $handled]);
    }

    private function apply(string $eventType, array $payload, Request $request): bool
    {
        $entity = $payload['payload']['payment']['entity'] ?? null;
        $refund = $payload['payload']['refund']['entity'] ?? null;
        $order = $payload['payload']['order']['entity'] ?? null;

        if (in_array($eventType, ['payment.captured', 'order.paid'], true)) {
            $entity = $entity ?: $order;
            $orderId = (string) ($entity['order_id'] ?? $entity['id'] ?? '');
            $paymentId = (string) ($entity['id'] ?? '');
            if ($orderId === '' || $paymentId === '') {
                return false;
            }
            $payment = DB::fetch(
                "SELECT p.*, b.request_reference FROM payments p JOIN bookings b ON b.id = p.booking_id
                 WHERE p.razorpay_order_id = ? LIMIT 1",
                [$orderId]
            );
            if (!$payment) {
                Logger::warning('Webhook for unknown order', ['order' => $orderId]);
                return false;
            }
            if ($payment['status'] === 'paid') {
                return true;
            }
            $amount = (int) round((float) $payment['amount'] * 100);
            if ((int) ($entity['amount'] ?? 0) !== $amount) {
                Logger::error('Webhook amount mismatch', ['order' => $orderId, 'expected' => $amount, 'received' => $entity['amount'] ?? null]);
                return false;
            }
            DB::run(
                "UPDATE payments SET status = 'paid', razorpay_payment_id = ?, receipt_number = COALESCE(receipt_number, ?),
                 paid_at = UTC_TIMESTAMP(), updated_at = UTC_TIMESTAMP() WHERE id = ? AND status <> 'paid'",
                [$paymentId, PaymentService::receiptNumber(), $payment['id']]
            );
            BookingService::applySuccessfulPayment((int) $payment['booking_id'], $paymentId, 'webhook');
            return true;
        }

        if ($eventType === 'payment.failed') {
            $orderId = (string) ($entity['order_id'] ?? '');
            $payment = DB::fetch('SELECT * FROM payments WHERE razorpay_order_id = ? LIMIT 1', [$orderId]);
            if ($payment && $payment['status'] === 'created') {
                PaymentService::markFailed((int) $payment['id'], 'Gateway reported a failed payment.');
            }
            return true;
        }

        if (strpos($eventType, 'refund.') === 0 && $refund) {
            $refundId = (string) ($refund['id'] ?? '');
            $local = DB::fetch('SELECT * FROM refunds WHERE gateway_refund_id = ? LIMIT 1', [$refundId]);
            if (!$local) {
                return false;
            }
            $status = strtolower((string) ($refund['status'] ?? ''));
            if ($status === 'processed') {
                DB::run("UPDATE refunds SET status = 'processed', processed_at = UTC_TIMESTAMP() WHERE id = ?", [$local['id']]);
                \App\Services\RefundService::applyTotals((int) $local['booking_id']);
            } elseif ($status === 'failed') {
                DB::run("UPDATE refunds SET status = 'failed' WHERE id = ?", [$local['id']]);
            }
            return true;
        }

        return false;
    }
}
