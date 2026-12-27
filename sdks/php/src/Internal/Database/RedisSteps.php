<?php

declare(strict_types=1);

namespace Vitthas\Laravel\Internal\Database;

use Illuminate\Contracts\Foundation\Application;
use Illuminate\Redis\Events\CommandExecuted;
use Illuminate\Redis\Events\CommandFailed;
use Illuminate\Redis\RedisManager;
use Vitthas\Laravel\Internal\Core\Clock;
use Vitthas\Laravel\Internal\Core\Kind;
use Vitthas\Laravel\Internal\Core\Layer;
use Vitthas\Laravel\Internal\Core\Names;
use Vitthas\Laravel\Internal\Core\Safely;
use Vitthas\Laravel\Internal\Core\Step;

/** Commands of Redis, only by their name. Keys often have the ID of a user in them. */
final class RedisSteps
{
    public static function watch(Application $app): void
    {
        $app->afterResolving('redis', static function (object $redis): void {
            if ($redis instanceof RedisManager) {
                $redis->enableEvents();
            }
        });
        $events = $app->make('events');
        $events->listen(CommandExecuted::class, Safely::listener(
            static fn (CommandExecuted $event) => self::start($event->command, (float) $event->time)?->end(),
        ));
        // Newer versions of Laravel also say when a command failed
        $events->listen(CommandFailed::class, Safely::listener(
            static fn (CommandFailed $event) => self::start($event->command, 0)?->end($event->exception),
        ));
    }

    private static function start(string $command, float $time): ?Step
    {
        return Step::start(
            strtoupper($command),
            Layer::Db,
            'Redis',
            [Names::DATABASE_SYSTEM => 'redis'],
            Kind::Client,
            isAside: true,
            startedAt: Clock::now() - Clock::fromMilliseconds($time),
        );
    }
}
