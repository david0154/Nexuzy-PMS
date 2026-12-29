<?php

declare(strict_types=1);

namespace App\Controllers;

use App\Core\App;
use App\Core\Auth;
use App\Core\DB;
use App\Core\Logger;
use App\Core\RateLimit;
use App\Core\Request;
use App\Core\Response;
use App\Core\Session;
use App\Core\Settings;
use App\Core\Validator;
use App\Models\Booking;
use App\Services\AvailabilityService;
use App\Services\BookingService;
use App\Services\DocumentService;
use App\Services\LoyaltyService;
use App\Services\MailService;
use App\Services\PaymentService;
use App\Services\PricingService;
use App\Services\RazorpayService;
use App\Support\BookingStatus;
use App\Support\ValidationException;

final class BookingController extends Controller
{
    public function form(Request $request): Response
    {
        // Signing in first keeps the booking attached to a real guest account,
        // so vouchers, receipts and later changes stay with the same person.
        if (!Auth::check()) {
            Session::flash('info', 'Sign in or create an account to book — your dates and room are kept.');
            return Response::redirect('/login?next=' . urlencode($this->bookingFormUrl($request)));
        }

        $roomTypeId = (int) $request->query('room_type', 0);
        $roomType = DB::fetch('SELECT * FROM room_types WHERE id = ? AND is_active = 1', [$roomTypeId]);
        if (!$roomType) {
            Session::flash('error', 'Choose a room category to start your booking.');
            return Response::redirect('/rooms');
        }

        [$checkIn, $checkOut] = $this->dates($request);
        $adults = max(1, min(12, (int) $request->query('adults', (int) $roomType['adult_capacity'])));
        $children = max(0, min(8, (int) $request->query('children', 0)));
        $rooms = max(1, min(5, (int) $request->query('rooms', 1)));

        $availability = AvailabilityService::forRoomType((int) $roomType['id'], $checkIn, $checkOut);
        $occupancy = BookingService::occupancyCheck($roomType, $rooms, $adults, $children);
        $acInfo = AvailabilityService::acInfo($roomType);
        // A signed-in customer is a verified repeat guest candidate. Their
        // loyalty tier and discount are shown before checkout.
        $loyaltyUser = Auth::user() ?: [];
        $loyaltyProfile = LoyaltyService::profileFor(
            (string) ($loyaltyUser['name'] ?? ''), (string) ($loyaltyUser['email'] ?? ''),
            isset($loyaltyUser['phone']) ? (string) $loyaltyUser['phone'] : '', Auth::id(), true
        );
        $acQuotes = [];
        foreach (($acInfo['options'] ?: ['ac']) as $option) {
            $acQuotes[$option] = PricingService::quote($roomType, $checkIn, $checkOut, $rooms, $adults, $children, null, $option, $loyaltyProfile);
        }
        $requestedAc = strtolower(trim((string) $request->query('ac_preference', '')));
        $selectedAc = in_array($requestedAc, $acInfo['options'], true)
            ? $requestedAc
            : ($acInfo['options'][0] ?? 'ac');
        $quote = $acQuotes[$selectedAc] ?? PricingService::quote($roomType, $checkIn, $checkOut, $rooms, $adults, $children, null, null, $loyaltyProfile);
        $roomType['media'] = AvailabilityService::media((int) $roomType['id']);
        $roomType['amenity_list'] = AvailabilityService::amenities($roomType);

        $pmsOnline = AvailabilityService::pmsOnline();
        // Availability from the last PMS sync still counts: the website keeps
        // taking full/advance payments while the hotel system is offline and
        // the PMS confirms (or the payment is refunded) once it reconnects.
        $sellable = $availability['known'] && $availability['available'] >= $rooms && !empty($occupancy['fits']);
        $methods = BookingService::availableMethods($sellable, PaymentService::onlineEnabled());
        $availabilityMode = !$availability['known']
            ? 'none'
            : (($pmsOnline && !$availability['stale']) ? 'live' : 'cached');

        $today = gmdate('Y-m-d');
        $publicOffers = [];
        try {
            $publicOffers = DB::fetchAll(
                'SELECT code, title, description, offer_details, discount_type, discount_value, max_discount, min_amount
                 FROM coupons WHERE is_active = 1 AND show_on_website = 1
                 AND (valid_from IS NULL OR valid_from <= ?) AND (valid_to IS NULL OR valid_to >= ?)
                 ORDER BY id DESC LIMIT 4',
                [$today, $today]
            );
        } catch (\Throwable $e) {
            $publicOffers = [];
        }

        return $this->view('booking/checkout', [
            'title' => 'Complete your booking — ' . App::hotel()['name'],
            'metaDescription' => 'Secure booking at ' . App::hotel()['name'] . '.',
            'room' => $roomType,
            'checkIn' => $checkIn,
            'checkOut' => $checkOut,
            'adults' => $adults,
            'children' => $children,
            'roomCount' => $rooms,
            'availability' => $availability,
            'occupancy' => $occupancy,
            'quote' => $quote,
            'acQuotes' => $acQuotes,
            'selectedAc' => $selectedAc,
            'methods' => $methods,
            'sellable' => $sellable,
            'pmsOnline' => $pmsOnline,
            'availabilityMode' => $availabilityMode,
            'razorpayEnabled' => PaymentService::onlineEnabled(),
            'publicOffers' => $publicOffers,
            'bodyClass' => 'page-checkout',
        ]);
    }

