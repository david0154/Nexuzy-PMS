<?php

declare(strict_types=1);

namespace App\Services;

use App\Core\Crypto;
use App\Core\Logger;
use App\Core\Settings;
use App\Support\GatewayException;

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
        // A key pasted with a trailing space is refused by checkout.js as an
        // invalid key, so stored values are trimmed before they are used.
        $key = trim((string) Settings::get('razorpay_key_id', ''));
        // A key pasted with quotes around it is equally invalid to Razorpay.
        return trim($key, " \t\n\r\0\x0B\"'");
    }

    public static function keySecret(): string
    {
        $encrypted = (string) Settings::get('razorpay_key_secret', '');
        if ($encrypted === '') {
            return '';
        }
        $decoded = Crypto::decrypt($encrypted);
        return $decoded === null ? '' : trim($decoded);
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
            // Shown on the payment page, and so staff can see at a glance
            // whether a test key is in use.
            'test_mode' => self::testMode(),
            'key_mode' => self::keyMode(),
        ];
    }

    /**
     * The mode a Razorpay key belongs to, read from its prefix. The key itself
     * decides whether money moves; the "mode" setting only labels the site.
     */
    public static function keyMode(): string
    {
        $key = strtolower(trim(self::keyId()));
        if (str_starts_with($key, 'rzp_test_')) {
            return 'test';
        }
        if (str_starts_with($key, 'rzp_live_')) {
            return 'live';
        }
        return 'unknown';
    }

    /**
     * Configuration mistakes that would make checkout fail or silently take
     * real money. Empty when the keys and the selected mode agree.
     *
     * @return array<int, string>
     */
    public static function configProblems(): array
    {
        if (trim(self::keyId()) === '') {
            return [];
        }
        $keyMode = self::keyMode();
        if ($keyMode === 'unknown') {
            return ['The Razorpay Key ID does not look like an API key (it should start with rzp_test_ or rzp_live_). Copy it again from Razorpay → Account & Settings → API Keys.'];
        }
        $selected = self::testMode() ? 'test' : 'live';
        if ($keyMode === $selected) {
            return [];
        }
        return [$keyMode === 'live'
            ? 'Live keys are saved while the site is set to Test mode: guests would be charged real money. Switch the mode to Live, or paste your test keys.'
            : 'Test keys are saved while the site is set to Live mode: real payments will be refused by Razorpay. Switch the mode to Test, or paste your live keys.'];
    }

    public static function createOrder(float $amount, string $receipt, array $notes = []): array
    {
        if (!self::enabled()) {
            throw new GatewayException('Online payment is not configured for this hotel.');
        }
        $paise = (int) round($amount * 100);
        if ($paise < 100) {
            throw new GatewayException('The payable amount is too small for an online payment.');
        }
        // Razorpay's current Orders API accepts amount, currency, receipt and
        // notes. `payment_capture` was removed from the documented payload and
        // is no longer sent.
        $payload = [
            'amount' => $paise,
            'currency' => strtoupper((string) Settings::get('currency_code', 'INR')),
            'receipt' => mb_substr($receipt, 0, 40),
            'notes' => array_map(static fn ($v) => mb_substr((string) $v, 0, 240), (array) $notes),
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
        // Razorpay signs webhooks with the dedicated webhook secret, never with
        // the API key secret. Falling back would accept nothing valid anyway
        // and hides a missing configuration, so a dedicated secret is required.
        $encrypted = (string) Settings::get('razorpay_webhook_secret', '');
        $secret = $encrypted === '' ? '' : (Crypto::decrypt($encrypted) ?: '');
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
            throw new GatewayException('Could not reach Razorpay. Please try again.');
        }

        $decoded = json_decode((string) $response, true);
        if (!is_array($decoded)) {
            throw new GatewayException('Unexpected response from Razorpay.');
        }
        if ($status >= 400) {
            $message = (string) ($decoded['error']['description'] ?? 'Razorpay rejected the request.');
            $code = (string) ($decoded['error']['code'] ?? '');
            Logger::error('Razorpay API error', ['path' => $path, 'status' => $status, 'code' => $code, 'message' => $message]);
            // 401 means the key ID and the key secret do not belong together
            // (or belong to different modes). Say so, because "Authentication
            // failed" on its own sends people looking in the wrong place.
            if ($status === 401) {
                $message = 'Razorpay rejected these API keys (authentication failed). Check that the Key ID and Key secret are from the same account and the same mode (' . self::keyMode() . ').';
            }
            throw new GatewayException($message);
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
