<?php

declare(strict_types=1);

namespace App\Services;

use App\Core\App;
use App\Core\Config;
use App\Core\Crypto;
use App\Core\Settings;
use App\Models\Booking;
use App\Support\BookingStatus;

/**
 * Builds the hotel's branded PDF documents: request acknowledgement, confirmed
 * voucher, payment receipts, cancellation and refund receipts.
 */
final class DocumentService
{
    private const TYPE_REQUEST = 'request';
    private const TYPE_VOUCHER = 'voucher';
    private const TYPE_INVOICE = 'invoice';
    private const TYPE_RECEIPT = 'receipt';
    private const TYPE_CANCELLATION = 'cancellation';
    private const TYPE_REFUND = 'refund';

    /** @return array{filename: string, bytes: string} */
    public static function requestAcknowledgement(array $booking): array
    {
        return self::build($booking, self::TYPE_REQUEST);
    }

    /**
     * Booking invoice. Issued once a payment has been verified: the full-payment
     * and advance cases show the amount paid and the balance due.
     *
     * @return array{filename: string, bytes: string}
     */
    public static function invoice(array $booking): array
    {
        return self::build($booking, self::TYPE_INVOICE);
    }

    /** @return array{filename: string, bytes: string} */
    public static function voucher(array $booking): array
    {
        if (!BookingStatus::isConfirmed((string) $booking['status'])) {
            // A confirmation voucher must never be issued for a pending booking.
            return self::build($booking, self::TYPE_REQUEST);
        }
        return self::build($booking, self::TYPE_VOUCHER);
    }

    /** @return array<int, array{filename: string, bytes: string}> */
    public static function receipts(array $booking): array
    {
        $receipts = [];
        try {
            $payments = Booking::payments((int) $booking['id']);
        } catch (\Throwable $e) {
            $payments = [];
        }
        foreach ($payments as $payment) {
            if ($payment['status'] !== 'paid') {
                continue;
            }
            $receipts[] = self::build($booking, self::TYPE_RECEIPT, ['payment' => $payment]);
        }
        return $receipts;
    }

    /** @return array{filename: string, bytes: string} */
    public static function receipt(array $booking, array $payment): array
    {
        return self::build($booking, self::TYPE_RECEIPT, ['payment' => $payment]);
    }

    /** @return array{filename: string, bytes: string} */
    public static function cancellation(array $booking): array
    {
        return self::build($booking, self::TYPE_CANCELLATION);
    }

    /** @return array{filename: string, bytes: string} */
    public static function refundReceipt(array $booking, array $refund): array
    {
        return self::build($booking, self::TYPE_REFUND, ['refund' => $refund]);
    }

    /**
     * Secure, expiring document link for email and WhatsApp sharing. Never a
     * guessable public URL.
     */
    public static function signedLink(int $bookingId, string $type = self::TYPE_VOUCHER, int $ttl = 604800): string
    {
        $expires = time() + $ttl;
        $payload = $bookingId . '|' . $type . '|' . $expires;
        $signature = substr(hash_hmac('sha256', $payload, Crypto::key()), 0, 32);
        $token = rtrim(strtr(base64_encode($payload . '|' . $signature), '+/', '-_'), '=');
        return url('documents/' . $token);
    }

    /** @return array{booking_id: int, type: string}|null */
    public static function verifyLink(string $token): ?array
    {
        $padded = strtr($token, '-_', '+/');
        $padded .= str_repeat('=', (4 - strlen($padded) % 4) % 4);
        $raw = base64_decode($padded, true);
        if ($raw === false) {
            return null;
        }
        $parts = explode('|', $raw);
        if (count($parts) !== 4) {
            return null;
        }
        [$bookingId, $type, $expires, $signature] = $parts;
        $expected = substr(hash_hmac('sha256', $bookingId . '|' . $type . '|' . $expires, Crypto::key()), 0, 32);
        if (!hash_equals($expected, $signature) || (int) $expires < time()) {
            return null;
        }
        return ['booking_id' => (int) $bookingId, 'type' => $type];
    }

