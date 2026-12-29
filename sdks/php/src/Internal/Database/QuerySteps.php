<?php

declare(strict_types=1);

namespace Vittas\Laravel\Internal\Database;

use Closure;
use Illuminate\Contracts\Foundation\Application;
use Illuminate\Database\Connection;
use Illuminate\Database\Events\ConnectionEstablished;
use Illuminate\Database\Events\QueryExecuted;
use Illuminate\Database\Events\TransactionBeginning;
use Illuminate\Database\Events\TransactionCommitted;
use Illuminate\Database\Events\TransactionCommitting;
use PDOException;
use RuntimeException;
use Throwable;
use Vittas\Laravel\Internal\Clean\Sql;
use Vittas\Laravel\Internal\Core\Clock;
use Vittas\Laravel\Internal\Core\Entry;
use Vittas\Laravel\Internal\Core\Kind;
use Vittas\Laravel\Internal\Core\Layer;
use Vittas\Laravel\Internal\Core\Names;
use Vittas\Laravel\Internal\Core\Safely;
use Vittas\Laravel\Internal\Core\Step;
use WeakMap;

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

    /** An app has few queries, and runs some of them for every row of a list. */
    private const KNOWN_QUERIES = 256;

    /** Longer ones are often made for one use, such as an insert of many rows. */
    private const KNOWN_LENGTH = 4_096;

    /** @var array<string, array{string, string}> the name of a query and its text without values */
    private static array $known = [];

    /** @var WeakMap<Connection, true> */
    private WeakMap $watched;

    /**
     * The queries that have started. More than one when the app puts a query of its own in front of each,
     * and after one that failed.
     *
     * @var list<array{Step, Connection, string}>
     */
    private array $queries = [];

    private ?Step $commit = null;

    private function __construct()
    {
        $this->watched = new WeakMap;
    }

    public static function watch(Application $app): void
    {
        $steps = new self;
        $events = $app->make('events');
        $events->listen(ConnectionEstablished::class, Safely::listener(
            static fn (ConnectionEstablished $event) => $steps->watchConnection($event->connection),
        ));
        $events->listen(QueryExecuted::class, Safely::listener($steps->executed(...)));
        $events->listen(TransactionCommitting::class, Safely::listener(
            static fn (TransactionCommitting $event) => $steps->beginCommit($event->connection),
        ));
        // Laravel says that a transaction is committed only after everything that waited for it has run too
        $end = Safely::listener($steps->endCommit(...));
        $events->listen(TransactionCommitted::class, $end);
        $events->listen(TransactionBeginning::class, Safely::listener(static function (TransactionBeginning $event) use ($end): void {
            try {
                // At the start of each one, also of one inside another, this comes before all that waits for it
                $event->connection->afterCommit($end);
            } catch (RuntimeException) {
                // A connection that the app made itself, where nothing can wait
            }
        }));
    }

    private function watchConnection(Connection $connection): void
    {
        // Connecting again keeps the object, and Octane does that for every request
        if (! isset($this->watched[$connection])) {
            $this->watched[$connection] = true;
            $connection->beforeExecuting(Safely::listener(
                fn (string $sql, array $bindings, Connection $connection) => $this->begin($sql, $connection),
            ));
        }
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
            $query = $this->waiting($connection);
            $query?->stopWaiting();
            $step = Safely::run(static fn () => self::start('connect', $connection));
            $end = static function (?Throwable $thrown) use ($step, $query): void {
                $step?->end($thrown);
                $query?->restart();
                // After an exception too, because Laravel tries to connect once more
                $query?->waitFor('query', PDOException::class);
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
        // Laravel only collects these, and runs none of them
        // Without events, Laravel would never say that it worked
        $isQuiet = $connection->pretending() || $connection->getEventDispatcher() === null;
        $query = $isQuiet ? null : self::startQuery($sql, $connection);
        if ($query !== null) {
            $this->queries = array_values(array_filter($this->queries, static fn (array $other) => $other[0]->isOpen()));
            $this->queries[] = [$query, $connection, $sql];
            $query->waitFor('query', PDOException::class);
        }
    }

    /**
     * The last query of a connection that has not ended.
     *
     * @param  string|null  $sql  only when it is this one
     */
    private function waiting(Connection $connection, ?string $sql = null): ?Step
    {
        foreach (array_reverse($this->queries) as [$query, $itsConnection, $itsSql]) {
            if ($query->isOpen() && $itsConnection === $connection && ($sql === null || $itsSql === $sql)) {
                return $query;
            }
        }

        return null;
    }

    /** A rule that the database checks at the end of a transaction makes this fail. */
    private function beginCommit(Connection $connection): void
    {
        $this->commit = self::start('COMMIT', $connection);
        $this->commit?->waitFor('commit', PDOException::class);
    }

    private function endCommit(): void
    {
        $this->commit?->end();
        $this->commit = null;
    }

    private function executed(QueryExecuted $event): void
    {
        if ($event->connection->pretending()) {
            return;
        }
        // A connection that the app made itself does not say when a query starts
        $query = $this->waiting($event->connection, $event->sql)
            // Another package can change the text on its way, such as to add a comment
            ?? $this->waiting($event->connection)
            ?? self::startQuery($event->sql, $event->connection, Clock::now() - Clock::fromMilliseconds($event->time ?? 0));
        $query?->end();
    }

    private static function startQuery(string $sql, Connection $connection, ?int $startedAt = null): ?Step
    {
        if (Entry::current()?->hasRoom() !== true) {
            return null;
        }
        $driver = $connection->getDriverName();
        if (! isset(self::SYSTEMS[$driver])) {
            // It has a language of its own, so nobody knows where the values are
            return self::start("query {$driver}", $connection, startedAt: $startedAt);
        }
        [$name, $text] = self::read($sql, in_array($driver, ['mysql', 'mariadb'], true));

        return self::start($name, $connection, [Names::QUERY => $text], $startedAt);
    }

    /** @return array{string, string} */
    private static function read(string $sql, bool $isMySql): array
    {
        $key = ($isMySql ? 'mysql ' : '').$sql;
        if (isset(self::$known[$key])) {
            return self::$known[$key];
        }
        $text = Sql::clean($sql, $isMySql);
        $query = [Sql::summary($text), $text];
        if (strlen($sql) <= self::KNOWN_LENGTH) {
            // A command can go through many different ones
            self::$known = count(self::$known) < self::KNOWN_QUERIES ? self::$known : [];
            self::$known[$key] = $query;
        }

        return $query;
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
