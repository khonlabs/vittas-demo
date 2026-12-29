<?php

declare(strict_types=1);

namespace Vittas\Laravel\Internal\Core;

use Illuminate\Contracts\Debug\ExceptionHandler;
use Illuminate\Contracts\Foundation\Application;
use Illuminate\Foundation\Bootstrap\HandleExceptions;
use Illuminate\Foundation\Console\Kernel;
use Symfony\Component\Console\Exception\ExceptionInterface;
use Throwable;
use Vittas\Laravel\Internal\Send\Sdk;
use Vittas\Laravel\Internal\Work\Commands;

/**
 * What the app and Laravel tell the exception handler. The app does so with `report()` for an exception that
 * it caught, and Laravel for one that nobody caught.
 */
final class Reports
{
    /** The function `report()` is at most this far away from its listeners. */
    private const DEPTH = 12;

    private const BY_APP = ['report' => null];

    /** Laravel does this with an exception that nobody caught, and then the process ends. */
    private const LAST = ['reportException' => Kernel::class, 'handleException' => HandleExceptions::class];

    /** In milliseconds. */
    private const LONG = 60_000;

    public static function watch(Application $app, Sdk $sdk): void
    {
        $app->afterResolving(ExceptionHandler::class, Safely::listener(static function (object $handler) use ($sdk): void {
            if (method_exists($handler, 'reportable')) {
                $handler->reportable(static function (Throwable $thrown) use ($sdk): void {
                    Safely::run(static fn () => self::receive($thrown, $sdk));
                });
            }
        }));
    }

    private static function receive(Throwable $thrown, Sdk $sdk): void
    {
        $entry = Entry::current();
        if ($entry !== null && $entry->root->native === Commands::NATIVE && $entry->root->age() > self::LONG && ! self::comesFrom(self::LAST)) {
            // A command that listens for something may never end, and this can't wait for that
            $entry->failureOf($thrown);
            self::sendAlone($thrown, $entry->root->name(), Commands::NATIVE, [], $sdk);

            return;
        }
        if ($entry === null) {
            // Laravel reports the exception of a job after the job has ended
            if (! Failure::isKnown($thrown)) {
                self::uncaught($thrown, $sdk);
            }

            return;
        }
        $failure = $entry->failureOf($thrown);
        $failure->isDeclared = $failure->isDeclared || self::comesFrom(self::BY_APP);
        if (! $failure->hasStep) {
            $entry->now()->report($failure);
        }
        // An answer of GraphQL has the error in it, and still says 200
        if ($entry->root->attribute(Names::GRAPHQL_TYPE) !== null) {
            $entry->fail($thrown);
        }
    }

    /** @param  array<string, class-string|null>  $functions  each with its class */
    private static function comesFrom(array $functions): bool
    {
        foreach (debug_backtrace(DEBUG_BACKTRACE_IGNORE_ARGS, self::DEPTH) as $frame) {
            if (array_key_exists($frame['function'], $functions) && $functions[$frame['function']] === ($frame['class'] ?? null)) {
                return true;
            }
        }

        return false;
    }

    /** An exception that ends a command, or that happens while the app starts. */
    private static function uncaught(Throwable $thrown, Sdk $sdk): void
    {
        // Someone typed a command that does not exist, or left out an argument
        if ($thrown instanceof ExceptionInterface) {
            return;
        }
        self::sendAlone($thrown, 'App process', 'process', [Names::UNCAUGHT => true], $sdk);
    }

    /** @param  array<string, bool>  $attributes */
    private static function sendAlone(Throwable $thrown, string $name, string $native, array $attributes, Sdk $sdk): void
    {
        $entry = Entry::begin($name, Layer::Provider, $native, $attributes, Kind::Internal, $sdk->outbox());
        $entry->fail($thrown);
        $entry->decide(Outcome::Failed);
        $entry->close();
    }
}