    public static function byType(int $bookingId, string $type): array
    {
        $booking = Booking::find($bookingId);
        if (!$booking) {
            throw new \RuntimeException('Booking not found.');
        }
        return match ($type) {
            self::TYPE_REQUEST => self::requestAcknowledgement($booking),
            self::TYPE_VOUCHER => self::voucher($booking),
            self::TYPE_INVOICE => self::invoice($booking),
            self::TYPE_CANCELLATION => self::cancellation($booking),
            self::TYPE_RECEIPT => self::latestReceipt($booking),
            default => preg_match('/^receipt-(\d+)$/', $type, $matches)
                ? self::receiptForPaymentId($booking, (int) $matches[1])
                : self::receiptByType($booking, $type),
        };
    }

    private static function receiptForPaymentId(array $booking, int $paymentId): array
    {
        foreach (Booking::payments((int) $booking['id']) as $payment) {
            if ((int) $payment['id'] === $paymentId && ($payment['status'] ?? '') === 'paid') {
                return self::receipt($booking, $payment);
            }
        }
        throw new \RuntimeException('Payment receipt not found.');
    }

    private static function latestReceipt(array $booking): array
    {
        $payments = array_values(array_filter(
            Booking::payments((int) $booking['id']),
            static fn ($p) => $p['status'] === 'paid'
        ));
        if (!$payments) {
            return self::build($booking, self::TYPE_REQUEST);
        }
        return self::receipt($booking, end($payments));
    }

