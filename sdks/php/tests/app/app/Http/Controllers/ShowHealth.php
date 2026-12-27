<?php

namespace App\Http\Controllers;

class ShowHealth
{
    /** @return array<string, bool> */
    public function __invoke(): array
    {
        return ['ok' => true];
    }
}
