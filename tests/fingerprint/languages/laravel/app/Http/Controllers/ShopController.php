<?php

namespace App\Http\Controllers;

use App\Repositories\UserRepository;
use App\Services\BillingService;
use App\Services\CatalogService;
use App\Services\OrderService;
use App\Services\Pricing;
use Illuminate\Http\Request;

class ShopController
{
    public function __construct(private OrderService $orders, private Pricing $pricing, private UserRepository $users, private CatalogService $catalog, private BillingService $billing) {}

    public function version() { return '2'; } //v2

    public function createOrder(Request $request) { return ['total' => $this->orders->create($request->all())]; }

    public function preview(Request $request) { return ['total' => $this->orders->preview($request->all())]; }

    public function installments(Request $request) { return ['digits' => $this->pricing->installment($request->input('months'))]; }

    public function findOrder(string $id) { return $this->orders->find($id); }

    public function cancelOrder(string $id) { $this->orders->cancel($id); }

    public function shipOrder(Request $request, string $id) { $this->orders->ship($id, $request->input('state')); }

    public function track(Request $request, string $id) { return $this->orders->track($request->query('status')); }

    public function createUser(Request $request) { $this->users->create($request->input('email')); }

    public function findUser(string $id) { return $this->users->find($id); }

    public function coupons(string $id) { return $this->users->coupons($id); }

    public function settings(Request $request) { return $this->users->settings($request->input('raw')); }

    public function stock(Request $request) { return $this->catalog->stock($request->query('status')); }

    public function recommendations() { return $this->catalog->recommend(); }

    public function home() { return ['recommended' => $this->catalog->recommend()]; }

    public function image(string $name) { return $this->catalog->image($name); }

    public function page(string $id) { return ['page' => $this->catalog->page($id)]; }

    public function slow() { return $this->catalog->partner(); }

    public function transfer(Request $request) { $this->billing->transfer($request->input('balance'), $request->input('amount')); }

    public function schedule(Request $request) { $this->billing->schedule($request->input('balance'), $request->input('amount')); }

    public function fee(string $currency) { return ['fee' => $this->pricing->fee($currency)]; }

    public function quote(string $room) { return ['rate' => $this->catalog->rate($room)]; }

    public function compare(string $room) { return ['rate' => $this->catalog->compare($room)]; }

    public function move(Request $request) { return ['price' => $this->catalog->move($request->input('roomId'), $request->input('guestId'))]; }

    public function limit(string $phone) { $this->billing->limit($phone); }

    public function profile(string $id) { return $this->users->profile($id); }

    public function invoice(string $id) { return ['total' => $this->billing->invoice($id)]; }

    public function customer(string $id) { return $this->users->customer($id); }

    public function exportCsv() { $this->catalog->exportCsv(); }

    public function exportPdf() { $this->catalog->exportPdf(); }

    public function average() { return ['average' => $this->billing->average([])]; }

    public function deposit(Request $request) { $this->billing->deposit($request->input('amount')); }

    public function notify(string $id) { $this->billing->notify($id); }

    public function receipt(string $id) { return ['total' => $this->billing->receipt(['rate' => $id])]; }

    public function time(Request $request) { return $this->catalog->time($request->query('zone')); }

    public function expiry(string $text) { return $this->catalog->expiry($text); }
}
