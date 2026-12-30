<?php

declare(strict_types=1);

namespace App\Services;

use App\Core\App;
use App\Core\DB;
use App\Core\Logger;
use App\Core\Settings;
use App\Models\Booking;
use App\Services\RazorpayService;
use App\Support\BookingStatus;
use App\Support\ValidationException;

/**
 * Booking lifecycle: creation, pricing, status transitions, payment
 * application, PMS confirmation and expiry.
 *
 * Every financial mutation runs inside a database transaction and is recorded
 * in booking_status_history. Records are never deleted.
 */
final class BookingService
{
    /**
     * Creates a booking request in the state required by the chosen method.
     *
     * @return array{booking: array<string, mixed>, quote: array<string, mixed>, room_type: array<string, mixed>}
     */
    public static function create(array $input, ?int $customerId, string $ip = '', string $userAgent = ''): array
    {
        $roomTypeId = (int) ($input['room_type_id'] ?? 0);
        $roomType = DB::fetch('SELECT * FROM room_types WHERE id = ? AND is_active = 1', [$roomTypeId]);
        if (!$roomType) {
            throw new ValidationException('That room category is no longer available.');
        }

        $checkIn = (string) ($input['check_in'] ?? '');
        $checkOut = (string) ($input['check_out'] ?? '');
        $adults = max(1, (int) ($input['adults'] ?? 1));
        $children = max(0, (int) ($input['children'] ?? 0));
        $rooms = max(1, (int) ($input['rooms'] ?? 1));
        $method = (string) ($input['booking_method'] ?? 'reserve');
        $couponCode = trim((string) ($input['coupon_code'] ?? ''));
        // The PMS publishes the AC / Non-AC choice for this category. Keep only
        // a value the hotel actually sells; otherwise leave it unset.
        $acInfo = AvailabilityService::acInfo($roomType);
        $acPreference = strtolower(trim((string) ($input['ac_preference'] ?? '')));
        if (!in_array($acPreference, $acInfo['options'], true)) {
            $acPreference = (string) ($acInfo['options'][0] ?? '');
        }
        $acPreference = $acPreference !== '' ? $acPreference : null;

        $errors = [];
        if (!preg_match('/^\d{4}-\d{2}-\d{2}$/', $checkIn) || !preg_match('/^\d{4}-\d{2}-\d{2}$/', $checkOut)) {
            $errors['dates'] = 'Choose valid check-in and check-out dates.';
        }
        $nights = App::nights($checkIn, $checkOut);
        if ($nights < 1) {
            $errors['dates'] = 'Check-out must be after check-in.';
        }
        if ($nights > 30) {
            $errors['dates'] = 'For stays longer than 30 nights, please contact the hotel directly.';
        }
        if ($checkIn < App::today()) {
            $errors['dates'] = 'Check-in cannot be in the past.';
        }
        if (!self::methodAvailable($method, PaymentService::onlineEnabled())) {
            $errors['booking_method'] = in_array($method, ['full', 'advance', 'reserve'], true)
                ? 'Only pay-at-hotel reservations are currently available.'
                : 'Choose a valid booking method.';
        }

        $name = trim((string) ($input['guest_name'] ?? ''));
        $email = strtolower(trim((string) ($input['guest_email'] ?? '')));
        $phone = trim((string) ($input['guest_phone'] ?? ''));
        if ($name === '' || mb_strlen($name) < 2) {
            $errors['guest_name'] = 'Enter the guest name.';
        }
        if (!filter_var($email, FILTER_VALIDATE_EMAIL)) {
            $errors['guest_email'] = 'Enter a valid email address for the booking confirmation.';
        }
        if (!preg_match('/^[0-9+\-\s()]{7,20}$/', $phone)) {
            $errors['guest_phone'] = 'Enter a valid mobile number.';
        }
        if (!empty($input['terms'])) {
            // accepted below
        } else {
            $errors['terms'] = 'Please accept the booking terms and cancellation policy.';
        }

        $occupancy = self::occupancyCheck($roomType, $rooms, $adults, $children);
        if (!$occupancy['fits']) {
            $errors['guests'] = $occupancy['message'];
        }
        $address = trim((string) ($input['guest_address'] ?? ''));
        if (mb_strlen($address) < 5) {
            $errors['guest_address'] = 'Enter the guest address.';
        }
        if (mb_strlen($address) > 255) {
            $errors['guest_address'] = 'The guest address must not exceed 255 characters.';
        }
        if ($errors) {
            throw new ValidationException(reset($errors), $errors);
        }

        // Identity verification: a signed-in customer is verified by their
        // account; guest checkout must pass OTP verification (guest_verified).
        $verified = $customerId !== null || !empty($input['guest_verified']);
        $loyaltyProfile = LoyaltyService::profileFor($name, $email, $phone, $customerId, $verified);
        $quote = PricingService::quote($roomType, $checkIn, $checkOut, $rooms, $adults, $children, $couponCode, $acPreference, $loyaltyProfile);
        if ($couponCode !== '' && $quote['coupon'] === null) {
            throw new ValidationException('That coupon code is not valid for this stay.', [
                'coupon_code' => 'Coupon is invalid, expired or does not meet the minimum amount.',
            ]);
        }

        $onlinePaymentsEnabled = PaymentService::onlineEnabled();
        $paymentFields = self::paymentFields($method, $quote, $onlinePaymentsEnabled);
        $pmsOnline = AvailabilityService::pmsOnline();
        $availability = AvailabilityService::forRoomType($roomTypeId, $checkIn, $checkOut);

        if ($method !== 'reserve') {
            // The last inventory the PMS published is the basis for online
            // payment while the hotel system is offline: the booking waits as
            // PENDING_PMS and confirms (or is refunded) when it reconnects.
            if (!$availability['known']) {
                throw new ValidationException(
                    'Online payment needs availability from the hotel system, and no inventory has been received yet. '
                    . 'Please reserve without payment and the hotel will confirm your booking.',
                    ['booking_method' => 'Choose "Reserve now, pay at hotel" or try again in a few minutes.']
                );
            }
            if ($availability['available'] < $rooms) {
                throw new ValidationException('Sorry, this room category is no longer available for those dates.');
            }
        }

        $expiryHours = max(1, Settings::int('pending_expiry_hours', 72));
        $expiresAt = (new \DateTimeImmutable('now', new \DateTimeZone('UTC')))
            ->modify('+' . $expiryHours . ' hours')
            ->format('Y-m-d H:i:s');

        $initialStatus = match ($method) {
            'full' => BookingStatus::AWAITING_FULL_PAYMENT,
            'advance' => BookingStatus::AWAITING_ADVANCE_PAYMENT,
            default => BookingStatus::PENDING_HOTEL_CONFIRMATION,
        };

        // The room category decides which hotel/PMS connection owns this booking.
        $connection = PmsService::connectionForRoomType((int) $roomType['id']);
        $connectionId = $connection ? (int) $connection['id'] : null;

        $booking = DB::transaction(function () use (
            $roomType, $quote, $input, $customerId, $checkIn, $checkOut, $nights, $adults, $children,
            $rooms, $method, $name, $email, $phone, $address, $availability, $expiresAt, $initialStatus,
            $ip, $userAgent, $connectionId, $acPreference, $paymentFields
        ) {
            // Lock the room category for the rest of this transaction, then
            // re-check availability here so two simultaneous guests cannot both
            // claim the last room.
            DB::fetch('SELECT id FROM room_types WHERE id = ? FOR UPDATE', [(int) $roomType['id']]);
            if ($method !== 'reserve') {
                $freshAvailability = AvailabilityService::forRoomType((int) $roomType['id'], $checkIn, $checkOut);
                if (!$freshAvailability['known'] || $freshAvailability['available'] < $rooms) {
                    throw new ValidationException('Sorry, this room category is no longer available for those dates.');
                }
            }

            $now = gmdate('Y-m-d H:i:s');
            $id = DB::insert('bookings', [
                'request_reference' => self::generateRequestReference(),
                'customer_id' => $customerId,
                'guest_name' => $name,
                'guest_email' => $email,
                'guest_phone' => $phone,
                'guest_address' => mb_substr($address, 0, 255) ?: null,
                'guest_city' => mb_substr(trim((string) ($input['guest_city'] ?? '')), 0, 120) ?: null,
                'guest_country' => trim((string) ($input['guest_country'] ?? '')) ?: null,
                'guest_gstin' => strtoupper(trim((string) ($input['guest_gstin'] ?? ''))) ?: null,
                'room_type_id' => (int) $roomType['id'],
                'pms_connection_id' => $connectionId,
                'check_in' => $checkIn,
                'check_out' => $checkOut,
                'nights' => $nights,
                'adults' => $adults,
                'children' => $children,
                'rooms' => $rooms,
                'ac_preference' => $acPreference,
                'rate_per_night' => $quote['average_rate'],
                'room_total' => $quote['room_total'] + $quote['extra_adult_total'],
                'original_room_total' => round(($quote['original_room_total'] ?? $quote['room_total']) + $quote['extra_adult_total'], 2),
                'website_price_adjustment' => $quote['website_adjustment'] ?? 0,
                'discount_total' => round(($quote['discount'] ?? 0) + ($quote['loyalty_discount'] ?? 0), 2),
                'tax_total' => $quote['tax'],
                'total_amount' => $paymentFields['total_amount'],
                'advance_amount' => $paymentFields['advance_amount'],
                'paid_amount' => $paymentFields['paid_amount'],
                'balance_amount' => $paymentFields['balance_amount'],
                'booking_method' => $paymentFields['booking_method'],
                'advance_rule' => $method === 'advance' ? self::advanceRuleLabel() : null,
                'balance_payment_mode' => $method === 'advance' ? (string) Settings::get('balance_payment_mode', 'at_hotel') : null,
                'coupon_id' => $quote['coupon']['id'] ?? null,
                'coupon_code' => $quote['coupon_code'] ?? null,
                'status' => BookingStatus::DRAFT,
                'payment_status' => $paymentFields['payment_status'],
                'pms_sync_status' => 'NOT_SENT',
                'special_requests' => trim((string) ($input['special_requests'] ?? '')) ?: null,
                'source' => 'website',
                'expires_at' => $expiresAt,
                'ip_address' => $ip ?: null,
                'user_agent' => $userAgent ?: null,
                'created_at' => $now,
                'updated_at' => $now,
            ]);

            DB::insert('booking_guests', [
                'booking_id' => $id,
                'name' => $name,
                'is_primary' => 1,
            ]);

            foreach ((array) ($input['additional_guests'] ?? []) as $guestName) {
                $guestName = trim((string) $guestName);
                if ($guestName !== '') {
                    DB::insert('booking_guests', ['booking_id' => $id, 'name' => mb_substr($guestName, 0, 160)]);
                }
            }

            self::addHistory($id, null, BookingStatus::DRAFT, 'website', $email, 'Booking request started.');
            self::transitionRaw($id, $initialStatus, 'website', $email, 'Booking method: ' . $method
                . (!empty($availability['stale']) ? ' (last PMS inventory' . (!empty($availability['last_synced']) ? ' ' . self::utcFromIso((string) $availability['last_synced']) : '') . ')' : ''));

            if ($method === 'reserve' && AvailabilityService::holdEnabled()) {
                $holdUntil = (new \DateTimeImmutable('now', new \DateTimeZone('UTC')))
                    ->modify('+' . AvailabilityService::holdMinutes() . ' minutes')
                    ->format('Y-m-d H:i:s');
                AvailabilityService::createHold($id, (int) $roomType['id'], $checkIn, $checkOut, $rooms, $holdUntil);
                DB::run('UPDATE bookings SET hold_until = ? WHERE id = ?', [$holdUntil, $id]);
            }

            if ($quote['coupon_id'] ?? null) {
                // The redemption limit is enforced by the UPDATE itself. If it
                // was claimed in between, abort so the guest is not given a
                // discount the coupon can no longer fund.
                if (!CouponService::consume((int) $quote['coupon_id'])) {
                    throw new ValidationException('That coupon has just reached its redemption limit. Please try another code.', [
                        'coupon_code' => 'This coupon is no longer available.',
                    ]);
                }
            }

            return Booking::find($id);
        });

        Logger::activity('booking.created', 'booking', $booking['id'], [
            'method' => $method,
            'total' => $quote['total'],
        ]);

        if ($method === 'reserve') {
            PmsService::queueReservationRequest($booking);
            MailService::queue('booking_request', $booking['guest_email'], ['booking_id' => $booking['id']]);
            // Reservation alerts go to the hotel that owns this room, not just a
            // global staff address.
            MailService::queue('admin_new_request', PmsService::hotelEmailForBooking($booking), ['booking_id' => $booking['id']]);
        } else {
            MailService::queue($method === 'advance' ? 'payment_due_advance' : 'payment_due_full', $booking['guest_email'], ['booking_id' => $booking['id']]);
        }

        return ['booking' => $booking, 'quote' => $quote, 'room_type' => $roomType];
    }

