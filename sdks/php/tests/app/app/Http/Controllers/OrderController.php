<?php

namespace App\Http\Controllers;

use App\Http\Requests\StoreOrder;
use App\Models\Order;
use App\Services\OrderService;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\View\View;

class OrderController
{
    public function __construct(private readonly OrderService $orders) {}

    public function show(Order $order): JsonResponse
    {
        return response()->json(['id' => $order->id]);
    }

    public function store(StoreOrder $request): JsonResponse
    {
        return response()->json($this->orders->place($request->validated())->only('id', 'number'), 201);
    }

    public function pay(): never
    {
        $this->orders->charge();
    }

    public function page(Order $order): View
    {
        return view('orders.show', ['order' => $order]);
    }

    public function check(Request $request): JsonResponse
    {
        return response()->json($request->validate(['email' => ['required', 'email']]));
    }
}
