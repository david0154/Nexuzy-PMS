<?php

declare(strict_types=1);

namespace App\Services;

use App\Core\App;
use App\Core\DB;
use App\Core\Settings;
use App\Support\BookingStatus;

/**
 * Availability display and provisional holds.
 *
 * The native PMS is the authoritative inventory source. This service only reads
 * the snapshot the PMS publishes and subtracts the website's own active holds.
 * A stale snapshot is reported as stale — never as guaranteed availability.
 */
final class AvailabilityService
{
    public const STALE_MINUTES = 15;

    /** @return array{known: bool, available: int, dates: array<string, int>, stale: bool, last_synced: ?string} */
    public static function forRoomType(int $roomTypeId, string $checkIn, string $checkOut): array
    {
        $nights = App::nights($checkIn, $checkOut);
        if ($nights <= 0) {
            return ['known' => false, 'available' => 0, 'dates' => [], 'stale' => true, 'last_synced' => null];
        }

        $rows = DB::fetchAll(
            'SELECT stay_date, available_count, updated_at FROM room_availability
             WHERE room_type_id = ? AND stay_date >= ? AND stay_date < ? ORDER BY stay_date ASC',
            [$roomTypeId, $checkIn, $checkOut]
        );

        $byDate = [];
        $stale = false;
        $lastSynced = null;
        foreach ($rows as $row) {
            $byDate[$row['stay_date']] = (int) $row['available_count'];
            if ($lastSynced === null || $row['updated_at'] > $lastSynced) {
                $lastSynced = (string) $row['updated_at'];
            }
            if (strtotime($row['updated_at'] . ' UTC') < time() - self::STALE_MINUTES * 60) {
                $stale = true;
            }
        }

        $holds = DB::fetchAll(
            "SELECT check_in, check_out, quantity FROM booking_holds
             WHERE room_type_id = ? AND status = 'active' AND expires_at > UTC_TIMESTAMP()
               AND check_in < ? AND check_out > ?",
            [$roomTypeId, $checkOut, $checkIn]
        );

        $known = count($byDate) >= $nights;
        $minimum = PHP_INT_MAX;
        $dateAvailability = [];
        for ($i = 0; $i < $nights; $i++) {
            $date = (new \DateTimeImmutable($checkIn))->modify('+' . $i . ' day')->format('Y-m-d');
            if (!array_key_exists($date, $byDate)) {
                $known = false;
                $dateAvailability[$date] = 0;
                $minimum = 0;
                continue;
            }
            $count = $byDate[$date];
            foreach ($holds as $hold) {
                if ($hold['check_in'] < $checkOut && $hold['check_out'] > $checkIn && $hold['check_in'] <= $date && $hold['check_out'] > $date) {
                    $count -= (int) $hold['quantity'];
                }
            }
            $count = max(0, $count);
            $dateAvailability[$date] = $count;
            $minimum = min($minimum, $count);
        }

        return [
            'known' => $known,
            'available' => $known ? max(0, (int) ($minimum === PHP_INT_MAX ? 0 : $minimum)) : 0,
            'dates' => $dateAvailability,
            'stale' => $stale || !$known,
            'last_synced' => $lastSynced,
        ];
    }

    /**
     * Live, cached or missing inventory. "cached" means the PMS has gone quiet
     * but its last published snapshot is still on file, so the website keeps
     * selling from that data instead of closing the booking engine.
     */
    public static function mode(int $roomTypeId, string $checkIn, string $checkOut): string
    {
        $availability = self::forRoomType($roomTypeId, $checkIn, $checkOut);
        if (!$availability['known']) {
            return 'none';
        }
        return (self::pmsOnline() && !$availability['stale']) ? 'live' : 'cached';
    }

