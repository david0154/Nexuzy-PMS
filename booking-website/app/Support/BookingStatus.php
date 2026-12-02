<?php

declare(strict_types=1);

namespace App\Support;

/**
 * The single source of truth for booking statuses and their allowed
 * transitions. Every status change goes through BookingService::transition().
 */
final class BookingStatus
{
    public const DRAFT = 'DRAFT';
    public const PENDING_PMS = 'PENDING_PMS';
    public const PENDING_HOTEL_CONFIRMATION = 'PENDING_HOTEL_CONFIRMATION';
    public const AWAITING_ADVANCE_PAYMENT = 'AWAITING_ADVANCE_PAYMENT';
    public const AWAITING_FULL_PAYMENT = 'AWAITING_FULL_PAYMENT';
    public const PAYMENT_PROCESSING = 'PAYMENT_PROCESSING';
    public const PAYMENT_RECEIVED = 'PAYMENT_RECEIVED';
    public const CONFIRMED = 'CONFIRMED';
    public const PARTIALLY_PAID = 'PARTIALLY_PAID';
    public const BALANCE_DUE = 'BALANCE_DUE';
    public const PAID = 'PAID';
    public const CANCEL_REQUESTED = 'CANCEL_REQUESTED';
    public const CANCELLED = 'CANCELLED';
    public const EXPIRED = 'EXPIRED';
    public const REJECTED = 'REJECTED';
    public const REFUND_PENDING = 'REFUND_PENDING';
    public const PARTIALLY_REFUNDED = 'PARTIALLY_REFUNDED';
    public const REFUNDED = 'REFUNDED';
    public const RECONCILIATION_REQUIRED = 'RECONCILIATION_REQUIRED';

    public const ALL = [
        self::DRAFT, self::PENDING_PMS, self::PENDING_HOTEL_CONFIRMATION,
        self::AWAITING_ADVANCE_PAYMENT, self::AWAITING_FULL_PAYMENT,
        self::PAYMENT_PROCESSING, self::PAYMENT_RECEIVED, self::CONFIRMED,
        self::PARTIALLY_PAID, self::BALANCE_DUE, self::PAID,
        self::CANCEL_REQUESTED, self::CANCELLED, self::EXPIRED, self::REJECTED,
        self::REFUND_PENDING, self::PARTIALLY_REFUNDED, self::REFUNDED,
        self::RECONCILIATION_REQUIRED,
    ];

    /** Statuses that must never be expired by the unpaid-request worker. */
    public const PROTECTED_FROM_EXPIRY = [
        self::CONFIRMED, self::PARTIALLY_PAID, self::BALANCE_DUE, self::PAID,
        self::CANCEL_REQUESTED, self::CANCELLED, self::EXPIRED, self::REJECTED,
        self::REFUND_PENDING, self::PARTIALLY_REFUNDED, self::REFUNDED,
    ];

    /** Statuses that can still be expired when nothing has been paid. */
    public const EXPIRABLE = [
        self::PENDING_HOTEL_CONFIRMATION,
        self::AWAITING_ADVANCE_PAYMENT,
        self::AWAITING_FULL_PAYMENT,
        self::PAYMENT_PROCESSING,
    ];

    /** @var array<string, array<int, string>> */
    private const TRANSITIONS = [
        self::DRAFT => [
            self::PENDING_PMS, self::PENDING_HOTEL_CONFIRMATION,
            self::AWAITING_ADVANCE_PAYMENT, self::AWAITING_FULL_PAYMENT,
            self::CANCELLED, self::EXPIRED, self::REJECTED,
        ],
        self::AWAITING_FULL_PAYMENT => [
            self::PAYMENT_PROCESSING, self::PAYMENT_RECEIVED, self::PENDING_HOTEL_CONFIRMATION,
            self::AWAITING_ADVANCE_PAYMENT, self::EXPIRED, self::CANCELLED, self::REJECTED,
        ],
        self::AWAITING_ADVANCE_PAYMENT => [
            self::PAYMENT_PROCESSING, self::PAYMENT_RECEIVED, self::PENDING_HOTEL_CONFIRMATION,
            self::EXPIRED, self::CANCELLED, self::REJECTED,
        ],
        self::PENDING_HOTEL_CONFIRMATION => [
            self::PENDING_PMS, self::AWAITING_ADVANCE_PAYMENT, self::AWAITING_FULL_PAYMENT,
            self::PAYMENT_PROCESSING, self::PAYMENT_RECEIVED, self::REJECTED,
            self::EXPIRED, self::CANCELLED,
        ],
        self::PAYMENT_PROCESSING => [
            self::PAYMENT_RECEIVED, self::RECONCILIATION_REQUIRED, self::CANCELLED,
        ],
        self::PAYMENT_RECEIVED => [
            self::PENDING_PMS, self::CONFIRMED, self::REJECTED,
            self::RECONCILIATION_REQUIRED, self::REFUND_PENDING, self::CANCELLED,
        ],
        self::PENDING_PMS => [
            self::CONFIRMED, self::REJECTED, self::RECONCILIATION_REQUIRED,
            self::CANCELLED, self::REFUND_PENDING,
        ],
        self::CONFIRMED => [
            self::PARTIALLY_PAID, self::BALANCE_DUE, self::PAID,
            self::CANCEL_REQUESTED, self::CANCELLED, self::REFUND_PENDING,
        ],
        self::PARTIALLY_PAID => [
            self::BALANCE_DUE, self::PAID, self::CANCEL_REQUESTED, self::CANCELLED,
            self::REFUND_PENDING,
        ],
        self::BALANCE_DUE => [
            self::PARTIALLY_PAID, self::PAID, self::CANCEL_REQUESTED, self::CANCELLED,
            self::REFUND_PENDING,
        ],
        self::PAID => [
            self::CANCEL_REQUESTED, self::CANCELLED, self::REFUND_PENDING,
            self::PARTIALLY_REFUNDED, self::REFUNDED,
        ],
        self::CANCEL_REQUESTED => [self::CANCELLED, self::CONFIRMED, self::REFUND_PENDING],
        self::CANCELLED => [self::REFUND_PENDING, self::PARTIALLY_REFUNDED, self::REFUNDED],
        self::REJECTED => [self::REFUND_PENDING, self::PARTIALLY_REFUNDED, self::REFUNDED, self::CANCELLED],
        self::EXPIRED => [self::REFUND_PENDING, self::REFUNDED],
        self::RECONCILIATION_REQUIRED => [
            self::CONFIRMED, self::REJECTED, self::REFUND_PENDING, self::CANCELLED,
            self::PARTIALLY_REFUNDED, self::REFUNDED, self::PENDING_PMS,
        ],
        self::REFUND_PENDING => [self::PARTIALLY_REFUNDED, self::REFUNDED, self::FAILED_REFUND_PLACEHOLDER],
        self::PARTIALLY_REFUNDED => [self::REFUNDED, self::REFUND_PENDING],
        self::REFUNDED => [],
    ];

