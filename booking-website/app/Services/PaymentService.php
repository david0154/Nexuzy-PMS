<?php

declare(strict_types=1);

namespace App\Services;

use App\Core\DB;
use App\Core\Logger;
use App\Core\Settings;
use App\Models\Booking;
use App\Support\BookingStatus;
use App\Support\ValidationException;

/**
 * Payments: online gateways (Razorpay, Cashfree, Paytm) with server-side
 * verification, plus hotel-recorded cash/UPI/bank/card-terminal payments. A
 * manual payment is never presented as an online payment anywhere in the system.
 */
final class PaymentService
{
    /** Online payment is available when at least one gateway is enabled. */
    public static function onlineEnabled(): bool
    {
        return RazorpayService::enabled() || CashfreeService::enabled() || PaytmService::enabled();
    }

    /** @return array<int, string> enabled gateway keys in display order */
    public static function availableGateways(): array
    {
        $gateways = [];
        if (RazorpayService::enabled()) {
            $gateways[] = 'razorpay';
        }
        if (CashfreeService::enabled()) {
            $gateways[] = 'cashfree';
        }
        if (PaytmService::enabled()) {
            $gateways[] = 'paytm';
        }
        return $gateways;
    }

    /**
     * Creates a gateway order for the amount still due. The gateway is one of
     * razorpay, cashfree or paytm and must be enabled for this hotel.
     *
     * @return array<string, mixed>
     */
    public static function createOnlineOrder(int $bookingId, string $kind = 'full', string $gateway = '', string $accessToken = ''): array
    {
        $booking = Booking::find($bookingId);
        if (!$booking) {
            throw new ValidationException('Booking not found.');
        }
        if (!in_array($booking['status'], [
            BookingStatus::AWAITING_FULL_PAYMENT,
            BookingStatus::AWAITING_ADVANCE_PAYMENT,
            BookingStatus::CONFIRMED,
            BookingStatus::PARTIALLY_PAID,
            BookingStatus::BALANCE_DUE,
            BookingStatus::PAYMENT_PROCESSING,
        ], true)) {
            throw new ValidationException('This booking is not awaiting an online payment.');
        }
        $enabledGateways = self::availableGateways();
        if ($enabledGateways === []) {
            throw new ValidationException('Online payment is not available. Please choose pay at hotel or contact the hotel.');
        }
        $gateway = strtolower(trim($gateway));
        if ($gateway === '' || !in_array($gateway, $enabledGateways, true)) {
            $gateway = $enabledGateways[0];
        }

        $due = (float) $booking['balance_amount'];
        if ($booking['status'] === BookingStatus::AWAITING_ADVANCE_PAYMENT) {
            $due = (float) $booking['advance_amount'];
        }
        $due = min($due, (float) $booking['total_amount'] - (float) $booking['paid_amount']);
        if ($due <= 0) {
            throw new ValidationException('Nothing is payable on this booking.');
        }

        // One order maps to one payment attempt: a failed or cancelled attempt
        // cannot reuse its order id. Older pending rows are closed and a fresh
        // order is created for every press of Pay.
        DB::run(
            "UPDATE payments SET status = 'failed', notes = 'Superseded by a new payment attempt'
             WHERE booking_id = ? AND status = 'created' AND razorpay_order_id IS NOT NULL",
            [$bookingId]
        );

        $reference = (string) ($booking['booking_number'] ?: $booking['request_reference']);
        $base = (string) preg_replace('/[^A-Za-z0-9_-]/', '', $reference);
        if ($base === '') {
            $base = 'NXB' . $bookingId;
        }
        // Cashfree allows up to 45 characters (letters, digits, _ and -).
        $orderId = substr($base, 0, 24) . '-' . time() . '-' . strtoupper(bin2hex(random_bytes(2)));
        $notes = [
            'booking_reference' => $reference,
            'guest' => (string) $booking['guest_name'],
        ];
        $returnBase = url('pay/' . $booking['request_reference'] . '/return');
        $tokenQuery = $accessToken !== '' ? '&t=' . rawurlencode($accessToken) : '';
        $hotelName = \App\Core\App::hotel()['name'] ?? 'Hotel';
        $checkout = [];

        if ($gateway === 'cashfree') {
            $returnUrl = $returnBase . '?gateway=cashfree&order_id={order_id}' . $tokenQuery;
            $order = CashfreeService::createOrder($due, $orderId, self::customer($booking), $returnUrl, ['description' => 'Booking ' . $reference]);
            $gatewayOrderId = (string) ($order['order_id'] ?? $orderId);
            $sessionId = (string) ($order['payment_session_id'] ?? '');
            if ($gatewayOrderId === '' || $sessionId === '') {
                throw new \App\Support\GatewayException('Cashfree did not return a payment session.');
            }
            $checkout = [
                'gateway' => 'cashfree',
                'mode' => CashfreeService::sdkMode(),
                'order_id' => $gatewayOrderId,
                'payment_session_id' => $sessionId,
                'name' => $hotelName,
                'description' => 'Booking ' . $reference,
                'amount' => number_format($due, 2, '.', ''),
                'currency' => strtoupper((string) $booking['currency']),
            ];
            $note = 'Cashfree order created';
        } elseif ($gateway === 'paytm') {
            $callbackUrl = $returnBase . '?gateway=paytm' . $tokenQuery;
            $order = PaytmService::createTransaction($due, $orderId, self::customer($booking), $callbackUrl);
            $gatewayOrderId = (string) ($order['order_id'] ?? $orderId);
            $checkout = [
                'gateway' => 'paytm',
                'mid' => PaytmService::merchantId(),
                'host' => PaytmService::host(),
                'mode' => PaytmService::testMode() ? 'test' : 'live',
                'order_id' => $gatewayOrderId,
                'txn_token' => (string) ($order['txn_token'] ?? ''),
                'amount' => number_format($due, 2, '.', ''),
                'name' => $hotelName,
            ];
            $note = 'Paytm order created';
        } else {
            $order = RazorpayService::createOrder($due, $orderId, $notes);
            $gatewayOrderId = (string) ($order['id'] ?? '');
            $checkout = [
                'gateway' => 'razorpay',
                'key_id' => RazorpayService::keyId(),
                'order_id' => $gatewayOrderId,
                'amount' => (int) round($due * 100),
                'currency' => $booking['currency'],
                'name' => $hotelName,
                'description' => 'Booking ' . $reference,
                'prefill' => self::prefill($booking),
                'notes' => ['booking_reference' => $reference],
            ];
            $note = 'Razorpay order created';
        }

        $paymentId = DB::insert('payments', [
            'booking_id' => $bookingId,
            'gateway' => $gateway,
            'method' => $gateway,
            'amount' => $due,
            'currency' => $booking['currency'],
            'status' => 'created',
            'razorpay_order_id' => $gatewayOrderId !== '' ? $gatewayOrderId : null,
            'payment_kind' => $kind === 'advance' ? 'advance' : ($kind === 'balance' ? 'balance' : 'full'),
            'notes' => $note,
        ]);
        Logger::activity('payment.order_created', 'booking', $bookingId, ['amount' => $due, 'gateway' => $gateway]);

        $checkout['payment_id'] = $paymentId;
        return $checkout;
    }

