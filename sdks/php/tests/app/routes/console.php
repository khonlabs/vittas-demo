<?php

use App\Models\Order;
use Illuminate\Support\Facades\Artisan;
use Illuminate\Support\Facades\Schedule;
use Vittas\Laravel\Vittas;

Artisan::command('hello', fn () => $this->comment('Hello'));

// Listens for messages of a broker, which carry what `Vittas::headers()` gave
Artisan::command('receipts:listen {trace}', function (string $trace): void {
    foreach (['one', 'two'] as $receipt) {
        Vittas::job('receipts', fn () => Order::count(), ['traceparent' => $trace, 'vittas-sent-at' => (string) (microtime(true) * 1000)]);
    }
});
Artisan::command('receipts:work', fn () => $this->call('queue:work', ['--stop-when-empty' => true, '--sleep' => 0]));
Artisan::command('sync:many {amount}', function (int $amount): void {
    foreach (range(1, $amount) as $row) {
        Order::whereKey($row)->exists();
    }
});

Schedule::call(fn () => usleep(100))->name('clean up')->everyMinute();
Schedule::call(fn () => throw new RuntimeException('The report is empty'))->name('nightly report')->everyMinute();
Schedule::command('orders:close', ['well'])->everyMinute();
Schedule::exec('true --password=secret')->everyMinute();
