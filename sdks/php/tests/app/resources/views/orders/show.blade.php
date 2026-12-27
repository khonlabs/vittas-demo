<h1>Order {{ $order->number }}</h1>
@foreach ($order->items as $item)
    @include('orders.item', ['item' => $item])
@endforeach