    /** @return array<string, mixed> */
    private static function customer(array $booking): array
    {
        return [
            'id' => (int) ($booking['id'] ?? 0),
            'name' => (string) ($booking['guest_name'] ?? 'Guest'),
            'email' => (string) ($booking['guest_email'] ?? ''),
            'phone' => (string) ($booking['guest_phone'] ?? ''),
        ];
    }

    /**
     * Razorpay's checkout validates the prefilled fields itself and refuses to
     * open with "Invalid contact" when the number is written the way guests
     * type it ("+91 98765 43210", "(0) 98765-43210"). Send digits only and
     * leave the field out when it is too short to be a real number, so the
     * guest can type it in the Razorpay window instead.
     */
    public static function razorpayContact(string $phone): string
    {
        $digits = (string) preg_replace('/\D+/', '', $phone);
        $international = str_starts_with(trim($phone), '+');
        if (!$international) {
            // National trunk prefix and the 00 dialling prefix are not part of
            // the number Razorpay wants.
            $digits = ltrim($digits, '0');
        }
        if (strlen($digits) < 10) {
            return '';
        }
        if (strlen($digits) > 15) {
            $digits = substr($digits, -15);
        }
        return ($international ? '+' : '') . $digits;
    }

    /**
     * @return array<string, mixed>
     */
    private static function prefill(array $booking): array
    {
        $prefill = ['name' => (string) $booking['guest_name']];
        $email = strtolower(trim((string) $booking['guest_email']));
        if (filter_var($email, FILTER_VALIDATE_EMAIL)) {
            $prefill['email'] = $email;
        }
        $contact = self::razorpayContact((string) $booking['guest_phone']);
        if ($contact !== '') {
            $prefill['contact'] = $contact;
        }
        return $prefill;
    }

