<?php

declare(strict_types=1);

namespace App\Services;

use App\Core\Crypto;
use App\Core\Logger;
use App\Core\Settings;

/**
 * Shared AI client for the guest support chat and the coupon offer writer.
 *
 * Uses the OpenAI-compatible Chat Completions API, so any provider that
 * supports it can be used: Google Gemini, OpenAI, OpenRouter, Groq, Together AI,
 * a local Ollama server or any custom endpoint.
 *
 * Request:
 *   POST {base_url}/chat/completions
 *   Authorization: Bearer {api_key}
 *   Body: {"model": "...", "messages": [{"role":"system","content":"..."},{"role":"user","content":"..."}]}
 */
final class AiService
{
    /** Legacy model name saved by older versions; it was not a valid model. */
    private const LEGACY_BAD_MODEL = 'gemini-4-carbon';

    /** @var array<string, array{label: string, base: string, model: string, key_url: string}> */
    public const PROVIDERS = [
        'gemini' => [
            'label' => 'Google Gemini (OpenAI-compatible)',
            'base' => 'https://generativelanguage.googleapis.com/v1beta/openai',
            'model' => 'gemini-2.5-flash',
            'key_url' => 'https://aistudio.google.com/app/apikey',
        ],
        'openai' => [
            'label' => 'OpenAI',
            'base' => 'https://api.openai.com/v1',
            'model' => 'gpt-4o-mini',
            'key_url' => 'https://platform.openai.com/api-keys',
        ],
        'openrouter' => [
            'label' => 'OpenRouter',
            'base' => 'https://openrouter.ai/api/v1',
            'model' => 'openai/gpt-4o-mini',
            'key_url' => 'https://openrouter.ai/keys',
        ],
        'groq' => [
            'label' => 'Groq',
            'base' => 'https://api.groq.com/openai/v1',
            'model' => 'llama-3.3-70b-versatile',
            'key_url' => 'https://console.groq.com/keys',
        ],
        'together' => [
            'label' => 'Together AI',
            'base' => 'https://api.together.xyz/v1',
            'model' => 'meta-llama/Llama-3.3-70B-Instruct-Turbo',
            'key_url' => 'https://api.together.ai/settings/api-keys',
        ],
        'custom' => [
            'label' => 'Custom (any OpenAI-compatible URL)',
            'base' => '',
            'model' => '',
            'key_url' => '',
        ],
    ];

    public const DEFAULT_PROVIDER = 'gemini';
    public const DEFAULT_MODEL = 'gemini-2.5-flash';

    public static function provider(): string
    {
        $provider = trim((string) Settings::get('ai_provider', self::DEFAULT_PROVIDER));
        return array_key_exists($provider, self::PROVIDERS) ? $provider : self::DEFAULT_PROVIDER;
    }

    /** @return array{label: string, base: string, model: string, key_url: string} */
    public static function providerInfo(?string $provider = null): array
    {
        $provider = $provider ?? self::provider();
        return self::PROVIDERS[$provider] ?? self::PROVIDERS[self::DEFAULT_PROVIDER];
    }

    public static function defaultModelFor(string $provider): string
    {
        return self::PROVIDERS[$provider]['model'] ?? self::DEFAULT_MODEL;
    }

    public static function enabled(): bool
    {
        return Settings::bool('gemini_enabled', false)
            && self::apiKey() !== ''
            && self::endpoint() !== '';
    }

    /**
     * On/off switch for the on-site support chat widget. Defaults to on so
     * existing websites keep the chat after an update.
     */
    public static function chatEnabled(): bool
    {
        return Settings::bool('support_chat_enabled', true);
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
        return trim((string) Settings::get('gemini_api_key', '')) !== '';
    }

    public static function model(): string
    {
        $provider = self::provider();
        $stored = trim((string) Settings::get('gemini_model', ''));
        if ($stored === self::LEGACY_BAD_MODEL || preg_match('/^[A-Za-z0-9._:\/-]{2,120}$/', $stored) !== 1) {
            $stored = '';
        }
        if ($provider !== 'custom') {
            return $stored !== '' ? $stored : self::defaultModelFor($provider);
        }
        return $stored !== '' ? $stored : self::DEFAULT_MODEL;
    }

    public static function baseUrl(): string
    {
        $provider = self::provider();
        if ($provider === 'custom') {
            return self::sanitizeBaseUrl((string) Settings::get('ai_base_url', ''));
        }
        return self::PROVIDERS[$provider]['base'];
    }

