<?php

/* Answers that stay open, and some that only look like one. The first part takes 300 ms, and so does the rest. */

use Illuminate\Support\Facades\Log;
use Illuminate\Support\Facades\Route;

/** Sends what was written so far, in the way that Laravel does it. */
$send = static function (): void {
    if (ob_get_level() > 0) {
        ob_flush();
    }
    flush();
};
$parts = static function () use ($send): void {
    usleep(300_000);
    echo "data: 1\n\n";
    $send();
    usleep(300_000);
    Log::info('looked up the second part');
    echo "data: 2\n\n";
    $send();
};
$events = ['Content-Type' => 'text/event-stream', 'X-Accel-Buffering' => 'no'];

// A subscription that tells its caller at once that it is there
Route::get('/events', fn () => response()->stream(function () use ($send, $parts): void {
    $send();
    $parts();
}, headers: $events));
Route::post('/tools', fn () => response()->stream($parts, headers: $events));
Route::post('/words', fn () => response()->stream($parts, headers: ['Content-Type' => 'application/x-ndjson']));
Route::get('/framework', fn () => response()->eventStream(function (): iterable {
    usleep(300_000);
    yield 'first';
    usleep(300_000);
    yield 'second';
}));
Route::get('/without-laravel', function () use ($parts): never {
    header('Content-Type: text/event-stream');
    $parts();
    exit;
});
Route::get('/endless', fn () => response()->stream(function () use ($send): never {
    while (true) {
        echo ": still here\n\n";
        $send();
        usleep(20_000);
    }
}, headers: $events));
Route::get('/broken', fn () => response()->stream(function () use ($send): never {
    echo "data: 1\n\n";
    $send();

    throw new RuntimeException('The stream broke');
}, headers: $events));
Route::post('/nothing', fn () => response()->stream(function (): void {
    usleep(300_000);
}, headers: $events));
Route::match(['GET', 'POST'], '/order', fn () => ['id' => 1]);
Route::get('/export', fn () => response()->stream($parts, headers: ['Content-Type' => 'text/csv']));
