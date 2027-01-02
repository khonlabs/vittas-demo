<?php

declare(strict_types=1);

namespace Vittas\Laravel\Internal\Web;

use Illuminate\Contracts\Foundation\Application;
use Illuminate\Contracts\Http\Kernel as KernelContract;
use Illuminate\Foundation\Events\Terminating;
use Illuminate\Foundation\Http\Events\RequestHandled;
use Illuminate\Foundation\Http\Kernel;
use Illuminate\Http\Request;
use Illuminate\Routing\CallableDispatcher;
use Illuminate\Routing\Contracts\CallableDispatcher as CallableDispatcherContract;
use Illuminate\Routing\Contracts\ControllerDispatcher as ControllerDispatcherContract;
use Illuminate\Routing\ControllerDispatcher;
use Illuminate\Routing\Events\RouteMatched;
use Illuminate\Routing\Route;
use Symfony\Component\HttpFoundation\Exception\SuspiciousOperationException;
use Symfony\Component\HttpFoundation\Response;
use Throwable;
use Vittas\Laravel\Internal\Clean\Address;
use Vittas\Laravel\Internal\Core\Clock;
use Vittas\Laravel\Internal\Core\Entry;
use Vittas\Laravel\Internal\Core\Kind;
use Vittas\Laravel\Internal\Core\Layer;
use Vittas\Laravel\Internal\Core\Memory;
use Vittas\Laravel\Internal\Core\Names;
use Vittas\Laravel\Internal\Core\Outcome;
use Vittas\Laravel\Internal\Core\Parentage;
use Vittas\Laravel\Internal\Core\Safely;
use Vittas\Laravel\Internal\Core\Started;
use Vittas\Laravel\Internal\Core\Step;
use Vittas\Laravel\Internal\Send\Sdk;

/** Follows a request from its first moment until Laravel has sent the answer. */
final class RequestSteps
{
    /** The request that PHP works on. */
    private static ?self $running = null;

    private ?Response $response = null;

    private function __construct(
        private readonly Application $app,
        private readonly Request $request,
        private readonly Entry $entry,
        private readonly AnswerStart $start,
    ) {}

    /** Prepares what is the same for every request. */
    public static function watch(Application $app, Sdk $sdk): void
    {
        $names = new MiddlewareNames($sdk->settings);
        $app->extend(ControllerDispatcherContract::class, static fn (object $own, mixed $app) => $own::class === ControllerDispatcher::class
            ? new TracedControllerDispatcher($app)
            : $own);
        $app->extend(CallableDispatcherContract::class, static fn (object $own, mixed $app) => $own::class === CallableDispatcher::class
            ? new TracedCallableDispatcher($app)
            : $own);
        TracedEngine::watch($app);
        Started::then($app, static function () use ($app, $names): void {
            $events = $app->make('events');
            $events->listen(RouteMatched::class, static function (RouteMatched $event) use ($app, $names): void {
                $thrown = Safely::run(static fn () => MiddlewareSteps::watchRoute($app->make('router'), $event->route, $names));
                if ($thrown !== null) {
                    throw $thrown;
                }
            });
            $events->listen(RequestHandled::class, Safely::listener(
                static fn (RequestHandled $event) => self::$running?->handled($event->request, $event->response),
            ));
            $events->listen(Terminating::class, Safely::listener(static fn () => self::$running?->finish(isSent: true)));
        });
    }

    private static function watchKernel(Application $app, Sdk $sdk): void
    {
        $kernel = $app->make(KernelContract::class);
        if ($kernel instanceof Kernel) {
            MiddlewareSteps::watchGlobal($kernel, new MiddlewareNames($sdk->settings));
        }
    }

    /** Starts the only request of this process, which PHP began to work on before it started the app. */
    public static function beginOnly(Application $app, Sdk $sdk): void
    {
        $startedAt = $_SERVER['REQUEST_TIME_FLOAT'] ?? null;
        $startedAt = is_numeric($startedAt) ? Clock::fromSeconds((float) $startedAt) : null;
        self::start($app, $app->make('request'), $sdk, $startedAt);
        $boot = Step::start('boot the app', Layer::Request, 'service providers', isLazy: true, startedAt: $startedAt);
        Started::then($app, static function () use ($app, $sdk, $boot): void {
            $boot?->end();
            self::watchKernel($app, $sdk);
        });
        self::endWithProcess($sdk);
    }

    /**
     * Also runs after `exit`, after an error that PHP can't go on from, and when the caller has left. The second one
     * makes it the last of all, because functions of the app can still write a part of the answer.
     */
    public static function endWithProcess(Sdk $sdk): void
    {
        register_shutdown_function(static fn () => register_shutdown_function(Safely::listener(static function () use ($sdk): void {
            Memory::makeRoom();
            self::$running === null ? $sdk->flush() : self::end($sdk);
        })));
    }

    /** Starts one of many requests, in an app that is running already. */
    public static function begin(Application $app, Request $request, Sdk $sdk): void
    {
        self::start($app, $request, $sdk, null);
        self::watchKernel($app, $sdk);
    }

    /** @param  Throwable|null  $thrown  why the request has no answer */
    public static function end(Sdk $sdk, ?Throwable $thrown = null): void
    {
        $request = self::$running;
        self::$running = null;
        if ($request !== null) {
            if ($thrown !== null) {
                $request->entry->fail($thrown);
            }
            $request->finish(isSent: false);
            $sdk->endEntry($request->entry);
            self::closeAnswer();
            $sdk->flush();
        }
    }

