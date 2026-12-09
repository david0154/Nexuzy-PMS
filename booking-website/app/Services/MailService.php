<?php

declare(strict_types=1);

namespace App\Services;

use App\Core\App;
use App\Core\Crypto;
use App\Core\DB;
use App\Core\Logger;
use App\Core\Settings;
use App\Core\View;

/**
 * Transactional email through PHPMailer over the hotel's own SMTP account.
 *
 * Emails are queued in email_logs and delivered by cron/send-booking-emails.php,
 * so a slow SMTP provider never blocks checkout.
 */
final class MailService
{
    /** Subject and body copy for every notification type. */
    private const TEMPLATES = [
        'welcome' => ['Welcome to {hotel}', 'Your account is ready', 'Thank you for creating an account at {hotel}. You can now review your bookings, download vouchers and manage your stays in one place.'],
        'verify_email' => ['Verify your email — {hotel}', 'Confirm your email address', 'Please confirm your email address so we can send your booking documents securely. This link expires in 24 hours.'],
        'password_reset' => ['Reset your password — {hotel}', 'Password reset requested', 'Use the button below to choose a new password. If you did not request this, you can safely ignore this email.'],
        'booking_request' => ['Booking request received — {reference}', 'Your booking request has been received', "Thank you. Your request is now **pending hotel confirmation**: the hotel will contact you to verify availability and confirm your reservation. No online payment has been collected."],
        'payment_due_full' => ['Complete your payment — {reference}', 'Your room is held while you pay', 'Your booking request has been created. Complete the full payment to send it to the hotel for final confirmation.'],
        'payment_due_advance' => ['Advance payment required — {reference}', 'Confirm your stay with an advance', 'Your booking request has been created. Pay the advance amount to send it to the hotel for final confirmation; the balance can be settled later.'],
        'payment_received' => ['Payment received — {reference}', 'Payment received, awaiting hotel confirmation', 'We have verified your payment. The hotel system is validating availability now and you will receive your confirmed voucher by email. This usually takes less than a minute.'],
        'payment_received_manual' => ['Payment recorded — {reference}', 'Payment recorded', 'The hotel has recorded a payment against your booking. Your updated receipt is attached.'],
        'payment_received_balance' => ['Balance payment received — {reference}', 'Thank you — your balance is settled', 'Your remaining balance has been received. Your final receipt is attached.'],
        'booking_confirmed' => ['Booking confirmed — {booking_number}', 'Your stay is confirmed', 'Your reservation has been confirmed by {hotel}. Your voucher and payment receipt are attached. We look forward to welcoming you.'],
        'booking_rejected' => ['Booking could not be confirmed — {reference}', 'We could not confirm this booking', 'We are sorry — the hotel could not confirm availability for these dates. No payment was collected. Please choose different dates or contact the hotel.'],
        'booking_rejected_paid' => ['Action needed on your booking — {reference}', 'Your booking needs attention', 'Your payment was received, but the hotel could not confirm availability for these dates. Our team will contact you to arrange an alternative room or a full refund.'],
        'booking_expiring' => ['Your booking request expires soon — {reference}', 'Please complete your booking', 'Your held room will be released automatically if the booking is not confirmed before the expiry time shown below.'],
        'booking_expired' => ['Booking request expired — {reference}', 'Your request has expired', 'Your unconfirmed request has expired and any temporary hold has been released. You can start a new booking at any time.'],
        'booking_cancelled' => ['Booking cancelled — {reference}', 'Your booking has been cancelled', 'Your booking has been cancelled as requested. A cancellation document is attached for your records.'],
        'refund_update' => ['Refund update — {reference}', 'Refund status updated', 'There is an update on the refund for your booking. Details are shown below.'],
        'balance_reminder' => ['Balance due — {reference}', 'Balance payment reminder', 'A balance remains on your confirmed booking. You can pay online or settle it at the hotel during check-in.'],
        'admin_new_request' => ['New booking request — {reference}', 'A new booking request needs review', 'A guest has submitted a request that is waiting for hotel confirmation. Review it in the Reservations screen of the admin panel.'],
        'admin_payment_received' => ['Payment received — {reference}', 'Payment received for a website booking', 'A website payment has been verified and sent to Nexuzy PMS for confirmation.'],
        'admin_booking_confirmed' => ['Booking confirmed — {booking_number}', 'A website booking is confirmed', 'Nexuzy PMS confirmed a website reservation.'],
        'admin_booking_expired' => ['Booking request expired — {reference}', 'A request expired automatically', 'An unpaid, unconfirmed website request reached its expiry time and the temporary hold was released.'],
        'reconciliation_required' => ['Reconciliation required — {reference}', 'Paid booking needs manual reconciliation', 'A paid website booking could not be confirmed by Nexuzy PMS. Please refund or re-accommodate the guest and record the resolution.'],
        'test_email' => ['Test email from {hotel}', 'SMTP configuration works', 'This is a test message from Nexuzy Booking. If you received it, your hotel email settings are correct.'],
        'booking_access_link' => ['Your secure booking link — {reference}', 'Open your booking securely', 'Use the button below to open your booking, download documents and check payment status. Anyone with this link can view the booking, so please keep it private.'],
        'admin_cancel_request' => ['Cancellation requested — {reference}', 'A guest requested cancellation', 'A paid booking has a cancellation request that needs your review and refund decision.'],
        'contact_message' => ['Website enquiry — {hotel}', 'New message from the website', 'A guest has sent a message through the contact form. Reply directly to the sender using the details below.'],
        'support_reply' => ['Re: {reference} — {hotel}', 'We have replied to your message', 'Thank you for contacting {hotel}. Our reply is below — reply to this email if you need anything else.'],
    ];

