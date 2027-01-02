<?php

namespace App\Clients;

use App\Exceptions\UpstreamFailed;
use Illuminate\Support\Facades\Http;

class UpstreamClient
{
    public function isTemporary(int $status): bool //v2
    { //v2
        return $status >= 502; //v2
    } //v2

    public function getJson(string $url): array
    {
        $response = Http::timeout(0.4)->get($url); //v1
        $response = Http::timeout(0.4)->acceptJson()->get($url); //v2
        if ($response->failed()) {
            throw new UpstreamFailed("Upstream answered {$response->status()}");
        }

        return $response->json();
    }
}
