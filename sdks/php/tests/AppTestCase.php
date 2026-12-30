<?php

declare(strict_types=1);

namespace Vittas\Laravel\Tests;

use PHPUnit\Framework\TestCase;
use Symfony\Component\Process\ExecutableFinder;
use Vittas\Laravel\Tests\Support\Answer;
use Vittas\Laravel\Tests\Support\App;
use Vittas\Laravel\Tests\Support\Receiver;
use Vittas\Laravel\Tests\Support\Trace;

/** Sends requests to a real app, and looks at what the receiver gets. */
abstract class AppTestCase extends TestCase
{
    private static ?Receiver $receiver = null;

    private static ?App $app = null;

    protected static function receiver(): Receiver
    {
        return self::$receiver ??= new Receiver;
    }

    protected static function app(): App
    {
        return self::$app ??= new App(self::receiver());
    }

    /** @param  array<string, string>  $env */
    protected static function appWith(array $env): App
    {
        return new App(self::receiver(), $env);
    }

    /** Finds a program that a test needs by one of its names, or leaves the test out. */
    protected static function program(string ...$names): string
    {
        foreach ($names as $name) {
            $path = (new ExecutableFinder)->find($name, extraDirs: ['/usr/sbin']);
            if ($path !== null) {
                return $path;
            }
        }
        self::markTestSkipped('Needs '.$names[0]);
    }

    /**
     * Sends a request and waits for its trace, which goes on from the one of the test.
     *
     * @param  array<string, string>  $headers
     * @return array{Trace, Answer}
     */
    protected static function trace(
        string $method,
        string $path,
        array $headers = [],
        ?string $body = null,
        ?App $app = null,
        string $flags = '01',
    ): array {
        $traceId = bin2hex(random_bytes(16));
        $headers['traceparent'] = "00-{$traceId}-00f067aa0ba902b7-{$flags}";
        $answer = ($app ?? self::app())->send($method, $path, $headers, $body);

        return [self::receiver()->trace($traceId), $answer];
    }

    /**
     * @param  array<string, mixed>  $body
     * @return array{Trace, Answer}
     */
    protected static function post(string $path, array $body): array
    {
        return self::trace(
            'POST',
            $path,
            ['Content-Type' => 'application/json', 'Accept' => 'application/json'],
            (string) json_encode($body),
        );
    }
}
