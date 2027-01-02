<?php

use App\Exceptions\OutOfStock;
use App\Http\Middleware\AddTiming;
use App\Http\Middleware\Maintenance;
use App\Http\Middleware\RequireUser;
use App\Providers\AppServiceProvider;
use Illuminate\Foundation\Application;
use Illuminate\Foundation\Configuration\Exceptions;
use Illuminate\Foundation\Configuration\Middleware;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\Route;
use Vittas\Laravel\VittasServiceProvider;

// The same app runs without the SDK too, to compare what it answers
$isMeasured = getenv('WITHOUT_SDK') === false;

return Application::configure(basePath: dirname(__DIR__))
    ->withProviders([...($isMeasured ? [VittasServiceProvider::class] : []), AppServiceProvider::class], withBootstrapProviders: false)
    ->withRouting(
        web: __DIR__.'/../routes/web.php',
        api: __DIR__.'/../routes/api.php',
        commands: __DIR__.'/../routes/console.php',
        then: function (): void {
            Route::middleware('api')->prefix('edge')->group(__DIR__.'/../routes/edge.php');
            Route::middleware('api')->prefix('open')->group(__DIR__.'/../routes/open.php');
        },
    )
    ->withCommands([__DIR__.'/../app/Console/Commands'])
    ->withMiddleware(function (Middleware $middleware): void {
        $middleware->append(Maintenance::class);
        $middleware->alias(['user' => RequireUser::class, 'timing' => AddTiming::class]);
        $middleware->validateCsrfTokens(except: ['*']);
    })
    ->withExceptions(function (Exceptions $exceptions): void {
        $exceptions->shouldRenderJsonWhen(fn (Request $request) => $request->is('api/*'));
        $exceptions->render(fn (OutOfStock $thrown) => response()->json(['message' => $thrown->getMessage()], 409));
    })
    ->create();