    public static function queue(string $template, string $to, array $context = []): ?int
    {
        $to = strtolower(trim($to));
        if (!filter_var($to, FILTER_VALIDATE_EMAIL)) {
            Logger::warning('Email skipped: invalid recipient', ['template' => $template]);
            return null;
        }
        $bookingId = isset($context['booking_id']) ? (int) $context['booking_id'] : null;
        $subject = self::subject($template, $context, $bookingId);

        return DB::insert('email_logs', [
            'to_email' => $to,
            'subject' => $subject,
            'template' => $template,
            'payload' => json_encode($context, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES),
            'booking_id' => $bookingId,
            'status' => 'queued',
        ]);
    }

    public static function subject(string $template, array $context = [], ?int $bookingId = null): string
    {
        $copy = self::copyFor($template, $context, $bookingId);
        return $copy['subject'];
    }

    /**
     * Renders and sends a queued email immediately.
     */
    public static function sendNow(string $template, string $to, array $context = [], bool $log = true): array
    {
        $booking = isset($context['booking_id']) ? \App\Models\Booking::find((int) $context['booking_id']) : null;
        $copy = self::copyFor($template, $context, $booking ? (int) $booking['id'] : null);

        $attachments = [];
        if ($booking) {
            $attachments = self::attachmentsFor($template, $booking);
        }

        $html = View::capture('emails/layout', [
            'subject' => $copy['subject'],
            'heading' => $copy['heading'],
            'intro' => $copy['intro'],
            'details' => $copy['details'],
            'cta' => $copy['cta'],
            'booking' => $booking,
            'template' => $template,
            'hotel' => App::hotel(),
        ]);

        $result = self::deliver($to, $copy['subject'], $html, $attachments);

        if ($log) {
            DB::insert('email_logs', [
                'to_email' => $to,
                'subject' => $copy['subject'],
                'template' => $template,
                'payload' => json_encode($context, JSON_UNESCAPED_SLASHES),
                'booking_id' => $booking ? (int) $booking['id'] : null,
                'status' => $result['ok'] ? 'sent' : 'failed',
                'error' => $result['ok'] ? null : mb_substr($result['error'], 0, 500),
                'sent_at' => $result['ok'] ? gmdate('Y-m-d H:i:s') : null,
            ]);
        }

        return $result;
    }

