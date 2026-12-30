<?php

declare(strict_types=1);

namespace App\Controllers\Admin;

use App\Controllers\Controller;
use App\Core\App;
use App\Core\Auth;
use App\Core\DB;
use App\Core\Logger;
use App\Core\Request;
use App\Core\Response;
use App\Core\Session;
use App\Models\Booking;
use App\Services\PaymentService;
use App\Services\RefundService;
use App\Support\ValidationException;

final class PaymentController extends Controller
{
    public function index(Request $request): Response
    {
        $where = ['1 = 1'];
        $params = [];
        $status = (string) $request->query('status', '');
        if ($status !== '') {
            $where[] = 'p.status = ?';
            $params[] = $status;
        }
        $gateway = (string) $request->query('gateway', '');
        if ($gateway !== '') {
            $where[] = 'p.gateway = ?';
            $params[] = $gateway;
        }
        $search = trim((string) $request->query('q', ''));
        if ($search !== '') {
            $like = '%' . $search . '%';
            $where[] = '(b.booking_number LIKE ? OR b.request_reference LIKE ? OR b.guest_name LIKE ? OR p.razorpay_payment_id LIKE ? OR p.transaction_ref LIKE ?)';
            array_push($params, $like, $like, $like, $like, $like);
        }

        $payments = DB::fetchAll(
            'SELECT p.*, b.booking_number, b.request_reference, b.guest_name, b.total_amount
             FROM payments p JOIN bookings b ON b.id = p.booking_id
             WHERE ' . implode(' AND ', $where) . ' ORDER BY p.id DESC LIMIT 200',
            $params
        );
        $totals = DB::fetch(
            "SELECT COALESCE(SUM(CASE WHEN status = 'paid' THEN amount ELSE 0 END),0) AS collected,
                    COALESCE(SUM(CASE WHEN status = 'created' THEN amount ELSE 0 END),0) AS pending
             FROM payments"
        ) ?: ['collected' => 0, 'pending' => 0];

        return $this->adminView('admin/payments/index', [
            'title' => 'Payments — ' . App::hotel()['name'],
            'metaDescription' => '',
            'payments' => $payments,
            'totals' => $totals,
            'filters' => ['status' => $status, 'gateway' => $gateway, 'q' => $search],
            'active' => 'payments',
        ]);
    }

    public function show(Request $request, string $id): Response
    {
        $payment = DB::fetch(
            'SELECT p.*, b.booking_number, b.request_reference, b.guest_name, b.guest_email, b.total_amount, b.paid_amount, b.balance_amount
             FROM payments p JOIN bookings b ON b.id = p.booking_id WHERE p.id = ?',
            [(int) $id]
        );
        if (!$payment) {
            Session::flash('error', 'Payment not found.');
            return Response::redirect('/admin/payments');
        }
        $refunds = DB::fetchAll('SELECT * FROM refunds WHERE payment_id = ? ORDER BY id DESC', [(int) $id]);
        return $this->adminView('admin/payments/show', [
            'title' => 'Payment ' . ($payment['receipt_number'] ?: $payment['id']),
            'metaDescription' => '',
            'payment' => $payment,
            'refunds' => $refunds,
            'active' => 'payments',
        ]);
    }

    public function recordManual(Request $request, string $id): Response
    {
        $actor = (string) (Auth::user()['name'] ?? 'staff');
        try {
            $result = PaymentService::recordManual((int) $id, $request->all(), $actor);
            Session::flash('success', 'Payment recorded. Receipt ' . $result['receipt'] . ' is available on the booking.');
        } catch (ValidationException $e) {
            Session::flash('error', $e->getMessage());
        } catch (\Throwable $e) {
            Logger::error('Manual payment failed: ' . $e->getMessage());
            Session::flash('error', 'The payment could not be recorded.');
        }
        return Response::redirect('/admin/reservations/' . (int) $id);
    }

    public function refund(Request $request, string $id): Response
    {
        $booking = Booking::find((int) $id);
        if (!$booking) {
            return Response::redirect('/admin/reservations');
        }
        $amount = round((float) $request->input('amount', 0), 2);
        $reason = trim((string) $request->input('reason', 'Guest refund approved by the hotel.'));
        if ($amount <= 0 || $amount > (float) $booking['paid_amount']) {
            Session::flash('error', 'Enter a refund amount up to the amount paid.');
            return Response::redirect('/admin/reservations/' . $booking['id']);
        }
        try {
            RefundService::create($booking, $amount, $reason, 'staff', (string) (Auth::id() ?? ''));
            Session::flash('success', 'Refund recorded. Online payments are refunded automatically through the gateway that took the payment (Razorpay, Cashfree or Paytm); cash/UPI refunds need to be paid out and marked processed.');
        } catch (\Throwable $e) {
            Logger::error('Refund failed: ' . $e->getMessage());
            Session::flash('error', $e->getMessage());
        }
        return Response::redirect('/admin/reservations/' . $booking['id']);
    }

    public function refunds(Request $request): Response
    {
        $refunds = DB::fetchAll(
            'SELECT r.*, b.booking_number, b.request_reference, b.guest_name, p.gateway, p.method
             FROM refunds r JOIN bookings b ON b.id = r.booking_id LEFT JOIN payments p ON p.id = r.payment_id
             ORDER BY r.id DESC LIMIT 200'
        );
        return $this->adminView('admin/payments/refunds', [
            'title' => 'Refunds — ' . App::hotel()['name'],
            'metaDescription' => '',
            'refunds' => $refunds,
            'active' => 'refunds',
        ]);
    }

    public function markRefundProcessed(Request $request, string $id): Response
    {
        RefundService::markProcessed((int) $id, (string) (Auth::user()['name'] ?? 'staff'));
        Session::flash('success', 'Refund marked as processed.');
        return Response::redirect('/admin/refunds');
    }

    public function reconcile(Request $request): Response
    {
        if (!PaymentService::onlineEnabled()) {
            Session::flash('error', 'No online payment gateway is enabled.');
            return Response::redirect('/admin/payments');
        }
        $count = PaymentService::reconcile();
        Logger::activity('payments.reconciled', 'payment', null, ['count' => $count]);
        Session::flash('success', $count > 0 ? $count . ' payment(s) reconciled with the payment gateway.' : 'No pending payments needed reconciliation.');
        return Response::redirect('/admin/payments');
    }
}
