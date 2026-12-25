<?php

declare(strict_types=1);

namespace App\Controllers;

use App\Core\App;
use App\Core\RateLimit;
use App\Core\Request;
use App\Core\Response;
use App\Services\AvailabilityService;
use App\Services\PricingService;

final class ApiController extends Controller
{
    public function availability(Request $request): Response
    {
        $key = 'availability:' . $request->ip();
        if (RateLimit::tooManyAttempts($key, 60, 60)) {
            return $this->json(['success' => false, 'error' => 'Too many requests. Please wait a moment.'], 429);
        }

        $checkIn = (string) $request->query('check_in', App::today());
        $checkOut = (string) $request->query('check_out', '');
        $adults = max(1, min(12, (int) $request->query('adults', 2)));
        $children = max(0, min(8, (int) $request->query('children', 0)));
        $rooms = max(1, min(5, (int) $request->query('rooms', 1)));

        if (!preg_match('/^\d{4}-\d{2}-\d{2}$/', $checkIn) || strtotime($checkIn) === false) {
            return $this->json(['success' => false, 'error' => 'Invalid check-in date.'], 422);
        }
        if (!preg_match('/^\d{4}-\d{2}-\d{2}$/', $checkOut) || strtotime($checkOut) === false) {
            $checkOut = (new \DateTimeImmutable($checkIn))->modify('+1 day')->format('Y-m-d');
        }
        if ($checkOut <= $checkIn) {
            return $this->json(['success' => false, 'error' => 'Check-out must be after check-in.'], 422);
        }

        $search = AvailabilityService::search($checkIn, $checkOut, $adults, $children, $rooms);
        $payload = [];
        foreach ($search['rooms'] as $room) {
            $payload[] = [
                'id' => (int) $room['id'],
                'name' => $room['name'],
                'slug' => $room['slug'],
                'available' => (int) $room['availability']['available'],
                'known' => (bool) $room['availability']['known'],
                'stale' => (bool) $room['availability']['stale'],
                'bookable' => (bool) $room['bookable'],
                'fits_guests' => (bool) $room['fits_guests'],
                'from_price' => PricingService::fromPrice($room),
                'website_average_rate' => (float) $room['quote']['average_rate'],
                'standard_average_rate' => (float) ($room['quote']['original_average_rate'] ?? $room['quote']['average_rate']),
                'website_adjustment' => (float) ($room['quote']['website_adjustment'] ?? 0),
                'quote_total' => (float) $room['quote']['total'],
                'currency' => $room['quote']['currency'],
            ];
        }

        return $this->json([
            'success' => true,
            'check_in' => $checkIn,
            'check_out' => $checkOut,
            'nights' => $search['nights'],
            'pms_online' => $search['pms_online'],
            'rooms' => $payload,
        ]);
    }
}