    /**
     * Delivers queued emails. Returns the number sent.
     */
    public static function isConfigured(): bool
    {
        return trim((string) Settings::get('smtp_host', '')) !== '';
    }

    /**
     * What is set and what is still missing, so the settings screen can point
     * at the exact field instead of a generic "not configured".
     *
     * @return array{configured: bool, host: string, from: string, missing: array<int, string>}
     */
    public static function smtpStatus(): array
    {
        $host = trim((string) Settings::get('smtp_host', ''));
        $from = trim((string) Settings::get('smtp_from_email', (string) Settings::get('hotel_email', '')));
        $identity = self::sendingIdentity();
        $missing = [];
        if ($host === '') {
            $missing[] = 'SMTP host';
        }
        if ($from === '' && $identity['from'] === '') {
            $missing[] = 'From email';
        }
        return [
            'configured' => $missing === [],
            'host' => $host,
            'from' => $identity['from'] !== '' ? $identity['from'] : $from,
            'configured_from' => $from,
            'reply_to' => $identity['reply_to'],
            'switched' => $identity['switched'],
            'identity_note' => $identity['reason'],
            'missing' => $missing,
        ];
    }

    /**
     * The address a message is actually sent from, and where replies go.
     *
     * A mail server only signs mail for the mailbox it hosts. When the saved
     * From address sits on a different domain, most providers accept the
     * message with a 250 and then drop or spam-file it — the queue says "sent"
     * while nothing ever arrives. Sending as the authenticated mailbox and
     * pointing Reply-To at the hotel's own address keeps delivery working and
     * still sends guest replies to the hotel.
     *
     * @return array{from: string, name: string, reply_to: string, switched: bool, configured: string, reason: string}
     */
    public static function sendingIdentity(): array
    {
        $configured = strtolower(trim((string) Settings::get('smtp_from_email', (string) Settings::get('hotel_email', ''))));
        $name = trim((string) Settings::get('smtp_from_name', (string) (App::hotel()['name'] ?? 'Hotel')));
        $username = trim((string) Settings::get('smtp_username', ''));
        $auth = filter_var($username, FILTER_VALIDATE_EMAIL) ? strtolower($username) : '';

        $from = $configured !== '' && filter_var($configured, FILTER_VALIDATE_EMAIL) ? $configured : $auth;
        $replyTo = '';
        $switched = false;
        $reason = '';

        if ($auth !== '' && $from !== '' && $auth !== $from) {
            $authDomain = self::domainOf($auth);
            $fromDomain = self::domainOf($from);
            if ($authDomain !== '' && $fromDomain !== '' && $authDomain !== $fromDomain) {
                $replyTo = $from;
                $from = $auth;
                $switched = true;
                $reason = 'Mail is sent as ' . $auth . ' because ' . $replyTo . ' is not a mailbox on ' . $authDomain
                    . '. A mail server cannot vouch for another domain, so recipients drop such mail as spoofing —'
                    . ' which is why the queue reported "sent" while nothing arrived. Guest replies still go to ' . $replyTo . '.';
            }
        }

        return [
            'from' => $from,
            'name' => $name !== '' ? $name : 'Hotel',
            'reply_to' => $replyTo,
            'switched' => $switched,
            'configured' => $configured,
            'reason' => $reason,
        ];
    }

    /** Domain part of an email address, lower-case, or '' when there is none. */
    public static function domainOf(string $email): string
    {
        $at = strrpos($email, '@');
        return $at === false ? '' : strtolower(trim(substr($email, $at + 1)));
    }

    /**
     * Splits a pasted host such as "smtp://mail.hotel.com:465/" into the host
     * and any port the administrator typed into the field.
     *
     * @return array{0: string, 1: int}
     */
    private static function normalizeHost(string $host): array
    {
        $host = trim($host);
        $host = (string) preg_replace('#^smtps?://#i', '', $host);
        $host = rtrim($host, '/');
        $port = 0;
        if (preg_match('/^(.+):(\d{2,5})$/', $host, $match) === 1) {
            $host = $match[1];
            $port = (int) $match[2];
        }
        return [trim($host), $port];
    }

