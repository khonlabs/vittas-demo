<?php

use App\Http\Controllers\OrderController;
use App\Http\Middleware\RequireUser;
use Illuminate\Support\Facades\Route;

Route::get('/orders/{id}', [OrderController::class, 'show'])->middleware(RequireUser::class);
