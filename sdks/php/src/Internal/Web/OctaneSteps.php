<?php

declare(strict_types=1);

namespace Vitthas\Laravel\Internal\Web;

use Illuminate\Contracts\Foundation\Application;
use Laravel\Octane\Events\RequestReceived;
use Laravel\Octane\Events\RequestTerminated;
use Laravel\Octane\Events\WorkerErrorOccurred;
use Laravel\Octane\Events\WorkerStopping;
use Vitthas\Laravel\Internal\Core\Safely;
use Vitthas\Laravel\Internal\Send\Sdk;

/** With Octane, one process of PHP answers many requests, and each has a copy of the app. */
final class OctaneSteps
{
    public static function isRunning(): bool
    {
        return (bool) ($_SERVER['LARAVEL_OCTANE'] ?? getenv('LARAVEL_OCTANE'));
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
    }
}
