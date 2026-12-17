<?php

declare(strict_types=1);

namespace App\Controllers;

use App\Core\App;
use App\Core\Logger;
use App\Core\RateLimit;
use App\Core\Request;
use App\Core\Response;
use App\Services\AiService;
use App\Services\SupportBotService;

final class AiController extends Controller
{
    public function chat(Request $request): Response
    {
        if (!AiService::chatEnabled()) {
            return $this->json([
                'success' => false,
                'error' => 'Support chat is switched off. Please use the contact page to reach the hotel team.',
            ], 403);
        }

        $key = 'ai-chat:' . $request->ip();
        $limit = AiService::rateLimit();
        if (RateLimit::tooManyAttempts($key, $limit, 3600)) {
            return $this->json([
                'success' => false,
                'error' => 'You have reached the support chat limit for this hour. Please contact the hotel team for help.',
            ], 429);
        }

        $message = trim((string) $request->input('message', ''));
        if (mb_strlen($message) < 2 || mb_strlen($message) > 1500) {
            return $this->json(['success' => false, 'error' => 'Please write a short question (2 to 1500 characters).'], 422);
        }

        // Use the external AI when it is on and reachable. When it is off or
        // fails, the small on-site PHP support bot answers from hotel data.
        if (AiService::enabled()) {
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

            $system = 'You are the website assistant for ' . $hotelName . '. '
                . 'Answer in simple, polite English in under 120 words. '
                . 'Use only general hotel information you are given. Never invent room availability, rates, booking status or payment details. '
                . 'For booking confirmation, changes, refunds or complaints, ask the guest to contact the hotel team directly. '
                . ($contact !== '' ? 'Hotel contact details: ' . $contact . '. ' : '');

            $result = AiService::ask($message, $system);
            if ($result['ok'] && trim((string) ($result['text'] ?? '')) !== '') {
                return $this->json([
                    'success' => true,
                    'reply' => trim((string) $result['text']),
                    'source' => 'ai',
                ]);
            }
            Logger::warning('AI assistant failed, using local support bot: ' . (string) ($result['error'] ?? 'unknown'));
        }

        $reply = SupportBotService::reply($message);
        return $this->json([
            'success' => true,
            'reply' => $reply,
            'source' => 'local',
        ]);
    }
}
