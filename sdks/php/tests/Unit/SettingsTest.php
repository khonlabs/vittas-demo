<?php

declare(strict_types=1);

namespace Vitthas\Laravel\Tests\Unit;

use InvalidArgumentException;
use PHPUnit\Framework\TestCase;
use Vitthas\Laravel\Internal\Core\Layer;
use Vitthas\Laravel\Internal\Send\Settings;
use Vitthas\Laravel\Internal\Send\Signal;

final class SettingsTest extends TestCase
{
    public function test_the_key_is_read_from_the_headers_of_opentelemetry(): void
    {
        self::assertSame('vt_a=b', (new Settings(['headers' => 'x-other=1, X-Vitthas-Key=vt_a%3Db']))->apiKey());
        self::assertSame('own', (new Settings(['headers' => 'x-vitthas-key=vt', 'api_key' => 'own']))->apiKey());
        self::assertSame('', (new Settings([]))->apiKey());
    }

    public function test_an_address_with_the_path_of_one_signal_works_too(): void
    {
        self::assertSame('https://in.example.com', (new Settings(['endpoint' => 'https://in.example.com/v1/traces']))->endpoint());
        self::assertSame('https://example.com/otlp', (new Settings(['endpoint' => 'https://example.com/otlp/']))->endpoint());
        self::assertSame('http://localhost:4318', (new Settings([]))->endpoint());
    }

    public function test_an_address_without_a_host_is_refused(): void
    {
        $this->expectException(InvalidArgumentException::class);

        (new Settings(['endpoint' => 'localhost']))->endpoint();
    }

    public function test_attributes_keep_the_case_of_their_names(): void
    {
        self::assertSame(
            ['service.version' => '1.2.0', 'Team' => 'shop floor'],
            (new Settings(['attributes' => 'service.version=1.2.0,Team=shop%20floor']))->declaredAttributes(),
        );
    }

    public function test_only_logs_and_metrics_can_be_turned_off(): void
    {
        $settings = new Settings(['traces' => false, 'logs' => false, 'metrics' => 'false']);

        self::assertTrue($settings->sends(Signal::Traces));
        self::assertFalse($settings->sends(Signal::Logs));
        self::assertFalse($settings->sends(Signal::Metrics));
    }

    public function test_an_app_can_say_what_a_middleware_is(): void
    {
        self::assertSame(Layer::Guard, (new Settings(['layers' => ['TenantFilter' => 'Guard']]))->layerOf('TenantFilter'));
        self::assertNull((new Settings([]))->layerOf('TenantFilter'));
    }
}