    public function store(Request $request): Response
    {
        if (!Auth::check()) {
            Session::setOld($request->all());
            Session::flash('info', 'Please sign in to complete your booking.');
            return Response::redirect('/login?next=' . urlencode($this->bookingFormUrl($request)));
        }

        $key = 'booking:' . $request->ip();
        if (RateLimit::tooManyAttempts($key, 12, 600)) {
            Session::flash('error', 'Too many booking attempts from this connection. Please try again in a few minutes.');
            return Response::redirect('/rooms');
        }

        $validator = Validator::make($request->all(), [
            'guest_name' => 'required|min:2|max:160',
            'guest_email' => 'required|email|max:190',
            'guest_phone' => 'required|phone',
            'guest_address' => 'required|min:5|max:255',
            'guest_city' => 'nullable|max:120',
            'check_in' => 'required|date',
            'check_out' => 'required|date|after:check_in',
            'adults' => 'required|integer|min:1|max:12',
            'children' => 'nullable|integer|min:0|max:8',
            'rooms' => 'required|integer|min:1|max:5',
            'room_type_id' => 'required|integer',
            'booking_method' => 'required|in:full,advance,reserve',
            'terms' => 'accepted',
        ], [
            'guest_name' => 'guest name',
            'guest_email' => 'email address',
            'guest_phone' => 'mobile number',
            'guest_address' => 'address',
            'guest_city' => 'city',
            'check_in' => 'check-in date',
            'check_out' => 'check-out date',
            'terms' => 'booking terms',
        ]);

        if ($validator->fails()) {
            Session::setOld($request->all());
            Session::flash('error', $validator->firstError() ?? 'Please check the booking details.');
            return Response::redirect('/book?' . http_build_query(array_filter([
                'room_type' => (int) $request->input('room_type_id'),
                'check_in' => (string) $request->input('check_in'),
                'check_out' => (string) $request->input('check_out'),
                'adults' => (int) $request->input('adults'),
                'children' => (int) $request->input('children'),
                'rooms' => (int) $request->input('rooms'),
                'ac_preference' => (string) $request->input('ac_preference', ''),
            ], static fn ($value) => $value !== '')));
        }

        try {
            $result = BookingService::create($request->all(), Auth::id(), $request->ip(), $request->userAgent());
        } catch (ValidationException $e) {
            Session::setOld($request->all());
            Session::flash('error', $e->getMessage());
            return Response::redirect('/book?' . http_build_query(array_filter([
                'room_type' => (int) $request->input('room_type_id'),
                'check_in' => (string) $request->input('check_in'),
                'check_out' => (string) $request->input('check_out'),
                'adults' => (int) $request->input('adults'),
                'children' => (int) $request->input('children'),
                'rooms' => (int) $request->input('rooms'),
                'ac_preference' => (string) $request->input('ac_preference', ''),
            ], static fn ($value) => $value !== '')));
        }

        $booking = $result['booking'];
        $this->rememberGuestBooking((int) $booking['id']);
        Session::clearOld();

        $token = $this->bookingToken($booking);
        $redirect = '/booking/' . $booking['request_reference'] . '?t=' . urlencode($token);

        if (in_array($booking['booking_method'], ['full', 'advance'], true) && PaymentService::onlineEnabled()) {
            return Response::redirect('/pay/' . $booking['request_reference'] . '?t=' . urlencode($token));
        }

        return Response::redirect($redirect);
    }

