<?php

namespace App\Console\Commands;

use App\Models\Order;
use Illuminate\Console\Command;
use RuntimeException;

class CloseOrders extends Command
{
    protected $signature = 'orders:close {how=well}';

    protected $description = 'Closes the orders of last month';

    public function handle(): int
    {
        Order::query()->count();

        return match ($this->argument('how')) {
            'throw' => throw new RuntimeException('The books are locked'),
            'fail' => self::FAILURE,
            default => self::SUCCESS,
        };
    }
}
