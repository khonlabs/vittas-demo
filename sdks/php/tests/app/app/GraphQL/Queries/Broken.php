<?php

namespace App\GraphQL\Queries;

use App\Services\OrderService;

class Broken
{
    public function __construct(private readonly OrderService $orders) {}

    public function __invoke(): int
    {
        $this->orders->charge();
    }
}