    /**
     * Checks adults and children against the room category capacity.
     *
     * Children have their own beds (child_capacity) and must not be counted
     * against the adult capacity, so a family of 2 adults and 1 child fits a
     * standard room that sleeps 2 adults plus 1 child.
     *
     * @return array{fits: bool, message: string, adults_capacity: int, children_capacity: int, total_capacity: int}
     */
    /**
     * Booking methods the checkout may offer for the current gateway state.
     * Online methods need both a sellable stay and working Razorpay keys.
     *
     * @return array<int, string>
     */
    public static function availableMethods(bool $sellable, bool $onlinePaymentsEnabled): array
    {
        return ($sellable && $onlinePaymentsEnabled) ? ['full', 'advance', 'reserve'] : ['reserve'];
    }

    /** Whether a submitted method is allowed with the current gateway state. */
    public static function methodAvailable(string $method, bool $onlinePaymentsEnabled): bool
    {
        if (!in_array($method, ['full', 'advance', 'reserve'], true)) {
            return false;
        }
        return $method === 'reserve' || $onlinePaymentsEnabled;
    }

    /**
     * Financial fields stored for a new booking. A reserve booking never
     * creates an online payment obligation, even when Razorpay is enabled.
     *
     * @return array<string, mixed>
     */
    public static function paymentFields(string $method, array $quote, bool $onlinePaymentsEnabled): array
    {
        if (!self::methodAvailable($method, $onlinePaymentsEnabled)) {
            throw new ValidationException(
                'Online payments are unavailable. Please choose Reserve now, pay at the hotel.',
                ['booking_method' => 'Only pay-at-hotel reservations are currently available.']
            );
        }
        $total = round((float) ($quote['total'] ?? 0), 2);
        $advance = match ($method) {
            'full' => $total,
            'advance' => round((float) ($quote['advance'] ?? 0), 2),
            default => 0.0,
        };
        return [
            'booking_method' => $method,
            'total_amount' => $total,
            'advance_amount' => $advance,
            'paid_amount' => 0.0,
            'balance_amount' => $total,
            'payment_status' => 'UNPAID',
        ];
    }

