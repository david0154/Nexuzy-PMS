<?php

declare(strict_types=1);

namespace App\Services;

use App\Core\App;
use App\Core\DB;
use App\Core\Settings;

/**
 * Small on-site PHP support bot.
 *
 * Answers common guest questions from the hotel's own information, rooms,
 * amenities and FAQ entries. It needs no API key and no internet connection,
 * so the support chat still works when the external AI is off or unreachable.
 */
final class SupportBotService
{
    public static function reply(string $message): string
    {
        $message = trim($message);
        if ($message === '') {
            return self::contactFallback();
        }

        $text = strtolower($message);
        $hotel = self::hotel();
        $hotelName = trim((string) ($hotel['name'] ?? 'the hotel')) ?: 'the hotel';

        // Greetings, thanks and goodbyes.
        if (preg_match('/^(hi|hii+|hello|hey|namaste|namaskar|good\s+(morning|afternoon|evening))\b/u', $text) === 1) {
            return 'Hello! Welcome to ' . $hotelName . '. You can ask me about rooms, check-in time, location, payment or booking.';
        }
        if (preg_match('/\b(thank|thanks|thank you|dhanyawad)\b/u', $text) === 1) {
            return 'You are welcome. Is there anything else I can help with?';
        }
        if (preg_match('/\b(bye|goodbye|see you)\b/u', $text) === 1) {
            return 'Thank you for visiting ' . $hotelName . '. We hope to see you soon.';
        }

        // Best matching FAQ entry: an exact keyword match is a strong signal.
        $faqAnswer = self::matchFaq($text);
        $intent = self::detectIntent($text);

        if ($intent === 'checkin') {
            return self::checkinReply($hotel, $faqAnswer);
        }
        if ($intent === 'checkout') {
            return self::checkoutReply($hotel, $faqAnswer);
        }
        if ($intent === 'location') {
            return self::locationReply($hotel, $faqAnswer);
        }
        if ($intent === 'contact') {
            return self::contactReply($hotel);
        }
        if ($intent === 'rooms') {
            return self::roomsReply($faqAnswer);
        }
        if ($intent === 'amenities') {
            return self::amenitiesReply($faqAnswer);
        }
        if ($intent === 'booking') {
            return self::bookingReply($faqAnswer);
        }
        if ($intent === 'payment') {
            return self::paymentReply($faqAnswer);
        }
        if ($intent === 'cancel') {
            return self::cancelReply($faqAnswer);
        }
        if ($intent === 'status') {
            return 'You can see your bookings under My bookings (' . self::siteUrl('my-bookings') . ') '
                . 'or check a booking with its reference number at Track a booking (' . self::siteUrl('track') . '). '
                . 'For changes or confirmation, please contact the hotel team directly.';
        }
        if ($intent === 'feedback') {
            return 'You can send feedback, a suggestion or a complaint at ' . self::siteUrl('contact')
                . '#feedback. The hotel team reads every message.';
        }

        if ($faqAnswer !== null) {
            return $faqAnswer;
        }

        return self::contactFallback();
    }

    /** @return array<string, mixed> */
    private static function hotel(): array
    {
        try {
            $hotel = App::hotel();
            return is_array($hotel) ? $hotel : [];
        } catch (\Throwable $e) {
            return [];
        }
    }

    private static function setting(string $key, string $default = ''): string
    {
        try {
            $value = Settings::get($key, $default);
            return is_scalar($value) ? trim((string) $value) : $default;
        } catch (\Throwable $e) {
            return $default;
        }
    }

    private static function siteUrl(string $path): string
    {
        try {
            return url($path);
        } catch (\Throwable $e) {
            return '/' . ltrim($path, '/');
        }
    }

    private static function detectIntent(string $text): string
    {
        $map = [
            'status' => '/\b(my booking|booking status|track|booking number|booking id|reference|reservation status)\b/u',
            'cancel' => '/\b(cancel|cancellation|refund|money back)\b/u',
            'payment' => '/\b(payment|pay|advance|deposit|upi|card|razorpay|cashfree|paytm|gateway|online payment|bill|invoice)\b/u',
            'checkin' => '/\b(check[\s-]?in|arrival|arrive|early check)\b/u',
            'checkout' => '/\b(check[\s-]?out|departure|late check)\b/u',
            'location' => '/\b(address|location|where|how to reach|directions?|map|nearby|distance|parking)\b/u',
            'amenities' => '/\b(amenit(y|ies)|facilit(y|ies)|wifi|wi-fi|internet|pool|swimming|gym|spa|restaurant|food|breakfast|lunch|dinner|dining|ac|air condition|laundry|parking)\b/u',
            'rooms' => '/\b(room|rooms|rate|rates|price|prices|tariff|cost|charge|rent|suite|deluxe|standard|family room|occupancy|bed)\b/u',
            'booking' => '/\b(book|booking|reserve|reservation|available|availability|vacancy|stay)\b/u',
            'contact' => '/\b(contact|phone|call|number|email|whatsapp|talk to|speak to|human|staff|manager)\b/u',
            'feedback' => '/\b(feedback|complaint|complain|suggest|suggestion|review)\b/u',
        ];
        foreach ($map as $intent => $pattern) {
            if (preg_match($pattern, $text) === 1) {
                return $intent;
            }
        }
        return '';
    }

