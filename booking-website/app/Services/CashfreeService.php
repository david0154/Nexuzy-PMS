<?php

declare(strict_types=1);

namespace App\Services;

use App\Core\Crypto;
use App\Core\Logger;
use App\Core\Settings;
use App\Support\GatewayException;

/**
 * Cashfree Payments (PG) integration using the REST API directly over cURL.
 *
 * Every hotel uses its own Cashfree account. The secret key is stored encrypted
 * and is never sent to the browser. A payment is accepted only after the server
 * reads the order status from Cashfree and confirms the amount and currency.
 */
final class CashfreeService
{
    private const API_VERSION = '2025-01-01';

    public static function enabled(): bool
    {
        return Settings::bool('cashfree_enabled', false)
            && self::clientId() !== ''
            && self::secretKey() !== '';
    }

    public static function testMode(): bool
    {
        return Settings::get('cashfree_mode', 'test') === 'test';
    }

    public static function clientId(): string
    {
        return trim((string) Settings::get('cashfree_client_id', ''), " \t\n\r\0\x0B\"'");
    }

    public static function secretKey(): string
    {
        $encrypted = (string) Settings::get('cashfree_secret_key', '');
        if ($encrypted === '') {
            return '';
        }
        $decoded = Crypto::decrypt($encrypted);
        return $decoded === null ? '' : trim($decoded);
    }

    public static function secretKeyIsStored(): bool
    {
        return (string) Settings::get('cashfree_secret_key', '') !== '';
    }

    /** Sandbox or production API host. */
    public static function baseUrl(): string
    {
        return self::testMode()
            ? 'https://sandbox.cashfree.com/pg'
            : 'https://api.cashfree.com/pg';
    }

    /** SDK mode value: "sandbox" or "production". */
    public static function sdkMode(): string
    {
        return self::testMode() ? 'sandbox' : 'production';
    }

    /**
     * The mode a Cashfree client ID belongs to, read from its prefix.
     */
    public static function keyMode(): string
    {
        $key = strtoupper(self::clientId());
        if ($key === '') {
            return 'unknown';
        }
        if (str_starts_with($key, 'TEST')) {
            return 'test';
        }
        return 'live';
    }

    /**
     * Configuration mistakes that would make checkout fail or take real money
     * in the wrong mode. Empty when everything agrees.
     *
     * @return array<int, string>
     */
    public static function configProblems(): array
    {
        if (self::clientId() === '') {
            return [];
        }
        $keyMode = self::keyMode();
        $selected = self::testMode() ? 'test' : 'live';
        if ($keyMode !== $selected) {
            return [$keyMode === 'live'
                ? 'Live Cashfree keys are saved while the site is set to Test mode: guests would be charged real money. Switch the mode to Live, or paste your sandbox keys.'
                : 'Test Cashfree keys are saved while the site is set to Live mode: real payments will be refused. Switch the mode to Test, or paste your live keys.'];
        }
        return [];
    }

    /** @return array<string, mixed> */
    public static function publicConfig(): array
    {
        return [
            'enabled' => self::enabled(),
            'mode' => self::sdkMode(),
            'test_mode' => self::testMode(),
        ];
    }

    /**
     * Creates a Cashfree order and returns the payment_session_id plus order id.
     *
     * @param array<string, mixed> $customer
     * @param array<string, mixed> $notes
     * @return array<string, mixed>
     */
    public static function createOrder(float $amount, string $orderId, array $customer, string $returnUrl, array $notes = []): array
    {
        if (!self::enabled()) {
            throw new GatewayException('Cashfree is not configured for this hotel.');
        }
        $amount = round($amount, 2);
        if ($amount < 1.00) {
            throw new GatewayException('The payable amount is too small for an online payment.');
        }
        $phone = (string) preg_replace('/\D+/', '', (string) ($customer['phone'] ?? ''));
        if (!$phone) {
            $phone = '9999999999';
        }
        $email = trim((string) ($customer['email'] ?? ''));
        if (!filter_var($email, FILTER_VALIDATE_EMAIL)) {
            $email = 'guest@example.com';
        }
        $payload = [
            'order_id' => $orderId,
            'order_amount' => $amount,
            'order_currency' => strtoupper((string) Settings::get('currency_code', 'INR')),
            'customer_details' => [
                'customer_id' => 'guest_' . substr(hash('sha256', (string) ($customer['id'] ?? $orderId)), 0, 16),
                'customer_name' => mb_substr(trim((string) ($customer['name'] ?? 'Guest')) ?: 'Guest', 0, 60),
                'customer_email' => $email,
                'customer_phone' => mb_substr($phone, -12),
            ],
            'order_meta' => [
                'return_url' => $returnUrl,
            ],
            'order_note' => mb_substr((string) ($notes['description'] ?? 'Hotel booking'), 0, 200),
        ];
        return self::request('POST', '/orders', $payload);
    }

    /** @return array<string, mixed> */
    public static function fetchOrder(string $orderId): array
    {
        return self::request('GET', '/orders/' . rawurlencode($orderId));
    }