    public static function occupancyCheck(array $roomType, int $rooms, int $adults, int $children): array
    {
        $rooms = max(1, $rooms);
        $adults = max(1, $adults);
        $children = max(0, $children);
        $adultPerRoom = max(1, (int) ($roomType['adult_capacity'] ?? 0) ?: (int) ($roomType['max_occupancy'] ?? 0) ?: 2);
        $childPerRoom = max(0, isset($roomType['child_capacity']) ? (int) $roomType['child_capacity'] : 1);
        $maxPerRoom = max(1, (int) ($roomType['max_occupancy'] ?? 0) ?: $adultPerRoom);
        $adultsCapacity = $adultPerRoom * $rooms;
        $totalCapacity = max($maxPerRoom, $adultPerRoom + $childPerRoom) * $rooms;
        // When max_occupancy is larger than the adult beds, the extra sleeping
        // places can be used by children as well as by the child beds.
        $childrenCapacity = max($childPerRoom * $rooms, max(0, $totalCapacity - $adults));
        if ($childPerRoom === 0 && $totalCapacity <= $adultsCapacity) {
            $childrenCapacity = 0;
        }

        $message = '';
        if ($adults > $adultsCapacity) {
            $message = 'This room category allows up to ' . $adultsCapacity . ' adult(s) for ' . $rooms . ' room(s).';
        } elseif ($children > $childrenCapacity) {
            $message = $childPerRoom === 0 && $totalCapacity <= $adultsCapacity
                ? 'This room category does not allow children.'
                : 'This room category allows up to ' . $childrenCapacity . ' child(ren) for ' . $rooms . ' room(s).';
        } elseif ($adults + $children > $totalCapacity) {
            $message = 'This room category allows up to ' . $totalCapacity . ' guests for ' . $rooms . ' room(s).';
        }
        return [
            'fits' => $message === '',
            'message' => $message,
            'adults_capacity' => $adultsCapacity,
            'children_capacity' => $childrenCapacity,
            'total_capacity' => $totalCapacity,
        ];
    }

