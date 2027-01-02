<?php

namespace App\Services;

use App\Exceptions\InsufficientFunds;
use Illuminate\Support\Facades\DB;

class BillingService
{
    public function refund(): void {} //v2

    private function debit(int $balance, int $amount): void
    {
        if ($amount > $balance) {
            throw new InsufficientFunds("Balance {$balance} is less than {$amount}");
        }
    }

    public function transfer(int $balance, int $amount): void
    {
        $this->debit($balance, $amount);
    }

    public function schedule(int $balance, int $amount): void
    {
        $this->debit($balance, $amount);
    }

    public function limit(string $phone): void
    {
        throw new \RuntimeException("Daily limit reached for {$phone}");
    }

    public function invoice(string $id): int
    {
        return DB::table('php_invoices')->where('id', $id)->sole()->total;
    }

    public function average(array $amounts): float
    {
        return array_sum($amounts) / count($amounts);
    }

    public function deposit(int $amount): void
    {
        DB::table('php_deposits')->insert(['amount' => $amount]);
    }

    public function notify(string $id): void
    {
        $attempts = 3;
        throw new \RuntimeException("Gave up after {$attempts} attempts: mailbox of user {$id} is full");
    }

    public function receipt(array $values): float
    {
        return $values['rate'] * ['a'];
    }
}
