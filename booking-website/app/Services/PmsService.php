<?php

declare(strict_types=1);

namespace App\Services;

use App\Core\App;
use App\Core\Config;
use App\Core\Crypto;
use App\Core\DB;
use App\Core\Logger;
use App\Core\Settings;
use App\Models\Booking;
use App\Support\BookingStatus;

/**
 * Nexuzy PMS integration.
 *
 * The native PMS always initiates the outbound HTTPS connection to this
 * website, so no hotel router port is opened and the PMS administrative
 * interface is never exposed. Requests are signed with HMAC-SHA256 over a
 * timestamp + nonce + body hash, with replay protection and idempotent events.
 */
final class PmsService
{
    public const MAX_CLOCK_SKEW = 300;
    private const PERMISSIONS = [
        'hotel.profile', 'roomtype.sync', 'availability.sync', 'reservation.sync',
        'payment.sync', 'cancellation.sync', 'review.sync',
    ];

    /**
     * Every active PMS connection, newest first. A hotel group can pair the
     * website with more than one Nexuzy PMS installation; each has its own key
     * and owns its own room categories.
     *
     * @return array<int, array<string, mixed>>
     */
    public static function connections(): array
    {
        return DB::fetchAll('SELECT * FROM pms_connections WHERE is_active = 1 ORDER BY id DESC');
    }

    /** @param array<string, mixed>|null $row */
    private static function cacheConnection(?array $row): void
    {
        self::$connectionCache["id:" . (int) ($row['id'] ?? 0)] = $row;
    }

    /** @var array<string, array<string, mixed>|null> */
    private static array $connectionCache = [];

    /** @return array<string, mixed>|null */
    public static function connection(?int $id = null): ?array
    {
        $key = 'id:' . (int) ($id ?? 0);
        if (array_key_exists($key, self::$connectionCache)) {
            return self::$connectionCache[$key];
        }
        $row = $id === null
            ? DB::fetch('SELECT * FROM pms_connections WHERE is_active = 1 ORDER BY id ASC LIMIT 1')
            : DB::fetch('SELECT * FROM pms_connections WHERE id = ? AND is_active = 1', [$id]);
        self::$connectionCache[$key] = $row ?: null;
        return $row ?: null;
    }

    /** Drops the in-process connection cache (after a write, or in tests). */
    public static function resetCache(): void
    {
        self::$connectionCache = [];
    }

    /**
     * Resolves the connection that owns a room category. Falls back to the
     * primary connection when a room has not been linked explicitly.
     *
     * @return array<string, mixed>|null
     */
    public static function connectionForRoomType(int $roomTypeId): ?array
    {
        $connectionId = DB::value('SELECT pms_connection_id FROM room_types WHERE id = ?', [$roomTypeId]);
        if ($connectionId !== null && (int) $connectionId > 0) {
            $connection = self::connection((int) $connectionId);
            if ($connection) {
                return $connection;
            }
        }
        return self::connection();
    }

    /** @param array<string, mixed> $booking
     *  @return array<string, mixed>|null */
    public static function connectionForBooking(array $booking): ?array
    {
        $connectionId = isset($booking['pms_connection_id']) ? (int) $booking['pms_connection_id'] : 0;
        if ($connectionId > 0) {
            $connection = self::connection($connectionId);
            if ($connection) {
                return $connection;
            }
        }
        return self::connectionForRoomType((int) ($booking['room_type_id'] ?? 0));
    }

    /**
     * The mailbox that receives this hotel's reservation notifications. The
     * connection's hotel email wins, then the hotel's reservations email, then
     * the global staff notification address.
     */
    public static function hotelEmailForBooking(array $booking): string
    {
        $connection = self::connectionForBooking($booking);
        foreach ([
            (string) ($connection['hotel_email'] ?? ''),
            (string) Settings::get('hotel_email', ''),
            (string) Settings::get('admin_notification_email', ''),
            (string) ($booking['guest_email'] ?? ''),
        ] as $candidate) {
            if (filter_var($candidate, FILTER_VALIDATE_EMAIL)) {
                return $candidate;
            }
        }
        return '';
    }

    public static function isConnected(): bool
    {
        return self::connection() !== null;
    }

    public static function connectionStatus(?array $connection = null): array
    {
        $connection = $connection ?? self::connection();
        if (!$connection) {
            return [
                'connected' => false,
                'online' => false,
                'label' => 'Not connected',
                'detail' => 'No Nexuzy PMS connection has been configured yet.',
                'last_sync' => null,
                'last_contact' => null,
                'minutes_since' => null,
                'reason' => 'no_connection',
                'hint' => 'Open Settings → Nexuzy Booking Website, generate the credentials and paste them into Nexuzy PMS.',
                'pending' => 0,
                'failed' => 0,
                'key_id' => null,
                'last_error' => null,
            ];
        }
        $online = AvailabilityService::pmsOnline();

        // Every inbound call stamps one of these three columns. Taking the
        // newest of them tells an administrator when the hotel system actually
        // reached the website, which a stale availability row alone does not.
        $stamps = array_filter([
            'availability' => (string) ($connection['last_availability_at'] ?? ''),
            'heartbeat' => (string) ($connection['last_heartbeat_at'] ?? ''),
            'sync' => (string) ($connection['last_sync_at'] ?? ''),
        ], static fn (string $value): bool => $value !== '');
        arsort($stamps);
        $last = $stamps ? (string) reset($stamps) : null;
        $minutesSince = $last !== null ? (int) floor((time() - (int) strtotime($last . ' UTC')) / 60) : null;

        $pending = (int) DB::value("SELECT COUNT(*) FROM sync_events WHERE direction = 'to_pms' AND status = 'pending'");
        $failed = (int) DB::value("SELECT COUNT(*) FROM sync_events WHERE status = 'failed'");
        $failedInbound = (int) DB::value("SELECT COUNT(*) FROM sync_events WHERE direction = 'from_pms' AND status = 'failed'");

        if ($online) {
            $reason = 'ok';
            $hint = '';
            $label = 'Connected and syncing';
            $detail = 'Live availability is current. New reservations are validated by the PMS.';
        } else {
            $label = 'PMS offline';
            if ($failedInbound > 0) {
                $reason = 'rejected_events';
                $hint = 'Nexuzy PMS is reaching this website, but ' . $failedInbound . ' sync event(s) could not be applied. Open Logs → PMS sync, read the error on the failed row and press Retry.';
            } elseif ($minutesSince === null) {
                $reason = 'never_contacted';
                $hint = 'This website has never received a sync from Nexuzy PMS. In Nexuzy PMS open Settings → Integrations → Nexuzy Booking Website, paste the website URL and the credentials shown in Settings → Nexuzy Booking Website here, save, then run a sync.';
            } else {
                $reason = 'stale';
                $hint = 'Last contact was ' . self::humanMinutes($minutesSince) . ' ago. In Nexuzy PMS check the website URL and credentials and run a sync. The website cannot pull inventory by itself, so the fix always starts in the PMS.';
            }
            $detail = 'The hotel system has not synced recently. Availability is not guaranteed and online payment is paused. ' . $hint;
        }

        return [
            'connected' => true,
            'online' => $online,
            'label' => $label,
            'detail' => $detail,
            'last_sync' => $last,
            'last_contact' => $last,
            'minutes_since' => $minutesSince,
            'reason' => $reason,
            'hint' => $hint,
            'pending' => $pending,
            'failed' => $failed,
            'failed_inbound' => $failedInbound,
            'key_id' => $connection['key_id'],
            'last_error' => $connection['last_error'],
        ];
    }

