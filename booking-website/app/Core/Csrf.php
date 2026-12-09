<?php

declare(strict_types=1);

namespace App\Core;

/**
 * Synchroniser-token CSRF protection for every state-changing request.
 */
final class Csrf
{
    public const FIELD = '_token';

    public static function token(): string
    {
        $token = Session::get('_csrf');
        if (!is_string($token) || strlen($token) < 32) {
            $token = bin2hex(random_bytes(32));
            Session::put('_csrf', $token);
        }
        return $token;
    }

    public static function field(): string
    {
        return '<input type="hidden" name="' . self::FIELD . '" value="' . e(self::token()) . '">';
    }

    public static function check(Request $request): bool
    {
        $submitted = $request->input(self::FIELD) ?? $request->header('x-csrf-token');
        if (!is_string($submitted) || $submitted === '') {
            return false;
        }
        return hash_equals(self::token(), $submitted);
    }

    public static function middleware(Request $request): ?Response
    {
        if (in_array($request->method(), ['GET', 'HEAD', 'OPTIONS'], true)) {
            return null;
        }
        if (!self::check($request)) {
            Logger::security('csrf_rejected', null, $request->ip(), $request->path());
            if ($request->wantsJson()) {
                return Response::json(['success' => false, 'error' => 'Your session expired. Reload the page and try again.'], 419);
            }
            Session::flash('error', 'Your session expired. Please reload the page and try again.');
            return Response::redirect($request->header('referer') ?: '/');
        }
        return null;
    }
}
