<?php

use App\Models\Order;
use Illuminate\Support\Facades\Artisan;
use Illuminate\Support\Facades\Http;
use Illuminate\Support\Facades\Log;
use Illuminate\Support\Facades\Schedule;
use Vittas\Laravel\Vittas;

Artisan::command('hello', fn () => $this->comment('Hello'));

// Listens for messages of a broker, which carry what `Vittas::headers()` gave
Artisan::command('receipts:listen {trace}', function (string $trace): void {
    foreach (['one', 'two'] as $receipt) {
        Vittas::job('receipts', fn () => Order::count(), ['traceparent' => $trace, 'vittas-sent-at' => (string) (microtime(true) * 1000)]);
    }
});
Artisan::command('orders:audit', fn () => Artisan::call('orders:close', ['how' => 'fail']) && false);
// A broker that has no more messages, until someone stops the command
Artisan::command('receipts:wait', function (): void {
    foreach (range(1, 2) as $receipt) {
        Vittas::job('late receipt', fn () => usleep(1_050_000));
    }
    posix_kill(getmypid(), SIGKILL);
});
Artisan::command('receipts:work', fn () => $this->call('queue:work', ['--stop-when-empty' => true, '--sleep' => 0]));
Artisan::command('sync:many {amount}', function (int $amount): void {
    foreach (range(1, $amount) as $row) {
        Order::whereKey($row)->exists();
    }
});
// Goes on when the other service does not answer, and says how much memory it holds at half time and at the end
Artisan::command('sync:failing {amount}', function (int $amount): void {
    foreach (range(1, $amount) as $row) {
        rescue(fn () => Http::get('http://127.0.0.1:9/rates'), report: false);
        if ($row % intdiv($amount, 2) === 0) {
            // What waits to be sent takes a different amount of memory each time
            Vittas::flush();
            gc_collect_cycles();
            $this->line('Holds '.memory_get_usage());
        }
    }
});
// Does its work in copies of the process
Artisan::command('sync:forks', function (): void {
    Order::count();
    Vittas::counter('forks.started')->add(1);
    foreach (['one', 'two'] as $part) {
        $child = pcntl_fork();
        if ($child === 0) {
            Log::info("Part {$part}");
            Vittas::job('part', fn () => Order::count());
            exit(0);
        }
        pcntl_waitpid($child, $status);
    }
});

Schedule::call(fn () => usleep(100))->name('clean up')->everyMinute();
Schedule::call(fn () => throw new RuntimeException('The report is empty'))->name('nightly report')->everyMinute();
Schedule::command('orders:close', ['well'])->everyMinute();
Schedule::exec('true --password=secret')->everyMinute();