    /**
     * Verifies a gateway payment server-side. Idempotent: replaying the same
     * payment returns the already-recorded receipt. For Cashfree and Paytm the
     * final status is read from the gateway API, never trusted from the browser.
     *
     * @return array{ok: bool, booking?: array<string, mixed>, error?: string}
     */
    public static function verifyOnlinePayment(int $bookingId, string $orderId, string $paymentId, string $signature, string $gateway = 'razorpay'): array
    {
        $gateway = strtolower(trim($gateway));
        if (!in_array($gateway, ['razorpay', 'cashfree', 'paytm'], true)) {
            return ['ok' => false, 'error' => 'Unsupported payment gateway.'];
        }
        $booking = Booking::find($bookingId);
        if (!$booking) {
            return ['ok' => false, 'error' => 'Booking not found.'];
        }
        $payment = DB::fetch(
            'SELECT * FROM payments WHERE booking_id = ? AND razorpay_order_id = ? AND gateway = ? ORDER BY id DESC LIMIT 1',
            [$bookingId, $orderId, $gateway]
        );
        if (!$payment) {
            return ['ok' => false, 'error' => 'Payment order not found for this booking.'];
        }
        if ($payment['status'] === 'paid') {
            return ['ok' => true, 'booking' => $booking];
        }

        if ($gateway === 'razorpay') {
            if (!RazorpayService::verifyCheckoutSignature($orderId, $paymentId, $signature)) {
                Logger::security('razorpay_bad_signature', $booking['guest_email'], (new \App\Core\Request())->ip(), 'order ' . $orderId);
                // Do not mark the row failed: a forged or malformed callback from
                // someone holding the booking link must not block the genuine
                // payment. The webhook or reconciliation decides the outcome.
                return ['ok' => false, 'error' => 'Payment could not be verified.'];
            }
            $payment['razorpay_payment_id'] = $paymentId;
            $details = RazorpayService::verifyPaymentForBooking($payment, $booking);
            $gatewayPaymentId = $paymentId;
        } elseif ($gateway === 'cashfree') {
            $details = CashfreeService::verifyPaymentForBooking($payment);
            $gatewayPaymentId = $orderId;
        } else {
            $details = PaytmService::verifyPaymentForBooking($payment);
            $gatewayPaymentId = (string) ($details['payment']['txnId'] ?? $orderId);
        }

        if (!$details['ok']) {
            // A network problem is not a failed payment: keep the row open so
            // the gateway webhook or reconciliation can still settle it. Only a
            // definitive mismatch is marked failed.
            $reason = (string) ($details['error'] ?? 'Verification failed');
            $transient = stripos($reason, 'Could not reach') !== false || stripos($reason, 'Unexpected response') !== false;
            if (!$transient) {
                self::markFailed((int) $payment['id'], $reason);
            }
            Logger::warning('Online payment verification incomplete', ['payment' => (int) $payment['id'], 'gateway' => $gateway, 'reason' => $reason, 'transient' => $transient]);
            $label = ucfirst($gateway);
            return [
                'ok' => false,
                'error' => $transient
                    ? $label . ' could not be reached to confirm this payment. If money was debited your booking will update automatically within a few minutes — please do not pay again.'
                    : 'Payment verification failed. Please contact the hotel with your payment reference.',
            ];
        }

        self::markPaid($payment, $gatewayPaymentId, $gateway === 'razorpay' ? $signature : null);
        $booking = BookingService::applySuccessfulPayment($bookingId, $gatewayPaymentId, 'gateway');
        return ['ok' => true, 'booking' => $booking];
    }

    /** Marks a created payment row paid once, with a receipt number. */
    public static function markPaid(array $payment, string $gatewayPaymentId, ?string $signature = null): void
    {
        $receipt = self::receiptNumber();
        DB::transaction(function () use ($payment, $gatewayPaymentId, $signature, $receipt) {
            DB::run(
                "UPDATE payments SET status = 'paid', razorpay_payment_id = ?, razorpay_signature = ?,
                 receipt_number = COALESCE(receipt_number, ?), paid_at = UTC_TIMESTAMP(), updated_at = UTC_TIMESTAMP()
                 WHERE id = ? AND status <> 'paid'",
                [$gatewayPaymentId, $signature, $receipt, $payment['id']]
            );
        });
    }

