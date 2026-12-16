<?php

declare(strict_types=1);

namespace App\Controllers;

use App\Core\App;
use App\Core\Logger;
use App\Core\RateLimit;
use App\Core\Request;
use App\Core\Response;
use App\Core\Settings;
use App\Services\GeminiService;

final class AiController extends Controller
{
    public function chat(Request $request): Response
    {
        $key = 'ai-chat:' . $request->ip();
        $limit = GeminiService::rateLimit();
        if (RateLimit::tooManyAttempts($key, $limit, 3600)) {
            return $this->json([
                'success' => false,
                'error' => 'You have reached the AI assistant limit for this hour. Please contact the hotel team for help.',
            ], 429);
        }

        if (!GeminiService::enabled()) {
            return $this->json([
                'success' => false,
                'error' => 'The AI assistant is not available right now. Please contact the hotel team for help.',
            ], 503);
        }

        $message = trim((string) $request->input('message', ''));
        if (mb_strlen($message) < 2 || mb_strlen($message) > 1500) {
            return $this->json(['success' => false, 'error' => 'Please write a short question (2 to 1500 characters).'], 422);
        }

        $hotel = App::hotel();
        $hotelName = (string) ($hotel['name'] ?? 'the hotel');
        $phone = trim((string) ($hotel['phone'] ?? ''));
        $email = trim((string) ($hotel['email'] ?? ''));
        $whatsapp = trim((string) ($hotel['whatsapp_number'] ?? ''));
        $contact = trim(implode(', ', array_filter([
            $phone !== '' ? 'Phone: ' . $phone : '',
            $email !== '' ? 'Email: ' . $email : '',
            $whatsapp !== '' ? 'WhatsApp: ' . $whatsapp : '',
        ])));

        $prompt = 'You are the website assistant for ' . $hotelName . '. '
            . 'Answer in simple, polite English in under 120 words. '
            . 'Use only general hotel information you are given. Never invent room availability, rates, booking status or payment details. '
            . 'For booking confirmation, changes, refunds or complaints, ask the guest to contact the hotel team directly. '
            . ($contact !== '' ? 'Hotel contact details: ' . $contact . '. ' : '')
            . 'Guest question: ' . $message;

        $result = GeminiService::ask($prompt);
        if (!$result['ok']) {
            Logger::warning('AI assistant failed: ' . (string) ($result['error'] ?? 'unknown'));
            return $this->json([
                'success' => false,
                'error' => 'The AI assistant could not answer right now. Please contact the hotel team for help.',
            ], 502);
        }

        return $this->json(['success' => true, 'reply' => trim((string) ($result['text'] ?? ''))]);
    }
}