    public function show(Request $request, string $ref): Response
    {
        $booking = $this->bookingByReference($ref);
        if (!$booking) {
            return $this->view('errors/404', ['title' => 'Booking not found', 'metaDescription' => ''], 404);
        }

        $token = (string) $request->query('t', '');
        if (!$this->canAccessBooking($booking, $token)) {
            Session::flash('info', 'For your security, open the secure link in your confirmation email or sign in to view this booking.');
            return Response::redirect('/track?ref=' . urlencode((string) $booking['request_reference']));
        }
        $this->rememberGuestBooking((int) $booking['id']);

        $accessToken = $token !== '' ? $token : $this->bookingToken($booking);
        $payments = Booking::payments((int) $booking['id']);
        $refunds = Booking::refunds((int) $booking['id']);
        $history = Booking::history((int) $booking['id']);

        return $this->view('booking/show', [
            'title' => 'Booking ' . ($booking['booking_number'] ?: $booking['request_reference']),
            'metaDescription' => 'Your booking with ' . App::hotel()['name'] . '.',
            'robots' => 'noindex, nofollow',
            'booking' => $booking,
            'payments' => $payments,
            'refunds' => $refunds,
            'history' => $history,
            'token' => $accessToken,
            'canCancel' => $this->cancellable($booking),
            'documents' => $this->documentTypes($booking),
            'razorpayEnabled' => PaymentService::onlineEnabled(),
            'bodyClass' => 'page-booking',
        ]);
    }

    public function status(Request $request, string $ref): Response
    {
        $booking = $this->bookingByReference($ref);
        if (!$booking) {
            return $this->json(['success' => false, 'error' => 'not_found'], 404);
        }
        $token = (string) $request->query('t', '');
        if (!$this->canAccessBooking($booking, $token)) {
            return $this->json(['success' => false, 'error' => 'forbidden'], 403);
        }
        return $this->json([
            'success' => true,
            'status' => $booking['status'],
            'status_label' => BookingStatus::label((string) $booking['status']),
            'payment_status' => $booking['payment_status'],
            'booking_number' => $booking['booking_number'],
            'pms_sync_status' => $booking['pms_sync_status'],
            'paid_amount' => (float) $booking['paid_amount'],
            'refunded_amount' => (float) ($booking['refunded_amount'] ?? 0),
            'balance_amount' => (float) $booking['balance_amount'],
            'confirmed' => BookingStatus::isConfirmed((string) $booking['status']),
            'final' => BookingStatus::isFinal((string) $booking['status']),
            'expires_at' => $booking['expires_at'],
        ]);
    }