    public static function advanceRuleLabel(): string
    {
        $mode = (string) Settings::get('advance_type', 'percent');
        $value = (float) Settings::get('advance_value', 30);
        if ($mode === 'fixed') {
            return 'Fixed ' . money($value);
        }
        if ($mode === 'per_guest') {
            return 'Fixed per guest';
        }
        return rtrim(rtrim(number_format($value, 2, '.', ''), '0'), '.') . '% advance';
    }

    public static function generateRequestReference(): string
    {
        return 'NXB-REQ-' . strtoupper(bin2hex(random_bytes(4)));
    }

    /**
     * Generates NXB-YYYY-000001 using a per-year sequence. Safe under
     * concurrent requests because the counter is incremented atomically.
     */
    public static function generateBookingNumber(): string
    {
        $year = (new \DateTimeImmutable('now', App::timezone()))->format('Y');
        DB::run(
            'INSERT INTO number_sequences (scope, period, last_number) VALUES (?, ?, 0)
             ON DUPLICATE KEY UPDATE last_number = last_number',
            ['booking', $year]
        );
        DB::run(
            'UPDATE number_sequences SET last_number = LAST_INSERT_ID(last_number + 1) WHERE scope = ? AND period = ?',
            ['booking', $year]
        );
        $next = (int) DB::value('SELECT LAST_INSERT_ID()');
        if ($next < 1) {
            $next = (int) DB::value('SELECT last_number FROM number_sequences WHERE scope = ? AND period = ?', ['booking', $year]);
        }
        return sprintf('NXB-%s-%06d', $year, max(1, $next));
    }

    public static function transition(array $booking, string $to, string $actorType, ?string $actorId, string $reason = '', array $extra = []): array
    {
        $from = (string) $booking['status'];
        if (!BookingStatus::canTransition($from, $to)) {
            Logger::warning('Blocked booking status transition', [
                'booking' => $booking['id'] ?? null,
                'from' => $from,
                'to' => $to,
            ]);
            return $booking;
        }
        self::transitionRaw((int) $booking['id'], $to, $actorType, $actorId, $reason, $extra);
        return Booking::find((int) $booking['id']) ?? $booking;
    }

    private static function transitionRaw(int $bookingId, string $to, string $actorType, ?string $actorId, string $reason = '', array $extra = []): void
    {
        $current = DB::fetch('SELECT status FROM bookings WHERE id = ?', [$bookingId]);
        $from = $current['status'] ?? null;
        $paymentReference = $extra['payment_reference'] ?? null;
        $pmsReference = $extra['pms_reference'] ?? null;
        unset($extra['payment_reference'], $extra['pms_reference']);
        $data = array_merge($extra, ['status' => $to, 'updated_at' => gmdate('Y-m-d H:i:s')]);
        DB::update('bookings', $data, 'id = ?', [$bookingId]);
        self::addHistory($bookingId, $from, $to, $actorType, $actorId, $reason, $paymentReference, $pmsReference);
    }

    public static function addHistory(int $bookingId, ?string $from, string $to, string $actorType, ?string $actorId, string $reason = '', ?string $paymentReference = null, ?string $pmsReference = null): void
    {
        DB::insert('booking_status_history', [
            'booking_id' => $bookingId,
            'from_status' => $from,
            'to_status' => $to,
            'actor_type' => $actorType,
            'actor_id' => $actorId !== null ? mb_substr($actorId, 0, 120) : null,
            'reason' => $reason !== '' ? mb_substr($reason, 0, 500) : null,
            'payment_reference' => $paymentReference,
            'pms_reference' => $pmsReference,
        ]);
    }

