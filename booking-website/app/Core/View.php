<?php

declare(strict_types=1);

namespace App\Core;

/**
 * Minimal template renderer: a view is captured into $content and injected
 * into a layout. Every output must be escaped with e().
 */
final class View
{
    /**
     * @param array<string, mixed> $data
     */
    public static function render(string $view, array $data = [], ?string $layout = 'layouts/public'): Response
    {
        $content = self::capture($view, $data);
        if ($layout === null) {
            return Response::html($content);
        }
        $layoutFile = NXB_ROOT . '/resources/views/' . str_replace('.', '/', $layout) . '.php';
        if (!is_file($layoutFile)) {
            // A missing layout must never turn a successful view render into a
            // fatal error; fall back to the bare content instead.
            return Response::html($content);
        }
        return Response::html(self::capture($layout, array_merge($data, ['content' => $content])));
    }

    /**
     * @param array<string, mixed> $data
     */
    public static function capture(string $view, array $data = []): string
    {
        $file = NXB_ROOT . '/resources/views/' . str_replace('.', '/', $view) . '.php';
        if (!is_file($file)) {
            throw new \RuntimeException('View not found: ' . $view);
        }
        extract($data, EXTR_SKIP);
        ob_start();
        try {
            require $file;
        } catch (\Throwable $e) {
            ob_end_clean();
            throw $e;
        }
        return (string) ob_get_clean();
    }

    /**
     * Renders a small partial (email body, PDF block) and returns a string.
     */
    public static function partial(string $view, array $data = []): string
    {
        return self::capture($view, $data);
    }

    public static function exists(string $view): bool
    {
        return is_file(NXB_ROOT . '/resources/views/' . str_replace('.', '/', $view) . '.php');
    }
}
