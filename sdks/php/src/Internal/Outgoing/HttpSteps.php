<?php

declare(strict_types=1);

namespace Vitthas\Laravel\Internal\Outgoing;

use Closure;
use GuzzleHttp\Promise\Create;
use GuzzleHttp\Promise\PromiseInterface;
use Illuminate\Contracts\Foundation\Application;
use Illuminate\Http\Client\Factory;
use Psr\Http\Message\RequestInterface;
use Psr\Http\Message\ResponseInterface;
use Throwable;
use Vitthas\Laravel\Internal\Clean\Address;
use Vitthas\Laravel\Internal\Core\Kind;
use Vitthas\Laravel\Internal\Core\Layer;
use Vitthas\Laravel\Internal\Core\Names;
use Vitthas\Laravel\Internal\Core\Parentage;
use Vitthas\Laravel\Internal\Core\Safely;
use Vitthas\Laravel\Internal\Core\Step;

/** Requests that the app sends to other services, which can continue the trace. */
final class HttpSteps
{
    public static function watch(Application $app): void
    {
        $app->afterResolving(Factory::class, static function (Factory $http): void {
            $http->globalMiddleware(self::middleware('Http facade'));
        });
    }

    /**
     * A middleware for the client of Guzzle, which the `Http` facade uses as well.
     *
     * @return Closure(callable): Closure
     */
    public static function middleware(string $client): Closure
    {
        return static fn (callable $send) => static function (RequestInterface $request, array $options) use ($send, $client): PromiseInterface {
            $step = Safely::run(static fn () => self::start($request, $client));
            if ($step === null) {
                return $send($request, $options);
            }
            $request = Safely::run(static fn () => $request->withHeader('traceparent', Parentage::to($step))) ?? $request;
            try {
                $answer = $send($request, $options);
            } catch (Throwable $thrown) {
                Safely::run(static fn () => $step->end($thrown));

                throw $thrown;
            }

            return $answer->then(
                static function (mixed $response) use ($step): mixed {
                    Safely::run(static fn () => self::answered($step, $response));

                    return $response;
                },
                static function (mixed $reason) use ($step): PromiseInterface {
                    Safely::run(static fn () => $step->end($reason instanceof Throwable ? $reason : null));

                    return Create::rejectionFor($reason);
                },
            );
        };
    }

    private static function start(RequestInterface $request, string $client): ?Step
    {
        $method = $request->getMethod();
        $address = Address::of((string) $request->getUri());
        if ($address === null) {
            return null;
        }
        $attributes = [Names::METHOD => $method, Names::URL => $address->url, Names::SERVER => $address->host];
        if ($address->port !== null) {
            $attributes[Names::PORT] = $address->port;
        }

        // Several requests can be on their way at once, so none of them is what runs now
        return Step::start(
            "{$method} {$address->target}",
            Layer::External,
            $client,
            $attributes,
            Kind::Client,
            isAside: true,
        );
    }

    private static function answered(Step $step, mixed $response): void
    {
        if ($response instanceof ResponseInterface) {
            $status = $response->getStatusCode();
            $step->describe([Names::STATUS => $status]);
            if ($status >= 400) {
                $step->describe([Names::ERROR_TYPE => (string) $status]);
                $step->markFailed();
            }
        }
        $step->end();
    }
}