    /**
     * DNS records that decide whether mail from the sending domain is trusted.
     *
     * A provider can accept a message and still never deliver it when the From
     * domain has no SPF or DMARC record. These lookups turn that into something
     * the hotel can hand to whoever manages its DNS.
     *
     * @return array<int, string>
     */
    public static function deliverabilityWarnings(): array
    {
        if (!function_exists('dns_get_record')) {
            return [];
        }
        $domain = self::domainOf(self::sendingIdentity()['from']);
        if ($domain === '') {
            return [];
        }

        $warnings = [];
        $txtRecords = @dns_get_record($domain, DNS_TXT) ?: [];
        $hasSpf = false;
        foreach ($txtRecords as $record) {
            $text = (string) ($record['txt'] ?? '');
            if ($text === '' && !empty($record['entries'])) {
                $text = implode('', (array) $record['entries']);
            }
            if (stripos(ltrim($text), 'v=spf1') === 0) {
                $hasSpf = true;
                break;
            }
        }
        if (!$hasSpf) {
            $warnings[] = $domain . ' has no SPF record, so receiving servers cannot tell that this site is allowed to send as it. Add a TXT record "v=spf1 include:your-mail-host ~all".';
        }

        $dmarc = @dns_get_record('_dmarc.' . $domain, DNS_TXT) ?: [];
        $hasDmarc = false;
        foreach ($dmarc as $record) {
            $text = (string) ($record['txt'] ?? '');
            if (stripos(ltrim($text), 'v=DMARC1') === 0) {
                $hasDmarc = true;
                break;
            }
        }
        if (!$hasDmarc) {
            $warnings[] = $domain . ' has no DMARC record; Gmail and Outlook are far more likely to spam-file booking mail from it. Add a TXT record at _dmarc.' . $domain . ' such as "v=DMARC1; p=none; rua=mailto:admin@' . $domain . '".';
        }

        return $warnings;
    }

    public static function sendQueued(int $limit = 30): int
    {
        // Nothing can be delivered without a mail server. Returning before the
        // rows are touched keeps them queued instead of marking every message
        // failed (and hiding the real "configure it first" fix behind a wall of
        // failure rows).
        if (!self::isConfigured()) {
            Logger::warning('Queued email left alone: SMTP is not configured');
            return 0;
        }
        $rows = DB::fetchAll(
            "SELECT * FROM email_logs WHERE status = 'queued'
             OR (status = 'failed' AND created_at >= DATE_SUB(UTC_TIMESTAMP(), INTERVAL 7 DAY))
             ORDER BY CASE WHEN status = 'queued' THEN 0 ELSE 1 END, id ASC LIMIT " . max(1, min(100, $limit))
        );
        $sent = 0;
        foreach ($rows as $row) {
            $context = json_decode((string) $row['payload'], true) ?: [];
            if ($row['booking_id']) {
                $context['booking_id'] = (int) $row['booking_id'];
            }
            $booking = $row['booking_id'] ? \App\Models\Booking::find((int) $row['booking_id']) : null;
            $copy = self::copyFor((string) $row['template'], $context, $booking ? (int) $booking['id'] : null);
            $attachments = $booking ? self::attachmentsFor((string) $row['template'], $booking) : [];
            $html = View::capture('emails/layout', [
                'subject' => $copy['subject'],
                'heading' => $copy['heading'],
                'intro' => $copy['intro'],
                'details' => $copy['details'],
                'cta' => $copy['cta'],
                'booking' => $booking,
                'template' => $row['template'],
                'hotel' => App::hotel(),
            ]);

            $result = self::deliver((string) $row['to_email'], $copy['subject'], $html, $attachments);
            if ($result['ok']) {
                DB::run(
                    "UPDATE email_logs SET status = 'sent', sent_at = UTC_TIMESTAMP(), error = NULL, subject = ? WHERE id = ?",
                    [mb_substr($copy['subject'], 0, 255), $row['id']]
                );
                $sent++;
            } else {
                DB::run(
                    "UPDATE email_logs SET status = 'failed', error = ? WHERE id = ?",
                    [mb_substr($result['error'], 0, 500), $row['id']]
                );
                Logger::error('Email delivery failed', ['id' => $row['id'], 'error' => $result['error']]);
            }
        }
        return $sent;
    }

