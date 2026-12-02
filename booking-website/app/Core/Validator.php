<?php

declare(strict_types=1);

namespace App\Core;

/**
 * Compact rule-based validator.
 *
 * Rules: required, nullable, email, phone, numeric, integer, min:n, max:n,
 * in:a,b,c, date, after:field, after_or_equal:field, accepted, confirmed:field,
 * regex:/…/, url, password.
 */
final class Validator
{
    /** @var array<string, string> */
    private array $errors = [];
    /** @var array<string, mixed> */
    private array $data;

    private function __construct(array $data)
    {
        $this->data = $data;
    }

    public static function make(array $data, array $rules, array $labels = []): self
    {
        $validator = new self($data);
        foreach ($rules as $field => $fieldRules) {
            $label = $labels[$field] ?? ucwords(str_replace(['_', '.'], ' ', $field));
            $rulesList = is_array($fieldRules) ? $fieldRules : explode('|', $fieldRules);
            $value = $data[$field] ?? null;
            $isNullable = in_array('nullable', $rulesList, true);
            $hasValue = $value !== null && $value !== '';

            foreach ($rulesList as $rule) {
                if ($rule === 'nullable') {
                    continue;
                }
                [$name, $param] = array_pad(explode(':', $rule, 2), 2, null);

                if ($name === 'required') {
                    if (!$hasValue && $value !== '0' && $value !== 0) {
                        $validator->addError($field, $label . ' is required.');
                    }
                    continue;
                }

                if (!$hasValue) {
                    if ($isNullable) {
                        continue;
                    }
                    continue;
                }

                $stringValue = is_scalar($value) ? trim((string) $value) : '';

                switch ($name) {
                    case 'email':
                        if (!filter_var($stringValue, FILTER_VALIDATE_EMAIL)) {
                            $validator->addError($field, 'Enter a valid email address.');
                        }
                        break;
                    case 'phone':
                        if (!preg_match('/^[0-9+\-\s()]{7,20}$/', $stringValue)) {
                            $validator->addError($field, 'Enter a valid mobile number.');
                        }
                        break;
                    case 'numeric':
                        if (!is_numeric($stringValue)) {
                            $validator->addError($field, $label . ' must be a number.');
                        }
                        break;
                    case 'integer':
                        if (filter_var($stringValue, FILTER_VALIDATE_INT) === false) {
                            $validator->addError($field, $label . ' must be a whole number.');
                        }
                        break;
                    case 'min':
                        if (is_numeric($stringValue)) {
                            if ((float) $stringValue < (float) $param) {
                                $validator->addError($field, $label . ' must be at least ' . $param . '.');
                            }
                        } elseif (mb_strlen($stringValue) < (int) $param) {
                            $validator->addError($field, $label . ' must be at least ' . $param . ' characters.');
                        }
                        break;
                    case 'max':
                        if (is_numeric($stringValue) && !preg_match('/[a-zA-Z]/', $stringValue)) {
                            if ((float) $stringValue > (float) $param) {
                                $validator->addError($field, $label . ' must not exceed ' . $param . '.');
                            }
                        } elseif (mb_strlen($stringValue) > (int) $param) {
                            $validator->addError($field, $label . ' must not exceed ' . $param . ' characters.');
                        }
                        break;
                    case 'in':
                        $allowed = explode(',', (string) $param);
                        if (!in_array($stringValue, $allowed, true)) {
                            $validator->addError($field, $label . ' is not valid.');
                        }
                        break;
                    case 'date':
                        if (!preg_match('/^\d{4}-\d{2}-\d{2}$/', $stringValue) || !strtotime($stringValue)) {
                            $validator->addError($field, $label . ' must be a valid date.');
                        }
                        break;
                    case 'after':
                    case 'after_or_equal':
                        $compare = (string) ($data[$param ?? ''] ?? '');
                        if ($compare !== '' && strtotime($stringValue) !== false && strtotime($compare) !== false) {
                            $ok = $name === 'after'
                                ? strtotime($stringValue) > strtotime($compare)
                                : strtotime($stringValue) >= strtotime($compare);
                            if (!$ok) {
                                $otherLabel = $labels[$param ?? ''] ?? $param;
                                $validator->addError($field, $label . ' must be ' . ($name === 'after' ? 'after ' : 'on or after ') . $otherLabel . '.');
                            }
                        }
                        break;
                    case 'accepted':
                        if (!in_array(strtolower($stringValue), ['1', 'on', 'yes', 'true'], true)) {
                            $validator->addError($field, 'Please accept ' . strtolower($label) . '.');
                        }
                        break;
                    case 'confirmed':
                        if ($stringValue !== (string) ($data[$param ?? ($field . '_confirmation')] ?? '')) {
                            $validator->addError($field, $label . ' confirmation does not match.');
                        }
                        break;
                    case 'url':
                        if (!filter_var($stringValue, FILTER_VALIDATE_URL)) {
                            $validator->addError($field, 'Enter a valid URL including https://');
                        }
                        break;
                    case 'regex':
                        if ($param !== null && @preg_match($param, $stringValue) !== 1) {
                            $validator->addError($field, $label . ' format is invalid.');
                        }
                        break;
                    case 'password':
                        if (strlen($stringValue) < 8 || !preg_match('/[A-Za-z]/', $stringValue) || !preg_match('/[0-9]/', $stringValue)) {
                            $validator->addError($field, 'Password must be at least 8 characters and include a letter and a number.');
                        }
                        break;
                }
            }
        }
        return $validator;
    }

    private function addError(string $field, string $message): void
    {
        if (!isset($this->errors[$field])) {
            $this->errors[$field] = $message;
        }
    }

    public function fails(): bool
    {
        return $this->errors !== [];
    }

    /** @return array<string, string> */
    public function errors(): array
    {
        return $this->errors;
    }

    public function firstError(): ?string
    {
        foreach ($this->errors as $message) {
            return $message;
        }
        return null;
    }

    /** @return array<string, mixed> */
    public function data(): array
    {
        return $this->data;
    }
}
