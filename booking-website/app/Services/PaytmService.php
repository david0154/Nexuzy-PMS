<?php

declare(strict_types=1);

namespace App\Services;

use App\Core\Crypto;
use App\Core\Logger;
use App\Core\Settings;
use App\Support\GatewayException;

/**
 * Paytm Payment Gateway integration using the REST API over cURL.
 *
 * Paytm checksums use SHA-256 + AES-128-CBC with the merchant key, as published
 * in the official Paytm checksum utility. No external SDK is needed. A payment
 * is accepted only after the server confirms it with the Transaction Status API.
 */
final class PaytmService
{
    private const IV = '@@@@&&&&####$$$$';

    public static function enabled(): bool
    {
        return Settings::bool('paytm_enabled', false)
            && self::merchantId() !== ''
            && self::merchantKey() !== '';
    }

    public static function testMode(): bool
    {
        return Settings::get('paytm_mode', 'test') === 'test';
    }

    public static function merchantId(): string
    {
        return trim((string) Settings::get('paytm_merchant_id', ''), " \t\n\r\0\x0B\"'");
    }

    public static function merchantKey(): string
    {
        $encrypted = (string) Settings::get('paytm_merchant_key', '');
        if ($encrypted === '') {
            return '';
        }
        $decoded = Crypto::decrypt($encrypted);
        return $decoded === null ? '' : trim($decoded);
    }

    public static function merchantKeyIsStored(): bool
    {
        return (string) Settings::get('paytm_merchant_key', '') !== '';
    }

    public static function websiteName(): string
    {
        $website = trim((string) Settings::get('paytm_website', ''));
        if ($website !== '') {
            return $website;
        }
        return self::testMode() ? 'WEBSTAGING' : 'DEFAULT';
    }

    public static function host(): string
    {
        return self::testMode()
            ? 'https://securegw-stage.paytm.in'
            : 'https://securegw.paytm.in';
    }

    /**
     * Configuration mistakes that would make checkout fail or use the wrong
     * Paytm environment. Empty when there is no clear mismatch.
     *
     * @return array<int, string>
     */
    public static function configProblems(): array
    {
        if (self::merchantId() === '') {
            return [];
        }
        $selected = self::testMode() ? 'test' : 'live';
        $website = strtoupper(self::websiteName());
        if ($selected === 'live' && $website === 'WEBSTAGING') {
            return ['Paytm website name is WEBSTAGING while the site is set to Live mode: real payments will be refused. Use DEFAULT or your live website name, or switch the mode to Test.'];
        }
        if ($selected === 'test' && $website === 'DEFAULT') {
            return ['Paytm website name is DEFAULT while the site is set to Test mode. Use WEBSTAGING for staging, or switch the mode to Live.'];
        }
        return [];
    }

    /** @return array<string, mixed> */
    public static function publicConfig(): array
    {
        return [
            'enabled' => self::enabled(),
            'mid' => self::merchantId(),
            'host' => self::host(),
            'test_mode' => self::testMode(),
        ];
    }

    /**
     * Initiates a Paytm transaction and returns its txnToken for JS Checkout.
     *
     * @param array<string, mixed> $customer
     * @return array<string, mixed>
     */
    public static function createTransaction(float $amount, string $orderId, array $customer, string $callbackUrl): array
    {
        if (!self::enabled()) {
            throw new GatewayException('Paytm is not configured for this hotel.');
        }
        $amount = round($amount, 2);
        if ($amount < 1.00) {
            throw new GatewayException('The payable amount is too small for an online payment.');
        }
        $phone = (string) preg_replace('/\D+/', '', (string) ($customer['phone'] ?? ''));
        if (strlen($phone) > 10) {
            $phone = substr($phone, -10);
        }
        if (strlen($phone) < 10) {
            $phone = '9999999999';
        }
        $email = trim((string) ($customer['email'] ?? ''));
        if (!filter_var($email, FILTER_VALIDATE_EMAIL)) {
            $email = 'guest@example.com';
        }
        $body = [
            'requestType' => 'Payment',
            'mid' => self::merchantId(),
            'websiteName' => self::websiteName(),
            'orderId' => $orderId,
            'callbackUrl' => $callbackUrl,
            'txnAmount' => [
                'value' => number_format($amount, 2, '.', ''),
                'currency' => strtoupper((string) Settings::get('currency_code', 'INR')),
            ],
            'userInfo' => [
                'custId' => 'guest_' . substr(hash('sha256', (string) ($customer['id'] ?? $orderId)), 0, 16),
                'mobile' => $phone,
                'email' => $email,
            ],
        ];
        // Paytm signs the JSON text of the body, not a joined array.
        $signature = self::generateSignature((string) json_encode($body, JSON_UNESCAPED_SLASHES), self::merchantKey());
        $payload = ['body' => $body, 'head' => ['signature' => $signature]];
        $url = self::host() . '/theia/api/v1/initiateTransaction?mid=' . rawurlencode(self::merchantId()) . '&orderId=' . rawurlencode($orderId);
        $response = self::sendJson('POST', $url, $payload, 'initiateTransaction');
        $status = (string) ($response['body']['resultInfo']['resultStatus'] ?? '');
        $txnToken = trim((string) ($response['body']['txnToken'] ?? ''));
        if ($status !== 'S' || $txnToken === '') {
            $message = trim((string) ($response['body']['resultInfo']['resultMsg'] ?? 'Paytm rejected the payment request.'));
            Logger::error('Paytm initiateTransaction failed', ['status' => $status, 'message' => $message]);
            throw new GatewayException($message !== '' ? $message : 'Paytm rejected the payment request.');
        }
        return [
            'order_id' => $orderId,
            'txn_token' => $txnToken,
        ];
    }

