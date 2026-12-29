<?php

declare(strict_types=1);

namespace App\Services;

use App\Core\App;
use App\Core\DB;

/**
 * Review QR tokens sent by the connected Nexuzy PMS.
 *
 * A token is accepted only when the hotel name and hotel email in the sync
 * payload match this website's hotel profile. The same check is repeated when
 * a guest opens the QR link, so a token from another hotel can never work here.
 */
final class ReviewQrService
{
    public static function normalizeName(string $value): string
    {
        $clean = preg_replace('/\s+/', ' ', trim($value)) ?? trim($value);
        return mb_strtolower($clean);
    }

    public static function normalizeEmail(string $value): string
    {
        return mb_strtolower(trim($value));
    }

    /**
     * @param array<string, mixed>|null $hotel
     */
    public static function hotelMatches(string $hotelName, string $hotelEmail, ?array $hotel = null): bool
    {
        $hotel = $hotel ?? App::hotel();
        $name = self::normalizeName($hotelName);
        $email = self::normalizeEmail($hotelEmail);
        if ($name === '' || $email === '') {
            return false;
        }
        return $name === self::normalizeName((string) ($hotel['name'] ?? ''))
            && $email === self::normalizeEmail((string) ($hotel['email'] ?? ''));
    }

    /**
     * Applies a review.qr.sync event from the PMS.
     *
     * @param array<string, mixed> $payload
     * @param array<string, mixed>|null $connection
     */
    public static function sync(array $payload, ?array $connection = null): bool
    {
        $hotelName = trim((string) ($payload['hotel_name'] ?? ''));
        $hotelEmail = trim((string) ($payload['hotel_email'] ?? ''));
        if (!self::hotelMatches($hotelName, $hotelEmail)) {
            throw new \RuntimeException('Hotel name or email does not match this website.');
        }
        $connectionId = $connection !== null && isset($connection['id']) ? (int) $connection['id'] : null;
        $propertyId = isset($payload['pms_property_id']) && is_scalar($payload['pms_property_id'])
            ? mb_substr((string) $payload['pms_property_id'], 0, 80)
            : null;
        // The PMS can switch the Guest Review QR off in Settings. Deactivate
        // the printed token on this website until it is enabled again.
        if (array_key_exists('enabled', $payload) && !$payload['enabled']) {
            if ($connectionId !== null) {
                DB::run(
                    'UPDATE review_qr_codes SET is_active = 0, updated_at = UTC_TIMESTAMP() WHERE pms_connection_id = ?',
                    [$connectionId]
                );
            } elseif ($propertyId !== null) {
                DB::run(
                    'UPDATE review_qr_codes SET is_active = 0, updated_at = UTC_TIMESTAMP() WHERE pms_property_id = ?',
                    [$propertyId]
                );
            }
            return true;
        }
        $token = trim((string) ($payload['token'] ?? ''));
        if (preg_match('/^[A-Za-z0-9_-]{16,100}$/', $token) !== 1) {
            throw new \RuntimeException('The review QR token is invalid.');
        }
        $existing = DB::fetch('SELECT id, pms_connection_id FROM review_qr_codes WHERE token = ?', [$token]);
        DB::transaction(static function () use ($existing, $connectionId, $token, $hotelName, $hotelEmail, $propertyId): void {
            if ($existing) {
                DB::run(
                    'UPDATE review_qr_codes
                     SET pms_connection_id = ?, pms_property_id = ?, hotel_name = ?, hotel_email = ?,
                         is_active = 1, last_synced_at = UTC_TIMESTAMP(), updated_at = UTC_TIMESTAMP()
                     WHERE id = ?',
                    [$connectionId, $propertyId, mb_substr($hotelName, 0, 160), mb_substr(self::normalizeEmail($hotelEmail), 0, 190), (int) $existing['id']]
                );
            } else {
                DB::insert('review_qr_codes', [
                    'pms_connection_id' => $connectionId,
                    'token' => $token,
                    'pms_property_id' => $propertyId,
                    'hotel_name' => mb_substr($hotelName, 0, 160),
                    'hotel_email' => mb_substr(self::normalizeEmail($hotelEmail), 0, 190),
                    'is_active' => 1,
                    'last_synced_at' => gmdate('Y-m-d H:i:s'),
                    'updated_at' => gmdate('Y-m-d H:i:s'),
                ]);
            }
            if ($connectionId !== null) {
                // One active review QR per PMS connection. A regenerated token
                // replaces the old printed poster immediately.
                DB::run(
                    'UPDATE review_qr_codes SET is_active = 0, updated_at = UTC_TIMESTAMP()
                     WHERE pms_connection_id = ? AND token <> ? AND is_active = 1',
                    [$connectionId, $token]
                );
            }
        });
        return true;
    }

    /**
     * Returns the active token row only when it belongs to this hotel.
     *
     * @param array<string, mixed>|null $hotel
     * @return array<string, mixed>|null
     */
    public static function findActive(string $token, ?array $hotel = null): ?array
    {
        $token = trim($token);
        if (preg_match('/^[A-Za-z0-9_-]{16,100}$/', $token) !== 1) {
            return null;
        }
        $row = DB::fetch('SELECT * FROM review_qr_codes WHERE token = ? AND is_active = 1 LIMIT 1', [$token]);
        if (!$row) {
            return null;
        }
        if (!self::hotelMatches((string) $row['hotel_name'], (string) $row['hotel_email'], $hotel)) {
            return null;
        }
        return $row;
    }