    /**
     * Whether the last known inventory allows this many rooms. A stale snapshot
     * is still used: the PMS pushes confirmations when it reconnects, and a
     * paid booking it cannot honour is refunded.
     */
    public static function sellable(int $roomTypeId, string $checkIn, string $checkOut, int $rooms = 1): bool
    {
        $availability = self::forRoomType($roomTypeId, $checkIn, $checkOut);
        return $availability['known'] && $availability['available'] >= max(1, $rooms);
    }

    public static function pmsOnline(): bool
    {
        $connection = PmsService::connection();
        if (!$connection) {
            return false;
        }
        $last = $connection['last_availability_at'] ?: $connection['last_heartbeat_at'] ?: $connection['last_sync_at'];
        if (!$last) {
            return false;
        }
        return strtotime($last . ' UTC') > time() - self::STALE_MINUTES * 60;
    }

    /**
     * Availability search used by the rooms page and booking form.
     *
     * @return array{check_in: string, check_out: string, nights: int, rooms: array<int, array<string, mixed>>, pms_online: bool}
     */
    public static function search(string $checkIn, string $checkOut, int $adults, int $children, int $rooms = 1): array
    {
        $guests = max(1, $adults + $children);
        // Keep one public category per PMS room-type ID. Reconnects or older
        // imports can leave historical duplicate rows in the catalogue.
        $roomTypes = DB::fetchAll(
            'SELECT rt.* FROM room_types rt
             WHERE rt.is_active = 1
               AND (rt.pms_room_type_id IS NULL OR rt.id = (
                   SELECT MIN(duplicate.id) FROM room_types duplicate
                   WHERE duplicate.is_active = 1 AND duplicate.pms_room_type_id = rt.pms_room_type_id
               ))
             ORDER BY rt.sort_order ASC, rt.base_rate ASC'
        );
        $results = [];
        $online = self::pmsOnline();

        foreach ($roomTypes as $roomType) {
            $capacity = (int) ($roomType['max_occupancy'] ?: $roomType['adult_capacity'] ?: 2) * max(1, $rooms);
            $availability = self::forRoomType((int) $roomType['id'], $checkIn, $checkOut);
            $acInfo = self::acInfo($roomType);
            $acQuotes = [];
            foreach (($acInfo['options'] ?: ['ac']) as $option) {
                $acQuotes[$option] = PricingService::quote($roomType, $checkIn, $checkOut, $rooms, $adults, $children, null, $option);
            }
            $quote = $acQuotes[$acInfo['options'][0] ?? 'ac'] ?? PricingService::quote($roomType, $checkIn, $checkOut, $rooms, $adults, $children);
            $roomType['ac_quotes'] = $acQuotes;
            $roomType['media'] = self::media((int) $roomType['id']);
            $roomType['amenity_list'] = self::amenities($roomType);
            $roomType['quote'] = $quote;
            $roomType['from_price'] = PricingService::fromPrice($roomType);
            $roomType['availability'] = $availability;
            $roomType['fits_guests'] = $capacity >= $guests;
            // The last published snapshot is enough to keep taking bookings;
            // the PMS confirms (or the payment is refunded) when it reconnects.
            $roomType['bookable'] = $availability['known']
                && $availability['available'] >= max(1, $rooms)
                && $roomType['fits_guests'];
            $roomType['accent'] = self::accent((int) $roomType['id']);
            $results[] = $roomType;
        }

        return [
            'check_in' => $checkIn,
            'check_out' => $checkOut,
            'nights' => App::nights($checkIn, $checkOut),
            'rooms' => $results,
            'pms_online' => $online,
            'availability_mode' => $online ? 'live' : 'cached',
        ];
    }

    /** @return array<int, array<string, mixed>> */
    public static function media(int $roomTypeId): array
    {
        return DB::fetchAll(
            'SELECT * FROM room_media WHERE room_type_id = ? ORDER BY sort_order ASC, id ASC',
            [$roomTypeId]
        );
    }

