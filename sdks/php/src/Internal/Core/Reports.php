<?php

declare(strict_types=1);

namespace Vitthas\Laravel\Internal\Core;

use Illuminate\Contracts\Debug\ExceptionHandler;
use Illuminate\Contracts\Foundation\Application;
use Symfony\Component\Console\Exception\ExceptionInterface;
use Throwable;
use Vitthas\Laravel\Internal\Send\Outbox;
use Vitthas\Laravel\Internal\Work\Commands;

/**
 * What the app and Laravel tell the exception handler. The app does so with `report()` for an exception that
 * it caught, and Laravel for one that nobody caught.
 */
final class Reports
{
    /** The function `report()` is at most this far away from its listeners. */
    private const DEPTH = 12;

    /** In milliseconds. */
    private const LONG = 60_000;

    public static function watch(Application $app, Outbox $outbox): void
    {
        $app->afterResolving(ExceptionHandler::class, static function (object $handler) use ($outbox): void {
            if (method_exists($handler, 'reportable')) {
                $handler->reportable(static function (Throwable $thrown) use ($outbox): void {
                    Safely::run(static fn () => self::receive($thrown, $outbox));
                });
            }
        });
    }

    private static function receive(Throwable $thrown, Outbox $outbox): void
    {
        $entry = Entry::current();
        if ($entry !== null && $entry->root->native === Commands::NATIVE && $entry->root->age() > self::LONG) {
            // A command that listens for something may never end, and this can't wait for that
            self::sendAlone($thrown, $entry->root->name(), Commands::NATIVE, [], $outbox);

            return;
        }
        if ($entry === null) {
            // Laravel reports the exception of a job after the job has ended
            if (! Failure::isKnown($thrown)) {
                self::uncaught($thrown, $outbox);
            }

            return;
        }
        $failure = $entry->failureOf($thrown);
        $failure->isDeclared = $failure->isDeclared || self::isFromApp();
        if (! $failure->hasStep) {
            $entry->now()->report($failure);
        }
        // An answer of GraphQL has the error in it, and still says 200
        if ($entry->root->attribute(Names::GRAPHQL_TYPE) !== null) {
            $entry->fail($thrown);
        }
    }

    private static function isFromApp(): bool
    {
        foreach (debug_backtrace(DEBUG_BACKTRACE_IGNORE_ARGS, self::DEPTH) as $frame) {
            if ($frame['function'] === 'report' && ! isset($frame['class'])) {
                return true;
            }
        }

        return false;
    }

    /** An exception that ends a command, or that happens while the app starts. */
    private static function uncaught(Throwable $thrown, Outbox $outbox): void
    {
        // Someone typed a command that does not exist, or left out an argument
        if ($thrown instanceof ExceptionInterface) {
            return;
        }
        self::sendAlone($thrown, 'App process', 'process', [Names::UNCAUGHT => true], $outbox);
    }

    /** @param  array<string, bool>  $attributes */
    private static function sendAlone(Throwable $thrown, string $name, string $native, array $attributes, Outbox $outbox): void
    {
        $entry = Entry::begin($name, Layer::Provider, $native, $attributes, Kind::Internal, $outbox);
        $entry->fail($thrown);
        $entry->decide(Outcome::Failed);
        $entry->close();
    }
}