    /**
     * Accepts only HTTPS URLs (plain HTTP is allowed only for local servers
     * such as http://localhost:11434/v1 or http://127.0.0.1:11434/v1).
     */
    public static function sanitizeBaseUrl(string $url): string
    {
        $url = rtrim(trim($url), '/');
        if ($url === '') {
            return '';
        }
        if (preg_match('#^https://[A-Za-z0-9._~:\-\[\]]+(/[A-Za-z0-9._~:/?=&%-]*)?$#', $url) !== 1
            && preg_match('#^http://(localhost|127\.0\.0\.1)(:[0-9]{1,5})?(/[A-Za-z0-9._~:/?=&%-]*)?$#i', $url) !== 1) {
            return '';
        }
        return $url;
    }

    public static function endpoint(): string
    {
        return self::endpointFor(self::baseUrl());
    }

    public static function endpointFor(string $baseUrl): string
    {
        $baseUrl = rtrim($baseUrl, '/');
        if ($baseUrl === '') {
            return '';
        }
        if (str_ends_with($baseUrl, '/chat/completions')) {
            return $baseUrl;
        }
        return $baseUrl . '/chat/completions';
    }

    public static function rateLimit(): int
    {
        return max(1, min(200, (int) Settings::get('gemini_rate_limit', 20)));
    }

    /**
     * @return array{ok: bool, text?: string, error?: string}
     */
    public static function ask(string $input, string $system = ''): array
    {
        $input = trim($input);
        if ($input === '') {
            return ['ok' => false, 'error' => 'Ask a question first.'];
        }
        $key = self::apiKey();
        if ($key === '') {
            return ['ok' => false, 'error' => 'AI API key is not saved.'];
        }
        $endpoint = self::endpoint();
        if ($endpoint === '') {
            return ['ok' => false, 'error' => 'AI base URL is not valid. Use an https URL or a localhost URL.'];
        }
        if (!function_exists('curl_init')) {
            return ['ok' => false, 'error' => 'The server cannot reach the AI provider (cURL missing).'];
        }

        $messages = [];
        if (trim($system) !== '') {
            $messages[] = ['role' => 'system', 'content' => mb_substr(trim($system), 0, 4000)];
        }
        $messages[] = ['role' => 'user', 'content' => mb_substr($input, 0, 10000)];

        $payload = [
            'model' => self::model(),
            'messages' => $messages,
            'temperature' => 0.4,
            'max_tokens' => 500,
        ];

        $ch = curl_init($endpoint);
        curl_setopt_array($ch, [
            CURLOPT_RETURNTRANSFER => true,
            CURLOPT_POST => true,
            CURLOPT_POSTFIELDS => (string) json_encode($payload, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES),
            CURLOPT_HTTPHEADER => [
                'Content-Type: application/json',
                'Accept: application/json',
                'Authorization: Bearer ' . $key,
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
            Logger::warning('AI request failed: ' . $curlError);
            return ['ok' => false, 'error' => 'Could not reach the AI provider right now.'];
        }
        $decoded = json_decode((string) $raw, true);
        if (!is_array($decoded)) {
            return ['ok' => false, 'error' => 'The AI provider returned an unexpected response.'];
        }
        if ($status >= 400) {
            $message = (string) ($decoded['error']['message'] ?? $decoded['message'] ?? 'The AI provider rejected the request.');
            Logger::warning('AI API error', ['status' => $status, 'message' => mb_substr($message, 0, 300)]);
            return ['ok' => false, 'error' => $message];
        }

        $text = self::extractText($decoded);
        if ($text === '') {
            return ['ok' => false, 'error' => 'The AI provider returned an empty answer.'];
        }
        return ['ok' => true, 'text' => $text];
    }

    /** @param array<string, mixed> $data */
    private static function extractText(array $data): string
    {
        $choice = $data['choices'][0]['message']['content'] ?? null;
        if (is_string($choice)) {
            return trim($choice);
        }
        if (is_array($choice)) {
            $text = '';
            foreach ($choice as $part) {
                if (is_string($part)) {
                    $text .= $part;
                } elseif (is_array($part) && isset($part['text']) && is_string($part['text'])) {
                    $text .= $part['text'];
                }
            }
            if (trim($text) !== '') {
                return trim($text);
            }
        }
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
        return '';
    }
}
