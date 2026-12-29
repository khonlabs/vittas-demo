<?php

declare(strict_types=1);

namespace Vittas\Laravel\Internal\Database;

use Illuminate\Contracts\Foundation\Application;
use Illuminate\Redis\Connectors\PhpRedisConnector;
use Illuminate\Redis\Connectors\PredisConnector;
use Illuminate\Redis\Events\CommandExecuted;
use Illuminate\Redis\Events\CommandFailed;
use Illuminate\Redis\RedisManager;
use Vittas\Laravel\Internal\Core\Clock;
use Vittas\Laravel\Internal\Core\Kind;
use Vittas\Laravel\Internal\Core\Layer;
use Vittas\Laravel\Internal\Core\Names;
use Vittas\Laravel\Internal\Core\Safely;
use Vittas\Laravel\Internal\Core\Step;

/** Commands of Redis, only by their name. Keys often have the ID of a user in them. */
final class RedisSteps
{
    public static function watch(Application $app): void
    {
        $see = Safely::listener(self::see(...));
        $events = $app->make('events');
        // Only when the app has turned on the events of Redis
        $events->listen([CommandExecuted::class, CommandFailed::class], $see);
        $quiet = new RedisEvents($events, $see);
        $app->afterResolving('redis', Safely::listener(static function (object $redis) use ($quiet): void {
            if ($redis instanceof RedisManager) {
                $redis->extend('phpredis', fn () => new TracedConnector(new PhpRedisConnector, $quiet));
                $redis->extend('predis', fn () => new TracedConnector(new PredisConnector, $quiet));
            }
        }));
    }

    private static function see(mixed $event): void
    {
        if ($event instanceof CommandExecuted) {
            self::start($event->command, (float) $event->time)?->end();
        } elseif ($event instanceof CommandFailed) {
            // Older versions of Laravel don't say when a command failed
            self::start($event->command, 0)?->end($event->exception);
        }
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