    private static function build(array $booking, string $type, array $extra = []): array
    {
        $hotel = App::hotel();
        $pdf = new PdfBuilder();
        $left = 48.0;
        $pageWidth = $pdf->pageWidth();
        $right = $pageWidth - 48.0;
        $width = $right - $left;

        // ---------- Header ----------
        $pdf->rect(0, 0, $pageWidth, 5, [0.06, 0.36, 0.34]);
        $logoDrawn = false;
        $logoPath = self::logoFile($hotel);
        if ($logoPath !== null) {
            $logoDrawn = $pdf->imageJpeg($logoPath, $left, 14, 44, 44);
        }
        $textX = $logoDrawn ? $left + 54 : $left;
        $pdf->text($textX, 28, mb_strtoupper((string) ($hotel['name'] ?? 'Hotel')), 15, 'bold', [0.08, 0.16, 0.18]);
        $pdf->setFont('regular', 8.5);
        $address = trim(implode(', ', array_filter([
            $hotel['address_line1'] ?? '',
            $hotel['address_line2'] ?? '',
            $hotel['city'] ?? '',
        ])));
        $y = 42;
        if ($address !== '') {
            $pdf->text($textX, $y, $address . (($hotel['pincode'] ?? '') ? ' - ' . $hotel['pincode'] : ''), 8.5, 'regular', [0.36, 0.40, 0.44]);
            $y += 11;
        }
        $contact = trim(implode('  ·  ', array_filter([
            $hotel['phone'] ?? '',
            $hotel['email'] ?? '',
            $hotel['website'] ?? '',
        ])));
        if ($contact !== '') {
            $pdf->text($textX, $y, $contact, 8.5, 'regular', [0.36, 0.40, 0.44]);
            $y += 11;
        }
        if (!empty($hotel['gstin'])) {
            $pdf->text($textX, $y, 'GSTIN: ' . $hotel['gstin'], 8.5, 'regular', [0.36, 0.40, 0.44]);
            $y += 11;
        }
        $headerBottom = max(14 + 44, $y);

        // ---------- Document title ----------
        $titles = [
            self::TYPE_REQUEST => ['BOOKING REQUEST', 'Not confirmed — pending hotel confirmation'],
            self::TYPE_VOUCHER => ['CONFIRMED BOOKING VOUCHER', 'Confirmed booking — present this at check-in'],
            self::TYPE_INVOICE => ['BOOKING INVOICE', 'Verified payment summary'],
            self::TYPE_RECEIPT => ['PAYMENT RECEIPT', 'Payment received — keep this receipt for your records'],
            self::TYPE_CANCELLATION => ['CANCELLATION CONFIRMATION', 'Booking cancelled'],
            self::TYPE_REFUND => ['REFUND RECEIPT', 'Refund processed'],
        ];
        [$title, $subtitle] = $titles[$type] ?? $titles[self::TYPE_REQUEST];

        $pdf->line($left, $headerBottom + 8, $right, $headerBottom + 8, 0.8, [0.85, 0.87, 0.89]);
        $titleY = $headerBottom + 30;
        $pdf->text($left, $titleY, $title, 14, 'bold', [0.06, 0.36, 0.34]);
        $pdf->text($left, $titleY + 14, $subtitle, 8.5, 'regular', [0.42, 0.46, 0.50]);

        // Lead with the reference both systems share. The PMS stores the
        // website request reference as its booking reference, so this is the
        // one value a guest, the website and the hotel can all quote.
        $reference = (string) ($booking['request_reference'] ?: $booking['booking_number']);
        $pdf->textRight($right, $titleY, $reference, 12, 'bold', [0.09, 0.13, 0.16]);
        $hotelNumber = (string) ($booking['booking_number'] ?? '');
        $pdf->textRight(
            $right,
            $titleY + 14,
            ($hotelNumber !== '' && $hotelNumber !== $reference ? 'Hotel booking no. ' . $hotelNumber . ' · ' : '')
                . 'Status: ' . BookingStatus::label((string) $booking['status']),
            8.5,
            'bold',
            self::statusColor((string) $booking['status'])
        );

        $y = $titleY + 32;

        if ($type === self::TYPE_REQUEST) {
            $pdf->rect($left, $y, $width, 24, [1.0, 0.96, 0.85]);
            $pdf->text($left + 10, $y + 16, 'NOT CONFIRMED — the hotel will contact you to confirm availability.', 9, 'bold', [0.55, 0.35, 0.02]);
            $y += 32;
        }

        // ---------- Stay summary ----------
        $pdf->rect($left, $y, $width, 3, [0.90, 0.94, 0.93]);
        $y += 14;
        $half = $width / 2;
        $colLeft = $left;
        $colRight = $left + $half + 8;

        $pdf->text($colLeft, $y, 'GUEST', 8.5, 'bold', [0.45, 0.49, 0.53]);
        $pdf->text($colRight, $y, 'STAY', 8.5, 'bold', [0.45, 0.49, 0.53]);
        $y += 12;

        $guestLines = [
            ['text' => (string) $booking['guest_name'], 'bold' => true],
            ['text' => (string) $booking['guest_phone'], 'bold' => false],
            ['text' => (string) $booking['guest_email'], 'bold' => false],
        ];
        // Guest address is printed on every document (bill, voucher, receipt)
        // and wrapped inside the guest column so it never runs into the stay
        // column on the right.
        $guestAddress = trim(implode(', ', array_filter([
            trim((string) ($booking['guest_address'] ?? '')),
            trim((string) ($booking['guest_city'] ?? '')),
        ])));
        if ($guestAddress !== '') {
            foreach ($pdf->wrap('Address: ' . $guestAddress, $half - 10, 9) as $addressLine) {
                $guestLines[] = ['text' => $addressLine, 'bold' => false];
            }
        }
        if (!empty($booking['guest_gstin'])) {
            $guestLines[] = ['text' => 'GSTIN: ' . $booking['guest_gstin'], 'bold' => false];
        }
        $stayLines = [
            (string) $booking['room_type_name'] . ' × ' . (int) $booking['rooms'] . ' room(s)',
            'Check-in: ' . date('D, d M Y', strtotime((string) $booking['check_in'])) . ' after ' . ($hotel['checkin_time'] ?? '14:00'),
            'Check-out: ' . date('D, d M Y', strtotime((string) $booking['check_out'])) . ' before ' . ($hotel['checkout_time'] ?? '11:00'),
            (int) $booking['nights'] . ' night(s) · ' . (int) $booking['adults'] . ' adult(s)'
                . ((int) $booking['children'] > 0 ? ' · ' . (int) $booking['children'] . ' child(ren)' : ''),
        ];
        if (Settings::bool('show_room_numbers', false) && !empty($booking['pms_assigned_room'])) {
            $stayLines[] = 'Room: ' . $booking['pms_assigned_room'];
        }
        $lineY = $y;
        foreach ($guestLines as $line) {
            $isName = !empty($line['bold']);
            $pdf->text($colLeft, $lineY, (string) $line['text'], $isName ? 9.5 : 8.5, $isName ? 'bold' : 'regular', [0.16, 0.20, 0.23]);
            $lineY += 11.5;
        }
        $lineY = $y;
        foreach ($stayLines as $i => $line) {
            $pdf->text($colRight, $lineY, (string) $line, 8.5, $i === 0 ? 'bold' : 'regular', [0.16, 0.20, 0.23]);
            $lineY += 11.5;
        }
        $y = max($lineY, $y + count($guestLines) * 11.5) + 10;

        // ---------- Charges ----------
        $rows = self::chargeRows($booking, $type, $extra);
        $pdf->rect($left, $y, $width, 18, [0.10, 0.14, 0.17]);
        $pdf->text($left + 10, $y + 12.5, 'DESCRIPTION', 8, 'bold', [1, 1, 1]);
        $pdf->textRight($right - 10, $y + 12.5, 'AMOUNT', 8, 'bold', [1, 1, 1]);
        $y += 18;

        foreach ($rows as $row) {
            [$label, $value, $isTotal] = $row;
            if ($isTotal) {
                $pdf->rect($left, $y, $width, 19, [0.94, 0.97, 0.96]);
                $pdf->text($left + 10, $y + 13.5, $label, 9, 'bold', [0.06, 0.30, 0.28]);
                $pdf->textRight($right - 10, $y + 13.5, $value, 9.5, 'bold', [0.06, 0.30, 0.28]);
                $y += 19;
            } else {
                $pdf->text($left + 10, $y + 12, $label, 8.5, 'regular', [0.22, 0.26, 0.30]);
                $pdf->textRight($right - 10, $y + 12, $value, 8.5, 'regular', [0.22, 0.26, 0.30]);
                $pdf->line($left, $y + 16.5, $right, $y + 16.5, 0.4, [0.91, 0.93, 0.94]);
                $y += 16.5;
            }
        }

        // ---------- Payments ----------
        try {
            $payments = Booking::payments((int) $booking['id']);
        } catch (\Throwable $e) {
            $payments = [];
        }
        if ($payments) {
            $y += 10;
            $pdf->text($left, $y, 'PAYMENT HISTORY', 8, 'bold', [0.45, 0.49, 0.53]);
            $y += 11;
            $shown = 0;
            $totalPayments = 0;
            foreach ($payments as $payment) {
                if ($payment['status'] === 'created') {
                    continue;
                }
                $totalPayments++;
                if ($shown >= 4) {
                    continue;
                }
                $method = ucwords(str_replace('_', ' ', (string) ($payment['method'] ?: $payment['gateway'])));
                $reference = $payment['razorpay_payment_id'] ?: ($payment['transaction_ref'] ?: $payment['receipt_number']);
                $label = date('d M Y', strtotime((string) ($payment['paid_at'] ?: $payment['created_at'])))
                    . ' · ' . $method
                    . ($payment['gateway'] === 'manual' ? ' (recorded by hotel)' : ' (online)')
                    . ($reference ? ' · Ref ' . $reference : '');
                $pdf->text($left + 10, $y + 11, $label, 8, 'regular', [0.30, 0.34, 0.38]);
                $pdf->textRight($right - 10, $y + 11, money((float) $payment['amount']), 8.5, 'bold', [0.16, 0.20, 0.23]);
                $y += 14;
                $shown++;
            }
            if ($totalPayments > $shown) {
                $pdf->text($left + 10, $y + 10, '… and ' . ($totalPayments - $shown) . ' more payment(s)', 7.5, 'regular', [0.45, 0.49, 0.53]);
                $y += 13;
            }
        }

        // ---------- Verification code, policy and signature on one page ----------
        // Every document keeps the verification code, check-in instructions,
        // cancellation policy and signature in one compact row, so a confirmed
        // voucher or payment receipt is always one page. No QR is printed.
        $y += 12;
        $policy = (string) Settings::get('cancellation_policy_summary', 'Cancellations more than 72 hours before check-in are refundable as per the hotel refund policy. No-shows may be charged the first night.');
        $instructions = (string) (Settings::get('checkin_instructions', '') ?: 'Please carry a government-issued photo ID for every adult guest. Check-in opens at ' . ($hotel['checkin_time'] ?? '14:00') . '.');
        $signaturePath = trim((string) Settings::get('signature_image', ''));
        $signatureName = trim((string) Settings::get('signature_name', ''));
        $signatureTitle = trim((string) Settings::get('signature_title', ''));
        $hasSignature = $signaturePath !== '' || $signatureName !== '' || $signatureTitle !== '';

        $sigBlock = $hasSignature ? 146.0 : 0.0;
        $infoX = $left;
        $infoWidth = max(120.0, ($right - $infoX) - ($sigBlock > 0 ? $sigBlock + 10 : 0));
        $cursor = $y;
        $pdf->text($infoX, $cursor + 7, 'VERIFICATION CODE', 7.5, 'bold', [0.45, 0.49, 0.53]);
        $pdf->text($infoX, $cursor + 20, strtoupper(substr(hash('sha256', $reference . '|' . $booking['request_reference']), 0, 16)), 9.5, 'bold', [0.10, 0.14, 0.17]);
        $cursor += 30;
        $pdf->text($infoX, $cursor, 'CHECK-IN INSTRUCTIONS', 7.5, 'bold', [0.45, 0.49, 0.53]);
        $cursor = $pdf->paragraph($infoX, $cursor + 10, $instructions, 7.8, 9.6, 'regular', $infoWidth, [0.35, 0.39, 0.43]);
        $cursor += 5;
        $pdf->text($infoX, $cursor, 'CANCELLATION POLICY', 7.5, 'bold', [0.45, 0.49, 0.53]);
        $policyEnd = $pdf->paragraph($infoX, $cursor + 10, $policy, 7.8, 9.6, 'regular', $infoWidth, [0.35, 0.39, 0.43]);
        $signatureEnd = $hasSignature ? self::drawSignature($pdf, $right, $y, true) : $y;
        $y = max($policyEnd, $signatureEnd) + 6;

        // ---------- Footer ----------
        $pdf->line($left, 770, $right, 770, 0.5, [0.88, 0.90, 0.92]);
        $pdf->textCenter($pageWidth / 2, 792, 'Nexuzy PMS', 8, 'bold', [0.36, 0.40, 0.44]);
        $pdf->textCenter($pageWidth / 2, 812, 'This document was generated on ' . dt_local(gmdate('Y-m-d H:i:s')) . ' (' . ($hotel['timezone'] ?? 'Asia/Kolkata') . ')', 7.5, 'regular', [0.55, 0.58, 0.62]);

        $label = match ($type) {
            self::TYPE_VOUCHER => 'voucher',
            self::TYPE_INVOICE => 'invoice',
            self::TYPE_RECEIPT => 'receipt',
            self::TYPE_CANCELLATION => 'cancellation',
            self::TYPE_REFUND => 'refund',
            default => 'booking-request',
        };
        $filename = $reference . '-' . $label . '.pdf';
        $bytes = $pdf->output($title . ' ' . $reference, 'Nexuzy PMS');
        return ['filename' => $filename, 'bytes' => $bytes];
    }

