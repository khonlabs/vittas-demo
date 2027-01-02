<?php

/* What few apps do, and what an SDK must not break. */

use App\Enums\Plan;
use App\Http\Controllers\ClosedController;
use App\Http\Middleware\AddHeader;
use App\Jobs\SendReceipt;
use App\Models\Order;
use GuzzleHttp\Promise\Utils;
use Illuminate\Database\QueryException;
use Illuminate\Http\Request;
use Illuminate\Mail\Message;
use Illuminate\Redis\Events\CommandExecuted;
use Illuminate\Support\Facades\Artisan;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Event;
use Illuminate\Support\Facades\Http;
use Illuminate\Support\Facades\Log;
use Illuminate\Support\Facades\Mail;
use Illuminate\Support\Facades\Queue;
use Illuminate\Support\Facades\Redis;
use Illuminate\Support\Facades\Route;
use OpenTelemetry\API\Trace\Span;
use OpenTelemetry\API\Trace\SpanContext;
use Vittas\Laravel\Vittas;

Route::get('/reconnect', function () {
    Order::count();
    foreach (range(1, 3) as $time) {
        DB::reconnect();
        Order::count();
    }

    return 'connected';
});
Route::get('/commit', fn () => DB::transaction(function (): string {
    DB::statement('pragma defer_foreign_keys = on');
    DB::table('items')->insert(['order_id' => 999_999, 'name' => 'lost']);

    return 'never';
}));
Route::get('/mail', function () {
    SendReceipt::dispatchSync('here');

    return 'sent';
});
Route::get('/queue-down', fn () => SendReceipt::dispatch('one')->onConnection('redis') && false);
Route::any('/method', fn () => 'any');
Route::get('/memory', function (): void {
    register_shutdown_function(function (): void {
        file_put_contents(storage_path('shutdown'), 'ran');
    });
    foreach (range(1, 500) as $time) {
        Order::count();
    }
    // Small pieces, so that nothing at all is left
    for ($rows = [], $row = 0; true; $row++) {
        $rows[$row >> 10][] = [$row];
    }
});
Route::get('/exit', function (): never {
    register_shutdown_function(function (): void {
        echo ' and goodbye';
    });
    echo 'bye';
    exit;
});
Route::get('/counter', function () {
    Vittas::counter('odd')->add(1, ['plan' => Plan::Free, 'tags' => ['a'], 'who' => new stdClass, 'none' => null]);

    return 'counted';
});
Route::get('/lines/{amount}', function (int $amount) {
    $before = memory_get_usage();
    for ($line = 0; $line < $amount; $line++) {
        Log::info(str_repeat('x', 4_000), ['line' => $line]);
    }

    return memory_get_usage() - $before;
});
Route::get('/rows/{amount}', function (int $amount) {
    $rows = array_map(static fn (int $id) => ['id' => $id, 'name' => "Customer {$id}"], range(1, $amount));
    memory_reset_peak_usage();
    $before = memory_get_usage();
    Log::info('Report', ['rows' => $rows]);

    return memory_get_peak_usage() - $before;
});
Route::get('/large/{amount}', function (int $amount) {
    $before = memory_get_usage();
    for ($number = 0; $number < $amount; $number++) {
        Log::info(str_repeat('x', 8_000), ['number' => $number, 'answer' => str_repeat('y', 12_000), 'page' => str_repeat('z', 12_000), 'last' => 1]);
        DB::select('select 1 as "'.str_repeat('x', 15_000).'"');
    }

    return memory_get_usage() - $before;
});
Route::get('/traceparent', fn (Request $request) => Http::withHeaders(['traceparent' => '00-11111111111111111111111111111111-2222222222222222-01'])
    ->get($request->query('base').'/own')->json('traceparent'));
