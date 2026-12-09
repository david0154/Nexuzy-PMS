<?php

declare(strict_types=1);

namespace App\Support;

/**
 * Thrown when a payment gateway rejects a request or cannot be reached. The
 * message is written for the person paying, or for the staff configuring the
 * gateway, so it can be shown instead of a generic "something went wrong".
 * Internal errors (database, filesystem) use their own exceptions and stay
 * generic in the UI.
 */
final class GatewayException extends \RuntimeException
{
}