    /**
     * Queues a review event for the PMS that owns the review QR, booking or
     * primary connection. Failure never blocks the website review itself.
     */
    public static function queueReview(int $reviewId, string $type = 'review.submitted', ?string $statusOverride = null): void
    {
        try {
            if (!PmsService::isConnected()) {
                return;
            }
            $review = DB::fetch('SELECT * FROM guest_reviews WHERE id = ?', [$reviewId]);
            if (!$review) {
                return;
            }
            $connectionId = null;
            if (!empty($review['qr_token'])) {
                $qr = DB::fetch('SELECT pms_connection_id FROM review_qr_codes WHERE token = ? LIMIT 1', [(string) $review['qr_token']]);
                if ($qr && !empty($qr['pms_connection_id'])) {
                    $connectionId = (int) $qr['pms_connection_id'];
                }
            }
            if ($connectionId === null && !empty($review['booking_id'])) {
                $booking = DB::fetch('SELECT pms_connection_id FROM bookings WHERE id = ? LIMIT 1', [(int) $review['booking_id']]);
                if ($booking && !empty($booking['pms_connection_id'])) {
                    $connectionId = (int) $booking['pms_connection_id'];
                }
            }
            if ($connectionId === null) {
                $primary = PmsService::connection();
                $connectionId = $primary ? (int) $primary['id'] : null;
            }

            $status = $statusOverride ?? (string) $review['status'];
            $rating = $review['rating'] !== null && $review['rating'] !== '' ? (int) $review['rating'] : null;
            // Room QR reviews pushed from the PMS keep the PMS review key, so
            // moderation updates reach the same PMS row and never duplicate it.
            $externalId = !empty($review['pms_review_key']) ? (string) $review['pms_review_key'] : (int) $review['id'];
            $payload = [
                'website_review_id' => $externalId,
                'source' => (string) ($review['source'] ?? 'website'),
                'guest_name' => (string) $review['guest_name'],
                'guest_email' => $review['guest_email'] !== null && $review['guest_email'] !== '' ? (string) $review['guest_email'] : null,
                'guest_location' => $review['guest_location'] !== null && $review['guest_location'] !== '' ? (string) $review['guest_location'] : null,
                'rating' => $rating,
                'title' => $review['title'] !== null && $review['title'] !== '' ? (string) $review['title'] : null,
                'message' => (string) $review['message'],
                'photo_url' => !empty($review['photo_path']) ? App::baseUrl() . '/' . ltrim((string) $review['photo_path'], '/') : null,
                'status' => $status,
                'created_at' => (string) $review['created_at'],
            ];
            $idempotency = 'review:' . $reviewId . ':' . $type . ':' . $status;
            PmsService::queue($type, $payload, 'guest_review', $reviewId, $idempotency, $connectionId);
        } catch (\Throwable $e) {
            \App\Core\Logger::warning('Review PMS queue failed: ' . $e->getMessage(), ['review_id' => $reviewId]);
        }
    }

    public static function notifyStatus(int $reviewId, string $status): void
    {
        self::queueReview($reviewId, 'review.updated', $status);
    }

    /**
     * Stores a Room QR guest review pushed by the connected Nexuzy PMS.
     *
     * The review is published straight away because the guest submitted it
     * through the room QR guest portal. The PMS review key keeps retries and
     * guest edits on the same website review row.
     *
     * @param array<string, mixed> $payload
     * @param array<string, mixed>|null $connection
     */
    public static function saveFromPmsReview(array $payload, ?array $connection = null): bool
    {
        $key = trim((string) ($payload['review_key'] ?? ''));
        if (preg_match('/^[A-Za-z0-9_.:-]{3,100}$/', $key) !== 1) {
            throw new \RuntimeException('The PMS review key is invalid.');
        }
        $hotelName = trim((string) ($payload['hotel_name'] ?? ''));
        $hotelEmail = trim((string) ($payload['hotel_email'] ?? ''));
        if ($hotelName !== '' && $hotelEmail !== '' && !self::hotelMatches($hotelName, $hotelEmail)) {
            throw new \RuntimeException('Hotel name or email does not match this website.');
        }
        $rating = max(1, min(5, (int) ($payload['rating'] ?? 5)));
        $guestName = mb_substr(trim((string) ($payload['guest_name'] ?? '')) ?: 'Guest', 0, 120);
        $title = mb_substr(trim((string) ($payload['title'] ?? '')), 0, 160) ?: null;
        $message = mb_substr(trim((string) ($payload['message'] ?? '')), 0, 2000);
        if ($message === '') {
            $message = 'Rated ' . $rating . ' out of 5 stars.';
        }
        $createdRaw = (string) ($payload['created_at'] ?? '');
        $createdTs = $createdRaw !== '' ? strtotime($createdRaw) : false;
        $createdAt = $createdTs !== false ? gmdate('Y-m-d H:i:s', $createdTs) : gmdate('Y-m-d H:i:s');

        $existing = DB::fetch('SELECT id FROM guest_reviews WHERE pms_review_key = ? LIMIT 1', [$key]);
        if ($existing) {
            DB::update('guest_reviews', [
                'guest_name' => $guestName,
                'rating' => $rating,
                'title' => $title,
                'message' => $message,
                'source' => 'room_qr',
                'status' => 'approved',
                'updated_at' => gmdate('Y-m-d H:i:s'),
            ], 'id = ?', [(int) $existing['id']]);
            return true;
        }
        DB::insert('guest_reviews', [
            'booking_id' => null,
            'source' => 'room_qr',
            'pms_review_key' => $key,
            'guest_name' => $guestName,
            'guest_location' => null,
            'guest_email' => null,
            'rating' => $rating,
            'title' => $title,
            'message' => $message,
            'photo_path' => null,
            'qr_token' => null,
            'status' => 'approved',
            'created_at' => $createdAt,
            'updated_at' => gmdate('Y-m-d H:i:s'),
        ]);
        return true;
    }
}
