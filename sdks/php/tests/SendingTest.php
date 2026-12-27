<?php

declare(strict_types=1);

namespace Vitthas\Laravel\Tests;

use Vitthas\Laravel\Tests\Support\App;
use Vitthas\Laravel\Tests\Support\Receiver;

final class SendingTest extends AppTestCase
{
    public function test_the_key_of_the_project_goes_with_everything(): void
    {
        self::trace('GET', '/api/log');

        self::assertSame(['vt_test'], array_values(array_unique(array_column(self::receiver()->requests('traces'), 'key'))));
    }

    public function test_the_app_answers_when_nobody_receives_and_says_so_once(): void
    {
        $app = self::appWith(['OTEL_EXPORTER_OTLP_ENDPOINT' => 'http://127.0.0.1:9']);
        $answers = array_map(static fn () => $app->send('GET', '/api/health')->body, range(1, 5));

        self::assertSame(['{"ok":true}'], array_values(array_unique($answers)));
        self::assertSame(1, substr_count($app->output(), '[vitthas]'), $app->output());
        self::assertStringContainsString('Cannot send data to http://127.0.0.1:9', $app->output());
    }

    public function test_a_wrong_key_is_said_in_plain_words_and_so_is_the_end_of_the_problem(): void
    {
        $receiver = new Receiver;
        $receiver->answerWith(401);
        $app = new App($receiver);
        $app->send('GET', '/api/health');
        Receiver::waitFor('a warning', static fn () => str_contains($app->output(), 'The API key is wrong or has been revoked'));

        $receiver->answerWith(200);
        Receiver::waitFor('the good news', static function () use ($app) {
            $app->send('GET', '/api/health');

            return str_contains($app->output(), 'Sending data works again');
        });
        self::assertSame(2, substr_count($app->output(), '[vitthas]'), $app->output());
    }

    public function test_an_app_without_a_key_runs_and_says_once_that_nothing_is_sent(): void
    {
        $app = self::appWith(['OTEL_EXPORTER_OTLP_HEADERS' => '']);
        $app->send('GET', '/api/health');
        $answer = $app->send('GET', '/api/metrics');

        self::assertSame('counted', $answer->body);
        self::assertSame(1, substr_count($app->output(), '[vitthas] No API key is set'), $app->output());
    }

    public function test_an_app_that_turns_the_sdk_off_sends_nothing(): void
    {
        $receiver = new Receiver;
        $app = new App($receiver, ['OTEL_SDK_DISABLED' => 'true']);

        self::assertSame('counted', $app->send('GET', '/api/metrics')->body);
        usleep(100_000);
        self::assertSame([], $receiver->requests('traces'));
        self::assertSame('', implode('', preg_grep('/vitthas/', explode("\n", $app->output()))));
    }

    public function test_an_address_that_is_not_one_does_not_stop_the_app(): void
    {
        $app = self::appWith(['OTEL_EXPORTER_OTLP_ENDPOINT' => 'localhost']);

        self::assertSame(200, $app->send('GET', '/api/health')->status);
        self::assertStringContainsString('"localhost" is not an address', $app->output());
    }

    public function test_settings_are_read_from_the_cache_of_laravel_too(): void
    {
        $app = self::appWith(['OTEL_SERVICE_NAME' => 'cached-shop']);
        self::assertSame(0, $app->artisan(['config:cache'])->wait());
        self::assertSame(0, $app->artisan(['route:cache'])->wait());
        [$trace] = self::trace('GET', '/api/health', app: $app);

        self::assertSame('cached-shop', $trace->root()->resource['service.name']);
        self::assertNotNull($trace->find('ShowHealth'));
    }

    public function test_the_receiver_is_not_measured_as_a_service_that_the_app_calls(): void
    {
        [$trace] = self::trace('GET', '/api/log');

        self::assertStringNotContainsString('external', $trace->draw());
    }
}
