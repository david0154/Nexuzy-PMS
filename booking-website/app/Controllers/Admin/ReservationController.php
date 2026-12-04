<?php

declare(strict_types=1);

namespace App\Controllers\Admin;

use App\Controllers\Controller;
use App\Core\App;
use App\Core\DB;
use App\Core\Logger;
use App\Core\Request;
use App\Core\Response;
use App\Core\Session;
use App\Core\Settings;
use App\Models\Booking;
use App\Services\AvailabilityService;
use App\Services\BookingService;
use App\Services\DocumentService;
use App\Services\MailService;
use App\Services\PmsService;
use App\Support\BookingStatus;

final class ReservationController extends Controller
{
    public function index(Request $request): Response
    {
        $filters = [
            'status' => (string) $request->query('status', ''),
            'search' => trim((string) $request->query('q', '')),
            'from' => (string) $request->query('from', ''),
            'to' => (string) $request->query('to', ''),
            'room_type_id' => (int) $request->query('room_type', 0),
        ];
        $page = max(1, (int) $request->query('page', 1));
        $result = Booking::paginate($filters, $page, 20);
        $pages = max(1, (int) ceil($result['total'] / 20));

        $roomTypes = DB::fetchAll(
            'SELECT rt.id, rt.name FROM room_types rt
             WHERE rt.pms_room_type_id IS NULL OR rt.id = (
                 SELECT MIN(duplicate.id) FROM room_types duplicate
                 WHERE duplicate.pms_room_type_id = rt.pms_room_type_id
                   AND duplicate.is_active = rt.is_active
             )
             ORDER BY rt.name ASC'
        );

        return $this->adminView('admin/reservations/index', [
            'title' => 'Reservations — ' . App::hotel()['name'],
            'metaDescription' => '',
            'bookings' => $result['rows'],
            'total' => $result['total'],
            'page' => $page,
            'pages' => $pages,
            'filters' => $filters,
            'roomTypes' => $roomTypes,
            'counts' => Booking::statusCounts(),
            'active' => 'reservations',
        ]);
    }

    public function show(Request $request, string $id): Response
    {
        $booking = Booking::find((int) $id);
        if (!$booking) {
            Session::flash('error', 'Reservation not found.');
            return Response::redirect('/admin/reservations');
        }
        $pendingEvents = DB::fetchAll(
            "SELECT * FROM sync_events WHERE aggregate_type = 'booking' AND aggregate_id = ? ORDER BY id DESC LIMIT 20",
            [(string) $booking['id']]
        );

        return $this->adminView('admin/reservations/show', [
            'title' => 'Reservation ' . ($booking['booking_number'] ?: $booking['request_reference']),
            'metaDescription' => '',
            'booking' => $booking,
            'payments' => Booking::payments((int) $booking['id']),
            'refunds' => Booking::refunds((int) $booking['id']),
            'history' => Booking::history((int) $booking['id']),
            'hold' => Booking::activeHold((int) $booking['id']),
            'events' => $pendingEvents,
            'pms' => PmsService::connectionStatus(),
            'documentTypes' => ['request', 'voucher', 'receipt', 'cancellation', 'refund'],
            'active' => 'reservations',
        ]);
    }

    public function confirm(Request $request, string $id): Response
    {
        $booking = Booking::find((int) $id);
        if (!$booking) {
            Session::flash('error', 'Reservation not found.');
            return Response::redirect('/admin/reservations');
        }
        if (BookingStatus::isConfirmed((string) $booking['status'])) {
            Session::flash('info', 'This booking is already confirmed.');
            return Response::redirect('/admin/reservations/' . $booking['id']);
        }

        $manual = $request->boolean('manual_confirm');
        // A connected but offline PMS cannot answer, so staff confirm at the
        // desk and the PMS is told about the confirmation when it reconnects.
        if (!PmsService::isConnected() || !AvailabilityService::pmsOnline()) {
            if (!$manual) {
                Session::flash('error', 'Nexuzy PMS is offline. Check availability at reception and tick "Confirm without PMS" to confirm now.');
                return Response::redirect('/admin/reservations/' . $booking['id']);
            }
            $payload = [
                'pms_reservation_id' => 'MANUAL-' . $booking['request_reference'],
                'pms_booking_reference' => $booking['booking_number'] ?: $booking['request_reference'],
                'assigned_room_number' => (string) $request->input('room_number', ''),
                'reason' => 'Confirmed manually without PMS',
            ];
            $booking = BookingService::confirmFromPms((int) $booking['id'], $payload);
            BookingService::addHistory((int) $booking['id'], null, (string) $booking['status'], 'staff', (string) (\App\Core\Auth::id() ?? ''), 'Manual confirmation without PMS.');
            Logger::activity('booking.manual_confirm', 'booking', (int) $booking['id'], ['by' => \App\Core\Auth::id()]);
            Session::flash('success', 'Booking confirmed manually. The guest has been emailed the voucher.');
            return Response::redirect('/admin/reservations/' . $booking['id']);
        }

        $booking = BookingService::transition($booking, BookingStatus::PENDING_PMS, 'staff', (string) \App\Core\Auth::id(), 'Approved by hotel staff; sent to Nexuzy PMS.');
        PmsService::queue('reservation.request', array_merge(PmsService::reservationPayload($booking), [
            'mode' => 'staff_confirm',
            'approved_by' => (string) \App\Core\Auth::id(),
        ]), 'booking', (int) $booking['id']);
        BookingService::addHistory((int) $booking['id'], null, BookingStatus::PENDING_PMS, 'staff', (string) \App\Core\Auth::id(), 'Staff approved the request; waiting for PMS confirmation.');
        Session::flash('success', 'Sent to Nexuzy PMS. The booking will confirm as soon as the PMS validates availability.');
        return Response::redirect('/admin/reservations/' . $booking['id']);
    }