    private static function start(Application $app, Request $request, Sdk $sdk, ?int $startedAt): void
    {
        $length = $request->headers->get('Content-Length');
        $isWithoutBody = in_array($request->getRealMethod(), ['GET', 'HEAD'], true);
        // A request remembers its path once someone asks, and the app can still change it
        $path = (clone $request)->getPathInfo();
        $attributes = [Names::METHOD => $request->getRealMethod(), Names::PATH => Address::shapeOf($path)];
        if (is_numeric($length) || $isWithoutBody) {
            $attributes[Names::REQUEST_SIZE] = (int) $length;
        }
        $entry = Entry::begin(
            $request->getRealMethod(),
            Layer::Request,
            'HTTP request',
            $attributes,
            Kind::Server,
            $sdk->outbox(),
            Parentage::from($request->headers->get('traceparent')),
            $startedAt,
        );
        self::$running = new self($app, $request, $entry, AnswerStart::watch());
    }

    private function handled(Request $request, Response $response): void
    {
        // An app can also send a request to itself
        if ($request === $this->request) {
            $this->response = $response;
            // Takes long for a stream, or for a caller with a slow connection
            Step::start('send the response', Layer::Request, 'HTTP response', isLazy: true);
        }
    }

    /** Laravel does this when it has sent the answer. After `exit`, the caller would wait until the SDK has sent its data. */
    private static function closeAnswer(): void
    {
        foreach (['fastcgi_finish_request', 'litespeed_finish_request'] as $close) {
            if (function_exists($close)) {
                $close();
            }
        }
    }

    /** @param  bool  $isSent  whether Laravel sent the whole answer, instead of something that stopped it */
    private function finish(bool $isSent): void
    {
        if ($this->entry->isDecided()) {
            return;
        }
        $at = Clock::now();
        // Octane has no other answer than the one of Laravel
        $status = $this->response?->getStatusCode() ?? ((int) http_response_code() ?: 500);
        // Nobody got an answer when the caller has left. One that stays open has no other end
        $hasLeft = ! $isSent && connection_aborted() === 1 && ! $this->start->isOpen($status);
        Safely::run(fn () => $this->describe($status, $hasLeft, $at));
        $this->entry->decide($hasLeft ? Outcome::Abandoned : Outcome::of($status), $at);
    }

    private function describe(int $status, bool $hasLeft, int $at): void
    {
        $method = $this->method();
        $route = $this->entry->isDescribed() ? null : $this->route($method, $status);
        if ($route !== null) {
            $this->entry->root->rename("{$method} {$route}");
        }
        $this->entry->root->describe([
            Names::METHOD => $method,
            Names::ROUTE => $route,
            Names::STATUS => $hasLeft ? null : $status,
            Names::RESPONSE_SIZE => $hasLeft ? null : $this->size($method),
            Names::ANSWERED => $this->start->answeredMs($this->entry->root, $method, $status, $at),
            ...$this->address(),
        ]);
    }

    /** What the app sees, such as `PUT` for a form that says so. */
    private function method(): string
    {
        try {
            return $this->request->getMethod();
        } catch (SuspiciousOperationException) {
            // The caller asked for a method that can't be one
            return $this->request->getRealMethod();
        }
    }

    /**
     * Known only now, because a middleware says which proxies can be trusted about it.
     *
     * @return array<string, string|int|null>
     */
    private function address(): array
    {
        try {
            $port = $this->request->getPort();
            $isUsual = $port === null || (int) $port === ($this->request->isSecure() ? 443 : 80);

            return [
                Names::SCHEME => $this->request->getScheme(),
                Names::SERVER => $this->request->getHost(),
                Names::PORT => $isUsual ? null : (int) $port,
            ];
        } catch (Throwable) {
            // Anyone can send a host that is not one
            return [];
        }
    }

    /** The pattern, such as `/orders/{id}`. Without it, every ID would become its own route. */
    private function route(string $method, int $status): ?string
    {
        $route = $this->request->route();
        // A fallback takes every address that no route has
        if ($status === 404 && ($route === null || $route->isFallback)) {
            return null;
        }
        if ($route === null || $method === 'OPTIONS') {
            $route = $status === 405 ? null : $this->findRoute($method);
        }

        return $route === null ? null : '/'.ltrim($route->uri(), '/');
    }

    /** Finds the route of a request that was answered before Laravel looked for one, such as by CORS. */
    private function findRoute(string $method): ?Route
    {
        $request = $this->request->duplicate();
        if ($method === 'OPTIONS') {
            $request->setMethod((string) $request->headers->get('Access-Control-Request-Method', 'GET'));
        }
        try {
            return $this->app->make('router')->getRoutes()->match($request);
        } catch (Throwable) {
            return null;
        }
    }

    /** Gives nothing for a stream, whose size nobody knows before its end. */
    private function size(string $method): ?int
    {
        // An answer to HEAD tells how long the body would be, and leaves it out
        if ($method === 'HEAD') {
            return 0;
        }
        $length = $this->response?->headers->get('Content-Length');
        if (is_numeric($length)) {
            return (int) $length;
        }
        $content = $this->response?->getContent();

        return is_string($content) ? strlen($content) : null;
    }
}
