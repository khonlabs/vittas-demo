<?php

declare(strict_types=1);

namespace Vitthas\Laravel\Tests;

use Vitthas\Laravel\Tests\Support\Process;

/** With a real Redis. */
final class RedisTest extends AppTestCase
{
    public function test_a_command_of_redis_is_a_step_without_its_key(): void
    {
        $port = Process::freePort();
        $redis = new Process([self::program('redis-server'), '--port', (string) $port, '--save', '']);
        $redis->waitForPort($port);
        [$trace, $answer] = self::trace('GET', '/api/redis', app: self::appWith(['REDIS_PORT' => (string) $port]));

        self::assertSame('ann', $answer->body);
        self::assertSame('redis', $trace->get('GET')->attribute('db.system.name'));
        self::assertSame('db', $trace->get('SET')->attribute('fw.layer'));
        self::assertStringNotContainsString('12345', (string) json_encode($trace->spans));
    }
}
