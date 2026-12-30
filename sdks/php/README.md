# Vittas for Laravel

Sends every step of a [Laravel](https://laravel.com) 12 or 13 app to Vittas: middleware, form requests, controllers, services, database queries, views, jobs, commands and outgoing requests. Also sends its logs and metrics. Needs PHP 8.2 or later. Works with PHP-FPM, Octane and `php artisan serve`.

Add the package, and your code stays as it is. The SDK reads the address and API key from the variables of the Connect page in your `.env`. When something is missing, it says so once in the log of PHP, and your app runs as usual.

## Install

Your Vittas server is the repository of the package:

```sh
composer config repositories.vittas composer http://localhost:4318/sdk/composer
composer config secure-http false # only for an address without HTTPS
composer require vittas/laravel
```

The Connect page fills in the right address. While you build an image, `localhost` is the image itself, so use `host.docker.internal` there.

Laravel keeps your settings and your code in memory in two places, so tell it about the change:

```sh
php artisan config:cache   # when you cache your settings
php artisan queue:restart  # when you run queue workers, and octane:reload with Octane
```

## Measure your services

PHP cannot put anything around the methods of your own classes, except with an extension. Install the one of [OpenTelemetry](https://opentelemetry.io/docs/zero-code/php/), and every public method of a class that Laravel makes for you, such as `OrderService`, is a step. Nothing else changes, also for `final` classes.

```sh
pecl install opentelemetry                 # then add extension=opentelemetry to php.ini
install-php-extensions opentelemetry       # in an image with docker-php-extension-installer
```

Without it, name the work yourself where it matters:

```php
use Vittas\Laravel\Vittas;

$total = Vittas::trace('add up the order', fn () => $this->add($order));
```

## Settings

The variables of the Connect page are enough. To change something in code, copy the settings into your app with `php artisan vendor:publish --tag=vittas-config`, which makes `config/vittas.php`:

| Setting | In place of | What it does |
| --- | --- | --- |
| `endpoint` | `OTEL_EXPORTER_OTLP_ENDPOINT` | The address of the receiver |
| `api_key` | `OTEL_EXPORTER_OTLP_HEADERS` | The key of the project |
| `service` | `OTEL_SERVICE_NAME` | The name of the service. Without both, it is the one in `config/app.php` |
| `version` | `OTEL_RESOURCE_ATTRIBUTES` | See [the version of your app](#the-version-of-your-app) |
| `environment` | `OTEL_RESOURCE_ATTRIBUTES` | Without both, it is `APP_ENV` |
| `logs` | `OTEL_LOGS_EXPORTER=none` | `false` sends no logs |
| `metrics` | `OTEL_METRICS_EXPORTER=none` | `false` sends no metrics |
| `layers` | | Says what a middleware is, see below |
| `disabled` | `OTEL_SDK_DISABLED=true` | Turns everything off |

A name such as `RequireUser` or `EnsureTokenIsValid` says that a middleware is a guard. When the guess is wrong, say it yourself with `'layers' => ['TenantFilter' => 'guard']`. The layers are `middleware`, `guard`, `pipe`, `handler` and `provider`.

The SDK stays off while your tests run.

## More than HTTP

| What | What you see |
| --- | --- |
| Jobs, queued listeners, mails and notifications | A trace for every attempt. It continues the trace of the request that sent it |
| `php artisan schedule:run` and `schedule:work` | A trace for every run |
| Your own Artisan commands | A trace for every run |
| Livewire | Every click is its own route, such as `livewire:cart.checkout`, with a step for each component |
| GraphQL with Lighthouse | Every operation is its own route, such as `QUERY Feed` |
| Work after the answer, such as `dispatch()->afterResponse()` and `defer()` | Steps in the request that started it, which does not get longer |
| `Http`, also with `Http::pool()` | A step for every request. The other service continues the trace |

A job that waited longer than a minute gets its own trace. The time and errors of a job count for the job alone, not for the request that sent it.

When a form request or `$request->validate()` rejects a request, the step says which fields were wrong and which rules they broke, such as `items.*.amount: min`. What the caller sent never leaves the app.

## What the package cannot find by itself

```php
use Vittas\Laravel\Vittas;

// A client that does not come from the Http facade
$stack = HandlerStack::create();
$stack->push(Vittas::guzzle());

// Messages that do not come from a queue of Laravel
Vittas::job('receipts', fn () => $this->send($message), $message->headers);

// An exception that your code catches and answers by itself
catch (PaymentFailed $e) {
    Vittas::recordError($e);
    return response('Try again later', 502);
}
```

A job from such a queue continues the trace of the request that sent it when the message carries `Vittas::headers()`. What you give to `report()` counts as an error already, except when the exception has a method `report()` or your app ends its reporting with `stop()`. Then Laravel tells nobody else, so call `Vittas::recordError()` as well.

A command that listens for something and never ends is one trace, which stops growing after 4,096 steps. Put each message that it handles into `Vittas::job()`, and also what a process does that your command starts with `pcntl_fork()`.

## Logs

What your app writes with `Log`, `logger()` or a channel shows up in Vittas, at the step of the request that wrote it. Your files look the same as before. Lines that your settings leave out are not sent either. What goes to `error_log()` or `echo` is no log.

## Metrics

The memory and processor use of your app are sent every 30 seconds, and how long PHP took to free memory since PHP 8.3. With PHP-FPM you also see how many processes are busy and how many requests wait for one, from PHP 8.4.28 and 8.5.13 on. Older versions can crash when they are asked for it, so the SDK doesn't. Add your own numbers to them:

```php
Vittas::counter('orders.created', '{order}')->add(1, ['plan' => 'pro']);
Vittas::histogram('email.duration', 'ms')->record(84);

// In boot() of a service provider
Vittas::gauge('queue.length', fn () => Queue::size());
```

What you send with a number, such as `plan`, splits it into one line for each value. Use only what has a few possible values, never the ID of a user or an order.

## The version of your app

Vittas compares requests before and after each deploy, so it has to know when the code is new. The SDK finds out by itself: the version is the commit that Coolify, Railway, Render or Heroku deployed, the one that git has checked out on your server, or the one that Deployer wrote down. Without a commit it is an ID made from your code and `composer.lock`, such as `build a1b2c3d`.

This works in a container or with `APP_ENV=production`, so what you change on your own machine is not a deploy. To name a version yourself, set `OTEL_RESOURCE_ATTRIBUTES=service.version=...` with every deploy.

## Databases it sees by itself

Everything that goes through Eloquent, the query builder or `DB`, for PostgreSQL, MySQL, MariaDB, SQLite and SQL Server. Opening the connection has a step of its own, because PHP does it again for every request. Redis with `phpredis` and `predis`. Time in other databases shows up in the step that calls them.

## When your app crashes

What PHP cannot go on from, such as a request that needs more memory than it may have, is sent with the steps before it. So is a job that takes longer than its `timeout`. Nothing is sent when the process is killed from outside.

## What it costs

A request has its answer before anything is sent. Until then the SDK takes about 0.4 ms for a short request and 2 ms for one with a guard, Redis and three queries, on the machine where that one took 22 ms. Sending keeps the process of PHP busy for about 1 ms more, and at most two seconds when Vittas does not answer. Then, and when it takes longer than a second, only one request in a while tries again, and the data of the others is left out.

This needs PHP-FPM, FrankenPHP, LiteSpeed or Octane, which can end an answer before the work is done. With Apache's `mod_php` and `php artisan serve`, the caller waits for the sending too.

A worker of a queue sends between its jobs, so sending never uses up the `timeout` of a job. A long job shows up when it has ended.

## What it does not measure

- **An app with its own OpenTelemetry.** The SDK does not use it and leaves it as it is. When yours also sends to Vittas, each request is there twice, so send only one of them there
- Methods of your own classes without [the extension](#measure-your-services)
- Handlers of exceptions in `bootstrap/app.php`. The exception itself is there
- Resolvers of Lighthouse, except as methods of your classes with the extension
- Ticks and concurrent tasks of Octane, and messages of Laravel Reverb
- MongoDB, and queries over a connection of PDO that your code opened itself
- The type of an exception of the database that your code catches. The step only says that the query failed
- Queries of a connection without events, such as after `DB::unsetEventDispatcher()`, and connecting to a Redis that does not answer

## What changes in your app

Nothing that a caller or your code can see, with two exceptions. Laravel's events for Redis are on, so a listener for `*` gets those too. It must not use Redis itself, or it would call itself again and again. And the stack is about two functions deeper for each middleware.

## Data it never collects

Bodies, headers, query strings, values in SQL and Redis keys never leave the app, unless your app writes them to its log. Neither does who gets an email, or what it says. Databases repeat values in their errors, such as an email that is already taken. Those become `?`. IDs, keys and email addresses in a path become `:id`.

A log is sent the way your app wrote it. Values that are named like a password, token, cookie or key are replaced with `[Redacted]`, but the SDK cannot recognize other private data. An email address in an error, or in a line at level `error` and above, is always a `?`, also one that you wrote yourself, such as `Contact ?`, because the SDK cannot tell it from one of a customer. The query that Laravel puts into the message of an exception is left out, because it has the values in it.
