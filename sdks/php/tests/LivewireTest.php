<?php

declare(strict_types=1);

namespace Vitthas\Laravel\Tests;

use Vitthas\Laravel\Tests\Support\Answer;
use Vitthas\Laravel\Tests\Support\Trace;

final class LivewireTest extends AppTestCase
{
    public function test_a_page_shows_the_components_in_it(): void
    {
        [$trace] = self::trace('GET', '/cart');

        self::assertSame('GET /cart', $trace->root()->name);
        self::assertSame('Livewire component', $trace->get('cart.mount')->attribute('fw.native'));
    }

    public function test_a_click_is_known_by_the_method_that_it_calls(): void
    {
        [$trace, $answer] = self::click('checkout');

        self::assertSame(200, $answer->status, $answer->body);
        self::assertSame('POST livewire:cart.checkout', $trace->root()->name);
        self::assertSame('livewire:cart.checkout', $trace->root()->attribute('http.route'));
        self::assertSame('cart.checkout', $trace->parentOf('SELECT orders')?->name);
        self::assertSame('App\Livewire', $trace->get('cart.checkout')->attribute('fw.module'));
    }

    public function test_an_exception_is_on_the_method_that_threw_it(): void
    {
        [$trace, $answer] = self::click('explode');

        self::assertSame(500, $answer->status);
        self::assertSame(['cart.explode'], array_column($trace->exceptions(), 'name'));
    }

    public function test_a_method_that_does_not_exist_does_not_become_a_route(): void
    {
        [$trace] = self::click('anything'.random_int(1, 1000));

        self::assertStringNotContainsString('anything', $trace->draw());
    }

    /**
     * Does what Livewire does in the browser.
     *
     * @return array{Trace, Answer}
     */
    private static function click(string $method): array
    {
        $page = self::app()->send('GET', '/cart')->body;
        self::assertSame(1, preg_match('/wire:snapshot="([^"]+)"/', $page, $snapshot));
        self::assertSame(1, preg_match('/data-update-uri="(?:https?:\/\/[^\/]+)?([^"]+)"/', $page, $address), $page);

        return self::trace(
            'POST',
            $address[1],
            ['Content-Type' => 'application/json', 'X-Livewire' => '1'],
            (string) json_encode(['components' => [[
                'snapshot' => html_entity_decode($snapshot[1]),
                'updates' => (object) [],
                'calls' => [['method' => $method, 'params' => [], 'path' => '']],
            ]]]),
        );
    }
}