    public static function markFailed(int $paymentId, string $error): void
    {
        DB::run("UPDATE payments SET status = 'failed', notes = ? WHERE id = ? AND status = 'created'", [mb_substr($error, 0, 400), $paymentId]);
        Logger::warning('Payment marked failed', ['payment' => $paymentId, 'error' => $error]);
    }

    public static function receiptNumber(): string
    {
        $year = gmdate('Y');
        DB::run(
            'INSERT INTO number_sequences (scope, period, last_number) VALUES (?, ?, 0) ON DUPLICATE KEY UPDATE last_number = last_number',
            ['receipt', $year]
        );
        DB::run(
            'UPDATE number_sequences SET last_number = LAST_INSERT_ID(last_number + 1) WHERE scope = ? AND period = ?',
            ['receipt', $year]
        );
        $next = (int) DB::value('SELECT LAST_INSERT_ID()');
        return sprintf('NXR-%s-%06d', $year, max(1, $next));
    }

    /**
     * Records a payment taken by hotel staff outside the gateway.
     */
    public static function recordManual(int $bookingId, array $input, string $actor): array
    {
        $booking = Booking::find($bookingId);
        if (!$booking) {
            throw new ValidationException('Booking not found.');
        }
        $amount = round((float) ($input['amount'] ?? 0), 2);
        $method = (string) ($input['method'] ?? 'cash');
        $allowed = ['cash', 'upi', 'bank_transfer', 'card_terminal', 'cheque', 'other'];
        if ($amount <= 0) {
            throw new ValidationException('Enter the amount received.');
        }
        if (!in_array($method, $allowed, true)) {
            throw new ValidationException('Choose a valid payment method.');
        }
        $reference = trim((string) ($input['transaction_ref'] ?? ''));
        if (in_array($method, ['upi', 'bank_transfer', 'card_terminal', 'cheque'], true) && $reference === '') {
            throw new ValidationException('A transaction reference is required for ' . str_replace('_', ' ', $method) . ' payments.');
        }
        if ($reference !== '') {
            $duplicate = DB::value(
                "SELECT id FROM payments WHERE booking_id = ? AND transaction_ref = ? AND status = 'paid'",
                [$bookingId, $reference]
            );
            if ($duplicate) {
                throw new ValidationException('That transaction reference is already recorded for this booking.');
            }
        }
        $paidAt = trim((string) ($input['paid_at'] ?? ''));
        $paidAtUtc = $paidAt !== ''
            ? \App\Core\App::toUtc(date('Y-m-d H:i:s', strtotime($paidAt)))
            : gmdate('Y-m-d H:i:s');

        $receipt = self::receiptNumber();
        $paymentId = DB::insert('payments', [
            'booking_id' => $bookingId,
            'receipt_number' => $receipt,
            'gateway' => 'manual',
            'method' => $method,
            'amount' => $amount,
            'currency' => $booking['currency'],
            'status' => 'paid',
            'transaction_ref' => $reference !== '' ? mb_substr($reference, 0, 190) : null,
            'payment_kind' => (float) $booking['paid_amount'] <= 0 ? 'advance' : 'balance',
            'notes' => trim((string) ($input['notes'] ?? '')) ?: null,
            'recorded_by' => mb_substr($actor, 0, 120),
            'paid_at' => $paidAtUtc,
        ]);

        $booking = BookingService::recalculatePayments($bookingId);
        $status = (string) $booking['status'];

        if (BookingStatus::isConfirmed($status)) {
            $target = (float) $booking['balance_amount'] <= 0.009 ? BookingStatus::PAID : BookingStatus::PARTIALLY_PAID;
            $booking = BookingService::transition($booking, $target, 'staff', $actor, 'Direct ' . $method . ' payment recorded.');
        } elseif ($status === BookingStatus::PENDING_HOTEL_CONFIRMATION && (float) $booking['paid_amount'] > 0) {
            // Staff recording an advance on a request is an instruction to move
            // the request forward; the PMS still owns final confirmation.
            $booking = BookingService::transition($booking, BookingStatus::PENDING_PMS, 'staff', $actor, 'Advance recorded at the hotel.');
            PmsService::queueReservationRequest($booking);
        }

        PmsService::queue('payment.record', [
            'booking_id' => $bookingId,
            'booking_number' => $booking['booking_number'],
            'pms_reservation_id' => $booking['pms_reservation_id'],
            'amount' => $amount,
            'method' => $method,
            'reference' => $reference,
            'paid_at' => $paidAtUtc,
            'paid_amount' => (float) $booking['paid_amount'],
            'total_amount' => (float) $booking['total_amount'],
            'balance_amount' => (float) $booking['balance_amount'],
            'room_total' => (float) ($booking['room_total'] ?? 0),
            'original_room_total' => isset($booking['original_room_total']) && $booking['original_room_total'] !== null ? (float) $booking['original_room_total'] : null,
            'website_price_adjustment' => (float) ($booking['website_price_adjustment'] ?? 0),
            'discount_total' => (float) ($booking['discount_total'] ?? 0),
            'tax_total' => (float) ($booking['tax_total'] ?? 0),
        ], 'booking', $bookingId, 'payment.record:' . $paymentId);

        Logger::activity('payment.manual_recorded', 'booking', $bookingId, [
            'amount' => $amount,
            'method' => $method,
            'receipt' => $receipt,
        ]);

        MailService::queue('payment_received_manual', $booking['guest_email'], ['booking_id' => $bookingId, 'payment_id' => $paymentId]);

        return ['booking' => $booking, 'payment_id' => $paymentId, 'receipt' => $receipt];
    }

