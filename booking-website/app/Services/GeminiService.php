<?php

declare(strict_types=1);

namespace App\Services;

use App\Core\Crypto;
use App\Core\Logger;
use App\Core\Settings;

/**
 * Google Gemini API client for the website AI assistant and offer writer.
 *
 * Uses the current Interactions API endpoint:
 * POST https://generativelanguage.googleapis.com/v1beta/interactions
 * Header: x-goog-api-key
 * Body: {"model":"gemini-4-carbon","input":"..."}
 */
final class GeminiService
{
    public const ENDPOINT = 'https://generativelanguage.googleapis.com/v1beta/interactions';
    public const DEFAULT_MODEL = 'gemini-4-carbon';

    public static function enabled(): bool
    {
        return Settings::bool('gemini_enabled', false) && self::apiKey() !== '';
    }

    public static function apiKey(): string
    {
        $encrypted = (string) Settings::get('gemini_api_key', '');
        if ($encrypted === '') {
            return '';
        }
        $decoded = Crypto::decrypt($encrypted);
        return $decoded === null ? '' : trim($decoded);
    }

    public static function apiKeyIsStored(): bool
    {
        return (string) Settings::get('gemini_api_key', '') !== '';
    }

    public static function model(): string
    {
        $model = trim((string) Settings::get('gemini_model', self::DEFAULT_MODEL));
        if ($model === '' || preg_match('/^[A-Za-z0-9._-]+$/', $model) !== 1) {
            return self::DEFAULT_MODEL;
        }
        return $model;
    }

    public static function rateLimit(): int
    {
        return max(1, min(200, (int) Settings::get('gemini_rate_limit', 20)));
    }

    /**
     * @return array{ok: bool, text?: string, error?: string}
     */
    public static function ask(string $input): array
    {
        $input = trim($input);
        if ($input === '') {
            return ['ok' => false, 'error' => 'Ask a question first.'];
        }
        $key = self::apiKey();
        if ($key === '') {
            return ['ok' => false, 'error' => 'Gemini API key is not saved.'];
        }
        if (!function_exists('curl_init')) {
            return ['ok' => false, 'error' => 'The server cannot reach Gemini (cURL missing).'];
        }

        $payload = [
            'model' => self::model(),
            'input' => mb_substr($input, 0, 12000),
        ];

        $ch = curl_init(self::ENDPOINT);
        curl_setopt_array($ch, [
            CURLOPT_RETURNTRANSFER => true,
            CURLOPT_POST => true,
            CURLOPT_POSTFIELDS => (string) json_encode($payload, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES),
            CURLOPT_HTTPHEADER => [
                'Content-Type: application/json',
                'x-goog-api-key: ' . $key,
            ],
            CURLOPT_CONNECTTIMEOUT => 10,
            CURLOPT_TIMEOUT => 35,
            CURLOPT_SSL_VERIFYPEER => true,
            CURLOPT_SSL_VERIFYHOST => 2,
        ]);
        $raw = curl_exec($ch);
        $status = (int) curl_getinfo($ch, CURLINFO_HTTP_CODE);
        $curlError = curl_error($ch);
        curl_close($ch);

        if ($raw === false) {
            Logger::warning('Gemini request failed: ' . $curlError);
            return ['ok' => false, 'error' => 'Could not reach Gemini right now.'];
        }
        $decoded = json_decode((string) $raw, true);
        if (!is_array($decoded)) {
            return ['ok' => false, 'error' => 'Gemini returned an unexpected response.'];
        }
        if ($status >= 400) {
            $message = (string) ($decoded['error']['message'] ?? $decoded['message'] ?? 'Gemini rejected the request.');
            Logger::warning('Gemini API error', ['status' => $status, 'message' => mb_substr($message, 0, 300)]);
            return ['ok' => false, 'error' => $message];
        }

        $text = self::extractText($decoded);
        if ($text === '') {
            return ['ok' => false, 'error' => 'Gemini returned an empty answer.'];
        }
        return ['ok' => true, 'text' => $text];
    }

    /** @param array<string, mixed> $data */
    private static function extractText(array $data): string
    {
        if (isset($data['output_text']) && is_string($data['output_text'])) {
            return trim($data['output_text']);
        }
        if (isset($data['text']) && is_string($data['text'])) {
            return trim($data['text']);
        }
        $text = '';
        if (isset($data['candidates'][0]['content']['parts']) && is_array($data['candidates'][0]['content']['parts'])) {
            foreach ($data['candidates'][0]['content']['parts'] as $part) {
                if (is_array($part) && isset($part['text']) && is_string($part['text'])) {
                    $text .= $part['text'];
                }
            }
            if (trim($text) !== '') {
                return trim($text);
            }
        }
        if (isset($data['output']) && is_array($data['output'])) {
            $text = self::collectText($data['output']);
            if (trim($text) !== '') {
                return trim($text);
            }
        }
        if (isset($data['outputs']) && is_array($data['outputs'])) {
            $text = self::collectText($data['outputs']);
            if (trim($text) !== '') {
                return trim($text);
            }
        }
        return '';
    }

    /** @param array<int|string, mixed> $node */
    private static function collectText(array $node): string
    {
        $text = '';
        foreach ($node as $key => $value) {
            if (is_string($value) && in_array($key, ['text', 'output_text', 'content'], true)) {
                $text .= $value;
            } elseif (is_array($value)) {
                $text .= self::collectText($value);
            }
        }
        return $text;
    }
}