    public static function recalculatePayments(int $bookingId): array
    {
        $booking = Booking::find($bookingId);
        if (!$booking) {
            throw new \RuntimeException('Booking not found.');
        }
        $paid = (float) DB::value(
            "SELECT COALESCE(SUM(amount),0) FROM payments WHERE booking_id = ? AND status = 'paid'",
            [$bookingId]
        );
        $refunded = (float) DB::value(
            "SELECT COALESCE(SUM(amount),0) FROM refunds WHERE booking_id = ? AND status IN ('processed','processing')",
            [$bookingId]
        );
        $total = (float) $booking['total_amount'];
        $balance = max(0, round($total - $paid, 2));
        $paymentStatus = BookingStatus::paymentStatus($total, $paid, $refunded);

        DB::update('bookings', [
            'paid_amount' => $paid,
            'refunded_amount' => $refunded,
            'balance_amount' => $balance,
            'payment_status' => $paymentStatus,
            'updated_at' => gmdate('Y-m-d H:i:s'),
        ], 'id = ?', [$bookingId]);

        return Booking::find($bookingId) ?? $booking;
    }

    /**
     * Marks the booking paid and sends it to the PMS for final confirmation.
     */
    public static function applySuccessfulPayment(int $bookingId, string $paymentReference, string $actorType = 'gateway'): array
    {
        $booking = self::recalculatePayments($bookingId);
        $status = (string) $booking['status'];

        if (in_array($status, [
            BookingStatus::AWAITING_FULL_PAYMENT,
            BookingStatus::AWAITING_ADVANCE_PAYMENT,
            BookingStatus::PENDING_HOTEL_CONFIRMATION,
            BookingStatus::PAYMENT_PROCESSING,
        ], true)) {
            $booking = self::transition($booking, BookingStatus::PAYMENT_RECEIVED, $actorType, $paymentReference, 'Payment verified.', [
                'payment_reference' => $paymentReference,
                'pms_sync_status' => 'PENDING',
            ]);
            $booking = self::transition($booking, BookingStatus::PENDING_PMS, $actorType, $paymentReference, 'Sent to Nexuzy PMS for availability validation.');
            PmsService::queueReservationRequest($booking);
            MailService::queue('payment_received', $booking['guest_email'], ['booking_id' => $booking['id'], 'payment_reference' => $paymentReference]);
            MailService::queue('admin_payment_received', PmsService::hotelEmailForBooking($booking), ['booking_id' => $booking['id']]);
        } elseif (BookingStatus::isConfirmed($status)) {
            $target = (float) $booking['balance_amount'] <= 0.009 ? BookingStatus::PAID : BookingStatus::PARTIALLY_PAID;
            $booking = self::transition($booking, $target, $actorType, $paymentReference, 'Balance payment received.');
            PmsService::queue('payment.record', [
                'booking_id' => (int) $booking['id'],
                'booking_number' => $booking['booking_number'],
                'pms_reservation_id' => $booking['pms_reservation_id'],
                'amount' => (float) $booking['paid_amount'],
                'payment_reference' => $paymentReference,
                'total_amount' => (float) $booking['total_amount'],
                'paid_amount' => (float) $booking['paid_amount'],
                'balance_amount' => (float) $booking['balance_amount'],
                'room_total' => (float) ($booking['room_total'] ?? 0),
                'original_room_total' => isset($booking['original_room_total']) && $booking['original_room_total'] !== null ? (float) $booking['original_room_total'] : null,
                'website_price_adjustment' => (float) ($booking['website_price_adjustment'] ?? 0),
                'discount_total' => (float) ($booking['discount_total'] ?? 0),
                'tax_total' => (float) ($booking['tax_total'] ?? 0),
            ], 'booking', (int) $booking['id'], 'payment.record:' . $booking['id'] . ':' . $paymentReference);
            MailService::queue('payment_received_balance', $booking['guest_email'], ['booking_id' => $booking['id']]);
        }

        return Booking::find($bookingId) ?? $booking;
    }

