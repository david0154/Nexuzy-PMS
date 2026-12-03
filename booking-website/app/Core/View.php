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
     * Absolute path of the templates directory.
     *
     * NXB_ROOT is defined by app/bootstrap.php. The fallback keeps the resolver
     * working for CLI scripts and diagnostics that use the class without
     * bootstrapping (dirname(__DIR__, 2) is the project root for app/Core).
     */
    public static function root(): string
    {
        if (defined('NXB_VIEWS')) {
            return (string) NXB_VIEWS;
        }
        $projectRoot = defined('NXB_ROOT') ? (string) NXB_ROOT : dirname(__DIR__, 2);

        return rtrim($projectRoot, '/\\') . '/resources/views';
    }

    /**
     * Resolve a view name ("admin.login" or "admin/login") to an absolute file.
     * Logs a diagnostic when the file is missing: never shown to visitors, only
     * written to the PHP error log so a deployment problem is self-explanatory.
     */
    public static function resolve(string $view): string
    {
        $relative = str_replace('.', '/', $view);
        $file = self::root() . '/' . $relative . '.php';

        if (!is_file($file)) {
            $projectRoot = defined('NXB_ROOT') ? (string) NXB_ROOT : dirname(__DIR__, 2);
            error_log(
                '[VIEW ERROR] Template not found: ' . $relative
                . ' | Project root: ' . $projectRoot
                . ' | Views directory: ' . self::root()
                . ' | Expected file: ' . $file
                . ' | Root exists: ' . (is_dir($projectRoot) ? 'YES' : 'NO')
                . ' | Views directory exists: ' . (is_dir(self::root()) ? 'YES' : 'NO')
            );

            throw new \RuntimeException('View not found: ' . $view);
        }

        return $file;
    }

    /**
     * @param array<string, mixed> $data
     */
    public static function render(string $view, array $data = [], ?string $layout = 'layouts/public'): Response
    {
        $content = self::capture($view, $data);
        if ($layout === null || $layout === '') {
            return Response::html($content);
        }
        // A missing layout must never turn a successful view render into a
        // fatal error; fall back to the bare content instead.
        if (!self::exists($layout)) {
            error_log('[VIEW ERROR] Layout not found: ' . $layout . ' | Expected file: ' . self::root() . '/' . str_replace('.', '/', $layout) . '.php');
            return Response::html($content);
        }
        return Response::html(self::capture($layout, array_merge($data, ['content' => $content])));
    }

    /**
     * @param array<string, mixed> $data
     */
    public static function capture(string $view, array $data = []): string
    {
        $file = self::resolve($view);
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
        return is_file(self::root() . '/' . str_replace('.', '/', $view) . '.php');
    }
}