    private static function elinkForBooking(array $booking, string $type, array $extra = []): string
    {
        if ($type === self::TYPE_RECEIPT) {
            $paymentId = (int) ($extra['payment']['id'] ?? 0);
            return self::signedLink((int) $booking['id'], $paymentId > 0 ? 'receipt-' . $paymentId : self::TYPE_RECEIPT, 90 * 86400);
        }
        $allowed = [self::TYPE_REQUEST, self::TYPE_VOUCHER, self::TYPE_CANCELLATION, self::TYPE_REFUND];
        $linkType = in_array($type, $allowed, true) ? $type : self::TYPE_VOUCHER;
        return self::signedLink((int) $booking['id'], $linkType, 90 * 86400);
    }

    /**
     * @return array<int, array{0: string, 1: string, 2: bool}>
     */
    private static function chargeRows(array $booking, string $type, array $extra): array
    {
        $rows = [];
        $nights = max(1, (int) $booking['nights']);
        $rooms = max(1, (int) $booking['rooms']);
        $rate = (float) $booking['rate_per_night'];
        $roomTotal = (float) $booking['room_total'];

        $adjustment = round((float) ($booking['website_price_adjustment'] ?? 0), 2);
        $originalRoomTotal = $booking['original_room_total'] ?? null;
        $hasAdjustment = $originalRoomTotal !== null && abs($adjustment) >= 0.005;
        if ($hasAdjustment) {
            $rows[] = [
                sprintf('Room charges — %s, %d night(s) × %d room(s)', (string) $booking['room_type_name'], $nights, $rooms),
                money($roomTotal),
                false,
            ];
        } else {
            $rows[] = [
                sprintf('Room charges — %s, %d night(s) × %d room(s)', (string) $booking['room_type_name'], $nights, $rooms),
                money($roomTotal),
                false,
            ];
        }
        if ((float) $booking['discount_total'] > 0) {
            $rows[] = ['Discount' . (!empty($booking['coupon_code']) ? ' (' . $booking['coupon_code'] . ')' : ''), '− ' . money((float) $booking['discount_total']), false];
        }
        $taxRate = (float) ($booking['tax_rate'] ?? 0);
        if ((float) $booking['tax_total'] > 0) {
            $rows[] = ['GST on rooms @ ' . rtrim(rtrim(number_format($taxRate, 2), '0'), '.') . '%', money((float) $booking['tax_total']), false];
        }
        $rows[] = ['Total booking value', money((float) $booking['total_amount']), true];

        if ($type === self::TYPE_RECEIPT && isset($extra['payment'])) {
            $payment = $extra['payment'];
            $rows[] = ['Amount received', money((float) $payment['amount']), true];
            $rows[] = ['Payment method', ucwords(str_replace('_', ' ', (string) ($payment['method'] ?: $payment['gateway']))), false];
            if ($payment['razorpay_payment_id']) {
                $rows[] = ['Razorpay payment ID', (string) $payment['razorpay_payment_id'], false];
            }
            if ($payment['transaction_ref']) {
                $rows[] = ['Transaction reference', (string) $payment['transaction_ref'], false];
            }
            $rows[] = ['Receipt number', (string) ($payment['receipt_number'] ?: '—'), false];
        } elseif ($type === self::TYPE_REFUND && isset($extra['refund'])) {
            $refund = $extra['refund'];
            $rows[] = ['Refund amount', money((float) $refund['amount']), true];
            $rows[] = ['Refund status', ucfirst((string) $refund['status']), false];
            if (!empty($refund['gateway_refund_id'])) {
                $rows[] = ['Gateway refund ID', (string) $refund['gateway_refund_id'], false];
            }
        } else {
            [$paid, $balance] = self::paymentTotals($booking);
            $rows[] = ['Paid to date', money($paid), false];
            $rows[] = [(BookingStatus::isConfirmed((string) $booking['status']) ? 'Balance due' : 'Balance after payment'), money($balance), true];
        }
        return $rows;
    }

