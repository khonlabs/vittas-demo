<?php

namespace App\Jobs;

use App\Mail\Receipt;
use Illuminate\Contracts\Queue\ShouldQueue;
use Illuminate\Foundation\Queue\Queueable;
use Illuminate\Support\Facades\Mail;
use RuntimeException;
use Vittas\Laravel\Vittas;

class SendReceipt implements ShouldQueue
{
    use Queueable;

    public int $timeout = 2;

    public function __construct(public string $number) {}

    public function handle(): void
    {
        match ($this->number) {
            'broken' => throw new RuntimeException('The printer is on fire'),
            'given-up' => $this->fail(new RuntimeException('Nobody wants this receipt')),
            'slow' => sleep(10),
            'twice' => self::dispatch('fine'),
            'passes-on' => file_put_contents(storage_path('traceparent'), Vittas::headers()['traceparent']),
            'nap' => usleep(1_000_000),
            default => Mail::to('me@example.com')->send(new Receipt),
        };
    }
}