    /**
     * @return array{ok: bool, error: string}
     */
    public static function deliver(string $to, string $subject, string $html, array $attachments = []): array
    {
        [$host, $embeddedPort] = self::normalizeHost((string) Settings::get('smtp_host', ''));
        $identity = self::sendingIdentity();
        $fromEmail = $identity['from'];
        $fromName = $identity['name'];

        if ($host === '') {
            Logger::warning('Email not sent: SMTP is not configured', ['to' => $to]);
            return ['ok' => false, 'error' => 'SMTP is not configured.'];
        }
        if ($fromEmail === '') {
            return ['ok' => false, 'error' => 'No From address: set the From email (or the SMTP username) in Settings → Email.'];
        }

        $class = 'PHPMailer\\PHPMailer\\PHPMailer';
        if (!class_exists($class)) {
            return ['ok' => false, 'error' => 'PHPMailer is missing from vendor/. Reinstall the release ZIP.'];
        }

        try {
            $mailer = new $class(true);
            $mailer->isSMTP();
            $port = $embeddedPort > 0 ? $embeddedPort : (int) Settings::get('smtp_port', 587);
            $secure = (string) Settings::get('smtp_secure', 'tls');
            // Port 465 is implicit TLS. Sending STARTTLS to it looks like a
            // connection that never greets, so the port decides here.
            if ($port === 465 && $secure !== 'none') {
                $secure = 'ssl';
            }
            $mailer->Host = $host;
            $mailer->Port = $port;
            if ($secure !== 'none') {
                $mailer->SMTPSecure = $secure === 'ssl' ? 'ssl' : 'tls';
            }
            // A relay on the same server often accepts mail without a login;
            // sending it empty credentials makes PHPMailer fail the handshake.
            $mailer->Username = (string) Settings::get('smtp_username', '');
            $mailer->SMTPAuth = $mailer->Username !== '';
            $encrypted = (string) Settings::get('smtp_password', '');
            $mailer->Password = $encrypted !== '' ? (Crypto::decrypt($encrypted) ?? '') : '';
            $mailer->CharSet = 'UTF-8';
            $mailer->Timeout = 20;
            $mailer->setFrom($fromEmail, $fromName);
            // The envelope sender must be the same identity as the From header:
            // SPF is checked on the envelope and DMARC on the header, so a
            // mismatch is one of the ways mail is accepted and then dropped.
            $mailer->Sender = $fromEmail;
            if ($identity['reply_to'] !== '') {
                $mailer->addReplyTo($identity['reply_to'], $fromName);
            }
            $mailer->addAddress($to);
            $mailer->isHTML(true);
            $mailer->Subject = $subject;
            $mailer->Body = $html;
            $mailer->AltBody = trim(strip_tags(str_replace(['<br>', '</p>'], ["\n", "\n\n"], $html)));

            foreach ($attachments as $attachment) {
                if (!empty($attachment['bytes']) && !empty($attachment['name'])) {
                    $mailer->addStringAttachment($attachment['bytes'], $attachment['name'], 'base64', $attachment['type'] ?? 'application/pdf');
                }
            }
            $mailer->send();
            if ($identity['switched']) {
                Logger::warning('Email sent as the SMTP mailbox instead of the configured From', [
                    'from' => $fromEmail,
                    'configured_from' => $identity['configured'],
                    'to' => $to,
                ]);
            }
            return ['ok' => true, 'error' => ''];
        } catch (\Throwable $e) {
            return ['ok' => false, 'error' => $e->getMessage()];
        }
    }