    /**
     * Paid and balance totals for booking documents. The payment ledger is the
     * source of truth, so a hotel-recorded advance always reduces the balance
     * due even if the booking row was saved before the payment sync arrived.
     *
     * @return array{0: float, 1: float}
     */
    private static function paymentTotals(array $booking): array
    {
        $total = (float) ($booking['total_amount'] ?? 0);
        $paid = (float) ($booking['paid_amount'] ?? 0);
        $balance = isset($booking['balance_amount'])
            ? (float) $booking['balance_amount']
            : max(0, round($total - $paid, 2));
        try {
            $bookingId = (int) ($booking['id'] ?? 0);
            if ($bookingId > 0) {
                $ledgerPaid = 0.0;
                foreach (Booking::payments($bookingId) as $payment) {
                    if (($payment['status'] ?? '') === 'paid') {
                        $ledgerPaid += (float) ($payment['amount'] ?? 0);
                    }
                }
                $ledgerPaid = round($ledgerPaid, 2);
                if ($ledgerPaid > 0.009 || $paid <= 0.009) {
                    $paid = $ledgerPaid;
                    $balance = max(0, round($total - $paid, 2));
                }
            }
        } catch (\Throwable $e) {
            // Documents must still render from the booking row if the ledger is unavailable.
        }
        return [round($paid, 2), round(max(0, $balance), 2)];
    }