    /**
     * Applies a PMS confirmation. Payment success alone never confirms a
     * booking — only this PMS-authored event does.
     */
    public static function confirmFromPms(int $bookingId, array $payload): array
    {
        $bookingBefore = Booking::find($bookingId);
        $reportedPaid = round((float) ($payload['advance_received'] ?? $payload['paid_amount'] ?? 0), 2);
        if ($bookingBefore) {
            $missingPaid = round($reportedPaid - (float) $bookingBefore['paid_amount'], 2);
            if ($missingPaid > 0.009) {
                PaymentService::recordPmsPayment($bookingId, [
                    'amount' => $missingPaid,
                    // The method the hotel actually took the advance with, not
                    // always cash: a UPI or card deposit must not be restated
                    // as cash in the guest's booking.
                    'method' => PaymentService::methodFromPms($payload['advance_method'] ?? null),
                    'reference' => (string) ($payload['advance_reference'] ?? '') !== ''
                        ? (string) $payload['advance_reference']
                        : 'PMS-SYNC:' . (string) ($payload['pms_reservation_id'] ?? $bookingId) . ':advance-total',
                    'paid_at' => gmdate('Y-m-d H:i:s'),
                    'pms_reservation_id' => $payload['pms_reservation_id'] ?? null,
                ]);
            }
        }
        $booking = DB::transaction(function () use ($bookingId, $payload, $reportedPaid) {
            $booking = DB::fetch('SELECT * FROM bookings WHERE id = ? FOR UPDATE', [$bookingId]);
            if (!$booking) {
                throw new \RuntimeException('Booking not found for PMS confirmation.');
            }
            if (BookingStatus::isConfirmed((string) $booking['status']) && $reportedPaid > 0.009) {
                $reportedPaid = round((float) ($payload['advance_received'] ?? $payload['paid_amount'] ?? 0), 2);
                $missingPaid = round($reportedPaid - (float) $booking['paid_amount'], 2);
                if ($missingPaid > 0.009) {
                    PaymentService::recordPmsPayment($bookingId, [
                        'amount' => $missingPaid,
                                                    'method' => PaymentService::methodFromPms($payload['advance_method'] ?? null),
                            'reference' => (string) ($payload['advance_reference'] ?? '') !== ''
                                ? (string) $payload['advance_reference']
                                : 'PMS-SYNC:' . (string) ($payload['pms_reservation_id'] ?? $bookingId) . ':advance-total',
                        'paid_at' => gmdate('Y-m-d H:i:s'),
                        'pms_reservation_id' => $payload['pms_reservation_id'] ?? null,
                    ]);
                    $booking = DB::fetch('SELECT * FROM bookings WHERE id = ? FOR UPDATE', [$bookingId]);
                }
                $room = (string) ($payload['assigned_room_number'] ?? $payload['pms_assigned_room'] ?? '');
                $updates = [];
                if ($room !== '' && $room !== (string) ($booking['pms_assigned_room'] ?? '')) {
                    $updates['pms_assigned_room'] = $room;
                }
                $reportedRooms = $payload['room_count'] ?? $payload['rooms'] ?? null;
                if (is_numeric($reportedRooms) && (int) $reportedRooms > 0) {
                    $updates['rooms'] = max(1, min(50, (int) $reportedRooms));
                }
                if ($updates) {
                    $updates['updated_at'] = gmdate('Y-m-d H:i:s');
                    DB::update('bookings', $updates, 'id = ?', [$bookingId]);
                    return DB::fetch('SELECT * FROM bookings WHERE id = ?', [$bookingId]);
                }
                return $booking;
            }

            $number = $booking['booking_number'] ?: self::generateBookingNumber();
            $paid = (float) $booking['paid_amount'];
            $total = (float) $booking['total_amount'];
            $status = $total > 0 && $paid + 0.009 >= $total
                ? BookingStatus::PAID
                : ($paid > 0 ? BookingStatus::PARTIALLY_PAID : BookingStatus::CONFIRMED);

            $extra = [
                'rooms' => max(1, min(50, (int) ($booking['rooms'] ?? 1))),
                'booking_number' => $number,
                'pms_reservation_id' => (string) ($payload['pms_reservation_id'] ?? $booking['pms_reservation_id']),
                'pms_booking_reference' => (string) ($payload['pms_booking_reference'] ?? $booking['pms_booking_reference']),
                'pms_assigned_room' => (string) ($payload['assigned_room_number'] ?? $payload['pms_assigned_room'] ?? $booking['pms_assigned_room'] ?? ''),
                'pms_sync_status' => 'SYNCED',
                'pms_last_error' => null,
                'confirmed_at' => gmdate('Y-m-d H:i:s'),
                'expires_at' => null,
                'hold_until' => null,
            ];
            // The website price is authoritative for website bookings. The PMS
            // confirms the room, but it must not replace the stored total with
            // a different amount (the website may have a date price adjustment).
            // Only a booking with no stored total takes the PMS amount.
            if (isset($payload['total_amount']) && is_numeric($payload['total_amount'])
                && (float) $booking['total_amount'] <= 0) {
                $pmsTotal = (float) $payload['total_amount'];
                if ($pmsTotal > 0) {
                    $extra['total_amount'] = $pmsTotal;
                    $extra['balance_amount'] = max(0, round($pmsTotal - $paid, 2));
                }
            }
            $reportedRooms = $payload['room_count'] ?? $payload['rooms'] ?? null;
            if (is_numeric($reportedRooms) && (int) $reportedRooms > 0) {
                $extra['rooms'] = max(1, min(50, (int) $reportedRooms));
            }
            if (!empty($payload['assigned_room_number'])) {
                $extra['pms_assigned_room'] = (string) $payload['assigned_room_number'];
            }

            DB::update('bookings', array_merge($extra, [
                'status' => $status,
                'updated_at' => gmdate('Y-m-d H:i:s'),
            ]), 'id = ?', [$bookingId]);

            self::addHistory(
                $bookingId,
                (string) $booking['status'],
                $status,
                'pms',
                (string) ($payload['pms_reservation_id'] ?? 'pms'),
                'Confirmed by Nexuzy PMS' . (!empty($payload['assigned_room_number']) ? ' · Room(s) ' . $payload['assigned_room_number'] : ''),
                null,
                (string) ($payload['pms_reservation_id'] ?? '')
            );

            DB::run(
                "UPDATE booking_holds SET status = 'converted', released_at = UTC_TIMESTAMP() WHERE booking_id = ? AND status = 'active'",
                [$bookingId]
            );

            return DB::fetch('SELECT * FROM bookings WHERE id = ?', [$bookingId]);
        });

        MailService::queue('booking_confirmed', $booking['guest_email'], ['booking_id' => (int) $booking['id']]);
        MailService::queue('admin_booking_confirmed', PmsService::hotelEmailForBooking($booking), ['booking_id' => (int) $booking['id']]);
        Logger::activity('booking.confirmed', 'booking', $booking['id'], ['number' => $booking['booking_number']]);

        return $booking;
    }