    /** "4 hours" / "12 minutes" — used in the sync warning copy. */
    private static function humanMinutes(int $minutes): string
    {
        if ($minutes < 1) {
            return 'less than a minute';
        }
        if ($minutes < 60) {
            return $minutes . ' minute' . ($minutes === 1 ? '' : 's');
        }
        $hours = (int) floor($minutes / 60);
        if ($hours < 24) {
            return $hours . ' hour' . ($hours === 1 ? '' : 's');
        }
        $days = (int) floor($hours / 24);
        return $days . ' day' . ($days === 1 ? '' : 's');
    }

    /**
     * Creates (or rotates) the website side of the connection. The PMS holds
     * the matching secret; it is stored encrypted here because the website must
     * verify inbound signatures.
     *
     * @return array{key_id: string, secret: string}
     */
    public static function createConnection(string $label = '', string $hotelName = '', string $hotelEmail = ''): array
    {
        $keyId = 'nxb_' . bin2hex(random_bytes(12));
        $secret = Crypto::randomToken(32);
        $label = mb_substr(trim($label), 0, 120) ?: 'Nexuzy PMS';
        // Left empty on purpose: the PMS pushes its own hotel name and mailbox
        // on the first profile sync, so the administrator only pastes
        // credentials. A label is still stored so the panel has something to show.
        $hotelName = mb_substr(trim($hotelName), 0, 160) ?: null;
        $hotelEmail = filter_var(trim($hotelEmail), FILTER_VALIDATE_EMAIL) ? trim($hotelEmail) : null;
        DB::insert('pms_connections', [
            'label' => $label,
            'hotel_name' => $hotelName ?: null,
            'hotel_email' => $hotelEmail,
            'key_id' => $keyId,
            'secret_enc' => Crypto::encrypt($secret),
            'secret_hint' => substr($secret, -4),
            'is_active' => 1,
            'permissions' => json_encode(self::PERMISSIONS),
            'settings' => json_encode([
                'sync_interval' => 10,
                'availability_days' => 90,
            ]),
        ]);
        self::$connectionCache = [];
        return [
            'id' => (int) DB::value('SELECT id FROM pms_connections WHERE key_id = ?', [$keyId]),
            'key_id' => $keyId,
            'secret' => $secret,
            'label' => $label,
            'hotel_name' => $hotelName,
            'hotel_email' => $hotelEmail,
        ];
    }

    public static function revokeConnection(?int $id = null): void
    {
        if ($id === null) {
            DB::run('UPDATE pms_connections SET is_active = 0, revoked_at = UTC_TIMESTAMP() WHERE is_active = 1');
        } else {
            DB::run('UPDATE pms_connections SET is_active = 0, revoked_at = UTC_TIMESTAMP() WHERE id = ?', [$id]);
        }
        self::$connectionCache = [];
    }

    /** @return string|null */
    public static function secretFor(array $connection): ?string
    {
        return Crypto::decrypt((string) $connection['secret_enc']);
    }

    public static function bodyHash(string $body): string
    {
        return hash('sha256', $body);
    }

    public static function signature(string $secret, string $timestamp, string $nonce, string $body): string
    {
        return hash_hmac('sha256', $timestamp . "\n" . $nonce . "\n" . self::bodyHash($body), $secret);
    }

    /**
     * Verifies an inbound PMS request. Returns an error response on failure.
     *
     * @return array{ok: bool, connection?: array<string, mixed>, error?: string}
     */
    public static function authenticate(\App\Core\Request $request): array
    {
        $keyId = (string) $request->header('x-nxb-key');
        $timestamp = (string) $request->header('x-nxb-timestamp');
        $nonce = (string) $request->header('x-nxb-nonce');
        $signature = (string) $request->header('x-nxb-signature');

        if ($keyId === '' || $timestamp === '' || $nonce === '' || $signature === '') {
            return ['ok' => false, 'error' => 'missing_credentials'];
        }
        if (!ctype_digit($timestamp)) {
            return ['ok' => false, 'error' => 'invalid_timestamp'];
        }
        if (abs(time() - (int) $timestamp) > self::MAX_CLOCK_SKEW) {
            return ['ok' => false, 'error' => 'stale_timestamp'];
        }
        if (strlen($nonce) < 8 || strlen($nonce) > 80) {
            return ['ok' => false, 'error' => 'invalid_nonce'];
        }

        $connection = DB::fetch('SELECT * FROM pms_connections WHERE key_id = ? AND is_active = 1', [$keyId]);
        if (!$connection) {
            Logger::security('pms_unknown_key', null, $request->ip(), substr($keyId, 0, 40));
            return ['ok' => false, 'error' => 'unknown_key'];
        }
        $secret = self::secretFor($connection);
        if ($secret === null) {
            return ['ok' => false, 'error' => 'secret_unreadable'];
        }

        $body = (string) ($request->rawBody() ?? '');
        $expected = self::signature($secret, $timestamp, $nonce, $body);
        if (!hash_equals($expected, $signature)) {
            Logger::security('pms_bad_signature', null, $request->ip(), $request->path());
            return ['ok' => false, 'error' => 'invalid_signature'];
        }

        // Replay protection: a nonce is accepted once per five minutes.
        try {
            DB::insert('pms_nonces', ['nonce' => $nonce]);
        } catch (\PDOException $e) {
            return ['ok' => false, 'error' => 'replayed_nonce'];
        }

        return ['ok' => true, 'connection' => $connection];
    }