    /**
     * Reads the final transaction status from Paytm (never trusts the browser).
     *
     * @return array<string, mixed>
     */
    public static function fetchStatus(string $orderId): array
    {
        $body = [
            'mid' => self::merchantId(),
            'orderId' => $orderId,
        ];
        $payload = [
            'body' => $body,
            'head' => ['signature' => self::generateSignature((string) json_encode($body, JSON_UNESCAPED_SLASHES), self::merchantKey())],
        ];
        return self::sendJson('POST', self::host() . '/v3/order/status', $payload, 'order status');
    }

    /**
     * Confirms with Paytm that an order is paid and matches the booking.
     *
     * @param array<string, mixed> $paymentRow
     * @return array{ok: bool, payment?: array<string, mixed>, error?: string}
     */
    public static function verifyPaymentForBooking(array $paymentRow): array
    {
        $orderId = (string) ($paymentRow['razorpay_order_id'] ?? '');
        if ($orderId === '') {
            return ['ok' => false, 'error' => 'Missing Paytm order reference.'];
        }
        try {
            $response = self::fetchStatus($orderId);
        } catch (\Throwable $e) {
            return ['ok' => false, 'error' => $e->getMessage()];
        }
        $body = is_array($response['body'] ?? null) ? $response['body'] : [];
        $result = (string) ($body['resultInfo']['resultStatus'] ?? '');
        if ($result !== 'TXN_SUCCESS') {
            return ['ok' => false, 'error' => 'Paytm has not confirmed this payment yet (status: ' . ($result !== '' ? $result : 'unknown') . ').'];
        }
        if ((string) ($body['orderId'] ?? '') !== '' && (string) $body['orderId'] !== $orderId) {
            return ['ok' => false, 'error' => 'Payment does not belong to this order.'];
        }
        if ((string) ($body['mid'] ?? '') !== '' && (string) $body['mid'] !== self::merchantId()) {
            return ['ok' => false, 'error' => 'Payment belongs to a different merchant.'];
        }
        $expected = round((float) $paymentRow['amount'], 2);
        $paidAmount = $body['txnAmount']['value'] ?? ($body['txnAmount'] ?? null);
        if ($paidAmount === null) {
            return ['ok' => false, 'error' => 'Paytm did not return the paid amount.'];
        }
        if (round((float) $paidAmount, 2) !== $expected) {
            return ['ok' => false, 'error' => 'Payment amount does not match the order.'];
        }
        return ['ok' => true, 'payment' => $body];
    }

    /**
     * Requests a refund for a paid Paytm transaction. Refund reference and
     * amount are signed with the same checksum scheme as every other call.
     *
     * @return array<string, mixed>
     */
    public static function refund(string $orderId, string $transactionId, string $refundId, float $amount, string $reason = ''): array
    {
        if (!self::enabled()) {
            throw new GatewayException('Paytm is not enabled.');
        }
        $amount = round($amount, 2);
        if ($amount <= 0) {
            throw new GatewayException('The refund amount is too small.');
        }
        $body = [
            'mid' => self::merchantId(),
            'txnType' => 'REFUND',
            'orderId' => $orderId,
            'txnId' => $transactionId,
            'refId' => mb_substr($refundId, 0, 50),
            'refundAmount' => number_format($amount, 2, '.', ''),
            'comments' => mb_substr($reason, 0, 100),
        ];
        $payload = [
            'body' => $body,
            'head' => ['signature' => self::generateSignature((string) json_encode($body, JSON_UNESCAPED_SLASHES), self::merchantKey())],
        ];
        $response = self::sendJson('POST', self::host() . '/refund/apply', $payload, 'refund');
        $status = (string) ($response['body']['resultInfo']['resultStatus'] ?? '');
        if (!in_array($status, ['S', 'TXN_SUCCESS', 'PENDING'], true)) {
            $message = trim((string) ($response['body']['resultInfo']['resultMsg'] ?? 'Paytm rejected the refund.'));
            throw new GatewayException($message !== '' ? $message : 'Paytm rejected the refund.');
        }
        return $response;
    }