    private static function statusColor(string $status): array
    {
        return match (BookingStatus::tone($status)) {
            'success' => [0.05, 0.45, 0.27],
            'warning' => [0.62, 0.42, 0.02],
            'danger' => [0.66, 0.14, 0.16],
            'info' => [0.09, 0.36, 0.62],
            default => [0.35, 0.38, 0.42],
        };
    }

    /**
     * Draws the hotel signature block ending at $right and returns the next
     * baseline y. The compact form fits beside the policy on a one-page invoice.
     */
    private static function drawSignature(PdfBuilder $pdf, float $right, float $top, bool $compact): float
    {
        $signaturePath = trim((string) Settings::get('signature_image', ''));
        $signatureName = trim((string) Settings::get('signature_name', ''));
        $signatureTitle = trim((string) Settings::get('signature_title', ''));
        $signatureJpeg = $signaturePath !== '' ? self::signatureJpeg($signaturePath) : null;
        $sigWidth = $compact ? 146.0 : 120.0;
        $sigLeft = $right - $sigWidth;
        $cursor = $top;
        if ($signatureJpeg !== null) {
            $size = @getimagesizefromstring($signatureJpeg);
            $naturalW = $size ? max(1, (int) $size[0]) : 240;
            $naturalH = $size ? max(1, (int) $size[1]) : 80;
            $drawW = min($sigWidth, $compact ? 104.0 : 120.0);
            $drawH = max(16.0, min($compact ? 36.0 : 48.0, $drawW * ($naturalH / $naturalW)));
            $pdf->imageJpeg($signatureJpeg, $sigLeft + ($sigWidth - $drawW) / 2, $cursor, $drawW, $drawH);
            $cursor += $drawH + ($compact ? 3 : 4);
        }
        $pdf->line($sigLeft, $cursor, $right, $cursor, 0.5, [0.55, 0.58, 0.62]);
        $cursor += $compact ? 11 : 13;
        if ($signatureName !== '') {
            $pdf->textRight($right, $cursor, $signatureName, $compact ? 9 : 9.5, 'bold', [0.10, 0.14, 0.17]);
            $cursor += $compact ? 10 : 12;
        }
        if ($signatureTitle !== '') {
            $pdf->textRight($right, $cursor, $signatureTitle, $compact ? 8 : 8.5, 'regular', [0.38, 0.42, 0.46]);
            $cursor += $compact ? 8 : 10;
        }
        return $cursor;
    }