    public static function holdConfirmedFromPms(int $bookingId, array $payload): void
    {
        $booking = Booking::find($bookingId);
        if (!$booking) {
            return;
        }
        $needsStatus = in_array($booking['status'], [BookingStatus::PENDING_PMS, BookingStatus::PAYMENT_RECEIVED], true);
        $extra = [
            'pms_reservation_id' => (string) ($payload['pms_reservation_id'] ?? ''),
            'pms_booking_reference' => (string) ($payload['pms_booking_reference'] ?? ''),
            'pms_sync_status' => 'HELD',
            'hold_until' => isset($payload['hold_until']) ? self::utcFromIso((string) $payload['hold_until']) : $booking['hold_until'],
        ];
        if ($needsStatus) {
            $extra['status'] = BookingStatus::PENDING_HOTEL_CONFIRMATION;
        }
        $extra['updated_at'] = gmdate('Y-m-d H:i:s');
        DB::update('bookings', $extra, 'id = ?', [$bookingId]);
        if ($needsStatus) {
            self::addHistory($bookingId, (string) $booking['status'], BookingStatus::PENDING_HOTEL_CONFIRMATION, 'pms', (string) ($payload['pms_reservation_id'] ?? 'pms'), 'Availability held by the hotel system.');
        }
    }

    public static function rejectFromPms(int $bookingId, string $reason, array $payload = []): void
    {
        $booking = Booking::find($bookingId);
        if (!$booking) {
            return;
        }
        $paid = (float) $booking['paid_amount'];

        if ($paid > 0) {
            $booking = self::transition($booking, BookingStatus::RECONCILIATION_REQUIRED, 'pms', $payload['pms_reservation_id'] ?? null, 'PMS rejected after payment: ' . $reason);
            Settings::set('reconciliation_flag_at', gmdate('Y-m-d H:i:s'));
            MailService::queue('reconciliation_required', PmsService::hotelEmailForBooking($booking), [
                'booking_id' => (int) $booking['id'],
                'reason' => $reason,
            ]);
            MailService::queue('booking_rejected_paid', $booking['guest_email'], [
                'booking_id' => (int) $booking['id'],
                'reason' => $reason,
            ]);
            Logger::error('Paid booking rejected by PMS — reconciliation required', [
                'booking' => $booking['id'],
                'reason' => $reason,
            ]);
            return;
        }

        self::transition($booking, BookingStatus::REJECTED, 'pms', $payload['pms_reservation_id'] ?? null, $reason);
        AvailabilityService::releaseHolds($bookingId);
        MailService::queue('booking_rejected', $booking['guest_email'], [
            'booking_id' => (int) $booking['id'],
            'reason' => $reason,
        ]);
    }

    public static function cancel(int $bookingId, string $reason, string $actorType, ?string $actorId, bool $requestRefund = false, ?float $refundAmount = null): array
    {
        $booking = Booking::find($bookingId);
        if (!$booking) {
            throw new \RuntimeException('Booking not found.');
        }
        if (BookingStatus::isFinal((string) $booking['status']) && $booking['status'] !== BookingStatus::REJECTED) {
            return $booking;
        }

        $booking = DB::transaction(function () use ($booking, $reason, $actorType, $actorId) {
            DB::run(
                'UPDATE bookings SET status = ?, cancelled_at = UTC_TIMESTAMP(), cancellation_reason = ?, updated_at = UTC_TIMESTAMP() WHERE id = ?',
                [BookingStatus::CANCELLED, mb_substr($reason, 0, 500), $booking['id']]
            );
            self::addHistory((int) $booking['id'], (string) $booking['status'], BookingStatus::CANCELLED, $actorType, $actorId, $reason);
            AvailabilityService::releaseHolds((int) $booking['id']);
            return Booking::find((int) $booking['id']);
        });

        PmsService::queue('booking.cancel', [
            'booking_id' => (int) $booking['id'],
            'booking_number' => $booking['booking_number'],
            'pms_reservation_id' => $booking['pms_reservation_id'],
            'reason' => $reason,
        ], 'booking', (int) $booking['id'], 'booking.cancel:' . $booking['id']);

        if ($requestRefund && (float) $booking['paid_amount'] > 0) {
            $amount = $refundAmount !== null ? min($refundAmount, (float) $booking['paid_amount']) : (float) $booking['paid_amount'];
            RefundService::create($booking, $amount, $reason, $actorType, $actorId);
        }

        MailService::queue('booking_cancelled', $booking['guest_email'], ['booking_id' => (int) $booking['id']]);
        Logger::activity('booking.cancelled', 'booking', $booking['id'], ['reason' => $reason]);

        return $booking;
    }