    public function cancel(Request $request, string $ref): Response
    {
        $booking = $this->bookingByReference($ref);
        if (!$booking) {
            return Response::redirect('/');
        }
        $token = (string) ($request->input('t') ?? $request->query('t', ''));
        if (!$this->canAccessBooking($booking, $token)) {
            Session::flash('error', 'You are not allowed to change this booking.');
            return Response::redirect('/');
        }
        if (!Settings::bool('guest_cancel_enabled', true) && !Auth::isStaff()) {
            Session::flash('error', 'Please contact the hotel to cancel this booking.');
            return Response::redirect('/booking/' . $booking['request_reference']);
        }
        if (!$this->cancellable($booking)) {
            Session::flash('error', 'This booking can no longer be cancelled online.');
            return Response::redirect('/booking/' . $booking['request_reference']);
        }

        $reason = trim((string) $request->input('reason', 'Guest requested cancellation from the website.'));
        $paid = (float) $booking['paid_amount'];

        if ($paid > 0) {
            $updated = $this->transitionSafely($booking, BookingStatus::CANCEL_REQUESTED, $reason);
            MailService::queue('admin_cancel_request', (string) Settings::get('admin_notification_email', ''), ['booking_id' => (int) $booking['id'], 'reason' => $reason]);
            Session::flash('success', 'Your cancellation request has been sent to the hotel. The team will confirm the refund with you.');
        } else {
            BookingService::cancel((int) $booking['id'], $reason, 'guest', $booking['guest_email'], false);
            Session::flash('success', 'Your booking has been cancelled. No payment was collected.');
        }

        Logger::activity('booking.cancel_requested', 'booking', (int) $booking['id'], ['by' => 'guest']);
        return Response::redirect('/booking/' . $booking['request_reference'] . '?t=' . urlencode($token ?: $this->bookingToken($booking)));
    }

    public function document(Request $request, string $ref, string $type): Response
    {
        $booking = $this->bookingByReference($ref);
        if (!$booking) {
            return new Response('Not found', 404);
        }
        $token = (string) $request->query('t', '');
        if (!$this->canAccessBooking($booking, $token)) {
            Session::flash('error', 'Sign in to download your booking documents.');
            return Response::redirect('/login');
        }
        try {
            $document = DocumentService::byType((int) $booking['id'], $type);
        } catch (\Throwable $e) {
            return new Response('Document unavailable', 404);
        }
        return Response::download($document['bytes'], $document['filename']);
    }

    public function documentByToken(Request $request, string $token): Response
    {
        $verified = DocumentService::verifyLink($token);
        if (!$verified) {
            return new Response('This document link has expired or is invalid.', 403, ['Content-Type' => 'text/plain; charset=UTF-8']);
        }
        try {
            $document = DocumentService::byType($verified['booking_id'], $verified['type']);
        } catch (\Throwable $e) {
            return new Response('Document unavailable', 404);
        }
        return Response::download($document['bytes'], $document['filename']);
    }

    public function trackForm(Request $request): Response
    {
        return $this->view('content/track', [
            'title' => 'Track your booking — ' . App::hotel()['name'],
            'metaDescription' => 'Find your booking securely.',
            'robots' => 'noindex, nofollow',
            'reference' => (string) $request->query('ref', ''),
            'bodyClass' => 'page-track',
        ]);
    }

    public function track(Request $request): Response
    {
        $key = 'track:' . $request->ip();
        if (RateLimit::tooManyAttempts($key, 8, 600)) {
            Session::flash('error', 'Too many lookup attempts. Please try again later.');
            return Response::redirect('/track');
        }

        $email = strtolower(trim((string) $request->input('email', '')));
        $reference = trim((string) $request->input('reference', ''));

        if (!filter_var($email, FILTER_VALIDATE_EMAIL) || $reference === '') {
            Session::flash('error', 'Enter the email address used for the booking and the booking reference.');
            return Response::redirect('/track');
        }

        $booking = DB::fetch(
            'SELECT * FROM bookings WHERE (request_reference = ? OR booking_number = ?) AND guest_email = ? LIMIT 1',
            [$reference, $reference, $email]
        );

        // Always show the same message so the form cannot be used to discover
        // whether a booking reference exists.
        if ($booking) {
            $link = url('booking/' . $booking['request_reference'] . '?t=' . urlencode($this->bookingToken($booking)));
            MailService::queue('booking_access_link', $booking['guest_email'], [
                'booking_id' => (int) $booking['id'],
                'verify_url' => $link,
            ]);
            Logger::security('booking_track_link_sent', $email, $request->ip(), (string) $booking['request_reference']);
        } else {
            Logger::security('booking_track_miss', $email, $request->ip(), $reference);
        }

        Session::flash('success', 'If those details match a booking, we have emailed a secure link. It may take a minute to arrive.');
        return Response::redirect('/track');
    }

