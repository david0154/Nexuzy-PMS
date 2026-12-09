<?php

declare(strict_types=1);

namespace App\Controllers;

use App\Core\Logger;
use App\Core\Request;
use App\Core\Response;
use App\Core\Session;
use App\Services\PaymentService;
use App\Services\RazorpayService;
use App\Support\BookingStatus;
use App\Support\GatewayException;
use App\Support\ValidationException;

final class PaymentController extends Controller
{
    public function show(Request $request, string $ref): Response
    {
        $booking = $this->bookingByReference($ref);
        if (!$booking) {
            return $this->view('errors/404', ['title' => 'Booking not found', 'metaDescription' => ''], 404);
        }
        $token = (string) $request->query('t', '');
        if (!$this->canAccessBooking($booking, $token)) {
            Session::flash('info', 'Please open the secure link from your booking email to continue.');
            return Response::redirect('/track');
        }

        $amount = $this->amountDue($booking);
        return $this->view('payment/show', [
            'title' => 'Payment — ' . ($booking['booking_number'] ?: $booking['request_reference']),
            'metaDescription' => 'Complete your payment securely.',
            'robots' => 'noindex, nofollow',
            'booking' => $booking,
            'amountDue' => $amount,
            'razorpay' => RazorpayService::publicConfig(),
            'razorpayEnabled' => RazorpayService::enabled(),
            'token' => $token !== '' ? $token : $this->bookingToken($booking),
            'bodyClass' => 'page-payment',
        ]);
    }

    public function order(Request $request, string $ref): Response
    {
        $booking = $this->bookingByReference($ref);
        if (!$booking) {
            return $this->json(['success' => false, 'error' => 'Booking not found.'], 404);
        }
        $token = (string) ($request->input('t') ?? $request->query('t', ''));
        if (!$this->canAccessBooking($booking, $token)) {
            return $this->json(['success' => false, 'error' => 'Please open the secure link from your booking email.'], 403);
        }
        if (!RazorpayService::enabled()) {
            return $this->json(['success' => false, 'error' => 'Online payment is not available. Please pay at the hotel.'], 422);
        }
        try {
            $payload = PaymentService::createOnlineOrder(
                (int) $booking['id'],
                $booking['status'] === BookingStatus::AWAITING_ADVANCE_PAYMENT ? 'advance' : 'balance'
            );
            return $this->json(['success' => true, 'checkout' => $payload]);
        } catch (ValidationException $e) {
            return $this->json(['success' => false, 'error' => $e->getMessage()], 422);
        } catch (GatewayException $e) {
            // Razorpay's own reason (bad keys, rejected amount, unreachable)
            // is what tells the guest and the hotel what to fix.
            Logger::error('Unable to create Razorpay order: ' . $e->getMessage());
            return $this->json(['success' => false, 'error' => $e->getMessage()], 502);
        } catch (\Throwable $e) {
            Logger::error('Unable to create Razorpay order: ' . $e->getMessage());
            return $this->json(['success' => false, 'error' => 'The payment could not be started. Please try again.'], 502);
        }
    }

    public function verify(Request $request, string $ref): Response
    {
        $booking = $this->bookingByReference($ref);
        if (!$booking) {
            return $this->json(['success' => false, 'error' => 'Booking not found.'], 404);
        }
        $token = (string) ($request->input('t') ?? $request->query('t', ''));
        if (!$this->canAccessBooking($booking, $token)) {
            return $this->json(['success' => false, 'error' => 'Not allowed.'], 403);
        }

        $orderId = (string) $request->input('razorpay_order_id', '');
        $paymentId = (string) $request->input('razorpay_payment_id', '');
        $signature = (string) $request->input('razorpay_signature', '');
        if ($orderId === '' || $paymentId === '' || $signature === '') {
            return $this->json(['success' => false, 'error' => 'The payment result was incomplete.'], 422);
        }

        $result = PaymentService::verifyOnlinePayment((int) $booking['id'], $orderId, $paymentId, $signature);
        if (!$result['ok']) {
            return $this->json([
                'success' => false,
                'error' => $result['error'] ?? 'Payment could not be verified.',
            ], 422);
        }

        Session::flash('success', 'Payment verified. Your booking has been sent to the hotel system for final confirmation.');
        return $this->json([
            'success' => true,
            'redirect' => '/booking/' . $booking['request_reference'] . '?t=' . urlencode($token ?: $this->bookingToken($booking)),
            'status' => $result['booking']['status'] ?? 'PAYMENT_RECEIVED',
        ]);
    }

    private function amountDue(array $booking): float
    {
        if ($booking['status'] === BookingStatus::AWAITING_ADVANCE_PAYMENT) {
            return max(0, (float) $booking['advance_amount'] - (float) $booking['paid_amount']);
        }
        return max(0, (float) $booking['balance_amount']);
    }
}