    /** @return array<int, string> */
    public static function amenities(array $roomType): array
    {
        $raw = (string) ($roomType['amenities'] ?? '');
        if ($raw === '') {
            return [];
        }
        $decoded = json_decode($raw, true);
        if (is_array($decoded)) {
            return array_values(array_filter(array_map('strval', $decoded)));
        }
        return array_values(array_filter(array_map('trim', explode(',', $raw)), 'strlen'));
    }

    /**
     * AC and Non-AC choice the PMS published for a room category.
     *
     * Older rows carry no AC data, so the choice appears only when the hotel
     * system has sent it.
     *
     * @return array{options: array<int, string>, counts: array<string, int>, has_ac: bool, has_non_ac: bool, label: string}
     */
    public static function acInfo(array $room): array
    {
        $options = [];
        $raw = trim((string) ($room['ac_options'] ?? ''));
        if ($raw !== '') {
            $decoded = json_decode($raw, true);
            $values = is_array($decoded) ? $decoded : explode(',', $raw);
            foreach ($values as $value) {
                $value = strtolower(trim((string) $value));
                if (in_array($value, ['ac', 'non_ac'], true) && !in_array($value, $options, true)) {
                    $options[] = $value;
                }
            }
        }
        if ($options === []) {
            $type = strtolower(trim((string) ($room['ac_type'] ?? '')));
            if (in_array($type, ['ac', 'non_ac'], true)) {
                $options[] = $type;
            } elseif ($type === 'mixed' || $type === 'both') {
                // Both means the category holds rooms set to AC and rooms that
                // can serve either type, so the guest still picks a type.
                $options = ['ac', 'non_ac'];
            }
        }

        $counts = ['ac' => 0, 'non_ac' => 0];
        $countRaw = trim((string) ($room['ac_room_counts'] ?? ''));
        if ($countRaw !== '') {
            $decoded = json_decode($countRaw, true);
            if (is_array($decoded)) {
                $counts['ac'] = max(0, (int) ($decoded['ac'] ?? 0));
                $counts['non_ac'] = max(0, (int) ($decoded['non_ac'] ?? 0));
            }
        }

        $labels = array_map([self::class, 'acLabel'], $options);
        return [
            'options' => $options,
            'counts' => $counts,
            'has_ac' => in_array('ac', $options, true),
            'has_non_ac' => in_array('non_ac', $options, true),
            'label' => implode(' and ', $labels),
        ];
    }

    public static function acLabel(string $option): string
    {
        return $option === 'non_ac' ? 'Non-AC' : 'AC';
    }

    public static function accent(int $id): string
    {
        $palette = ['teal', 'amber', 'indigo', 'rose'];
        return $palette[abs($id) % count($palette)];
    }

    /**
     * Creates a provisional local hold for a pending request.
     */
    public static function createHold(int $bookingId, int $roomTypeId, string $checkIn, string $checkOut, int $quantity, string $expiresAtUtc): int
    {
        return DB::insert('booking_holds', [
            'booking_id' => $bookingId,
            'room_type_id' => $roomTypeId,
            'check_in' => $checkIn,
            'check_out' => $checkOut,
            'quantity' => max(1, $quantity),
            'status' => 'active',
            'expires_at' => $expiresAtUtc,
        ]);
    }

    public static function releaseHolds(int $bookingId, string $status = 'released'): void
    {
        DB::run(
            'UPDATE booking_holds SET status = ?, released_at = UTC_TIMESTAMP() WHERE booking_id = ? AND status = ?',
            [$status, $bookingId, 'active']
        );
    }

    public static function expireHolds(): int
    {
        return DB::run(
            "UPDATE booking_holds SET status = 'expired', released_at = UTC_TIMESTAMP()
             WHERE status = 'active' AND expires_at <= UTC_TIMESTAMP()"
        )->rowCount();
    }

    public static function holdEnabled(): bool
    {
        return Settings::bool('hold_enabled', true);
    }

    public static function holdMinutes(): int
    {
        return max(15, Settings::int('hold_minutes', 240));
    }
}