    /**
     * Expires unpaid, unconfirmed requests. Paid-but-unconfirmed bookings are
     * never silently expired — they move to reconciliation.
     *
     * @return array{expired: int, reconciliation: int}
     */
    public static function expireDue(int $limit = 200): array
    {
        $rows = DB::fetchAll(
            'SELECT id FROM bookings WHERE expires_at IS NOT NULL AND expires_at <= UTC_TIMESTAMP()
             AND status IN (?,?,?,?) ORDER BY expires_at ASC LIMIT ' . max(1, min(500, $limit)),
            [
                BookingStatus::PENDING_HOTEL_CONFIRMATION,
                BookingStatus::AWAITING_ADVANCE_PAYMENT,
                BookingStatus::AWAITING_FULL_PAYMENT,
                BookingStatus::PAYMENT_PROCESSING,
            ]
        );

        $expired = 0;
        $reconciliation = 0;

        foreach ($rows as $row) {
            $booking = DB::transaction(function () use ($row) {
                $booking = DB::fetch('SELECT * FROM bookings WHERE id = ? FOR UPDATE', [(int) $row['id']]);
                if (!$booking) {
                    return null;
                }
                if (BookingStatus::isConfirmed((string) $booking['status'])) {
                    return null;
                }
                if ((float) $booking['paid_amount'] > 0) {
                    DB::run(
                        'UPDATE bookings SET status = ?, updated_at = UTC_TIMESTAMP() WHERE id = ?',
                        [BookingStatus::RECONCILIATION_REQUIRED, $booking['id']]
                    );
                    self::addHistory((int) $booking['id'], (string) $booking['status'], BookingStatus::RECONCILIATION_REQUIRED, 'system', 'expiry-worker', 'Paid booking expired before confirmation — reconciliation required.');
                    AvailabilityService::releaseHolds((int) $booking['id']);
                    return ['type' => 'reconciliation', 'booking' => $booking];
                }
                DB::run(
                    'UPDATE bookings SET status = ?, cancellation_reason = ?, updated_at = UTC_TIMESTAMP() WHERE id = ?',
                    [BookingStatus::EXPIRED, 'Automatically expired ' . Settings::int('pending_expiry_hours', 72) . ' hours after the request was created.', $booking['id']]
                );
                self::addHistory((int) $booking['id'], (string) $booking['status'], BookingStatus::EXPIRED, 'system', 'expiry-worker', 'Unconfirmed and unpaid request reached its expiry time.');
                AvailabilityService::releaseHolds((int) $booking['id']);
                return ['type' => 'expired', 'booking' => $booking];
            });

            if (!$booking) {
                continue;
            }
            if ($booking['type'] === 'expired') {
                $expired++;
                PmsService::queue('booking.cancel', [
                    'booking_id' => (int) $booking['booking']['id'],
                    'booking_number' => $booking['booking']['booking_number'],
                    'pms_reservation_id' => $booking['booking']['pms_reservation_id'],
                    'reason' => 'Website request expired automatically.',
                ], 'booking', (int) $booking['booking']['id'], 'booking.cancel:' . $booking['booking']['id']);
                MailService::queue('booking_expired', $booking['booking']['guest_email'], ['booking_id' => (int) $booking['booking']['id']]);
                MailService::queue('admin_booking_expired', PmsService::hotelEmailForBooking($booking['booking']), ['booking_id' => (int) $booking['booking']['id']]);
            } else {
                $reconciliation++;
                MailService::queue('reconciliation_required', PmsService::hotelEmailForBooking($booking['booking']), ['booking_id' => (int) $booking['booking']['id'], 'reason' => 'Paid request expired before PMS confirmation.']);
            }
        }

        return ['expired' => $expired, 'reconciliation' => $reconciliation];
    }

    /** Sends a reminder 12 hours before expiry. Idempotent per booking. */
    public static function sendExpiryReminders(): int
    {
        $rows = DB::fetchAll(
            "SELECT * FROM bookings WHERE status IN ('PENDING_HOTEL_CONFIRMATION','AWAITING_ADVANCE_PAYMENT','AWAITING_FULL_PAYMENT')
             AND paid_amount = 0 AND expires_at IS NOT NULL
             AND expires_at BETWEEN UTC_TIMESTAMP() AND DATE_ADD(UTC_TIMESTAMP(), INTERVAL 12 HOUR)"
        );
        $sent = 0;
        foreach ($rows as $booking) {
            $exists = DB::value(
                "SELECT id FROM email_logs WHERE booking_id = ? AND template = 'booking_expiring' AND created_at > DATE_SUB(UTC_TIMESTAMP(), INTERVAL 24 HOUR)",
                [$booking['id']]
            );
            if ($exists) {
                continue;
            }
            MailService::queue('booking_expiring', $booking['guest_email'], ['booking_id' => (int) $booking['id']]);
            $sent++;
        }
        return $sent;
    }

    public static function utcFromIso(string $value): string
    {
        try {
            return (new \DateTimeImmutable($value))->setTimezone(new \DateTimeZone('UTC'))->format('Y-m-d H:i:s');
        } catch (\Throwable $e) {
            return gmdate('Y-m-d H:i:s');
        }
    }
}