    private static function signatureJpeg(string $path): ?string
    {
        $path = trim($path);
        if ($path === '') {
            return null;
        }
        $file = strpos($path, 'uploads/') === 0 ? NXB_PUBLIC . '/' . $path : NXB_ROOT . '/' . ltrim($path, '/');
        if (!is_file($file) || filesize($file) > 3 * 1024 * 1024) {
            return null;
        }
        $info = @getimagesize($file);
        if (!$info) {
            return null;
        }
        if ($info[2] === IMAGETYPE_JPEG) {
            return (string) file_get_contents($file);
        }
        if (function_exists('imagecreatefromstring')) {
            $image = @imagecreatefromstring((string) file_get_contents($file));
            if ($image === false) {
                return null;
            }
            $canvas = imagecreatetruecolor((int) imagesx($image), (int) imagesy($image));
            $white = imagecolorallocate($canvas, 255, 255, 255);
            imagefill($canvas, 0, 0, $white);
            imagecopy($canvas, $image, 0, 0, 0, 0, (int) imagesx($image), (int) imagesy($image));
            ob_start();
            imagejpeg($canvas, null, 90);
            $jpeg = (string) ob_get_clean();
            imagedestroy($canvas);
            return $jpeg;
        }
        return null;
    }

    /** Returns a JPEG byte string for the hotel logo when one can be embedded. */
    private static function logoFile(array $hotel): ?string
    {
        $path = trim((string) ($hotel['logo_path'] ?? ''));
        if ($path === '') {
            // Temporary default branding until the hotel uploads its own logo.
            $path = 'assets/img/logo-default.png';
        }
        $file = strpos($path, 'uploads/') === 0 ? NXB_PUBLIC . '/' . $path : NXB_ROOT . '/' . ltrim($path, '/');
        if (!is_file($file)) {
            $file = NXB_PUBLIC . '/assets/img/' . basename($path);
        }
        if (!is_file($file) || filesize($file) > 3 * 1024 * 1024) {
            return null;
        }
        $info = @getimagesize($file);
        if (!$info) {
            return null;
        }
        if ($info[2] === IMAGETYPE_JPEG) {
            return (string) file_get_contents($file);
        }
        if (function_exists('imagecreatefromstring')) {
            $image = @imagecreatefromstring((string) file_get_contents($file));
            if ($image === false) {
                return null;
            }
            $width = imagesx($image);
            $height = imagesy($image);
            $max = 360;
            if ($width > $max || $height > $max) {
                $ratio = min($max / $width, $max / $height);
                $image = imagescale($image, (int) ($width * $ratio), (int) ($height * $ratio));
            }
            $canvas = imagecreatetruecolor((int) imagesx($image), (int) imagesy($image));
            $white = imagecolorallocate($canvas, 255, 255, 255);
            imagefill($canvas, 0, 0, $white);
            imagecopy($canvas, $image, 0, 0, 0, 0, (int) imagesx($image), (int) imagesy($image));
            ob_start();
            imagejpeg($canvas, null, 88);
            $jpeg = (string) ob_get_clean();
            imagedestroy($canvas);
            return $jpeg;
        }
        return null;
    }
}
