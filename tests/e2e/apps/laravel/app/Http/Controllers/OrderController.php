<?php

namespace App\Http\Controllers;

class OrderController
{
    /** @return array<string, string> */
    public function show(string $id): array
    {
        usleep(20_000);

        return ['id' => $id];
    }
}
