<?php

namespace App\Services;

use App\Clients\UpstreamClient;

class CatalogService
{
    private const RATES = ['standard' => 900];

    public function __construct(private UpstreamClient $client) {}

    public function warehouse(): string //v2
    { //v2
        return 'Bangkok'; //v2
    } //v2

    public function stock(string $status): array
    {
        return $this->client->getJson(getenv('UPSTREAM_URL')."/{$status}");
    }

    public function recommend(): array
    {
        return $this->client->getJson(getenv('CLOSED_URL').'/recommendations');
    }

    public function partner(): array
    {
        return $this->client->getJson(getenv('SLOW_URL'));
    }

    public function image(string $name): string
    {
        return file_get_contents("images/{$name}");
    }

    public function page(string $page): int
    {
        return $page + 0;
    }

    public function rate(string $room): int
    {
        return self::RATES[$room];
    }

    public function compare(string $room): int
    {
        return $this->rate($room) - 100;
    }

    public function move(?string $roomId, ?string $guestId): int
    {
        $room = $roomId ? (object) ['price' => 900] : null;
        $guest = $guestId ? (object) ['level' => 1] : null;
        $discount = 5 * $guest->level;

        return $room->price - $discount;
    }

    public function exportCsv(): void
    {
        throw new \BadMethodCallException('Not implemented yet');
    }

    public function exportPdf(): void
    {
        throw new \BadMethodCallException('Not implemented yet');
    }

    public function time(string $zone): string
    {
        return (new \DateTimeZone($zone))->getName();
    }

    public function expiry(string $text): string
    {
        return (new \DateTimeImmutable($text))->format('c');
    }
}