    /**
     * @return array{subject: string, heading: string, intro: string, details: array<int, array{0: string, 1: string}>, cta: ?array}
     */
    private static function copyFor(string $template, array $context, ?int $bookingId): array
    {
        $hotel = App::hotel();
        $booking = $bookingId ? \App\Models\Booking::find($bookingId) : null;
        $copy = self::TEMPLATES[$template] ?? ['{hotel} update', 'Booking update', 'There is an update on your booking.', ''];
        $reference = $booking['booking_number'] ?? $booking['request_reference'] ?? ($context['reference'] ?? '');
        $replacements = [
            '{hotel}' => (string) ($hotel['name'] ?? 'the hotel'),
            '{reference}' => (string) $reference,
            '{booking_number}' => (string) ($booking['booking_number'] ?? $reference),
        ];
        $subject = strtr($copy[0], $replacements);
        $heading = strtr($copy[1], $replacements);
        $intro = strtr($copy[2], $replacements);

        if (!empty($context['reason'])) {
            $intro .= "\n\n**Reason:** " . (string) $context['reason'];
        }
        if (!empty($context['message'])) {
            $intro .= "\n\n" . (string) $context['message'];
        }
        $details = [];
        if (!empty($context['name']) && !empty($context['email'])) {
            $details[] = ['From', (string) $context['name'] . ' <' . (string) $context['email'] . '>'];
        }
        if ($booking) {
            $details[] = ['Booking reference', $booking['booking_number'] ?: $booking['request_reference']];
            $details[] = ['Guest', $booking['guest_name']];
            $details[] = ['Room', $booking['room_type_name']];
            $details[] = ['Check-in', date('d M Y', strtotime($booking['check_in'])) . ' · after ' . ($hotel['checkin_time'] ?? '14:00')];
            $details[] = ['Check-out', date('d M Y', strtotime($booking['check_out'])) . ' · before ' . ($hotel['checkout_time'] ?? '11:00')];
            $details[] = ['Guests', $booking['adults'] . ' adult(s)' . ((int) $booking['children'] > 0 ? ', ' . $booking['children'] . ' child(ren)' : '')];
            $details[] = ['Total', money($booking['total_amount'])];
            if ((float) $booking['paid_amount'] > 0) {
                $details[] = ['Paid', money($booking['paid_amount'])];
            }
            if ((float) $booking['balance_amount'] > 0 && \App\Support\BookingStatus::isConfirmed((string) $booking['status'])) {
                $details[] = ['Balance due', money($booking['balance_amount'])];
            }
            if ($booking['expires_at'] && !\App\Support\BookingStatus::isConfirmed((string) $booking['status'])) {
                $details[] = ['Request expires', dt_local($booking['expires_at'])];
            }
        }
        if (!empty($context['payment_reference'])) {
            $details[] = ['Payment reference', (string) $context['payment_reference']];
        }
        if (!empty($context['reset_url'])) {
            $details[] = ['Reset link expires', 'in 60 minutes'];
        }

        $cta = null;
        if (!empty($context['reset_url'])) {
            $cta = ['label' => 'Choose a new password', 'url' => (string) $context['reset_url']];
        } elseif (!empty($context['verify_url'])) {
            $cta = ['label' => 'Verify my email', 'url' => (string) $context['verify_url']];
        } elseif ($booking) {
            $cta = ['label' => 'View my booking', 'url' => url('booking/' . $booking['request_reference'])];
        }

        return [
            'subject' => $subject,
            'heading' => $heading,
            'intro' => $intro,
            'details' => $details,
            'cta' => $cta,
        ];
    }

