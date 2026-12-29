<?php

declare(strict_types=1);

namespace Vittas\Laravel\Internal\Web;

use Illuminate\Contracts\Foundation\Application;
use Laravel\Octane\Events\RequestReceived;
use Laravel\Octane\Events\RequestTerminated;
use Laravel\Octane\Events\WorkerErrorOccurred;
use Laravel\Octane\Events\WorkerStopping;
use Vittas\Laravel\Internal\Core\Safely;
use Vittas\Laravel\Internal\Send\Sdk;

/** With Octane, one process of PHP answers many requests, and each has a copy of the app. */
final class OctaneSteps
{
    private static ?bool $isRunning = null;

    /** A program that Octane starts, such as `php artisan`, gets the same variable and is not a server. */
    public static function isRunning(): bool
    {
        return self::$isRunning ??= basename((string) ($_SERVER['argv'][0] ?? '')) !== 'artisan'
            && (bool) ($_SERVER['LARAVEL_OCTANE'] ?? getenv('LARAVEL_OCTANE'));
    }

    public static function watch(Application $app, Sdk $sdk): void
    {
        $events = $app->make('events');
        $events->listen(RequestReceived::class, Safely::listener(
            static fn (RequestReceived $event) => RequestSteps::begin($event->sandbox, $event->request, $sdk),
        ));
        $events->listen(RequestTerminated::class, Safely::listener(
            static fn () => RequestSteps::end($sdk),
        ));
        $events->listen(WorkerErrorOccurred::class, Safely::listener(
            static fn (WorkerErrorOccurred $event) => RequestSteps::end($sdk, $event->exception),
        ));
        $events->listen(WorkerStopping::class, Safely::listener(static fn () => $sdk->flush()));
        // An error that PHP can't go on from ends the worker in the middle of a request
        RequestSteps::endWithProcess($sdk);
    }
}
