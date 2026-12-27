<?php

use App\Http\Controllers\OrderController;
use App\Http\Controllers\ShowHealth;
use App\Jobs\SendReceipt;
use App\Models\Order;
use GuzzleHttp\Client;
use GuzzleHttp\HandlerStack;
use Illuminate\Http\Client\Pool;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Http;
use Illuminate\Support\Facades\Log;
use Illuminate\Support\Facades\Queue;
use Illuminate\Support\Facades\Redis;
use Illuminate\Support\Facades\Route;
use Vitthas\Laravel\Vitthas;

Route::get('/health', ShowHealth::class);
Route::get('/orders/{order}', [OrderController::class, 'show'])->middleware(['timing', 'user:clerk']);
Route::post('/orders', [OrderController::class, 'store']);
Route::post('/orders/{order}/pay', [OrderController::class, 'pay']);
Route::post('/check', [OrderController::class, 'check']);
Route::get('/closure/{id}', fn (string $id) => ['id' => $id]);

Route::get('/query/{kind}', fn (string $kind) => match ($kind) {
    'values' => DB::select("select * from orders where number = 'secret-value' and amount > 41"),
    'broken' => DB::select('select * from nowhere'),
    'caught' => rescue(fn () => DB::select('select * from nowhere'), fn () => Order::count(), report: false),
    'taken' => DB::table('orders')->insert([
        ['number' => 'me@example.com', 'amount' => 1],
        ['number' => 'me@example.com', 'amount' => 1],
    ]),
    'unreachable' => DB::connection('mysql')->select('select 1'),
});

Route::get('/http/{kind}', function (Request $request, string $kind) {
    $base = $request->query('base');

    return match ($kind) {
        'ok' => Http::get("{$base}/users/12345?token=abc")->json(),
        'pool' => count(Http::pool(fn (Pool $pool) => [$pool->get("{$base}/a"), $pool->get("{$base}/b")])),
        'error' => Http::get("{$base}/status/503")->status(),
        'throw' => Http::get("{$base}/status/404")->throw()->json(),
        'down' => Http::get('http://127.0.0.1:9/')->json(),
    };
});

Route::get('/queue/{number}', function (string $number) {
    SendReceipt::dispatch($number);

    return 'queued';
});
Route::get('/queue-many', function () {
    DB::transaction(fn () => SendReceipt::dispatch('later')->afterCommit());
    Queue::bulk([new SendReceipt('one'), new SendReceipt('two')]);

    return 'queued';
});
Route::get('/sync', function () {
    SendReceipt::dispatchSync('here');

    return 'sent';
});

Route::get('/log', function () {
    Log::info('Paid with password=hunter2', ['order' => 5, 'apiKey' => 'k-1', 'user' => ['name' => 'Ann']]);
    Log::debug('not written');

    return 'logged';
});
Route::get('/report', function () {
    report(new RuntimeException('Said by the app'));

    return 'fine';
});
Route::get('/recorded/{status}', function (int $status) {
    Vitthas::recordError(new RuntimeException('Handled by the app'));

    return response('handled', $status);
});
Route::get('/metrics', function () {
    Vitthas::counter('orders.created', '{order}', 'Orders that were paid')->add(2, ['plan' => 'pro']);
    Vitthas::histogram('email.duration', 'ms')->record(84);
    Vitthas::histogram('email.duration', 'ms')->record(12);
    foreach ([5, 90, 20, 70, 40, 60] as $ms) {
        Vitthas::histogram('page.duration', 'ms')->record($ms);
    }

    return 'counted';
});
Route::get('/headers', fn () => Vitthas::headers());
Route::get('/guzzle', function (Request $request) {
    $stack = HandlerStack::create();
    $stack->push(Vitthas::guzzle());

    return (string) (new Client(['handler' => $stack]))->get($request->query('base').'/own')->getBody();
});
Route::get('/redis', function () {
    Redis::set('user:12345', 'ann');

    return Redis::get('user:12345');
});
Route::get('/after', function () {
    app()->terminating(function (): void {
        Order::count();
    });
    dispatch(fn () => throw new RuntimeException('After the answer'))->afterResponse();

    return 'done';
});
Route::get('/abort/{status}', fn (int $status) => abort($status, 'Because'));
Route::get('/exit', function (): never {
    echo 'bye';
    exit;
});
Route::get('/memory', fn () => str_repeat('x', 512 * 1024 * 1024));
Route::get('/undefined', fn () => undefined_function());
Route::get('/warning', fn (Request $request) => [][$request->path()]);