    private static function checkinReply(array $hotel, ?string $faq): string
    {
        if ($faq !== null) {
            return $faq;
        }
        $time = trim((string) ($hotel['checkin_time'] ?? ''));
        $extra = self::setting('checkin_instructions');
        $reply = 'Check-in time is ' . ($time !== '' ? $time : 'as shown on your booking confirmation') . '. ';
        if ($extra !== '') {
            $reply .= rtrim($extra, '. ') . '. ';
        }
        $reply .= 'For early check-in, please contact the hotel team directly.';
        return $reply;
    }

    private static function checkoutReply(array $hotel, ?string $faq): string
    {
        if ($faq !== null) {
            return $faq;
        }
        $time = trim((string) ($hotel['checkout_time'] ?? ''));
        return 'Check-out time is ' . ($time !== '' ? $time : 'as shown on your booking confirmation')
            . '. For late check-out, please contact the hotel team directly.';
    }

    private static function locationReply(array $hotel, ?string $faq): string
    {
        if ($faq !== null) {
            return $faq;
        }
        $parts = array_filter([
            $hotel['address_line1'] ?? '',
            $hotel['address_line2'] ?? '',
            $hotel['city'] ?? '',
            $hotel['state'] ?? '',
            $hotel['pincode'] ?? '',
            $hotel['country'] ?? '',
        ], static fn ($v) => trim((string) $v) !== '');
        $address = trim(implode(', ', array_map('trim', $parts)));
        $reply = $address !== '' ? 'Our address is: ' . $address . '. ' : '';
        $reply .= 'Call or WhatsApp the hotel team if you need directions.';
        return $reply;
    }

    private static function contactReply(array $hotel): string
    {
        $items = [];
        $phone = trim((string) ($hotel['phone'] ?? ''));
        $email = trim((string) ($hotel['email'] ?? ''));
        $whatsapp = trim((string) ($hotel['whatsapp_number'] ?? ''));
        if ($phone !== '') {
            $items[] = 'Phone: ' . $phone;
        }
        if ($whatsapp !== '') {
            $items[] = 'WhatsApp: ' . $whatsapp;
        }
        if ($email !== '') {
            $items[] = 'Email: ' . $email;
        }
        $contactLine = $items ? 'You can reach the hotel team at: ' . implode(', ', $items) . '.' : 'Use the contact links below the chat.';
        return $contactLine . ' You can also send a message at ' . self::siteUrl('contact') . '.';
    }

    private static function roomsReply(?string $faq): string
    {
        $rooms = self::rooms();
        if (!$rooms) {
            return $faq ?? ('Please see our rooms page at ' . self::siteUrl('rooms') . ' for room types and prices, or contact the hotel team.');
        }
        $symbol = self::currencySymbol();
        $lines = [];
        foreach (array_slice($rooms, 0, 6) as $room) {
            $name = trim((string) ($room['name'] ?? ''));
            if ($name === '') {
                continue;
            }
            $rate = (float) ($room['base_rate'] ?? 0);
            $sleeps = max(1, (int) ($room['max_occupancy'] ?? 2));
            $line = $name . ($rate > 0 ? ' — from ' . $symbol . number_format($rate, 0) . ' per night' : '') . ' (up to ' . $sleeps . ' guests)';
            $lines[] = $line;
        }
        if (!$lines) {
            return $faq ?? ('Please see our rooms page at ' . self::siteUrl('rooms') . ' for room types and prices.');
        }
        return 'Our rooms: ' . implode('; ', $lines) . '. Prices may change by date and taxes apply. '
            . 'Check live availability and book at ' . self::siteUrl('rooms') . '.';
    }

    private static function amenitiesReply(?string $faq): string
    {
        $names = self::amenities();
        if ($faq !== null) {
            return $faq;
        }
        if (!$names) {
            return 'Please see the facilities page at ' . self::siteUrl('facilities') . ', or ask the hotel team for a specific facility.';
        }
        return 'Facilities at the hotel: ' . implode(', ', array_slice($names, 0, 15)) . '. '
            . 'See more at ' . self::siteUrl('facilities') . '.';
    }