    private function cancellable(array $booking): bool
    {
        return in_array($booking['status'], [
            BookingStatus::PENDING_HOTEL_CONFIRMATION,
            BookingStatus::PENDING_PMS,
            BookingStatus::PAYMENT_RECEIVED,
            BookingStatus::AWAITING_ADVANCE_PAYMENT,
            BookingStatus::AWAITING_FULL_PAYMENT,
            BookingStatus::CONFIRMED,
            BookingStatus::PARTIALLY_PAID,
            BookingStatus::BALANCE_DUE,
            BookingStatus::PAID,
        ], true) && $booking['check_in'] >= App::today();
    }

    /** @return array<int, string> */
    private function documentTypes(array $booking): array
    {
        // Keyed by document type so the download route receives a real type
        // (voucher, request, receipt, cancellation) rather than a list index.
        $types = [];
        if (BookingStatus::isConfirmed((string) $booking['status'])) {
            $types['voucher'] = 'Booking voucher';
        } else {
            $types['request'] = 'Booking request';
        }
        if ((float) $booking['paid_amount'] > 0) {
            $types['invoice'] = 'Booking invoice';
            foreach (Booking::payments((int) $booking['id']) as $payment) {
                if (($payment['status'] ?? '') === 'paid') {
                    $types['receipt-' . (int) $payment['id']] = 'Payment receipt ' . ($payment['receipt_number'] ?? '');
                }
            }
        }
        if (in_array($booking['status'], [BookingStatus::CANCELLED, BookingStatus::EXPIRED], true)) {
            $types['cancellation'] = 'Cancellation document';
        }
        return $types;
    }

    /** The /book URL (with the chosen stay) used as the sign-in return target. */
    private function bookingFormUrl(Request $request): string
    {
        $query = array_filter([
            'room_type' => (int) $request->query('room_type', (int) $request->input('room_type_id', 0)) ?: null,
            'check_in' => (string) $request->query('check_in', (string) $request->input('check_in', '')) ?: null,
            'check_out' => (string) $request->query('check_out', (string) $request->input('check_out', '')) ?: null,
            'adults' => (int) $request->query('adults', (int) $request->input('adults', 0)) ?: null,
            'children' => (int) $request->query('children', (int) $request->input('children', 0)) ?: null,
            'rooms' => (int) $request->query('rooms', (int) $request->input('rooms', 0)) ?: null,
            'ac_preference' => (string) $request->query('ac_preference', (string) $request->input('ac_preference', '')) ?: null,
        ], static fn ($value) => $value !== null && $value !== '');
        return '/book' . ($query ? '?' . http_build_query($query) : '');
    }

    private function rememberGuestBooking(int $id): void
    {
        $existing = Session::get('guest_bookings', []);
        if (!is_array($existing)) {
            $existing = [];
        }
        $existing[] = $id;
        Session::put('guest_bookings', array_values(array_unique(array_map('intval', $existing))));
    }

    private function transitionSafely(array $booking, string $to, string $reason): array
    {
        return BookingService::transition($booking, $to, 'guest', $booking['guest_email'], $reason);
    }

    /** @return array{0: string, 1: string} */
    private function dates(Request $request): array
    {
        $checkIn = (string) $request->query('check_in', '');
        $checkOut = (string) $request->query('check_out', '');
        if (!preg_match('/^\d{4}-\d{2}-\d{2}$/', $checkIn) || strtotime($checkIn) === false || $checkIn < App::today()) {
            $checkIn = (new \DateTimeImmutable('+1 day', App::timezone()))->format('Y-m-d');
        }
        if (!preg_match('/^\d{4}-\d{2}-\d{2}$/', $checkOut) || strtotime($checkOut) === false || $checkOut <= $checkIn) {
            $checkOut = (new \DateTimeImmutable($checkIn))->modify('+2 days')->format('Y-m-d');
        }
        return [$checkIn, $checkOut];
    }
}