    public function reject(Request $request, string $id): Response
    {
        $booking = Booking::find((int) $id);
        if (!$booking) {
            return Response::redirect('/admin/reservations');
        }
        $reason = trim((string) $request->input('reason', 'The hotel could not confirm availability for these dates.'));
        $refund = $request->boolean('refund');
        $actor = (string) (\App\Core\Auth::id() ?? '');

        if ((float) $booking['paid_amount'] > 0 && $refund) {
            $booking = BookingService::transition($booking, BookingStatus::REFUND_PENDING, 'staff', $actor, 'Rejected: ' . $reason);
            \App\Services\RefundService::create($booking, (float) $booking['paid_amount'], $reason, 'staff', $actor);
            PmsService::queue('booking.cancel', ['booking_id' => (int) $booking['id'], 'reason' => $reason], 'booking', (int) $booking['id'], 'booking.cancel:' . $booking['id'] . ':reject');
            MailService::queue('booking_rejected_paid', $booking['guest_email'], ['booking_id' => (int) $booking['id'], 'reason' => $reason]);
        } else {
            $booking = BookingService::transition($booking, BookingStatus::REJECTED, 'staff', $actor, $reason);
            AvailabilityService::releaseHolds((int) $booking['id']);
            PmsService::queue('booking.cancel', ['booking_id' => (int) $booking['id'], 'reason' => $reason], 'booking', (int) $booking['id'], 'booking.cancel:' . $booking['id'] . ':reject');
            MailService::queue('booking_rejected', $booking['guest_email'], ['booking_id' => (int) $booking['id'], 'reason' => $reason]);
        }
        Logger::activity('booking.rejected', 'booking', (int) $booking['id'], ['reason' => $reason, 'refund' => $refund]);
        Session::flash('success', 'The booking has been rejected and the guest notified.');
        return Response::redirect('/admin/reservations/' . $booking['id']);
    }

    public function requestAdvance(Request $request, string $id): Response
    {
        $booking = Booking::find((int) $id);
        if (!$booking) {
            return Response::redirect('/admin/reservations');
        }
        $amount = round((float) $request->input('amount', 0), 2);
        $total = (float) $booking['total_amount'];
        if ($amount <= 0 || $amount > $total) {
            Session::flash('error', 'Enter an advance amount between 0 and the booking total.');
            return Response::redirect('/admin/reservations/' . $booking['id']);
        }
        $hours = max(1, (int) $request->input('hours', Settings::int('pending_expiry_hours', 72)));
        $expires = gmdate('Y-m-d H:i:s', time() + $hours * 3600);

        DB::run('UPDATE bookings SET advance_amount = ?, expires_at = ?, updated_at = UTC_TIMESTAMP() WHERE id = ?', [
            $amount, $expires, $booking['id'],
        ]);
        $booking = Booking::find((int) $booking['id']);
        if (!in_array($booking['status'], [BookingStatus::AWAITING_ADVANCE_PAYMENT, BookingStatus::CONFIRMED], true)) {
            $booking = BookingService::transition($booking, BookingStatus::AWAITING_ADVANCE_PAYMENT, 'staff', (string) \App\Core\Auth::id(), 'Advance payment requested by the hotel.');
        }
        MailService::queue('payment_due_advance', $booking['guest_email'], ['booking_id' => (int) $booking['id']]);
        Logger::activity('booking.advance_requested', 'booking', (int) $booking['id'], ['amount' => $amount]);
        Session::flash('success', 'Advance payment request sent to the guest.');
        return Response::redirect('/admin/reservations/' . $booking['id']);
    }