    /**
     * Pulls pending events for the PMS and marks them delivered. An event stays
     * delivered (not processed) until the PMS acknowledges it, so a network drop
     * cannot lose a reservation request.
     *
     * @return array<int, array<string, mixed>>
     */
    public static function pull(int $limit = 25, ?int $connectionId = null): array
    {
        $scope = '';
        $params = [];
        if ($connectionId !== null) {
            // NULL is kept for events queued before connections were named, so
            // an upgraded installation still delivers them once.
            $scope = ' AND (connection_id = ? OR connection_id IS NULL)';
            $params[] = $connectionId;
        }
        $events = DB::fetchAll(
            "SELECT * FROM sync_events
             WHERE direction = 'to_pms' AND status IN ('pending','delivered')
               AND available_at <= UTC_TIMESTAMP()" . $scope . "
             ORDER BY id ASC LIMIT " . max(1, min(50, $limit)),
            $params
        );
        if (!$events) {
            return [];
        }
        $ids = array_map(static fn ($e) => (int) $e['id'], $events);
        $placeholders = implode(',', array_fill(0, count($ids), '?'));
        DB::run(
            "UPDATE sync_events SET status = 'delivered', attempts = attempts + 1, delivered_at = UTC_TIMESTAMP()
             WHERE id IN ($placeholders) AND status = 'pending'",
            $ids
        );
        return array_map(static function (array $event): array {
            return [
                'event_id' => $event['event_id'],
                'type' => $event['event_type'],
                'payload' => json_decode((string) $event['payload'], true) ?: [],
                'created_at' => $event['created_at'],
            ];
        }, $events);
    }

    /** @param array<int, string> $eventIds */
    public static function acknowledge(array $eventIds, ?int $connectionId = null): int
    {
        if (!$eventIds) {
            return 0;
        }
        $clean = array_values(array_filter(array_map('strval', $eventIds), static fn ($id) => preg_match('/^[a-f0-9\-]{8,64}$/i', $id) === 1));
        if (!$clean) {
            return 0;
        }
        $placeholders = implode(',', array_fill(0, count($clean), '?'));
        $params = $clean;
        $scope = '';
        if ($connectionId !== null) {
            $scope = ' AND (connection_id = ? OR connection_id IS NULL)';
            $params[] = $connectionId;
        }
        return DB::run(
            "UPDATE sync_events SET status = 'processed', processed_at = UTC_TIMESTAMP()
             WHERE event_id IN ($placeholders) AND status IN ('delivered','pending')" . $scope,
            $params
        )->rowCount();
    }

    /**
     * Adds an event to the outbound queue.
     */
    public static function queue(string $type, array $payload, ?string $aggregateType = null, ?int $aggregateId = null, ?string $idempotencyKey = null, ?int $connectionId = null): ?string
    {
        if (!self::isConnected()) {
            Logger::warning('PMS event not queued: no active connection', ['type' => $type]);
            return null;
        }

        if ($idempotencyKey !== null) {
            $existing = DB::fetch(
                "SELECT event_id FROM sync_events WHERE idempotency_key = ? AND status IN ('pending','delivered','processed')",
                [$idempotencyKey]
            );
            if ($existing) {
                return $existing['event_id'];
            }
        }

        // Only one reservation request may wait per booking.
        if ($type === 'reservation.request' && $aggregateId !== null) {
            $pending = DB::fetch(
                "SELECT event_id FROM sync_events WHERE direction = 'to_pms' AND event_type = 'reservation.request'
                 AND aggregate_id = ? AND status IN ('pending','delivered')",
                [(string) $aggregateId]
            );
            if ($pending) {
                return $pending['event_id'];
            }
        }

        $eventId = Crypto::uuid();
        try {
            DB::insert('sync_events', [
                'event_id' => $eventId,
                'direction' => 'to_pms',
                'connection_id' => $connectionId,
                'event_type' => $type,
                'aggregate_type' => $aggregateType,
                'aggregate_id' => $aggregateId !== null ? (string) $aggregateId : null,
                'idempotency_key' => $idempotencyKey !== null ? mb_substr($idempotencyKey, 0, 190) : null,
                'payload' => json_encode($payload, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES),
                'status' => 'pending',
            ]);
        } catch (\PDOException $e) {
            // Duplicate idempotency key from a concurrent request.
            return DB::value('SELECT event_id FROM sync_events WHERE idempotency_key = ?', [$idempotencyKey]);
        }
        return $eventId;
    }

    public static function queueReservationRequest(array $booking): ?string
    {
        $connection = self::connectionForBooking($booking);
        if (!$connection) {
            return null;
        }
        return self::queue(
            'reservation.request',
            self::reservationPayload($booking, $connection),
            'booking',
            (int) $booking['id'],
            null,
            (int) $connection['id']
        );
    }

    public static function reservationPayload(array $booking, ?array $connection = null): array
    {
        $roomType = DB::fetch('SELECT * FROM room_types WHERE id = ?', [(int) $booking['room_type_id']]);
        $connection = $connection ?? self::connectionForBooking($booking);
        return [
            'connection_key' => $connection['key_id'] ?? null,
            'hotel_name' => $connection['hotel_name'] ?? ($connection['label'] ?? null),
            'hotel_email' => $connection['hotel_email'] ?? null,
            'website_booking_id' => (int) $booking['id'],
            'request_reference' => $booking['request_reference'],
            'booking_number' => $booking['booking_number'],
            'pms_room_type_id' => $roomType['pms_room_type_id'] ?? null,
            'room_type_name' => $roomType['name'] ?? '',
            'check_in' => $booking['check_in'],
            'check_out' => $booking['check_out'],
            'nights' => (int) $booking['nights'],
            'rooms' => (int) $booking['rooms'],
            'ac_preference' => $booking['ac_preference'] ?? null,
            'room_ac_type' => $roomType['ac_type'] ?? null,
            'adults' => (int) $booking['adults'],
            'children' => (int) $booking['children'],
            'rate_per_night' => (float) $booking['rate_per_night'],
            'room_total' => (float) ($booking['room_total'] ?? 0),
            'original_room_total' => isset($booking['original_room_total']) && $booking['original_room_total'] !== null ? (float) $booking['original_room_total'] : null,
            'website_price_adjustment' => (float) ($booking['website_price_adjustment'] ?? 0),
            'discount_total' => (float) ($booking['discount_total'] ?? 0),
            'tax_total' => (float) ($booking['tax_total'] ?? 0),
            'tax_rate' => (float) ($roomType['tax_rate'] ?? 0),
            'total_amount' => (float) $booking['total_amount'],
            'advance_amount' => (float) $booking['advance_amount'],
            'paid_amount' => (float) $booking['paid_amount'],
            'currency' => $booking['currency'],
            'booking_method' => $booking['booking_method'],
            'hold' => AvailabilityService::holdEnabled(),
            'hold_until' => $booking['hold_until'],
            'special_requests' => $booking['special_requests'],
            'guest_verified' => !empty($booking['customer_id']) || !empty($booking['guest_verified']),
            'guest' => [
                'name' => $booking['guest_name'],
                'email' => $booking['guest_email'],
                'phone' => $booking['guest_phone'],
                'address' => $booking['guest_address'],
                'city' => $booking['guest_city'],
                'country' => $booking['guest_country'],
                'gstin' => $booking['guest_gstin'],
                'verified' => !empty($booking['customer_id']) || !empty($booking['guest_verified']),
            ],
            'payments' => array_map(static fn ($p) => [
                'amount' => (float) $p['amount'],
                'method' => $p['method'],
                'gateway' => $p['gateway'],
                'reference' => $p['razorpay_payment_id'] ?: $p['transaction_ref'],
                'paid_at' => $p['paid_at'],
            ], DB::fetchAll("SELECT * FROM payments WHERE booking_id = ? AND status = 'paid'", [(int) $booking['id']])),
            'website_url' => App::baseUrl(),
            'created_at' => $booking['created_at'],
        ];
    }