    /**
     * Maps a Nexuzy PMS payment method onto this site's own list. The PMS uses
     * cash/card/upi/bank_transfer/netbanking; the website stores card_terminal.
     * An unknown or missing method becomes `other` — never `cash`, because that
     * mislabelled UPI and card advances recorded by the hotel.
     */
    public static function methodFromPms(?string $method): string
    {
        $map = [
            'cash' => 'cash',
            'upi' => 'upi',
            'gpay' => 'upi',
            'google_pay' => 'upi',
            'phonepe' => 'upi',
            'paytm' => 'upi',
            'bank_transfer' => 'bank_transfer',
            'netbanking' => 'bank_transfer',
            'neft' => 'bank_transfer',
            'imps' => 'bank_transfer',
            'rtgs' => 'bank_transfer',
            'card' => 'card_terminal',
            'card_terminal' => 'card_terminal',
            'credit_card' => 'card_terminal',
            'debit_card' => 'card_terminal',
            'cheque' => 'cheque',
            'razorpay' => 'upi',
            'other' => 'other',
        ];
        // Unknown is not cash. Guessing cash is what made a UPI advance show
        // as a cash payment recorded by the hotel.
        return $map[strtolower(trim((string) $method))] ?? 'other';
    }

    /**
     * Applies a payment recorded inside the PMS (the hotel's system of record).
     */
    public static function recordPmsPayment(int $bookingId, array $payload): void
    {
        $pmsReference = (string) ($payload['reference'] ?? $payload['receipt_number'] ?? 'pms');
        $resolvedMethod = self::methodFromPms($payload['method'] ?? $payload['advance_method'] ?? null);
        $existing = DB::fetch(
            "SELECT id, method, notes FROM payments WHERE booking_id = ? AND transaction_ref = ? AND gateway = 'manual'",
            [$bookingId, $pmsReference]
        );
        if ($existing) {
            // A later sync can carry the real payment method after the payment
            // row was first written with a placeholder. Correct it in place.
            $current = (string) ($existing['method'] ?? '');
            if ($resolvedMethod !== 'other' && in_array($current, ['cash', 'other', ''], true)) {
                DB::run('UPDATE payments SET method = ?, updated_at = UTC_TIMESTAMP() WHERE id = ?', [$resolvedMethod, $existing['id']]);
            }
            // Keep the booking totals in step with an already recorded PMS
            // advance, so guest pages and documents never show a stale balance.
            BookingService::recalculatePayments($bookingId);
            return;
        }
        $booking = Booking::find($bookingId);
        if (!$booking) {
            return;
        }
        $amount = round((float) ($payload['amount'] ?? 0), 2);
        if ($amount <= 0) {
            return;
        }
        DB::insert('payments', [
            'booking_id' => $bookingId,
            'receipt_number' => self::receiptNumber(),
            'gateway' => 'manual',
            'method' => $resolvedMethod,
            'amount' => $amount,
            'currency' => $booking['currency'],
            'status' => 'paid',
            'transaction_ref' => mb_substr($pmsReference, 0, 190),
            'payment_kind' => (float) $booking['paid_amount'] <= 0 ? 'advance' : 'balance',
            'notes' => 'Recorded in Nexuzy PMS',
            'recorded_by' => 'nexuzy-pms',
            'paid_at' => isset($payload['paid_at']) ? BookingService::utcFromIso((string) $payload['paid_at']) : gmdate('Y-m-d H:i:s'),
        ]);

        $booking = BookingService::recalculatePayments($bookingId);
        if (BookingStatus::isConfirmed((string) $booking['status'])) {
            $target = (float) $booking['balance_amount'] <= 0.009 ? BookingStatus::PAID : BookingStatus::PARTIALLY_PAID;
            BookingService::transition($booking, $target, 'pms', $payload['pms_reservation_id'] ?? null, 'Payment recorded in Nexuzy PMS.');
        }
        $recentPaymentMail = (int) DB::value(
            "SELECT COUNT(*) FROM email_logs WHERE booking_id = ? AND template = 'payment_received_manual' AND status IN ('queued', 'sent') AND created_at >= DATE_SUB(UTC_TIMESTAMP(), INTERVAL 5 MINUTE)",
            [$bookingId]
        );
        if ($recentPaymentMail === 0) {
            MailService::queue('payment_received_manual', $booking['guest_email'], ['booking_id' => $bookingId]);
        }
    }

