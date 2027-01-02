<?php

namespace App\Services;

class Pricing
{
    private const FEES = ['THB' => 0, 'EUR' => 0.02];

    private const STEPS = [3, 6, 12];

    private const VAT = 0.07; //v2

    public function vat(float $total): float //v2
    { //v2
        return $total * self::VAT; //v2
    } //v2

    public function applyCoupon(float $total, string $code): float
    {
        $coupon = ['WELCOME' => (object) ['rate' => 0.1]][$code] ?? null;

        return $total * (1 - $coupon->rate);
    }

    public function fee(string $currency): float
    {
        if (! isset(self::FEES[$currency])) {
            throw new \InvalidArgumentException("Unsupported currency {$currency}");
        }

        return self::FEES[$currency];
    }

    public function installment(int $months): int
    {
        $digits = intdiv($months, 6);

        return self::STEPS[$digits];
    }
}
