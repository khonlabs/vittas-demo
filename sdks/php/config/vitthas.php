<?php

/*
 * The variables of the Connect page are enough, so most apps never need this file. To change something
 * in code, copy it into your app with `php artisan vendor:publish --tag=vitthas-config`.
 *
 * Laravel reads `.env` only until you run `php artisan config:cache`, so the variables are read here.
 */

return [

    // The address of the receiver, such as http://localhost:4318
    'endpoint' => env('OTEL_EXPORTER_OTLP_ENDPOINT', env('OTEL_EXPORTER_OTLP_TRACES_ENDPOINT')),

    // The key of the project. Without it, it is `x-vitthas-key` in the headers below.
    'api_key' => null,
    'headers' => env('OTEL_EXPORTER_OTLP_HEADERS', env('OTEL_EXPORTER_OTLP_TRACES_HEADERS')),

    // The name of the service. Without it, it is the name in config/app.php.
    'service' => env('OTEL_SERVICE_NAME'),

    // Such as `production`. Without it, it is APP_ENV.
    'environment' => null,

    // Compared before and after each deploy. Without it, it is the commit or an ID made from your code.
    'version' => null,

    // What else your app says about itself, as in `service.version=1.2.0,team=shop`
    'attributes' => env('OTEL_RESOURCE_ATTRIBUTES'),

    // Where a host tells which commit it runs: Coolify, Railway, Render and Heroku
    'commit' => env('SOURCE_COMMIT', env('RAILWAY_GIT_COMMIT_SHA', env(
        'RENDER_GIT_COMMIT',
        env('HEROKU_BUILD_COMMIT', env('HEROKU_SLUG_COMMIT')),
    ))),

    // Turns everything off
    'disabled' => env('OTEL_SDK_DISABLED', false),

    'logs' => env('OTEL_LOGS_EXPORTER') !== 'none',

    'metrics' => env('OTEL_METRICS_EXPORTER') !== 'none',

    // What a middleware is when its name does not tell, such as ['TenantFilter' => 'guard'].
    // The layers are middleware, guard, pipe, handler and provider.
    'layers' => [],

];