    /** @return array<string, mixed>|null */
    public static function forBooking(int $bookingId): ?array
    {
        return DB::fetch('SELECT * FROM payments WHERE booking_id = ? ORDER BY id DESC LIMIT 1', [$bookingId]);
    }

    /**
     * Reconciles created payments against the enabled gateway. Run by cron.
     */
    public static function reconcile(int $limit = 25): int
    {
        if (!self::onlineEnabled()) {
            return 0;
        }
        $rows = DB::fetchAll(
            "SELECT p.*, b.id AS b_id FROM payments p JOIN bookings b ON b.id = p.booking_id
             WHERE p.status = 'created' AND p.razorpay_order_id IS NOT NULL
               AND p.gateway IN ('razorpay','cashfree','paytm')
               AND p.created_at > DATE_SUB(UTC_TIMESTAMP(), INTERVAL 2 DAY)
             ORDER BY p.id ASC LIMIT " . max(1, min(50, $limit))
        );
        $reconciled = 0;
        foreach ($rows as $payment) {
            $gateway = (string) ($payment['gateway'] ?? 'razorpay');
            try {
                $gatewayPaymentId = '';
                if ($gateway === 'razorpay') {
                    if (!RazorpayService::enabled()) {
                        continue;
                    }
                    $orderPayments = RazorpayService::request('GET', '/orders/' . rawurlencode((string) $payment['razorpay_order_id']) . '/payments');
                    foreach ((array) ($orderPayments['items'] ?? []) as $item) {
                        if (($item['status'] ?? '') === 'captured' && (int) ($item['amount'] ?? 0) === (int) round((float) $payment['amount'] * 100)) {
                            $gatewayPaymentId = (string) $item['id'];
                            break;
                        }
                    }
                } elseif ($gateway === 'cashfree') {
                    if (!CashfreeService::enabled()) {
                        continue;
                    }
                    $details = CashfreeService::verifyPaymentForBooking($payment);
                    if ($details['ok']) {
                        $gatewayPaymentId = (string) $payment['razorpay_order_id'];
                    }
                } elseif ($gateway === 'paytm') {
                    if (!PaytmService::enabled()) {
                        continue;
                    }
                    $details = PaytmService::verifyPaymentForBooking($payment);
                    if ($details['ok']) {
                        $gatewayPaymentId = (string) ($details['payment']['txnId'] ?? $payment['razorpay_order_id']);
                    }
                }
                if ($gatewayPaymentId !== '') {
                    self::markPaid($payment, $gatewayPaymentId, null);
                    BookingService::applySuccessfulPayment((int) $payment['booking_id'], $gatewayPaymentId, 'reconciliation');
                    $reconciled++;
                }
            } catch (\Throwable $e) {
                Logger::warning('Payment reconciliation failed', ['payment' => $payment['id'], 'gateway' => $gateway, 'error' => $e->getMessage()]);
            }
        }
        return $reconciled;
    }
}
