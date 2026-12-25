<?php

declare(strict_types=1);

namespace App\Controllers;

use App\Core\App;
use App\Core\DB;
use App\Core\Request;
use App\Core\Response;
use App\Core\Settings;
use App\Services\AvailabilityService;
use App\Services\PricingService;

final class RoomController extends Controller
{
    public function index(Request $request): Response
    {
        [$checkIn, $checkOut] = $this->dates($request);
        $adults = max(1, min(12, (int) $request->query('adults', 2)));
        $children = max(0, min(8, (int) $request->query('children', 0)));
        $rooms = max(1, min(5, (int) $request->query('rooms', 1)));
        $acPreference = strtolower(trim((string) $request->query('ac_preference', '')));
        if (!in_array($acPreference, ['ac', 'non_ac'], true)) {
            $acPreference = '';
        }

        $search = AvailabilityService::search($checkIn, $checkOut, $adults, $children, $rooms);
        if ($acPreference !== '') {
            // Keep categories that sell the requested cooling type. Categories
            // with no cooling data yet stay visible so older inventory is not
            // hidden from guests.
            $search['rooms'] = array_values(array_filter(
                $search['rooms'],
                static function (array $room) use ($acPreference): bool {
                    $quotes = $room['ac_quotes'] ?? [];
                    return $quotes === [] || isset($quotes[$acPreference]);
                }
            ));
        }

        return $this->view('rooms/index', [
            'title' => 'Rooms & suites — ' . App::hotel()['name'],
            'metaDescription' => 'Browse rooms and suites at ' . App::hotel()['name'] . '. Live availability and the best direct rate.',
            'canonical' => url('rooms'),
            'checkIn' => $checkIn,
            'checkOut' => $checkOut,
            'adults' => $adults,
            'children' => $children,
            'roomCount' => $rooms,
            'acPreference' => $acPreference,
            'rooms' => $search['rooms'],
            'nights' => $search['nights'],
            'pmsOnline' => $search['pms_online'],
            'bodyClass' => 'page-rooms',
        ]);
    }

    public function show(Request $request, string $slug): Response
    {
        $roomType = DB::fetch('SELECT * FROM room_types WHERE slug = ? AND is_active = 1', [$slug]);
        if (!$roomType) {
            return $this->view('errors/404', [
                'title' => 'Room not found',
                'metaDescription' => '',
            ], 404);
        }

        [$checkIn, $checkOut] = $this->dates($request);
        $adults = max(1, min(12, (int) $request->query('adults', (int) $roomType['adult_capacity'])));
        $children = max(0, min(8, (int) $request->query('children', 0)));
        $rooms = max(1, min(5, (int) $request->query('rooms', 1)));

        $roomType['media'] = AvailabilityService::media((int) $roomType['id']);
        $roomType['amenity_list'] = AvailabilityService::amenities($roomType);
        $roomType['availability'] = AvailabilityService::forRoomType((int) $roomType['id'], $checkIn, $checkOut);
        $acInfo = AvailabilityService::acInfo($roomType);
        $acQuotes = [];
        foreach (($acInfo['options'] ?: ['ac']) as $option) {
            $acQuotes[$option] = PricingService::quote($roomType, $checkIn, $checkOut, $rooms, $adults, $children, null, $option);
        }
        $requestedAc = strtolower(trim((string) $request->query('ac_preference', '')));
        $selectedAc = in_array($requestedAc, $acInfo['options'], true)
            ? $requestedAc
            : ($acInfo['options'][0] ?? 'ac');
        $roomType['ac_quotes'] = $acQuotes;
        $roomType['quote'] = $acQuotes[$selectedAc] ?? PricingService::quote($roomType, $checkIn, $checkOut, $rooms, $adults, $children);
        $roomType['from_price'] = PricingService::fromPrice($roomType);
        $roomType['accent'] = AvailabilityService::accent((int) $roomType['id']);

        $others = DB::fetchAll(
            'SELECT rt.* FROM room_types rt WHERE rt.is_active = 1 AND rt.id <> ?
             AND (rt.pms_room_type_id IS NULL OR rt.id = (
                 SELECT MIN(duplicate.id) FROM room_types duplicate
                 WHERE duplicate.is_active = 1 AND duplicate.pms_room_type_id = rt.pms_room_type_id
             )) ORDER BY rt.sort_order ASC LIMIT 3',
            [(int) $roomType['id']]
        );
        foreach ($others as &$other) {
            $other['media'] = AvailabilityService::media((int) $other['id']);
            $other['from_price'] = PricingService::fromPrice($other);
            $other['quote'] = PricingService::quote($other, $checkIn, $checkOut, $rooms, $adults, $children);
            $other['accent'] = AvailabilityService::accent((int) $other['id']);
            $other['availability'] = AvailabilityService::forRoomType((int) $other['id'], $checkIn, $checkOut);
        }
        unset($other);

        return $this->view('rooms/show', [
            'title' => (string) (($roomType['seo_title'] ?: $roomType['name']) . ' — ' . App::hotel()['name']),
            'metaDescription' => (string) ($roomType['seo_description'] ?: $roomType['short_description'] ?: ''),
            'canonical' => url('rooms/' . $roomType['slug']),
            'room' => $roomType,
            'others' => $others,
            'checkIn' => $checkIn,
            'checkOut' => $checkOut,
            'adults' => $adults,
            'children' => $children,
            'roomCount' => $rooms,
            'acPreference' => $selectedAc,
            'selectedAc' => $selectedAc,
            'pmsOnline' => AvailabilityService::pmsOnline(),
            'bodyClass' => 'page-room',
        ]);
    }

    /** @return array{0: string, 1: string} */
    private function dates(Request $request): array
    {
        $checkIn = (string) $request->query('check_in', '');
        $checkOut = (string) $request->query('check_out', '');
        if (!preg_match('/^\d{4}-\d{2}-\d{2}$/', $checkIn) || strtotime($checkIn) === false) {
            $checkIn = (new \DateTimeImmutable('+1 day', App::timezone()))->format('Y-m-d');
        }
        if ($checkIn < App::today()) {
            $checkIn = App::today();
        }
        if (!preg_match('/^\d{4}-\d{2}-\d{2}$/', $checkOut) || strtotime($checkOut) === false) {
            $checkOut = (new \DateTimeImmutable($checkIn))->modify('+2 days')->format('Y-m-d');
        }
        if ($checkOut <= $checkIn) {
            $checkOut = (new \DateTimeImmutable($checkIn))->modify('+1 day')->format('Y-m-d');
        }
        return [$checkIn, $checkOut];
    }
}
