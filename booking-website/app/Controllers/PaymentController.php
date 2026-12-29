<?php

declare(strict_types=1);

namespace App\Controllers;

use App\Core\Logger;
use App\Core\Request;
use App\Core\Response;
use App\Core\Session;
use App\Services\CashfreeService;
use App\Services\PaymentService;
use App\Services\PaytmService;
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

        $gateways = PaymentService::availableGateways();
        $amount = $this->amountDue($booking);
        return $this->view('payment/show', [
            'title' => 'Payment — ' . ($booking['booking_number'] ?: $booking['request_reference']),
            'metaDescription' => 'Complete your payment securely.',
            'robots' => 'noindex, nofollow',
            'booking' => $booking,
            'amountDue' => $amount,
            'gateways' => $gateways,
            'onlineEnabled' => $gateways !== [],
            'razorpay' => RazorpayService::publicConfig(),
            'cashfree' => CashfreeService::publicConfig(),
            'paytm' => PaytmService::publicConfig(),
            'razorpayEnabled' => $gateways !== [],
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
        if (!PaymentService::onlineEnabled()) {
            return $this->json(['success' => false, 'error' => 'Online payment is not available. Please pay at the hotel.'], 422);
        }
        $gateway = (string) ($request->input('gateway') ?? '');
        try {
            $payload = PaymentService::createOnlineOrder(
                (int) $booking['id'],
                $booking['status'] === BookingStatus::AWAITING_ADVANCE_PAYMENT ? 'advance' : 'balance',
                $gateway,
                $token
            );
            return $this->json(['success' => true, 'checkout' => $payload]);
        } catch (ValidationException $e) {
            return $this->json(['success' => false, 'error' => $e->getMessage()], 422);
        } catch (GatewayException $e) {
            // The gateway's own reason (bad keys, rejected amount, unreachable)
            // tells the guest and the hotel what to fix.
            Logger::error('Unable to create online payment order: ' . $e->getMessage());
            return $this->json(['success' => false, 'error' => $e->getMessage()], 502);
        } catch (\Throwable $e) {
            Logger::error('Unable to create online payment order: ' . $e->getMessage());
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

        $gateway = strtolower(trim((string) ($request->input('gateway') ?? 'razorpay')));
        $orderId = (string) ($request->input('razorpay_order_id', $request->input('order_id', '')));
        $paymentId = (string) $request->input('razorpay_payment_id', '');
        $signature = (string) $request->input('razorpay_signature', '');
        if ($gateway === 'razorpay') {
            if ($orderId === '' || $paymentId === '' || $signature === '') {
                return $this->json(['success' => false, 'error' => 'The payment result was incomplete.'], 422);
            }
        } elseif ($orderId === '') {
            return $this->json(['success' => false, 'error' => 'The payment result was incomplete.'], 422);
        }

        $result = PaymentService::verifyOnlinePayment((int) $booking['id'], $orderId, $paymentId, $signature, $gateway);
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

    /**
     * Return URL for hosted checkouts (Cashfree redirect, Paytm callback).
     * The final status is always confirmed server-side with the gateway API.
     */
    public function return(Request $request, string $ref): Response
    {
        $booking = $this->bookingByReference($ref);
        if (!$booking) {
            return $this->view('errors/404', ['title' => 'Booking not found', 'metaDescription' => ''], 404);
        }
        $token = trim((string) ($request->input('t') ?? $request->query('t', '')));
        if (!$this->canAccessBooking($booking, $token)) {
            Session::flash('error', 'Please open the secure payment link from your booking email.');
            return Response::redirect('/track');
        }
        $accessToken = $token !== '' ? $token : $this->bookingToken($booking);
        $gateway = strtolower(trim((string) ($request->input('gateway') ?? $request->query('gateway', ''))));
        if (!in_array($gateway, ['cashfree', 'paytm'], true)) {
            Session::flash('error', 'Unknown payment gateway. Please try again from the payment page.');
            return Response::redirect('/pay/' . $booking['request_reference'] . '?t=' . urlencode($accessToken));
        }
        if ($gateway === 'cashfree') {
            $orderId = (string) ($request->query('order_id', $request->input('order_id', '')));
        } else {
            $orderId = (string) ($request->input('ORDERID', $request->query('ORDERID', $request->query('order_id', ''))));
            if (!empty($request->input('CHECKSUMHASH')) && !PaytmService::verifyCallback($request->all())) {
                Logger::security('paytm_bad_callback_signature', $booking['guest_email'], $request->ip(), 'order ' . $orderId);
            }
        }
        if ($orderId === '') {
            Session::flash('error', 'The payment reference was missing. If money was debited, contact the hotel with your reference.');
            return Response::redirect('/pay/' . $booking['request_reference'] . '?t=' . urlencode($accessToken));
        }

        $result = PaymentService::verifyOnlinePayment((int) $booking['id'], $orderId, '', '', $gateway);
        if (!$result['ok']) {
            Session::flash('error', (string) ($result['error'] ?? 'Payment could not be verified yet.'));
            return Response::redirect('/pay/' . $booking['request_reference'] . '?t=' . urlencode($accessToken));
        }

        Session::flash('success', 'Payment verified. Your booking has been sent to the hotel system for final confirmation.');
        return Response::redirect('/booking/' . $booking['request_reference'] . '?t=' . urlencode($accessToken));
    }

    private function amountDue(array $booking): float
    {
        if ($booking['status'] === BookingStatus::AWAITING_ADVANCE_PAYMENT) {
            return max(0, (float) $booking['advance_amount'] - (float) $booking['paid_amount']);
        }
        return max(0, (float) $booking['balance_amount']);
    }
}