    /**
     * Verifies a Paytm callback checksum (params include CHECKSUMHASH).
     *
     * @param array<string, mixed> $params
     */
    public static function verifyCallback(array $params): bool
    {
        $checksum = (string) ($params['CHECKSUMHASH'] ?? '');
        if ($checksum === '' || self::merchantKey() === '') {
            return false;
        }
        unset($params['CHECKSUMHASH']);
        return self::verifySignature($params, self::merchantKey(), $checksum);
    }

    /**
     * Paytm checksum: AES-128-CBC(sha256(params|salt) . salt, merchant key).
     * Arrays are sorted by key and joined with "|" (official utility).
     *
     * @param array<string, mixed>|string $params
     */
    public static function generateSignature($params, string $key): string
    {
        if (is_array($params)) {
            $params = self::stringByParams($params);
        }
        $salt = self::randomSalt(4);
        return self::encrypt(self::calculateHash((string) $params, $salt), $key);
    }

    /**
     * @param array<string, mixed>|string $params
     */
    public static function verifySignature($params, string $key, string $checksum): bool
    {
        if (is_array($params)) {
            unset($params['CHECKSUMHASH']);
            $params = self::stringByParams($params);
        }
        $decrypted = self::decrypt($checksum, $key);
        if (!is_string($decrypted) || strlen($decrypted) < 68) {
            return false;
        }
        $salt = substr($decrypted, -4);
        return hash_equals($decrypted, self::calculateHash((string) $params, $salt));
    }

    /** @param array<string, mixed> $params */
    private static function stringByParams(array $params): string
    {
        ksort($params);
        $params = array_map(static function ($value): string {
            return ($value !== null && strtolower((string) $value) !== 'null') ? (string) $value : '';
        }, $params);
        return implode('|', $params);
    }

    private static function calculateHash(string $params, string $salt): string
    {
        return hash('sha256', $params . '|' . $salt) . $salt;
    }

    private static function encrypt(string $input, string $key): string
    {
        $result = openssl_encrypt($input, 'AES-128-CBC', html_entity_decode($key), 0, self::IV);
        if ($result === false) {
            throw new \RuntimeException('OpenSSL encryption failed for the Paytm checksum.');
        }
        return $result;
    }

    private static function decrypt(string $input, string $key): ?string
    {
        $result = openssl_decrypt($input, 'AES-128-CBC', html_entity_decode($key), 0, self::IV);
        return $result === false ? null : $result;
    }

    private static function randomSalt(int $length): string
    {
        $alphabet = '9876543210ZYXWVUTSRQPONMLKJIHGFEDCBAabcdefghijklmnopqrstuvwxyz!@#$&_';
        $salt = '';
        for ($i = 0; $i < $length; $i++) {
            $salt .= $alphabet[random_int(0, strlen($alphabet) - 1)];
        }
        return $salt;
    }

    /**
     * @param array<string, mixed> $payload
     * @return array<string, mixed>
     */
    private static function sendJson(string $method, string $url, array $payload, string $label): array
    {
        $ch = curl_init($url);
        curl_setopt_array($ch, [
            CURLOPT_RETURNTRANSFER => true,
            CURLOPT_POST => true,
            CURLOPT_POSTFIELDS => (string) json_encode($payload, JSON_UNESCAPED_SLASHES),
            CURLOPT_HTTPHEADER => ['Content-Type: application/json', 'Accept: application/json'],
            CURLOPT_CONNECTTIMEOUT => 10,
            CURLOPT_TIMEOUT => 25,
            CURLOPT_SSL_VERIFYPEER => true,
            CURLOPT_SSL_VERIFYHOST => 2,
        ]);
        $response = curl_exec($ch);
        $status = (int) curl_getinfo($ch, CURLINFO_HTTP_CODE);
        $error = curl_error($ch);
        curl_close($ch);

        if ($response === false) {
            Logger::error('Paytm request failed', ['label' => $label, 'error' => $error]);
            throw new GatewayException('Could not reach Paytm. Please try again.');
        }
        $decoded = json_decode((string) $response, true);
        if (!is_array($decoded)) {
            throw new GatewayException('Unexpected response from Paytm.');
        }
        if ($status >= 400) {
            $message = (string) ($decoded['body']['resultInfo']['resultMsg'] ?? ('Paytm returned HTTP ' . $status . '.'));
            Logger::error('Paytm API error', ['label' => $label, 'status' => $status, 'message' => $message]);
            throw new GatewayException($message);
        }
        return $decoded;
    }
}
