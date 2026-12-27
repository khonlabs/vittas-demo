<?php

namespace App\Livewire;

use App\Models\Order;
use Illuminate\Contracts\View\View;
use Livewire\Component;
use RuntimeException;

class Cart extends Component
{
    public int $orders = 0;

    public function checkout(): void
    {
        $this->orders = Order::count();
    }

    public function explode(): never
    {
        throw new RuntimeException('The cart is on fire');
    }

    public function render(): View
    {
        return view('livewire.cart');
    }
}