    /**
     * Confirms with Cashfree that an order is paid and matches the booking.
     *
     * @param array<string, mixed> $paymentRow
     * @return array{ok: bool, payment?: array<string, mixed>, error?: string}
     */
    public static function verifyPaymentForBooking(array $paymentRow): array
    {
        $orderId = (string) ($paymentRow['razorpay_order_id'] ?? '');
        if ($orderId === '') {
            return ['ok' => false, 'error' => 'Missing Cashfree order reference.'];
        }
        try {
            $order = self::fetchOrder($orderId);
        } catch (\Throwable $e) {
            return ['ok' => false, 'error' => $e->getMessage()];
        }
        $status = strtoupper((string) ($order['order_status'] ?? ''));
        if ($status !== 'PAID') {
            return ['ok' => false, 'error' => 'Cashfree has not confirmed this payment yet (status: ' . ($status !== '' ? $status : 'unknown') . ').'];
        }
        $expected = round((float) $paymentRow['amount'], 2);
        if (round((float) ($order['order_amount'] ?? 0), 2) !== $expected) {
            return ['ok' => false, 'error' => 'Payment amount does not match the order.'];
        }
        $currency = strtoupper((string) ($order['order_currency'] ?? ''));
        if ($currency !== '' && $currency !== strtoupper((string) $paymentRow['currency'])) {
            return ['ok' => false, 'error' => 'Payment currency does not match the order.'];
        }
        if ((string) ($order['order_id'] ?? '') !== $orderId) {
            return ['ok' => false, 'error' => 'Payment does not belong to this order.'];
        }
        return ['ok' => true, 'payment' => $order];
    }

    /**
     * Refunds a paid Cashfree order. The refund is accepted by Cashfree and its
     * reference is stored against the local refund row.
     *
     * @return array<string, mixed>
     */
    public static function refund(string $orderId, string $refundId, float $amount, string $note = ''): array
    {
        if (!self::enabled()) {
            throw new GatewayException('Cashfree is not enabled.');
        }
        $amount = round($amount, 2);
        if ($amount <= 0) {
            throw new GatewayException('The refund amount is too small.');
        }
        return self::request('POST', '/orders/' . rawurlencode($orderId) . '/refunds', [
            'refund_id' => mb_substr($refundId, 0, 40),
            'refund_amount' => $amount,
            'refund_note' => mb_substr($note, 0, 200),
        ]);
    }

    /**
     * Cashfree signs webhooks with the secret key:
     * base64(HMAC-SHA256(timestamp + rawBody, secret)).
     */
    public static function verifyWebhook(string $rawBody, string $signature, string $timestamp): bool
    {
        $secret = self::secretKey();
        if ($secret === '' || $signature === '' || $timestamp === '') {
            return false;
        }
        $expected = base64_encode(hash_hmac('sha256', $timestamp . $rawBody, $secret, true));
        return hash_equals($expected, $signature);
    }

    /**
     * @param array<string, mixed>|null $body
     * @return array<string, mixed>
     */
    public static function request(string $method, string $path, ?array $body = null): array
    {
        $url = self::baseUrl() . $path;
        $ch = curl_init($url);
        $headers = [
            'Content-Type: application/json',
            'Accept: application/json',
            'x-api-version: ' . self::API_VERSION,
            'x-client-id: ' . self::clientId(),
            'x-client-secret: ' . self::secretKey(),
            'x-request-id: nxb-' . bin2hex(random_bytes(8)),
        ];
        curl_setopt_array($ch, [
            CURLOPT_RETURNTRANSFER => true,
            CURLOPT_HTTPHEADER => $headers,
            CURLOPT_CONNECTTIMEOUT => 10,
            CURLOPT_TIMEOUT => 25,
            CURLOPT_SSL_VERIFYPEER => true,
            CURLOPT_SSL_VERIFYHOST => 2,
        ]);
        if ($method === 'POST') {
            curl_setopt($ch, CURLOPT_POST, true);
            curl_setopt($ch, CURLOPT_POSTFIELDS, (string) json_encode($body ?? []));
        }
        $response = curl_exec($ch);
        $status = (int) curl_getinfo($ch, CURLINFO_HTTP_CODE);
        $error = curl_error($ch);
        curl_close($ch);

        if ($response === false) {
            Logger::error('Cashfree request failed', ['path' => $path, 'error' => $error]);
            throw new GatewayException('Could not reach Cashfree. Please try again.');
        }

        $decoded = json_decode((string) $response, true);
        if (!is_array($decoded)) {
            throw new GatewayException('Unexpected response from Cashfree.');
        }
        if ($status >= 400) {
            $message = (string) ($decoded['message'] ?? ($decoded['error_description'] ?? 'Cashfree rejected the request.'));
            Logger::error('Cashfree API error', ['path' => $path, 'status' => $status, 'message' => $message]);
            if ($status === 401) {
                $message = 'Cashfree rejected these API keys (authentication failed). Check the Client ID and Client secret and the selected mode (' . self::keyMode() . ').';
            }
            throw new GatewayException($message);
        }
        return $decoded;
    }
}