Route::get('/own-opentelemetry/{keeps}/{what}', function (Request $request, int $keeps, string $what): ?string {
    $scope = Span::wrap(SpanContext::create(str_repeat('3', 32), str_repeat('4', 16), $keeps))->activate();
    try {
        return $what === 'call'
            ? Http::get($request->query('base').'/own')->json('traceparent')
            : (string) Queue::push(new SendReceipt('passes-on'));
    } finally {
        $scope->detach();
    }
});
Route::get('/late', fn () => 'late');
Route::get('/enum', fn () => Plan::from('ann@example.com'));
Route::get('/date', fn () => new DateTimeImmutable('born on 1990-01-02 at home'));
Route::get('/depth', fn () => count(debug_backtrace(DEBUG_BACKTRACE_IGNORE_ARGS)))->middleware([AddHeader::class]);
Route::get('/nested', fn () => Route::dispatch(Request::create('/api/health'))->getContent());
Route::get('/artisan', fn () => Artisan::call('hello'));
Route::get('/promises', function (Request $request) {
    $base = $request->query('base');
    $answers = Utils::unwrap(['a' => Http::async()->get("{$base}/a"), 'b' => Http::async()->get("{$base}/status/500")]);

    return array_map(fn ($answer) => $answer->status(), $answers);
});
Route::get('/fatal', function (): void {
    eval('interface A {} class B implements A { abstract function x(); }');
});
Route::get('/closed', [ClosedController::class, 'show']);
Route::get('/enum-queue', fn () => Queue::connection('sync')->push(new SendReceipt('one'), '', Plan::Free));
Route::get('/bulk', function (): string {
    Queue::bulk([new SendReceipt('one'), new SendReceipt('two')]);

    return 'sent';
});
Route::get('/rolled-back', function (): string {
    rescue(fn () => DB::transaction(function (): never {
        SendReceipt::dispatch('one')->afterCommit();
        throw new RuntimeException('No');
    }), report: false);

    return 'nothing sent';
});
Route::get('/mail-stopped', function (): string {
    Mail::raw('Hi', fn (Message $message) => $message->to('nobody@example.com'));

    return 'nothing sent';
});
Route::get('/mail-down', function (): string {
    config(['mail.mailers.down' => ['transport' => 'smtp', 'host' => '127.0.0.1', 'port' => 9]]);
    rescue(fn () => Mail::mailer('down')->raw('Hi', fn (Message $message) => $message->to('me@example.com')), report: false);

    return 'nothing sent';
});
Route::get('/other-database', function (): string {
    config(['database.connections.other' => config('database.connections.sqlite')]);
    rescue(fn () => DB::select('select * from nowhere'), report: false);
    usleep(50_000);
    DB::connection('other')->select('select 1');

    return 'found';
});
Route::get('/query-in-front', function (): string {
    $isInside = false;
    DB::beforeExecuting(function () use (&$isInside): void {
        if (! $isInside) {
            $isInside = true;
            DB::statement('pragma foreign_keys = on');
            $isInside = false;
        }
    });
    Order::count();

    return 'counted';
});
Route::get('/after-commit', function (): string {
    DB::transaction(function (): void {
        DB::transaction(function (): void {
            DB::afterCommit(function (): void {
                usleep(20_000);
                Order::count();
            });
        });
        DB::afterCommit(fn () => throw new RuntimeException('The email of the order was not sent'));
    });

    return 'never';
});
Route::get('/redis-listener/{asks}', function (string $asks): int {
    if ($asks === 'yes') {
        Redis::enableEvents();
    }
    $heard = 0;
    Event::listen(CommandExecuted::class, function () use (&$heard): void {
        $heard++;
    });
    Redis::connection()->listen(function () use (&$heard): void {
        $heard++;
    });
    Redis::set('user:12345', 'ann');

    return $heard;
});
Route::get('/pretend', fn () => count(DB::pretend(fn () => Order::query()->delete())));
Route::get('/logged-emails', function (): string {
    Log::error("No mail to ann@example.com: Duplicate entry 'Ann' for key 'name'", ['to' => 'ann@example.com']);
    Log::info('Mail to ann@example.com', ['to' => 'ann@example.com']);

    return 'logged';
});
Route::get('/logged-query', function (): string {
    try {
        DB::select('select * from nowhere where email = ?', ['ann@example.com']);
    } catch (QueryException $thrown) {
        Log::error($thrown);
        Log::error('It failed: '.$thrown->getMessage());
        Log::error('It failed', ['error' => $thrown, 'text' => $thrown->getMessage()]);
    }

    return 'logged';
});
Route::get('/query-with-comment', function (): string {
    DB::beforeExecuting(function (string &$query): void {
        $query .= ' /* shop */';
    });
    Order::count();

    return 'counted';
});
Route::get('/query-without-events', function (): string {
    DB::unsetEventDispatcher();
    Order::count();

    return 'counted';
});
Route::get('/taken', function () {
    rescue(fn () => DB::statement('insert into orders (id) select id from orders'), report: false);
    abort(422);
});
