<?php

namespace App\Services;

use App\Exceptions\OutOfStock;
use App\Models\Order;
use Illuminate\Support\Facades\DB;
use Vitthas\Laravel\Vitthas;

final class OrderService
{
    /** @param  array<string, mixed>  $input */
    public function place(array $input): Order
    {
        return Vitthas::trace('place the order', fn () => DB::transaction(function () use ($input) {
            if ($input['number'] === 'sold-out') {
                throw new OutOfStock('Only 3 left');
            }

            return Order::create(['number' => $input['number'], 'amount' => 5]);
        }));
    }

    public function charge(): never
    {
        usleep(2_000);

        throw new \LogicException('The card service gave no answer for token=abc123');
    }
}
