<?php

declare(strict_types=1);

namespace App\Services;

use App\Core\Crypto;
use App\Core\Logger;
use App\Core\Settings;

/**
 * Razorpay integration using the REST API directly over cURL, so the release
 * ZIP needs no Composer dependency. Every hotel uses its own Razorpay account.
 */
final class RazorpayService
{
    public static function enabled(): bool
    {
        return Settings::bool('razorpay_enabled', false)
            && self::keyId() !== ''
            && self::keySecret() !== '';
    }

    public static function testMode(): bool
    {
        return Settings::get('razorpay_mode', 'test') === 'test';
    }

    public static function keyId(): string
    {
        return (string) Settings::get('razorpay_key_id', '');
    }

    public static function keySecret(): string
    {
        $encrypted = (string) Settings::get('razorpay_key_secret', '');
        if ($encrypted === '') {
            return '';
        }
        $decoded = Crypto::decrypt($encrypted);
        return $decoded ?? '';
    }

    public static function keySecretIsStored(): bool
    {
        return (string) Settings::get('razorpay_key_secret', '') !== '';
    }

    public static function webhookSecretIsStored(): bool
    {
        return (string) Settings::get('razorpay_webhook_secret', '') !== '';
    }

    public static function publicConfig(): array
    {
        return [
            'enabled' => self::enabled(),
            'key_id' => self::keyId(),
            'name' => \App\Core\App::hotel()['name'] ?? 'Hotel',
            'currency' => (string) Settings::get('currency_code', 'INR'),
            'theme' => '#0f766e',
        ];
    }

    public static function createOrder(float $amount, string $receipt, array $notes = []): array
    {
        if (!self::enabled()) {
            throw new \RuntimeException('Online payment is not configured for this hotel.');
        }
        $paise = (int) round($amount * 100);
        if ($paise < 100) {
            throw new \RuntimeException('The payable amount is too small for an online payment.');
        }
        $payload = [
            'amount' => $paise,
            'currency' => (string) Settings::get('currency_code', 'INR'),
            'receipt' => mb_substr($receipt, 0, 40),
            'payment_capture' => 1,
            'notes' => array_map(static fn ($v) => mb_substr((string) $v, 0, 240), $notes),
        ];
        return self::request('POST', '/orders', $payload);
    }

    public static function fetchPayment(string $paymentId): array
    {
        return self::request('GET', '/payments/' . rawurlencode($paymentId));
    }

    public static function refund(string $paymentId, float $amount, array $notes = []): array
    {
        return self::request('POST', '/payments/' . rawurlencode($paymentId) . '/refund', [
            'amount' => (int) round($amount * 100),
            'notes' => array_map(static fn ($v) => mb_substr((string) $v, 0, 240), $notes),
            'speed' => 'normal',
        ]);
    }

    public static function verifyCheckoutSignature(string $orderId, string $paymentId, string $signature): bool
    {
        $secret = self::keySecret();
        if ($secret === '') {
            return false;
        }
        $expected = hash_hmac('sha256', $orderId . '|' . $paymentId, $secret);
        return hash_equals($expected, $signature);
    }

    public static function verifyWebhook(string $rawBody, string $signature): bool
    {
        $encrypted = (string) Settings::get('razorpay_webhook_secret', '');
        if ($encrypted === '') {
            // Fall back to the API secret only when a webhook secret was never
            // configured, which is how Razorpay's dashboard often starts.
            $secret = self::keySecret();
        } else {
            $secret = Crypto::decrypt($encrypted) ?: '';
        }
        if ($secret === '' || $signature === '') {
            return false;
        }
        return hash_equals(hash_hmac('sha256', $rawBody, $secret), $signature);
    }

    /**
     * @return array<string, mixed>
     */
    public static function request(string $method, string $path, ?array $body = null): array
    {
        $url = 'https://api.razorpay.com/v1' . $path;
        $ch = curl_init($url);
        $headers = ['Content-Type: application/json'];
        curl_setopt_array($ch, [
            CURLOPT_RETURNTRANSFER => true,
            CURLOPT_USERPWD => self::keyId() . ':' . self::keySecret(),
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
            Logger::error('Razorpay request failed', ['path' => $path, 'error' => $error]);
            throw new \RuntimeException('Could not reach Razorpay. Please try again.');
        }

        $decoded = json_decode((string) $response, true);
        if (!is_array($decoded)) {
            throw new \RuntimeException('Unexpected response from Razorpay.');
        }
        if ($status >= 400) {
            $message = $decoded['error']['description'] ?? 'Razorpay rejected the request.';
            Logger::error('Razorpay API error', ['path' => $path, 'status' => $status, 'message' => $message]);
            throw new \RuntimeException((string) $message);
        }
        return $decoded;
    }

    /**
     * Verifies a completed payment with Razorpay itself: the amount, currency
     * and captured status all have to match the booking before it is trusted.
     *
     * @return array{ok: bool, payment?: array<string, mixed>, error?: string}
     */
    public static function verifyPaymentForBooking(array $paymentRow, array $booking): array
    {
        if (!$paymentRow['razorpay_payment_id']) {
            return ['ok' => false, 'error' => 'Missing payment reference.'];
        }
        try {
            $payment = self::fetchPayment((string) $paymentRow['razorpay_payment_id']);
        } catch (\Throwable $e) {
            return ['ok' => false, 'error' => $e->getMessage()];
        }
        $expected = (int) round((float) $paymentRow['amount'] * 100);
        if ((int) ($payment['amount'] ?? 0) !== $expected) {
            return ['ok' => false, 'error' => 'Payment amount does not match the order.'];
        }
        $currency = strtoupper((string) ($payment['currency'] ?? ''));
        if ($currency !== strtoupper((string) $paymentRow['currency'])) {
            return ['ok' => false, 'error' => 'Payment currency does not match the order.'];
        }
        if (($payment['status'] ?? '') !== 'captured' && ($payment['status'] ?? '') !== 'authorized') {
            return ['ok' => false, 'error' => 'Payment has not been captured.'];
        }
        if (($payment['order_id'] ?? '') !== (string) $paymentRow['razorpay_order_id']) {
            return ['ok' => false, 'error' => 'Payment does not belong to this order.'];
        }
        return ['ok' => true, 'payment' => $payment];
    }
}
