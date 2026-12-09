<?php

declare(strict_types=1);

namespace App\Core;

/**
 * Route table and dispatcher.
 */
final class Router
{
    /** @var array<int, array{method: string, path: string, handler: callable|array, middleware: array<int, string>}> */
    private array $routes = [];

    /** @var array<string, callable> */
    private array $middleware;

    /** @var callable|null */
    private $fallback = null;

    public function __construct(array $middleware = [])
    {
        $this->middleware = $middleware;
    }

    public function get(string $path, $handler, array $middleware = []): void
    {
        $this->add('GET', $path, $handler, $middleware);
    }

    public function post(string $path, $handler, array $middleware = []): void
    {
        $this->add('POST', $path, $handler, $middleware);
    }

    public function any(string $path, $handler, array $middleware = []): void
    {
        $this->add('GET', $path, $handler, $middleware);
        $this->add('POST', $path, $handler, $middleware);
    }

    public function add(string $method, string $path, $handler, array $middleware = []): void
    {
        $normalized = '/' . trim($path, '/');
        if ($normalized === '/') {
            $normalized = '/';
        }
        $this->routes[] = [
            'method' => strtoupper($method),
            'path' => $normalized,
            'handler' => $handler,
            'middleware' => $middleware,
        ];
    }

    public function fallback(callable $handler): void
    {
        $this->fallback = $handler;
    }

    public function dispatch(Request $request): void
    {
        $path = $request->path();
        $methodMismatch = false;

        foreach ($this->routes as $route) {
            $params = $this->match($route['path'], $path);
            if ($params === null) {
                continue;
            }
            if ($route['method'] !== $request->method()) {
                $methodMismatch = true;
                continue;
            }
            foreach ($route['middleware'] as $name) {
                $middleware = $this->middleware[$name] ?? null;
                if ($middleware === null) {
                    throw new \RuntimeException('Unknown middleware: ' . $name);
                }
                $result = $middleware($request);
                if ($result instanceof Response) {
                    $result->send();
                    return;
                }
            }
            $handler = $route['handler'];
            if (is_array($handler) && is_string($handler[0])) {
                $controller = new $handler[0]();
                $result = $controller->{$handler[1]}($request, ...array_values($params));
            } else {
                $result = $handler($request, ...array_values($params));
            }
            if ($result instanceof Response) {
                $result->send();
            } elseif (is_array($result)) {
                Response::json($result)->send();
            } elseif (is_string($result)) {
                Response::html($result)->send();
            }
            return;
        }

        if ($methodMismatch) {
            Response::html('<h1>405 — Method not allowed</h1>', 405)->send();
            return;
        }

        if ($this->fallback !== null) {
            $result = ($this->fallback)($request);
            if ($result instanceof Response) {
                $result->send();
            }
            return;
        }

        Response::html('<h1>404 — Page not found</h1>', 404)->send();
    }

    /**
     * @return array<string, string>|null
     */
    private function match(string $routePath, string $requestPath): ?array
    {
        if ($routePath === $requestPath) {
            return [];
        }
        $pattern = preg_replace('#\{([a-zA-Z_][a-zA-Z0-9_]*)\}#', '(?P<$1>[^/]+)', $routePath);
        $pattern = '#^' . $pattern . '$#';
        if (preg_match($pattern, $requestPath, $matches) === 1) {
            $params = [];
            foreach ($matches as $key => $value) {
                if (is_string($key)) {
                    $params[$key] = $value;
                }
            }
            return $params;
        }
        return null;
    }

    /** @return array<int, array{method: string, path: string}> */
    public function routes(): array
    {
        return array_map(static fn ($r) => ['method' => $r['method'], 'path' => $r['path']], $this->routes);
    }
}