    /**
     * Processes one inbound event from the PMS. Every event is stored before it
     * is applied, and event_id is unique, so a duplicate delivery is a no-op.
     *
     * @return array{ok: bool, duplicate?: bool, error?: string}
     */
    public static function processInbound(array $event, ?array $connection = null): array
    {
        $eventId = (string) ($event['event_id'] ?? '');
        $type = (string) ($event['type'] ?? '');
        $payload = $event['payload'] ?? [];

        // Event ids are opaque to the website; accept UUIDs, ULIDs and prefixed
        // hex ids alike, but nothing that could be used for SQL or HTML tricks.
        if (!preg_match('/^[A-Za-z0-9_.:-]{8,80}$/', $eventId) || $type === '' || !is_array($payload)) {
            return ['ok' => false, 'error' => 'invalid_event'];
        }

        $existing = DB::fetch('SELECT * FROM sync_events WHERE event_id = ?', [$eventId]);
        if ($existing) {
            if (in_array($existing['status'], ['processed', 'failed'], true)) {
                return ['ok' => true, 'duplicate' => true];
            }
            $rowId = (int) $existing['id'];
        } else {
            $rowId = DB::insert('sync_events', [
                'event_id' => $eventId,
                'direction' => 'from_pms',
                'connection_id' => isset($connection['id']) ? (int) $connection['id'] : null,
                'event_type' => $type,
                'payload' => json_encode($payload, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES),
                'status' => 'pending',
            ]);
        }

        try {
            $result = self::applyInbound($type, $payload, $connection);
            if ($result === false) {
                DB::run("UPDATE sync_events SET status = 'failed', last_error = ?, processed_at = UTC_TIMESTAMP() WHERE id = ?", ['Unknown or malformed event', $rowId]);
                return ['ok' => false, 'error' => 'unsupported_event'];
            }
            DB::run("UPDATE sync_events SET status = 'processed', processed_at = UTC_TIMESTAMP(), last_error = NULL WHERE id = ?", [$rowId]);
            DB::run('UPDATE pms_connections SET last_sync_at = UTC_TIMESTAMP(), last_error = NULL WHERE is_active = 1');
            return ['ok' => true];
        } catch (\Throwable $e) {
            Logger::error('PMS inbound event failed: ' . $e->getMessage(), ['type' => $type, 'event' => $eventId]);
            DB::run("UPDATE sync_events SET status = 'failed', last_error = ? WHERE id = ?", [mb_substr($e->getMessage(), 0, 500), $rowId]);
            DB::run('UPDATE pms_connections SET last_error = ? WHERE is_active = 1', [mb_substr($e->getMessage(), 0, 500)]);
            return ['ok' => false, 'error' => 'processing_failed'];
        }
    }

    /**
     * @return bool|null false when the event type is unknown
     */
    private static function applyInbound(string $type, array $payload, ?array $connection = null): ?bool
    {
        switch ($type) {
            case 'hotel.profile':
                // The public website has one hotel identity. Only the primary
                // connection may rewrite it; additional connections still own
                // their room categories and bookings.
                $primary = self::connection();
                if ($connection === null || $primary === null || (int) $connection['id'] === (int) $primary['id']) {
                    self::applyHotelProfile($payload, $connection);
                }
                return true;

            case 'roomtype.sync':
                self::applyRoomTypes($payload, $connection);
                return true;

            case 'availability.snapshot':
                self::applyAvailability($payload, $connection);
                return true;

            case 'booking.confirmed':
                $bookingId = self::resolveBooking($payload, $connection);
                if ($bookingId === null) {
                    return false;
                }
                BookingService::confirmFromPms($bookingId, $payload);
                return true;

            case 'booking.held':
                $bookingId = self::resolveBooking($payload, $connection);
                if ($bookingId === null) {
                    return false;
                }
                BookingService::holdConfirmedFromPms($bookingId, $payload);
                return true;

            case 'booking.rejected':
                $bookingId = self::resolveBooking($payload, $connection);
                if ($bookingId === null) {
                    return false;
                }
                BookingService::rejectFromPms($bookingId, (string) ($payload['reason'] ?? 'The hotel could not confirm availability.'), $payload);
                return true;

            case 'booking.cancelled':
                $bookingId = self::resolveBooking($payload, $connection);
                if ($bookingId === null) {
                    return false;
                }
                $booking = Booking::find($bookingId);
                $alreadyCancelled = $booking && in_array($booking['status'], [BookingStatus::CANCELLED, BookingStatus::EXPIRED], true);
                if ($booking && !$alreadyCancelled) {
                    BookingService::cancel($bookingId, (string) ($payload['reason'] ?? 'Cancelled in Nexuzy PMS'), 'pms', $payload['pms_reservation_id'] ?? null, false);
                }
                // The hotel may cancel and refund in the same PMS action. Record
                // the refund even when the booking was cancelled in an earlier
                // event, so the guest always sees the money returned.
                if ((float) ($payload['refund_amount'] ?? 0) > 0) {
                    RefundService::recordPmsRefund($bookingId, $payload);
                }
                return true;

            case 'payment.refunded':
                $bookingId = self::resolveBooking($payload, $connection);
                if ($bookingId === null) {
                    return false;
                }
                RefundService::recordPmsRefund($bookingId, $payload);
                return true;

            case 'payment.recorded':
                $bookingId = self::resolveBooking($payload, $connection);
                if ($bookingId === null) {
                    return false;
                }
                PaymentService::recordPmsPayment($bookingId, $payload);
                return true;

            case 'review.qr.sync':
                ReviewQrService::sync($payload, $connection);
                return true;

            case 'review.push':
                ReviewQrService::saveFromPmsReview($payload, $connection);
                return true;

            case 'sync.ping':
                return true;

            case 'sync.error':
                DB::run('UPDATE pms_connections SET last_error = ? WHERE is_active = 1', [
                    mb_substr((string) ($payload['message'] ?? 'Unknown PMS error'), 0, 500),
                ]);
                return true;
        }
        return false;
    }