    private static function bookingReply(?string $faq): string
    {
        if ($faq !== null) {
            return $faq;
        }
        return 'To book a room, open ' . self::siteUrl('rooms') . ', choose your dates and room, then complete the booking form. '
            . 'For booking confirmation or special requests, please contact the hotel team directly.';
    }

    private static function paymentReply(?string $faq): string
    {
        if ($faq !== null) {
            return $faq;
        }
        $reply = 'You can pay online where it is offered on the booking page, or pay at the hotel. ';
        $advanceType = self::setting('advance_type', 'percent');
        $advanceValue = (float) self::setting('advance_value', '0');
        if ($advanceValue > 0) {
            $reply .= $advanceType === 'fixed'
                ? 'Some bookings need an advance of ' . self::currencySymbol() . number_format($advanceValue, 0) . '. '
                : 'Some bookings need an advance of ' . rtrim(rtrim(number_format($advanceValue, 2, '.', ''), '0'), '.') . '% of the total. ';
        }
        $reply .= 'Never share card details or passwords in this chat. For payment help, contact the hotel team directly.';
        return $reply;
    }

    private static function cancelReply(?string $faq): string
    {
        if ($faq !== null) {
            return $faq;
        }
        $policy = self::setting('cancellation_policy_summary');
        $refund = self::setting('refund_policy_summary');
        $reply = $policy !== '' ? 'Cancellation policy: ' . rtrim($policy, '. ') . '. ' : '';
        $reply .= $refund !== '' ? 'Refund policy: ' . rtrim($refund, '. ') . '. ' : '';
        $reply .= 'You can request a cancellation from My bookings (' . self::siteUrl('my-bookings')
            . ') or contact the hotel team directly.';
        return $reply;
    }

    private static function contactFallback(): string
    {
        return 'I do not have that detail. Please contact the hotel team using the Call, WhatsApp or Email options below, '
            . 'or send a message at ' . self::siteUrl('contact') . '.';
    }

    /** @return list<string> */
    private static function amenities(): array
    {
        try {
            $rows = DB::fetchAll('SELECT name FROM amenities WHERE is_active = 1 ORDER BY sort_order ASC, id ASC');
            $names = [];
            foreach ($rows as $row) {
                $name = trim((string) ($row['name'] ?? ''));
                if ($name !== '') {
                    $names[] = $name;
                }
            }
            return $names;
        } catch (\Throwable $e) {
            return [];
        }
    }

    /** @return list<array<string, mixed>> */
    private static function rooms(): array
    {
        try {
            $rows = DB::fetchAll('SELECT name, base_rate, max_occupancy FROM room_types WHERE is_active = 1 ORDER BY sort_order ASC, id ASC');
            return is_array($rows) ? $rows : [];
        } catch (\Throwable $e) {
            return [];
        }
    }

    private static function currencySymbol(): string
    {
        try {
            $hotel = self::hotel();
            $symbol = trim((string) ($hotel['currency_symbol'] ?? ''));
            return $symbol !== '' ? $symbol : '₹';
        } catch (\Throwable $e) {
            return '₹';
        }
    }

    /**
     * Finds the active FAQ entry that best matches the guest question.
     */
    private static function matchFaq(string $text): ?string
    {
        try {
            $faqs = DB::fetchAll('SELECT question, answer FROM faqs WHERE is_active = 1 ORDER BY sort_order ASC, id ASC');
        } catch (\Throwable $e) {
            return null;
        }
        if (!is_array($faqs) || !$faqs) {
            return null;
        }
        $words = self::keywords($text);
        if (!$words) {
            return null;
        }
        $bestScore = 0;
        $bestAnswer = null;
        foreach ($faqs as $faq) {
            $question = (string) ($faq['question'] ?? '');
            $answer = trim((string) ($faq['answer'] ?? ''));
            if ($question === '' || $answer === '') {
                continue;
            }
            $qWords = self::keywords(strtolower($question));
            if (!$qWords) {
                continue;
            }
            $score = count(array_intersect($words, $qWords));
            if ($score > $bestScore) {
                $bestScore = $score;
                $bestAnswer = $answer;
            }
        }
        return $bestScore >= 1 ? $bestAnswer : null;
    }

    /** @return list<string> */
    private static function keywords(string $text): array
    {
        $stop = ['the', 'and', 'for', 'are', 'you', 'can', 'what', 'when', 'where', 'how', 'does', 'with', 'from', 'have', 'your', 'this', 'that', 'there', 'about', 'please', 'hotel', 'room', 'rooms', 'any', 'much', 'many', 'will', 'would', 'could', 'should', 'need', 'want'];
        $parts = preg_split('/[^a-z0-9]+/', $text) ?: [];
        $words = [];
        foreach ($parts as $part) {
            if (strlen($part) >= 3 && !in_array($part, $stop, true)) {
                $words[] = $part;
            }
        }
        return array_values(array_unique($words));
    }
}