    /**
     * @return array<int, array{name: string, bytes: string, type: string}>
     */
    private static function attachmentsFor(string $template, array $booking): array
    {
        $attachments = [];
        $status = (string) $booking['status'];
        $confirmedTemplates = ['booking_confirmed', 'booking_cancelled', 'payment_received_balance', 'payment_received_manual', 'balance_reminder', 'refund_update'];
        $paymentTemplates = ['payment_received', 'payment_received_manual', 'payment_received_balance'];
        try {
            if ($template === 'booking_request') {
                // Pending request: the guest still receives a PDF, clearly marked
                // "not confirmed — pending hotel confirmation".
                $pdf = DocumentService::requestAcknowledgement($booking);
                $attachments[] = ['name' => $pdf['filename'], 'bytes' => $pdf['bytes'], 'type' => 'application/pdf'];
            } elseif (in_array($template, $confirmedTemplates, true) && \App\Support\BookingStatus::isConfirmed($status)) {
                $pdf = DocumentService::voucher($booking);
                $attachments[] = ['name' => $pdf['filename'], 'bytes' => $pdf['bytes'], 'type' => 'application/pdf'];
                $invoice = DocumentService::invoice($booking);
                $attachments[] = ['name' => $invoice['filename'], 'bytes' => $invoice['bytes'], 'type' => 'application/pdf'];
                foreach (DocumentService::receipts($booking) as $receipt) {
                    $attachments[] = ['name' => $receipt['filename'], 'bytes' => $receipt['bytes'], 'type' => 'application/pdf'];
                }
            } elseif (in_array($template, $paymentTemplates, true) && (float) $booking['paid_amount'] > 0) {
                // Payment verified. The invoice shows the advance or full amount
                // paid and any balance still due.
                $invoice = DocumentService::invoice($booking);
                $attachments[] = ['name' => $invoice['filename'], 'bytes' => $invoice['bytes'], 'type' => 'application/pdf'];
                foreach (DocumentService::receipts($booking) as $receipt) {
                    $attachments[] = ['name' => $receipt['filename'], 'bytes' => $receipt['bytes'], 'type' => 'application/pdf'];
                }
            } elseif ($template === 'booking_cancelled') {
                $pdf = DocumentService::cancellation($booking);
                $attachments[] = ['name' => $pdf['filename'], 'bytes' => $pdf['bytes'], 'type' => 'application/pdf'];
            }
        } catch (\Throwable $e) {
            Logger::warning('Unable to build PDF attachment: ' . $e->getMessage(), ['template' => $template]);
        }
        return $attachments;
    }

    /**
     * Checks the saved SMTP settings without sending a message, so an
     * administrator can tell a wrong host or password apart from a problem at
     * the mail provider.
     *
     * @return array{ok: bool, error: string, hint?: string}
     */
    public static function testSaved(): array
    {
        [$host, $embeddedPort] = self::normalizeHost((string) Settings::get('smtp_host', ''));
        if ($host === '') {
            return ['ok' => false, 'error' => 'No mail server is saved yet.', 'hint' => 'Fill in the SMTP host, port and username, then save the email settings.'];
        }
        $port = $embeddedPort > 0 ? $embeddedPort : (int) Settings::get('smtp_port', 587);

        // Probe the socket first: PHPMailer reports every socket failure as one
        // generic "could not connect", which tells an administrator nothing.
        $errno = 0;
        $errstr = '';
        $probe = @fsockopen($host, $port, $errno, $errstr, 6);
        if (!$probe) {
            $reason = $errstr !== '' ? $errstr : 'connection failed';
            $unknownHost = stripos($reason, 'getaddrinfo') !== false
                || stripos($reason, 'name or service') !== false
                || stripos($reason, 'php_network_getaddresses') !== false;
            return [
                'ok' => false,
                'error' => 'Could not connect to ' . $host . ':' . $port . ' (' . $reason . ')',
                'hint' => $unknownHost
                    ? 'That host name could not be resolved. Check the spelling of the SMTP host.'
                    : 'Nothing is listening on that host and port. Check the port (587 = STARTTLS, 465 = SSL); your host may also block outbound SMTP.',
            ];
        }
        fclose($probe);

        $encrypted = (string) Settings::get('smtp_password', '');
        $result = self::testConnection([
            'host' => $host,
            'port' => $port,
            'secure' => (string) Settings::get('smtp_secure', 'tls'),
            'username' => (string) Settings::get('smtp_username', ''),
            'password' => $encrypted !== '' ? (string) (Crypto::decrypt($encrypted) ?? '') : '',
        ]);
        if (!$result['ok']) {
            $result['hint'] = self::smtpHint((string) $result['error']);
            return $result;
        }
        $result['warnings'] = self::deliverabilityWarnings();
        return $result;
    }