    private static function resolveBooking(array $payload, ?array $connection = null): ?int
    {
        $candidates = [];
        if (!empty($payload['website_booking_id']) && is_numeric($payload['website_booking_id'])) {
            $candidates[] = ['id = ?', [(int) $payload['website_booking_id']]];
        }
        if (!empty($payload['request_reference'])) {
            $candidates[] = ['request_reference = ?', [(string) $payload['request_reference']]];
        }
        if (!empty($payload['booking_number'])) {
            $candidates[] = ['booking_number = ?', [(string) $payload['booking_number']]];
        }

        foreach ($candidates as [$where, $params]) {
            $row = DB::fetch("SELECT id, pms_connection_id FROM bookings WHERE $where LIMIT 1", $params);
            if (!$row) {
                continue;
            }
            // A PMS may only confirm or cancel the bookings that belong to it.
            // Bookings created before multi-connection support have no owner
            // and remain valid for the primary connection.
            if ($connection !== null) {
                $owner = $row['pms_connection_id'] !== null ? (int) $row['pms_connection_id'] : 0;
                if ($owner > 0 && $owner !== (int) $connection['id']) {
                    Logger::security('pms_booking_owner_mismatch', null, null, ['booking' => (int) $row['id'], 'connection' => (int) $connection['id']]);
                    return null;
                }
            }
            return (int) $row['id'];
        }
        return null;
    }

    private static function applyHotelProfile(array $payload, ?array $connection = null): void
    {
        if (empty($payload['name'])) {
            return;
        }
        $fields = [
            'name' => mb_substr((string) $payload['name'], 0, 160),
            'tagline' => isset($payload['tagline']) ? mb_substr((string) $payload['tagline'], 0, 240) : null,
            'description' => $payload['description'] ?? null,
            'address_line1' => $payload['address_line1'] ?? null,
            'city' => $payload['city'] ?? null,
            'state' => $payload['state'] ?? null,
            'pincode' => $payload['pincode'] ?? null,
            'phone' => $payload['phone'] ?? null,
            'email' => $payload['email'] ?? null,
            'gstin' => $payload['gstin'] ?? null,
            'checkin_time' => $payload['checkin_time'] ?? null,
            'checkout_time' => $payload['checkout_time'] ?? null,
            'currency_code' => $payload['currency'] ?? 'INR',
            'currency_symbol' => $payload['currency_symbol'] ?? '₹',
            'timezone' => $payload['timezone'] ?? 'Asia/Kolkata',
        ];
        $fields = array_filter($fields, static fn ($v) => $v !== null && $v !== '');
        // The public site has one hotel profile. Update it when present and
        // explicitly maintain a single canonical row if legacy duplicates exist.
        $hotel = DB::fetch('SELECT id FROM hotels ORDER BY id ASC LIMIT 1');
        if ($hotel) {
            DB::update('hotels', $fields, 'id = ?', [$hotel['id']]);
            DB::run('DELETE FROM hotels WHERE id <> ?', [(int) $hotel['id']]);
        } else {
            DB::insert('hotels', array_merge($fields, ['name' => 'Hotel']));
        }
        App::forgetHotel();
        Settings::set('currency_symbol', $fields['currency_symbol'] ?? '₹');
        Settings::set('currency_code', $fields['currency_code'] ?? 'INR');
        // Repeat guest loyalty policy and tiers pushed by the PMS. The website
        // reads these for the checkout preview; the PMS still recalculates the
        // final price when the booking request reaches it.
        if (isset($payload['loyalty']) && is_array($payload['loyalty'])) {
            Settings::set('loyalty_settings', $payload['loyalty']);
        }
        if (isset($payload['loyalty_tiers']) && is_array($payload['loyalty_tiers'])) {
            Settings::set('loyalty_tiers', $payload['loyalty_tiers']);
        }

        // The administrator only has to paste the three credentials: the hotel
        // name and confirmation mailbox are completed from the PMS profile when
        // they were left blank on the website.
        if ($connection !== null) {
            $patch = [];
            if (trim((string) ($connection['hotel_name'] ?? '')) === '') {
                $patch['hotel_name'] = $fields['name'];
            }
            $email = (string) ($payload['email'] ?? '');
            if (trim((string) ($connection['hotel_email'] ?? '')) === '' && filter_var($email, FILTER_VALIDATE_EMAIL)) {
                $patch['hotel_email'] = $email;
            }
            if ($patch) {
                DB::update('pms_connections', $patch, 'id = ?', [(int) $connection['id']]);
                self::$connectionCache = [];
            }
        }
    }

