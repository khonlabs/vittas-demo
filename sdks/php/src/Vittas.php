<?php

declare(strict_types=1);

namespace Vittas\Laravel;

use Closure;
use Throwable;
use Vittas\Laravel\Internal\Core\Entry;
use Vittas\Laravel\Internal\Core\Layer;
use Vittas\Laravel\Internal\Core\Parentage;
use Vittas\Laravel\Internal\Core\Safely;
use Vittas\Laravel\Internal\Core\Step;
use Vittas\Laravel\Internal\Outgoing\HttpSteps;
use Vittas\Laravel\Internal\Send\Sdk;
use Vittas\Laravel\Internal\Work\Jobs;

/**
 * What an app can tell Vittas. The package measures a Laravel app without any of it.
 *
 * Everything here does nothing in an app without an API key, such as in its tests.
 */
final class Vittas
{
    /**
     * Measures work of the app, such as a method of a service.
     *
     * @template T
     *
     * @param  string  $name  such as `render the invoice`
     * @param  callable(): T  $work
     * @return T
     */
    public static function trace(string $name, callable $work): mixed
    {
        $step = Safely::run(static fn () => Step::start($name, Layer::Provider, 'service class', isLazy: true));
        try {
            $result = $work();
        } catch (Throwable $thrown) {
            Safely::run(static fn () => $step?->end($thrown));

            throw $thrown;
        }
        Safely::run(static fn () => $step?->end());

        return $result;
    }

    /**
     * Runs one background job that Laravel does not know, such as a message of a broker.
     *
     * @template T
     *
     * @param  string  $name  of the queue or the schedule, such as `receipts`
     * @param  callable(): T  $work
     * @param  array<string, string>  $headers  what `headers()` gave where the message was sent. With them,
     *                                          the job continues that trace.
     * @return T
     */
    public static function job(string $name, callable $work, array $headers = []): mixed
    {
        $sdk = Sdk::running();
        $jobs = $sdk === null ? null : new Jobs($sdk);
        $owner = new \stdClass;
        Safely::run(static fn () => $jobs?->begin(
            $owner,
            $name,
            'job',
            parent: Parentage::afterWaiting(
                $headers['traceparent'] ?? null,
                microtime(true) * 1000 - (float) ($headers['vittas-sent-at'] ?? 0),
            ),
            isMessage: true,
        ));
        $end = Safely::listener(static function (?Throwable $thrown) use ($jobs, $owner, $sdk): void {
            $jobs?->end($owner, $thrown);
            // Inside of other work, that one sends it
            Entry::current() === null && $sdk?->flushSometimes();
        });
        try {
            $result = $work();
        } catch (Throwable $thrown) {
            $end($thrown);

            throw $thrown;
        }
        $end(null);

        return $result;
    }

    /**
     * What a message has to carry so that whoever handles it continues this trace. Empty outside of a request or job.
     *
     * @return array<string, string>
     */
    public static function headers(): array
    {
        return Safely::run(static function (): array {
            $step = Entry::current()?->now();
            $step?->keep();

            return $step === null ? [] : [
                'traceparent' => Parentage::to($step),
                'vittas-sent-at' => (string) (int) (microtime(true) * 1000),
            ];
        }) ?? [];
    }

    /**
     * Says what went wrong, for code that catches an exception and answers by itself. Whether it counts as
     * a failure depends on the answer. What the app gives to `report()` is always one, when Laravel reports it.
     */
    public static function recordError(Throwable $thrown): void
    {
        Safely::run(static function () use ($thrown): void {
            $entry = Entry::current();
            if ($entry !== null) {
                $entry->now()->report($entry->failureOf($thrown));
            }
        });
    }

    /**
     * Measures the requests of a client of Guzzle that the app makes itself, as in
     * `$stack = HandlerStack::create(); $stack->push(Vittas::guzzle());`. The `Http` facade is measured already.
     */
    public static function guzzle(): Closure
    {
        return HttpSteps::middleware('Guzzle');
    }

    /** @param  string  $unit  such as `By` for bytes, or empty */
    public static function counter(string $name, string $unit = '', string $description = ''): Counter
    {
        return new Counter($name, $unit, $description);
    }

    /** @param  string  $unit  such as `ms`, or empty */
    public static function histogram(string $name, string $unit = '', string $description = ''): Histogram
    {
        return new Histogram($name, $unit, $description);
    }

    /**
     * Reads a value that goes up and down, such as the length of a queue, every 30 seconds.
     * Belongs in the method `boot()` of a service provider.
     *
     * @param  callable(): (int|float)  $read
     */
    public static function gauge(string $name, callable $read, string $unit = '', string $description = ''): void
    {
        Safely::run(static fn () => Sdk::running()?->instruments()
            ->whenMeasured($name, $unit, $description, $read(...)));
    }

    /** Sends everything that is waiting, which takes at most two seconds. Laravel does it after each request and job. */
    public static function flush(): void
    {
        Safely::run(static fn () => Sdk::running()?->flush());
    }
}
