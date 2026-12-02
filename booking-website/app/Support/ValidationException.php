<?php

declare(strict_types=1);

namespace App\Support;

/**
 * Thrown by services when user input cannot be accepted. Controllers render the
 * message next to the form.
 */
final class ValidationException extends \RuntimeException
{
    /** @var array<string, string> */
    private array $errors;

    public function __construct(string $message, array $errors = [])
    {
        parent::__construct($message);
        $this->errors = $errors ?: ['form' => $message];
    }

    /** @return array<string, string> */
    public function errors(): array
    {
        return $this->errors;
    }
}