    private static function applyRoomTypes(array $payload, ?array $connection = null): void
    {
        $rooms = $payload['room_types'] ?? [];
        if (!is_array($rooms)) {
            return;
        }
        $connectionId = isset($connection['id']) ? (int) $connection['id'] : null;
        $autoHidden = self::autoHiddenRoomTypes();
        $hiddenChanged = false;
        foreach ($rooms as $room) {
            if (empty($room['pms_room_type_id']) || empty($room['name'])) {
                continue;
            }
            $existing = self::findRoomTypeForSync((string) $room['pms_room_type_id'], $connectionId);
            $acTypes = self::acTypes($room);
            $acCounts = self::acRoomCounts($room);
            // Newer PMS versions send how many rooms are actually sellable.
            // Zero means every room is out of order, out of service or blocked.
            $sellable = array_key_exists('sellable_rooms', $room) && $room['sellable_rooms'] !== null
                ? max(0, (int) $room['sellable_rooms']) : null;
            $data = [
                'pms_connection_id' => $connectionId,
                'name' => mb_substr((string) $room['name'], 0, 160),
                'pms_room_type_id' => mb_substr((string) $room['pms_room_type_id'], 0, 120),
                'code' => isset($room['code']) ? mb_substr((string) $room['code'], 0, 40) : null,
                'base_rate' => isset($room['base_rate']) ? round((float) $room['base_rate'], 2) : 0,
                'ac_pricing_enabled' => !empty($room['ac_pricing_enabled']) ? 1 : 0,
                'ac_base_rate' => isset($room['ac_base_rate']) && $room['ac_base_rate'] !== '' ? round((float) $room['ac_base_rate'], 2) : null,
                'non_ac_base_rate' => isset($room['non_ac_base_rate']) && $room['non_ac_base_rate'] !== '' ? round((float) $room['non_ac_base_rate'], 2) : null,
                'max_occupancy' => max(1, (int) ($room['max_occupancy'] ?? 2)),
                'adult_capacity' => max(1, (int) ($room['adult_capacity'] ?? $room['max_occupancy'] ?? 2)),
                'child_capacity' => max(0, (int) ($room['child_capacity'] ?? 1)),
                'extra_adult_rate' => isset($room['extra_adult_rate']) ? round((float) $room['extra_adult_rate'], 2) : 0,
                'tax_rate' => isset($room['tax_rate']) ? round((float) $room['tax_rate'], 2) : 12,
                'total_rooms' => max(0, (int) ($room['total_rooms'] ?? 0)),
                'description' => $room['description'] ?? null,
                'amenities' => isset($room['amenities']) ? json_encode($room['amenities']) : null,
                // The PMS sells AC, Non-AC or a mix in one category. The website
                // shows the real choice and sends it back with the booking.
                'ac_type' => $acTypes === [] ? null : (count($acTypes) > 1 ? 'mixed' : $acTypes[0]),
                'ac_options' => $acTypes === [] ? null : json_encode($acTypes),
                'ac_room_counts' => $acCounts === null ? null : json_encode($acCounts),
                'synced_at' => gmdate('Y-m-d H:i:s'),
            ];
            if ($existing) {
                // Never overwrite website-managed marketing fields: description,
                // images, featured flag and SEO stay with the hotel's website.
                unset($data['description'], $data['amenities']);
                $existingId = (int) $existing['id'];
                if ($sellable !== null) {
                    if ($sellable === 0) {
                        // Hide the category while every room is unavailable.
                        if ((int) $existing['is_active'] === 1) {
                            $data['is_active'] = 0;
                        }
                        if (empty($autoHidden[$existingId])) {
                            $autoHidden[$existingId] = true;
                            $hiddenChanged = true;
                        }
                    } elseif (!empty($autoHidden[$existingId])) {
                        // The PMS hid this category earlier. A room is sellable
                        // again, so show it again.
                        $data['is_active'] = 1;
                        unset($autoHidden[$existingId]);
                        $hiddenChanged = true;
                    }
                }
                DB::update('room_types', $data, 'id = ?', [$existingId]);
            } else {
                $slug = self::uniqueSlug($data['name']);
                $data['slug'] = $slug;
                $data['short_description'] = isset($room['description']) ? mb_substr(strip_tags((string) $room['description']), 0, 380) : null;
                $data['is_active'] = $sellable === 0 ? 0 : 1;
                $data['created_at'] = gmdate('Y-m-d H:i:s');
                $newId = (int) DB::insert('room_types', $data);
                if ($sellable === 0 && $newId > 0) {
                    $autoHidden[$newId] = true;
                    $hiddenChanged = true;
                }
            }
        }
        if ($hiddenChanged) {
            self::saveAutoHiddenRoomTypes($autoHidden);
        }
        if ($connectionId !== null) {
            DB::run('UPDATE pms_connections SET last_sync_at = UTC_TIMESTAMP() WHERE id = ?', [$connectionId]);
        } else {
            DB::run('UPDATE pms_connections SET last_sync_at = UTC_TIMESTAMP() WHERE is_active = 1');
        }

        self::mergeDuplicateRoomTypes($connectionId);
    }

    /**
     * AC and Non-AC options the PMS published for one room category.
     *
     * @return array<int, string> values are "ac" and/or "non_ac"
     */
    private static function acTypes(array $room): array
    {
        $types = $room['ac_types'] ?? [];
        $types = is_array($types) ? $types : [];
        $clean = [];
        foreach ($types as $value) {
            $value = strtolower(trim((string) $value));
            if (in_array($value, ['ac', 'non_ac'], true) && !in_array($value, $clean, true)) {
                $clean[] = $value;
            }
        }
        if ($clean === []) {
            if (!empty($room['has_ac'])) {
                $clean[] = 'ac';
            }
            if (!empty($room['has_non_ac'])) {
                $clean[] = 'non_ac';
            }
        }
        if ($clean === []) {
            $single = strtolower(trim((string) ($room['ac_type'] ?? '')));
            if (in_array($single, ['ac', 'non_ac'], true)) {
                $clean[] = $single;
            } elseif ($single === 'both' || $single === 'mixed') {
                // A category whose rooms are set to Both sells either type.
                $clean = ['ac', 'non_ac'];
            }
        }
        // A Both room counts in each list, so one value of "both" is enough to
        // turn on the guest's choice.
        if (in_array('both', array_map('strtolower', array_map('strval', $types)), true)
            && !in_array('non_ac', $clean, true)) {
            $clean[] = 'non_ac';
        }
        return $clean;
    }

    /** @return array{ac: int, non_ac: int}|null */
    private static function acRoomCounts(array $room): ?array
    {
        $counts = $room['ac_room_counts'] ?? null;
        if (!is_array($counts)) {
            return null;
        }
        // The PMS counts a Both room in the AC list and in the Non-AC list,
        // because it can be sold either way. The count is display data only;
        // real inventory stays one physical room per unit.
        return [
            'ac' => max(0, (int) ($counts['ac'] ?? 0)),
            'non_ac' => max(0, (int) ($counts['non_ac'] ?? 0)),
            'both' => max(0, (int) ($counts['both'] ?? 0)),
        ];
    }

    /**
     * Room categories the PMS hid because every room is out of order, out of
     * service or blocked. Stored in settings so no database migration is needed
     * when the updated files are uploaded over an older installation.
     *
     * @return array<int, bool> room type id => true
     */
    private static function autoHiddenRoomTypes(): array
    {
        $out = [];
        try {
            $raw = (string) Settings::get('pms_auto_hidden_room_types', '');
            $list = $raw !== '' ? json_decode($raw, true) : [];
            if (is_array($list)) {
                foreach ($list as $id) {
                    $out[(int) $id] = true;
                }
            }
        } catch (\Throwable $e) {
            // Settings may be unavailable during installation.
        }
        return $out;
    }

    /** @param array<int, bool> $ids */
    private static function saveAutoHiddenRoomTypes(array $ids): void
    {
        try {
            $list = array_values(array_map('intval', array_keys(array_filter($ids))));
            Settings::set('pms_auto_hidden_room_types', $list ? (string) json_encode($list) : '');
        } catch (\Throwable $e) {
            // Best effort; the availability snapshot still shows zero rooms.
        }
    }

