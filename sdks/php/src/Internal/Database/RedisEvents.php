<?php

declare(strict_types=1);

namespace Vittas\Laravel\Internal\Database;

use Closure;
use Illuminate\Contracts\Events\Dispatcher;
use Illuminate\Events\NullDispatcher;

/**
 * What a connection of Redis tells its events to until the app wants them. For the app it is as if there were none, so
 * its own listeners hear nothing that they would not hear without the SDK.
 */
final class RedisEvents extends NullDispatcher
{
    /** @param  Closure(mixed): void  $see */
    public function __construct(Dispatcher $events, private readonly Closure $see)
    {
        parent::__construct($events);
    }

    /**
     * @param  mixed  $event
     * @param  mixed  $payload
     * @param  bool  $halt
     */
    public function dispatch($event, $payload = [], $halt = false): null
    {
        ($this->see)($event);

        return null;
    }
}
