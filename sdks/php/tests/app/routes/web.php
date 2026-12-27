<?php

use App\Http\Controllers\OrderController;
use Illuminate\Support\Facades\Route;

Route::get('/orders/{order}', [OrderController::class, 'page']);
Route::view('/broken', 'broken');
Route::view('/cart', 'cart');
Route::redirect('/old', '/new');
Route::get('/file', fn () => response()->file(public_path('index.php')));
Route::get('/stream', fn () => response()->stream(function (): void {
    echo 'one';
    ob_get_level() > 0 && ob_flush();
    flush();
    usleep(5_000);
    echo 'two';
}));
Route::get('/stream-broken', fn () => response()->stream(function (): never {
    echo 'one';

    throw new RuntimeException('The stream broke');
}));
Route::any('/any', fn () => response('any'));