    /**
     * Resolves the catalogue row a room-type sync should update.
     *
     * Every pairing creates a new PMS connection row, so a category stored by
     * an earlier pairing carries a connection id that no longer syncs. Those
     * rows are still the same room, not a second category, so they are matched
     * here and re-owned by the connection that just pushed. Room-type ids are
     * UUIDs minted by the PMS, so the same id is the same room even when it was
     * stored under another pairing. Only legacy short numeric ids stay scoped to
     * rows no live installation still owns.
     */
    private static function findRoomTypeForSync(string $pmsRoomTypeId, ?int $connectionId): ?array
    {
        $rows = DB::fetchAll('SELECT * FROM room_types WHERE pms_room_type_id = ? ORDER BY id ASC', [$pmsRoomTypeId]);
        if (!$rows) {
            return null;
        }
        if ($connectionId === null) {
            return $rows[0];
        }
        foreach ($rows as $row) {
            if ((int) $row['pms_connection_id'] === $connectionId) {
                return $row;
            }
        }
        if (self::isOpaqueRoomTypeId($pmsRoomTypeId)) {
            return $rows[0];
        }
        $active = self::activeConnectionIds();
        foreach ($rows as $row) {
            $owner = $row['pms_connection_id'] === null ? 0 : (int) $row['pms_connection_id'];
            if ($owner === 0 || !in_array($owner, $active, true)) {
                return $row;
            }
        }
        return null;
    }

    /**
     * PMS room-type ids are UUIDs; only legacy installations used short numeric
     * ids, which could repeat across two hotels sharing one website.
     */
    private static function isOpaqueRoomTypeId(string $pmsRoomTypeId): bool
    {
        return preg_match('/^[0-9a-f]{8}-[0-9a-f]{4}-/i', $pmsRoomTypeId) === 1;
    }

    /** @return array<int, int> */
    private static function activeConnectionIds(): array
    {
        return array_map(
            static fn (array $row): int => (int) $row['id'],
            DB::fetchAll('SELECT id FROM pms_connections WHERE is_active = 1')
        );
    }

    /**
     * Collapses historical duplicate categories for the same PMS room type
     * into one row. A reconnect pairs the website with a new connection row and
     * the older copies keep the previous connection id, so matching only within
     * one connection could never merge them. Copies owned by a different active
     * installation are a different hotel's inventory and are left untouched.
     * Bookings, holds, rate rules, inventory and media move to the surviving row
     * first so nothing is lost.
     */
    private static function mergeDuplicateRoomTypes(?int $connectionId): void
    {
        try {
            $active = self::activeConnectionIds();
            $groups = DB::fetchAll(
                'SELECT pms_room_type_id FROM room_types
                 WHERE pms_room_type_id IS NOT NULL
                 GROUP BY pms_room_type_id HAVING COUNT(*) > 1'
            );
            foreach ($groups as $group) {
                $pmsRoomTypeId = (string) $group['pms_room_type_id'];
                $crossConnection = self::isOpaqueRoomTypeId($pmsRoomTypeId);
                $rows = DB::fetchAll(
                    'SELECT id, pms_connection_id FROM room_types WHERE pms_room_type_id = ? ORDER BY id ASC',
                    [$pmsRoomTypeId]
                );
                if (count($rows) < 2) {
                    continue;
                }

                // Keep the copy the syncing connection owns, else the oldest.
                $keep = null;
                foreach ($rows as $row) {
                    if ($connectionId !== null && (int) $row['pms_connection_id'] === $connectionId) {
                        $keep = $row;
                        break;
                    }
                }
                $keep = $keep ?? $rows[0];
                $keepId = (int) $keep['id'];
                $keepOwner = $keep['pms_connection_id'] === null ? 0 : (int) $keep['pms_connection_id'];
                if ($connectionId !== null && $keepOwner !== $connectionId
                    && ($keepOwner === 0 || $crossConnection || !in_array($keepOwner, $active, true))) {
                    DB::run('UPDATE room_types SET pms_connection_id = ? WHERE id = ?', [$connectionId, $keepId]);
                    $keepOwner = $connectionId;
                }

                $removed = 0;
                foreach ($rows as $row) {
                    $duplicateId = (int) $row['id'];
                    if ($duplicateId === $keepId) {
                        continue;
                    }
                    $owner = $row['pms_connection_id'] === null ? 0 : (int) $row['pms_connection_id'];
                    if ($owner > 0 && $owner !== $keepOwner && !$crossConnection && in_array($owner, $active, true)) {
                        continue;
                    }
                    DB::run('UPDATE bookings SET room_type_id = ? WHERE room_type_id = ?', [$keepId, $duplicateId]);
                    DB::run('UPDATE booking_holds SET room_type_id = ? WHERE room_type_id = ?', [$keepId, $duplicateId]);
                    DB::run('UPDATE rate_rules SET room_type_id = ? WHERE room_type_id = ?', [$keepId, $duplicateId]);
                    // Carry inventory over for nights the surviving row has no
                    // snapshot of yet, then drop the duplicate's copy.
                    DB::run(
                        'INSERT IGNORE INTO room_availability (room_type_id, stay_date, available_count, rate, updated_at)
                         SELECT ?, stay_date, available_count, rate, updated_at FROM room_availability WHERE room_type_id = ?',
                        [$keepId, $duplicateId]
                    );
                    DB::run('DELETE FROM room_availability WHERE room_type_id = ?', [$duplicateId]);
                    DB::run('DELETE FROM room_media WHERE room_type_id = ?', [$duplicateId]);
                    DB::run('DELETE FROM room_types WHERE id = ?', [$duplicateId]);
                    $removed++;
                }
                if ($removed > 0) {
                    Logger::info('pms_room_type_merged', [
                        'pms_room_type_id' => $pmsRoomTypeId,
                        'kept_id' => $keepId,
                        'removed' => $removed,
                    ]);
                }
            }
        } catch (\Throwable $e) {
            // Cleanup is best-effort; a failure must never stop a PMS sync.
            Logger::warning('pms_room_type_merge_failed: ' . $e->getMessage());
        }
    }

    public static function uniqueSlug(string $name): string
    {
        $base = strtolower(trim(preg_replace('/[^a-zA-Z0-9]+/', '-', $name), '-'));
        if ($base === '') {
            $base = 'room';
        }
        $slug = $base;
        $i = 2;
        while (DB::value('SELECT id FROM room_types WHERE slug = ?', [$slug])) {
            $slug = $base . '-' . $i;
            $i++;
        }
        return $slug;
    }

