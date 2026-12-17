<?php

declare(strict_types=1);

namespace App\Services;

/**
 * Backward-compatible wrapper. The AI client now lives in AiService and
 * supports any OpenAI-compatible provider (Gemini, OpenAI, OpenRouter, Groq,
 * Together AI, a local Ollama server or a custom URL).
 */
final class GeminiService
{
    public const DEFAULT_MODEL = AiService::DEFAULT_MODEL;

    public static function enabled(): bool
    {
        return AiService::enabled();
    }

    public static function apiKey(): string
    {
        return AiService::apiKey();
    }

    public static function apiKeyIsStored(): bool
    {
        return AiService::apiKeyIsStored();
    }

    public static function model(): string
    {
        return AiService::model();
    }

    public static function rateLimit(): int
    {
        return AiService::rateLimit();
    }

    /**
     * @return array{ok: bool, text?: string, error?: string}
     */
    public static function ask(string $input, string $system = ''): array
    {
        return AiService::ask($input, $system);
    }
}