    /** Turns a provider error into something an administrator can act on. */
    public static function smtpHint(string $error): string
    {
        $e = strtolower($error);
        if (strpos($e, 'authenticate') !== false || strpos($e, '535') !== false || strpos($e, 'auth ') !== false) {
            return 'The server rejected the username or password. Most providers need an app password, not your normal sign-in password.';
        }
        if (strpos($e, 'refused') !== false || strpos($e, '111') !== false) {
            return 'Nothing is listening on that host and port. Check the host name, and try 587 (STARTTLS) or 465 (SSL).';
        }
        if (strpos($e, 'timed out') !== false || strpos($e, 'timeout') !== false) {
            return 'The connection timed out. Your host may block outbound SMTP — ask them to allow it or to give you their mail relay.';
        }
        if (strpos($e, 'certificate') !== false || strpos($e, 'ssl') !== false || strpos($e, 'tls') !== false) {
            return 'The secure handshake failed. Match the encryption to the port: 587 uses STARTTLS, 465 uses SSL.';
        }
        if (strpos($e, 'could not connect') !== false || strpos($e, 'connect() failed') !== false) {
            return 'The mail server could not be reached. Check the host and port, and that your hosting allows outbound SMTP.';
        }
        if (strpos($e, 'getaddrinfo') !== false || strpos($e, 'unknown host') !== false || strpos($e, 'name or service') !== false) {
            return 'That host name could not be resolved. Check the spelling of the SMTP host.';
        }
        return 'Check the host, port, encryption and credentials, then try again.';
    }

    /** @return array<string, mixed>|null */
    public static function lastFailure(): ?array
    {
        return DB::fetch("SELECT to_email, subject, error, created_at FROM email_logs WHERE status = 'failed' ORDER BY id DESC LIMIT 1");
    }

    /** @return array{queued: int, failed: int, sent: int} */
    public static function deliverySummary(): array
    {
        return [
            'queued' => (int) DB::value("SELECT COUNT(*) FROM email_logs WHERE status = 'queued'"),
            'failed' => (int) DB::value("SELECT COUNT(*) FROM email_logs WHERE status = 'failed'"),
            'sent' => (int) DB::value("SELECT COUNT(*) FROM email_logs WHERE status = 'sent' AND sent_at >= DATE_SUB(UTC_TIMESTAMP(), INTERVAL 7 DAY)"),
        ];
    }

    public static function testConnection(array $config): array
    {
        $class = 'PHPMailer\\PHPMailer\\PHPMailer';
        if (!class_exists($class)) {
            return ['ok' => false, 'error' => 'PHPMailer is not installed.'];
        }
        try {
            $mailer = new $class(true);
            $mailer->isSMTP();
            $port = (int) $config['port'];
            $secure = (string) ($config['secure'] ?? 'tls');
            if ($port === 465 && $secure !== 'none') {
                $secure = 'ssl';
            }
            $mailer->Host = (string) $config['host'];
            $mailer->Port = $port;
            if ($secure !== 'none') {
                $mailer->SMTPSecure = $secure === 'ssl' ? 'ssl' : 'tls';
            }
            $mailer->Username = (string) $config['username'];
            $mailer->SMTPAuth = $mailer->Username !== '';
            $mailer->Password = (string) $config['password'];
            $mailer->Timeout = 15;
            $mailer->smtpConnect();
            $mailer->smtpClose();
            return ['ok' => true, 'error' => ''];
        } catch (\Throwable $e) {
            // PHPMailer hides the reason behind a generic connect error; its
            // ErrorInfo holds the socket or authentication detail that makes
            // the message actionable.
            $detail = $e->getMessage();
            if (isset($mailer) && !empty($mailer->ErrorInfo) && strpos($detail, (string) $mailer->ErrorInfo) === false) {
                $detail .= ' — ' . $mailer->ErrorInfo;
            }
            return ['ok' => false, 'error' => $detail];
        }
    }
}