    public function cancel(Request $request, string $id): Response
    {
        $booking = Booking::find((int) $id);
        if (!$booking) {
            return Response::redirect('/admin/reservations');
        }
        $reason = trim((string) $request->input('reason', 'Cancelled by hotel staff.'));
        $refund = $request->boolean('refund');
        BookingService::cancel((int) $booking['id'], $reason, 'staff', (string) (\App\Core\Auth::id() ?? ''), $refund);
        Session::flash('success', 'The booking has been cancelled.');
        return Response::redirect('/admin/reservations/' . $booking['id']);
    }

    public function note(Request $request, string $id): Response
    {
        $booking = Booking::find((int) $id);
        if (!$booking) {
            return Response::redirect('/admin/reservations');
        }
        $note = trim((string) $request->input('note', ''));
        if ($note === '') {
            Session::flash('error', 'Write a note first.');
            return Response::redirect('/admin/reservations/' . $booking['id']);
        }
        $existing = (string) ($booking['internal_notes'] ?? '');
        $entry = '[' . dt_local(gmdate('Y-m-d H:i:s')) . ' · ' . (\App\Core\Auth::user()['name'] ?? 'staff') . '] ' . $note;
        DB::run('UPDATE bookings SET internal_notes = ?, updated_at = UTC_TIMESTAMP() WHERE id = ?', [
            trim($existing . "\n" . $entry),
            $booking['id'],
        ]);
        Logger::activity('booking.note', 'booking', (int) $booking['id'], ['note' => mb_substr($note, 0, 300)]);
        Session::flash('success', 'Internal note added.');
        return Response::redirect('/admin/reservations/' . $booking['id']);
    }

    public function email(Request $request, string $id): Response
    {
        $booking = Booking::find((int) $id);
        if (!$booking) {
            return Response::redirect('/admin/reservations');
        }
        $template = (string) $request->input('template', 'booking_confirmed');
        $allowed = ['booking_request', 'payment_due_advance', 'payment_due_full', 'booking_confirmed', 'booking_cancelled', 'balance_reminder', 'refund_update'];
        if (!in_array($template, $allowed, true)) {
            Session::flash('error', 'Choose a valid email to send.');
            return Response::redirect('/admin/reservations/' . $booking['id']);
        }
        if ($template === 'booking_confirmed' && !BookingStatus::isConfirmed((string) $booking['status'])) {
            Session::flash('error', 'A confirmation email cannot be sent until the booking is confirmed.');
            return Response::redirect('/admin/reservations/' . $booking['id']);
        }
        MailService::queue($template, $booking['guest_email'], ['booking_id' => (int) $booking['id']]);
        Logger::activity('booking.email_queued', 'booking', (int) $booking['id'], ['template' => $template]);
        Session::flash('success', 'Email queued. It will be delivered by the email worker.');
        return Response::redirect('/admin/reservations/' . $booking['id']);
    }

    public function document(Request $request, string $id, string $type): Response
    {
        $booking = Booking::find((int) $id);
        if (!$booking) {
            return new Response('Not found', 404);
        }
        try {
            $document = DocumentService::byType((int) $booking['id'], $type);
        } catch (\Throwable $e) {
            return new Response('Document unavailable', 404);
        }
        return Response::download($document['bytes'], $document['filename']);
    }

    public function resync(Request $request, string $id): Response
    {
        $booking = Booking::find((int) $id);
        if (!$booking) {
            return Response::redirect('/admin/reservations');
        }
        if (!PmsService::isConnected()) {
            Session::flash('error', 'No Nexuzy PMS connection is active.');
            return Response::redirect('/admin/reservations/' . $booking['id']);
        }
        $eventId = PmsService::queueReservationRequest($booking);
        DB::run(
            "UPDATE sync_events SET status = 'pending', available_at = UTC_TIMESTAMP() WHERE aggregate_type = 'booking' AND aggregate_id = ? AND status = 'failed'",
            [(string) $booking['id']]
        );
        Session::flash($eventId ? 'success' : 'error', $eventId ? 'Reservation re-queued for Nexuzy PMS.' : 'The reservation is already queued.');
        return Response::redirect('/admin/reservations/' . $booking['id']);
    }
}
