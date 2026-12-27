<?php

declare(strict_types=1);

namespace Vitthas\Laravel\Internal\Database;

use Closure;
use Illuminate\Contracts\Foundation\Application;
use Illuminate\Database\Connection;
use Illuminate\Database\Events\ConnectionEstablished;
use Illuminate\Database\Events\QueryExecuted;
use Illuminate\Database\Events\TransactionCommitted;
use Illuminate\Database\Events\TransactionCommitting;
use Illuminate\Database\QueryException;
use PDOException;
use Throwable;
use Vitthas\Laravel\Internal\Clean\Sql;
use Vitthas\Laravel\Internal\Core\Clock;
use Vitthas\Laravel\Internal\Core\Entry;
use Vitthas\Laravel\Internal\Core\Kind;
use Vitthas\Laravel\Internal\Core\Layer;
use Vitthas\Laravel\Internal\Core\Names;
use Vitthas\Laravel\Internal\Core\Safely;
use Vitthas\Laravel\Internal\Core\Step;

/** Queries of Eloquent, of the query builder and of `DB`, without the values in them. */
final class QuerySteps
{
    private const SYSTEMS = [
        'pgsql' => 'postgresql',
        'mysql' => 'mysql',
        'mariadb' => 'mariadb',
        'sqlite' => 'sqlite',
        'sqlsrv' => 'microsoft.sql_server',
    ];

    /** The query that runs now. */
    private ?Step $query = null;

    private ?Step $commit = null;

    public static function watch(Application $app): void
    {
        $steps = new self;
        $events = $app->make('events');
        $events->listen(ConnectionEstablished::class, Safely::listener(
            static fn (ConnectionEstablished $event) => $steps->watchConnection($event->connection),
        ));
        $events->listen(QueryExecuted::class, Safely::listener($steps->executed(...)));
        $events->listen(TransactionCommitting::class, Safely::listener(
            static fn (TransactionCommitting $event) => $steps->commit = self::start('COMMIT', $event->connection),
        ));
        $events->listen(TransactionCommitted::class, Safely::listener(static function () use ($steps): void {
            $steps->commit?->end();
            $steps->commit = null;
        }));
    }

    private function watchConnection(Connection $connection): void
    {
        $connection->beforeExecuting(Safely::listener(
            fn (string $sql, array $bindings, Connection $connection) => $this->begin($sql, $connection),
        ));
        // Laravel connects when the first query needs it
        $write = $connection->getRawPdo();
        if ($write instanceof Closure) {
            $connection->setPdo($this->connecting($write, $connection));
        }
        $read = $connection->getRawReadPdo();
        if ($read instanceof Closure) {
            $connection->setReadPdo($this->connecting($read, $connection));
        }
    }

    /** Without this, the first query of every request looks slow, because PHP has no pool of connections. */
    private function connecting(Closure $connect, Connection $connection): Closure
    {
        return function () use ($connect, $connection): mixed {
            // The query waits for this, and has not really started yet
            $query = $this->query?->isOpen() === true ? $this->query : null;
            $this->query = null;
            $query?->entry->forgetCall();
            $step = Safely::run(static fn () => self::start('connect', $connection));
            $end = function (?Throwable $thrown) use ($step, $query): void {
                $step?->end($thrown);
                $query?->restart();
                // After an exception too, because Laravel tries to connect once more
                $this->open($query);
            };
            try {
                $pdo = $connect();
            } catch (Throwable $thrown) {
                Safely::run(static fn () => $end($thrown));

                throw $thrown;
            }
            Safely::run(static fn () => $end(null));

            return $pdo;
        };
    }

    private function begin(string $sql, Connection $connection): void
    {
        $this->open(self::startQuery($sql, $connection));
    }

    private function open(?Step $query): void
    {
        $this->query = $query;
        if ($query !== null) {
            $query->entry->openCall($query, QueryException::class, PDOException::class);
        }
    }

    private function executed(QueryExecuted $event): void
    {
        // A connection that the app made itself does not say when a query starts
        $step = $this->query !== null && $this->query->isOpen()
            ? $this->query
            : self::startQuery($event->sql, $event->connection, Clock::now() - Clock::fromMilliseconds($event->time ?? 0));
        $this->query = null;
        $step?->end();
    }

    private static function startQuery(string $sql, Connection $connection, ?int $startedAt = null): ?Step
    {
        if (Entry::current() === null) {
            return null;
        }
        $driver = $connection->getDriverName();
        if (! isset(self::SYSTEMS[$driver])) {
            // It has a language of its own, so nobody knows where the values are
            return self::start("query {$driver}", $connection, startedAt: $startedAt);
        }
        $text = Sql::clean($sql, in_array($driver, ['mysql', 'mariadb'], true));

        return self::start(Sql::summary($text), $connection, [Names::QUERY => $text], $startedAt);
    }

    /** @param  array<string, string>  $attributes */
    private static function start(string $name, Connection $connection, array $attributes = [], ?int $startedAt = null): ?Step
    {
        $driver = $connection->getDriverName();
        $host = $connection->getConfig('host');
        $port = $connection->getConfig('port');
        $database = $connection->getDatabaseName();
        $attributes[Names::DATABASE_SYSTEM] = self::SYSTEMS[$driver] ?? $driver;
        if ($database !== '') {
            // The database of SQLite is a file
            $attributes[Names::DATABASE] = $driver === 'sqlite' ? basename($database) : $database;
        }
        if (is_string($host) && $host !== '') {
            $attributes[Names::SERVER] = $host;
            if (is_numeric($port)) {
                $attributes[Names::PORT] = (int) $port;
            }
        }

        return Step::start($name, Layer::Db, 'PDO', $attributes, Kind::Client, isAside: true, startedAt: $startedAt);
    }
}
