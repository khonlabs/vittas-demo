<?php

namespace App\Services;

use App\Clients\UpstreamClient;
use App\Exceptions\OrderNotFound;
use App\Exceptions\OutOfStock;

class OrderService
{
    private const IN_STOCK = 10;

    public function __construct(private Pricing $pricing, private UpstreamClient $client) {}

    public function create(array $order): float
    {
        $total = $this->preview($order); //v1
        $total = $this->totalOf($order); //v2
        $this->reserve($order);

        return $total;
    }

    private function totalOf(array $order): float //v2
    { //v2
        $net = $this->preview($order); //v2

        return $net + $this->pricing->vat($net); //v2
    } //v2

    public function preview(array $order): float
    {
        $total = $order['price'] * $order['quantity'];

        return empty($order['coupon']) ? $total : $this->pricing->applyCoupon($total, $order['coupon']);
    }

    private function reserve(array $order): void
    {
        if ($order['quantity'] > self::IN_STOCK) {
            throw new OutOfStock('Only '.self::IN_STOCK." left of {$order['sku']}");
        }
    }

    public function find(string $id): array
    {
        throw new OrderNotFound("Order {$id} not found");
    }

    public function cancel(string $id): void
    {
        $this->find($id);
    }

    public function ship(string $id, string $state): void
    {
        if ($state !== 'paid') {
            throw new \LogicException("Cannot ship an order that is {$state}");
        }
    }

    public function track(string $status): array
    {
        return $this->client->getJson(getenv('UPSTREAM_URL')."/{$status}");
    }
}