    private static function applyAvailability(array $payload, ?array $connection = null): void
    {
        $days = $payload['days'] ?? [];
        if (!is_array($days) || !$days) {
            return;
        }
        $connectionId = isset($connection['id']) ? (int) $connection['id'] : null;
        $typeMap = [];
        $sql = $connectionId !== null
            ? 'SELECT id, pms_room_type_id FROM room_types WHERE pms_room_type_id IS NOT NULL AND (pms_connection_id = ? OR pms_connection_id IS NULL) ORDER BY (pms_connection_id = ?) DESC, id ASC'
            : 'SELECT id, pms_room_type_id FROM room_types WHERE pms_room_type_id IS NOT NULL ORDER BY id ASC';
        foreach (DB::fetchAll($sql, $connectionId !== null ? [$connectionId, $connectionId] : []) as $row) {
            $pmsRoomTypeId = (string) $row['pms_room_type_id'];
            if (!isset($typeMap[$pmsRoomTypeId])) {
                $typeMap[$pmsRoomTypeId] = (int) $row['id'];
            }
        }

        $rows = [];
        foreach ($days as $day) {
            $date = (string) ($day['date'] ?? '');
            if (!preg_match('/^\d{4}-\d{2}-\d{2}$/', $date)) {
                continue;
            }
            foreach ((array) ($day['rooms'] ?? []) as $room) {
                $pmsId = (string) ($room['pms_room_type_id'] ?? '');
                if (!isset($typeMap[$pmsId])) {
                    continue;
                }
                // Never sell more rooms than the hotel owns. The PMS sends the
                // physical count; an older payload without it keeps its value.
                $physical = null;
                if (isset($room['total_rooms']) || isset($room['physical_rooms'])) {
                    $physical = max(0, (int) ($room['total_rooms'] ?? $room['physical_rooms']));
                }
                $available = max(0, (int) ($room['available'] ?? 0));
                $acAvailable = isset($room['ac_available']) ? max(0, (int) $room['ac_available']) : null;
                $nonAcAvailable = isset($room['non_ac_available']) ? max(0, (int) $room['non_ac_available']) : null;
                if ($physical !== null) {
                    $available = min($available, $physical);
                    if ($acAvailable !== null) $acAvailable = min($acAvailable, $physical);
                    if ($nonAcAvailable !== null) $nonAcAvailable = min($nonAcAvailable, $physical);
                }
                $rows[] = [
                    'room_type_id' => $typeMap[$pmsId],
                    'stay_date' => $date,
                    'available_count' => $available,
                    'rate' => isset($room['rate']) && $room['rate'] !== '' ? round((float) $room['rate'], 2) : null,
                    'ac_available_count' => $acAvailable,
                    'non_ac_available_count' => $nonAcAvailable,
                    'ac_rate' => isset($room['ac_rate']) && $room['ac_rate'] !== '' ? round((float) $room['ac_rate'], 2) : null,
                    'non_ac_rate' => isset($room['non_ac_rate']) && $room['non_ac_rate'] !== '' ? round((float) $room['non_ac_rate'], 2) : null,
                ];
            }
        }
        if (!$rows) {
            return;
        }

        DB::transaction(function () use ($rows, $connectionId) {
            foreach (array_chunk($rows, 200) as $chunk) {
                $values = [];
                $params = [];
                foreach ($chunk as $row) {
                    $values[] = '(?, ?, ?, ?, ?, ?, ?, ?, UTC_TIMESTAMP())';
                    array_push(
                        $params,
                        $row['room_type_id'], $row['stay_date'], $row['available_count'], $row['rate'],
                        $row['ac_available_count'], $row['non_ac_available_count'], $row['ac_rate'], $row['non_ac_rate']
                    );
                }
                DB::run(
                    'INSERT INTO room_availability
                       (room_type_id, stay_date, available_count, rate,
                        ac_available_count, non_ac_available_count, ac_rate, non_ac_rate, updated_at)
                     VALUES ' . implode(',', $values) . '
                     ON DUPLICATE KEY UPDATE available_count = VALUES(available_count), rate = VALUES(rate),
                       ac_available_count = VALUES(ac_available_count), non_ac_available_count = VALUES(non_ac_available_count),
                       ac_rate = VALUES(ac_rate), non_ac_rate = VALUES(non_ac_rate), updated_at = UTC_TIMESTAMP()',
                    $params
                );
            }
            if ($connectionId !== null) {
                DB::run('UPDATE pms_connections SET last_availability_at = UTC_TIMESTAMP() WHERE id = ?', [$connectionId]);
            } else {
                DB::run('UPDATE pms_connections SET last_availability_at = UTC_TIMESTAMP() WHERE is_active = 1');
            }
        });

        // A snapshot from a newly paired connection also proves which leftover
        // copies of a category are stale, so run the same cleanup as a push.
        if ($connectionId !== null) {
            self::mergeDuplicateRoomTypes($connectionId);
        }

        // Free local holds whose PMS snapshot proves the inventory is gone.
        AvailabilityService::expireHolds();
    }

    /**
     * Builds the handshake payload returned to the PMS when it tests the link.
     */
    public static function handshakePayload(?array $connection = null): array
    {
        $hotel = App::hotel();
        $connected = self::isConnected();
        $roomTypes = DB::fetchAll('SELECT pms_room_type_id, name FROM room_types WHERE is_active = 1 AND pms_room_type_id IS NOT NULL');
        return [
            'success' => true,
            'product' => 'Nexuzy Booking',
            'version' => NXB_VERSION,
            'developer' => 'Nexuzy Lab',
            'website' => App::baseUrl(),
            'hotel' => [
                'name' => $hotel['name'] ?? '',
                'city' => $hotel['city'] ?? '',
                'timezone' => $hotel['timezone'] ?? 'Asia/Kolkata',
                'currency' => $hotel['currency_code'] ?? 'INR',
            ],
            'connected' => $connected,
            'connection' => $connection ? [
                'key_id' => $connection['key_id'],
                'label' => $connection['label'] ?? null,
                'hotel_name' => $connection['hotel_name'] ?? null,
                'hotel_email' => $connection['hotel_email'] ?? null,
            ] : null,
            'mapped_room_types' => count($roomTypes),
            'server_time' => gmdate('c'),
            'permissions' => self::PERMISSIONS,
        ];
    }

    /** Retries a failed event by making it available again. */
    public static function retryEvent(int $id): bool
    {
        return DB::run(
            "UPDATE sync_events SET status = 'pending', attempts = 0, available_at = UTC_TIMESTAMP(), last_error = NULL WHERE id = ?",
            [$id]
        )->rowCount() > 0;
    }

    /** Queue health for the admin integration panel. */
    public static function queueSummary(): array
    {
        return [
            'pending' => (int) DB::value("SELECT COUNT(*) FROM sync_events WHERE direction = 'to_pms' AND status = 'pending'"),
            'delivered' => (int) DB::value("SELECT COUNT(*) FROM sync_events WHERE direction = 'to_pms' AND status = 'delivered'"),
            'failed' => (int) DB::value("SELECT COUNT(*) FROM sync_events WHERE status = 'failed'"),
            'inbound' => (int) DB::value("SELECT COUNT(*) FROM sync_events WHERE direction = 'from_pms'"),
        ];
    }
}