    // A refund that fails returns the booking to REFUND_PENDING; there is no
    // separate status, so the placeholder above is resolved below.
    private const FAILED_REFUND_PLACEHOLDER = self::REFUND_PENDING;

    public static function canTransition(string $from, string $to): bool
    {
        if ($from === $to) {
            return true;
        }
        return in_array($to, self::TRANSITIONS[$from] ?? [], true);
    }

    public static function label(string $status): string
    {
        $labels = [
            self::DRAFT => 'Draft',
            self::PENDING_PMS => 'Awaiting hotel system',
            self::PENDING_HOTEL_CONFIRMATION => 'Pending hotel confirmation',
            self::AWAITING_ADVANCE_PAYMENT => 'Awaiting advance payment',
            self::AWAITING_FULL_PAYMENT => 'Awaiting full payment',
            self::PAYMENT_PROCESSING => 'Payment processing',
            self::PAYMENT_RECEIVED => 'Payment received',
            self::CONFIRMED => 'Confirmed',
            self::PARTIALLY_PAID => 'Partially paid',
            self::BALANCE_DUE => 'Balance due',
            self::PAID => 'Paid in full',
            self::CANCEL_REQUESTED => 'Cancellation requested',
            self::CANCELLED => 'Cancelled',
            self::EXPIRED => 'Expired',
            self::REJECTED => 'Rejected',
            self::REFUND_PENDING => 'Refund pending',
            self::PARTIALLY_REFUNDED => 'Partially refunded',
            self::REFUNDED => 'Refunded',
            self::RECONCILIATION_REQUIRED => 'Reconciliation required',
        ];
        return $labels[$status] ?? ucwords(strtolower(str_replace('_', ' ', $status)));
    }

    public static function tone(string $status): string
    {
        return match ($status) {
            self::CONFIRMED, self::PAID => 'success',
            self::PARTIALLY_PAID, self::BALANCE_DUE, self::PAYMENT_RECEIVED => 'info',
            self::PENDING_PMS, self::PENDING_HOTEL_CONFIRMATION,
            self::AWAITING_ADVANCE_PAYMENT, self::AWAITING_FULL_PAYMENT,
            self::PAYMENT_PROCESSING => 'warning',
            self::CANCELLED, self::EXPIRED, self::REJECTED => 'muted',
            self::REFUND_PENDING, self::PARTIALLY_REFUNDED, self::REFUNDED,
            self::RECONCILIATION_REQUIRED, self::CANCEL_REQUESTED => 'danger',
            default => 'muted',
        };
    }

    public static function isConfirmed(string $status): bool
    {
        return in_array($status, [self::CONFIRMED, self::PARTIALLY_PAID, self::BALANCE_DUE, self::PAID], true);
    }

    public static function isFinal(string $status): bool
    {
        return in_array($status, [
            self::CANCELLED, self::EXPIRED, self::REJECTED, self::REFUNDED,
        ], true);
    }

    public static function requiresAction(string $status): bool
    {
        return in_array($status, [
            self::PENDING_HOTEL_CONFIRMATION, self::RECONCILIATION_REQUIRED,
            self::REFUND_PENDING, self::CANCEL_REQUESTED,
        ], true);
    }

    public static function paymentStatus(float $total, float $paid, float $refunded = 0.0): string
    {
        if ($refunded > 0 && $refunded >= $paid - 0.009) {
            return 'REFUNDED';
        }
        if ($refunded > 0) {
            return 'PARTIALLY_REFUNDED';
        }
        if ($paid <= 0.009) {
            return 'UNPAID';
        }
        if ($paid + 0.009 >= $total) {
            return 'PAID';
        }
        return 'PARTIALLY_PAID';
    }
}
