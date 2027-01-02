<?php

use App\Http\Controllers\ShopController;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Route;

Route::get('/version', [ShopController::class, 'version']); //v2
Route::get('/health', function () {
    foreach ([
        'CREATE TABLE IF NOT EXISTS php_users (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), email text UNIQUE)',
        'CREATE TABLE IF NOT EXISTS php_customers (id uuid PRIMARY KEY, email text)',
        'CREATE TABLE IF NOT EXISTS php_profiles (id uuid PRIMARY KEY, name text)',
        'CREATE TABLE IF NOT EXISTS php_invoices (id uuid PRIMARY KEY, total int)',
        'CREATE TABLE IF NOT EXISTS php_deposits (amount numeric(8, 2))',
    ] as $query) DB::statement($query);

    return 'ok';
});
Route::controller(ShopController::class)->group(function () {
    Route::post('/orders', 'createOrder');
    Route::post('/cart/preview', 'preview');
    Route::post('/installments', 'installments');
    Route::get('/orders/{id}', 'findOrder');
    Route::post('/orders/{id}/cancel', 'cancelOrder');
    Route::post('/orders/{id}/ship', 'shipOrder');
    Route::get('/orders/{id}/tracking', 'track');
    Route::post('/users', 'createUser');
    Route::get('/users/{id}', 'findUser');
    Route::get('/users/{id}/coupons', 'coupons');
    Route::post('/settings', 'settings');
    Route::get('/stock', 'stock');
    Route::get('/recommendations', 'recommendations');
    Route::get('/home', 'home');
    Route::get('/images/{name}', 'image');
    Route::get('/accounts/{id}/page', 'page');
    Route::get('/slow', 'slow');
    Route::post('/transfers', 'transfer');
    Route::post('/transfers/schedule', 'schedule');
    Route::get('/fee/{currency}', 'fee');
    Route::get('/quote/{room}', 'quote');
    Route::get('/compare/{room}', 'compare');
    Route::post('/move', 'move');
    Route::get('/limit/{phone}', 'limit');
    Route::get('/profile/{id}', 'profile');
    Route::get('/invoices/{id}', 'invoice');
    Route::get('/customers/{id}', 'customer');
    Route::get('/export/csv', 'exportCsv');
    Route::get('/export/pdf', 'exportPdf');
    Route::get('/average', 'average');
    Route::post('/deposit', 'deposit');
    Route::get('/notify/{id}', 'notify');
    Route::get('/receipt/{id}', 'receipt');
    Route::get('/time', 'time');
    Route::get('/expiry/{text}', 'expiry');
});
// Two closures without a name
Route::get('/me/wishlist', fn (Request $request) => ['owner' => $request->attributes->get('session')->user, 'items' => []]);
Route::get('/me/reviews', fn (Request $request) => ['author' => $request->attributes->get('session')->user, 'reviews' => []]);
