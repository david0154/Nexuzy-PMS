<?php

declare(strict_types=1);

namespace App\Core;

use PDO;
use PDOException;

/**
 * Thin PDO wrapper. Every query uses bound parameters; nothing is interpolated.
 */
final class DB
{
    private static ?PDO $pdo = null;
    private static int $transactionDepth = 0;
    private static bool $reconnecting = false;

    /**
     * MySQL closes an idle connection (wait_timeout) and a long request then
     * fails with "MySQL server has gone away". A software update copies files,
     * runs migrations and takes a backup in one request, so this happens
     * exactly there. The connection is re-opened and the statement retried
     * once, which keeps the request alive instead of failing at the end.
     */
    private static function isLostConnection(PDOException $e): bool
    {
        $driverCode = (int) ($e->errorInfo[1] ?? 0);
        if (in_array($driverCode, [2006, 2013, 2014, 2055], true)) {
            return true;
        }
        $message = strtolower($e->getMessage());
        foreach (['server has gone away', 'lost connection', 'broken pipe', 'error while sending', 'no connection to the server'] as $needle) {
            if (strpos($message, $needle) !== false) {
                return true;
            }
        }
        return false;
    }

    private static function reconnect(): void
    {
        if (self::$reconnecting) {
            return;
        }
        self::$reconnecting = true;
        try {
            self::$pdo = null;
            self::$transactionDepth = 0;
            self::pdo();
            try {
                Logger::warning('Database connection was lost and has been re-opened.');
            } catch (\Throwable $e) {
                // Logging must never block the retry.
            }
        } finally {
            self::$reconnecting = false;
        }
    }

    /**
     * Keeps an idle connection fresh between long steps (file copies, backups).
     */
    public static function keepAlive(): void
    {
        try {
            self::pdo()->query('SELECT 1');
        } catch (PDOException $e) {
            self::reconnect();
        }
    }

    public static function pdo(): PDO
    {
        if (self::$pdo instanceof PDO) {
            return self::$pdo;
        }

        $host = Config::get('db.host', '127.0.0.1');
        $port = (int) Config::get('db.port', 3306);
        $name = Config::get('db.database', '');
        $charset = Config::get('db.charset', 'utf8mb4');
        $dsn = sprintf('mysql:host=%s;port=%d;dbname=%s;charset=%s', $host, $port, $name, $charset);

        try {
            self::$pdo = new PDO($dsn, (string) Config::get('db.username', ''), (string) Config::get('db.password', ''), [
                PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION,
                PDO::ATTR_DEFAULT_FETCH_MODE => PDO::FETCH_ASSOC,
                PDO::ATTR_EMULATE_PREPARES => false,
                PDO::ATTR_STRINGIFY_FETCHES => false,
            ]);
            self::$pdo->exec("SET time_zone = '+00:00'");
            try {
                self::$pdo->exec("SET SESSION sql_mode = 'STRICT_TRANS_TABLES,NO_ENGINE_SUBSTITUTION'");
            } catch (PDOException $e) {
                // Shared hosts occasionally restrict session variables; the
                // connection is still usable.
            }
        } catch (PDOException $e) {
            Logger::error('Database connection failed: ' . $e->getMessage());
            throw new \RuntimeException('Database connection failed. Check config/config.php.', 0, $e);
        }

        return self::$pdo;
    }

    public static function test(string $host, int $port, string $database, string $username, string $password): array
    {
        try {
            $pdo = new PDO(
                sprintf('mysql:host=%s;port=%d;dbname=%s;charset=utf8mb4', $host, $port, $database),
                $username,
                $password,
                [PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION, PDO::ATTR_TIMEOUT => 5]
            );
            $version = (string) $pdo->query('SELECT VERSION()')->fetchColumn();
            return ['ok' => true, 'version' => $version];
        } catch (PDOException $e) {
            return ['ok' => false, 'error' => $e->getMessage()];
        }
    }

    public static function run(string $sql, array $params = []): \PDOStatement
    {
        try {
            $statement = self::pdo()->prepare($sql);
            $statement->execute($params);
            return $statement;
        } catch (PDOException $e) {
            if (!self::isLostConnection($e)) {
                throw $e;
            }
            self::reconnect();
            $statement = self::pdo()->prepare($sql);
            $statement->execute($params);
            return $statement;
        }
    }

    public static function fetch(string $sql, array $params = []): ?array
    {
        $row = self::run($sql, $params)->fetch();
        return $row === false ? null : $row;
    }

    public static function fetchAll(string $sql, array $params = []): array
    {
        return self::run($sql, $params)->fetchAll();
    }

    public static function value(string $sql, array $params = [])
    {
        $value = self::run($sql, $params)->fetchColumn();
        return $value === false ? null : $value;
    }

    public static function insert(string $table, array $data): int
    {
        $columns = array_keys($data);
        $placeholders = array_map(static fn ($c) => ':' . $c, $columns);
        $sql = sprintf(
            'INSERT INTO %s (%s) VALUES (%s)',
            self::identifier($table),
            implode(', ', array_map([self::class, 'identifier'], $columns)),
            implode(', ', $placeholders)
        );
        self::run($sql, $data);
        return (int) self::pdo()->lastInsertId();
    }

    public static function update(string $table, array $data, string $where, array $whereParams = []): int
    {
        $sets = [];
        foreach (array_keys($data) as $column) {
            $sets[] = self::identifier($column) . ' = :' . $column;
        }

        // SET uses named placeholders, so the WHERE clause must use them too:
        // PDO refuses a statement that mixes named and positional parameters.
        $bound = $data;
        if ($whereParams) {
            $index = 0;
            $where = (string) preg_replace_callback('/\?/', static function () use (&$index, $whereParams, &$bound): string {
                $name = 'where_' . $index;
                $bound[$name] = $whereParams[$index] ?? null;
                $index++;
                return ':' . $name;
            }, $where);
        }

        $sql = sprintf('UPDATE %s SET %s WHERE %s', self::identifier($table), implode(', ', $sets), $where);
        return self::run($sql, $bound)->rowCount();
    }

    /**
     * Runs the callback inside a transaction. Nested calls reuse the outer
     * transaction so a service can compose safely.
     */
    public static function transaction(callable $callback)
    {
        if (self::$transactionDepth === 0) {
            self::pdo()->beginTransaction();
        }
        self::$transactionDepth++;
        try {
            $result = $callback(self::pdo());
            self::$transactionDepth--;
            if (self::$transactionDepth === 0) {
                self::pdo()->commit();
            }
            return $result;
        } catch (\Throwable $e) {
            self::$transactionDepth--;
            try {
                if (self::$transactionDepth === 0 && self::pdo()->inTransaction()) {
                    self::pdo()->rollBack();
                }
            } catch (\Throwable $rollbackError) {
                // A dropped connection already rolled the transaction back.
            }
            throw $e;
        }
    }

    public static function identifier(string $name): string
    {
        return '`' . str_replace('`', '', $name) . '`';
    }
}
