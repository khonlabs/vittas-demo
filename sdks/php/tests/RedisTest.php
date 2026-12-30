<?php

declare(strict_types=1);

namespace Vittas\Laravel\Tests;

use PHPUnit\Framework\Attributes\TestWith;
use Vittas\Laravel\Tests\Support\Answer;
use Vittas\Laravel\Tests\Support\Process;
use Vittas\Laravel\Tests\Support\Trace;

/** With a real Redis. */
final class RedisTest extends AppTestCase
{
    public function test_a_command_of_redis_is_a_step_without_its_key(): void
    {
        [$trace, $answer] = self::withRedis('/api/redis');

        self::assertSame('ann', $answer->body);
        self::assertSame('redis', $trace->get('GET')->attribute('db.system.name'));
        self::assertSame('db', $trace->get('SET')->attribute('fw.layer'));
        self::assertStringNotContainsString('user:', (string) json_encode($trace->spans));
    }

    /** Laravel only fires them for an app that asks, and other packages of the app listen too. */
    #[TestWith(['no', '0'])]
    #[TestWith(['yes', '2'])]
    public function test_the_app_hears_of_commands_only_when_it_asked_for_that(string $asks, string $heard): void
    {
        [$trace, $answer] = self::withRedis("/edge/redis-listener/{$asks}");

        self::assertSame($heard, $answer->body);
        self::assertCount(1, array_filter($trace->spans, static fn ($span) => $span->name === 'SET'));
    }

    /** @return array{Trace, Answer} */
    private static function withRedis(string $path): array
    {
        $port = Process::freePort();
        $redis = new Process([self::program('redis-server'), '--port', (string) $port, '--save', '']);
        $redis->waitForPort($port);

        return self::trace('GET', $path, app: self::appWith(['REDIS_PORT' => (string) $port]));
    }
}
