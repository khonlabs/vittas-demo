<?php

declare(strict_types=1);

namespace Vitthas\Laravel\Tests;

final class ErrorTest extends AppTestCase
{
    public function test_an_exception_is_on_the_step_that_threw_it_and_only_there(): void
    {
        [$trace, $answer] = self::post('/api/orders/1/pay', []);

        self::assertSame(500, $answer->status);
        self::assertTrue($trace->root()->hasFailed);
        self::assertSame(['OrderController@pay'], array_column($trace->exceptions(), 'name'));
        self::assertSame('LogicException', $trace->exceptions()[0]->exception['exception.type']);
    }

    public function test_a_stack_starts_in_the_code_of_the_app_and_has_no_arguments(): void
    {
        [$trace] = self::post('/api/orders/1/pay', []);
        $lines = explode("\n", $trace->exceptions()[0]->exception['exception.stacktrace']);

        self::assertStringEndsWith(' in app/Services/OrderService.php:28', $lines[0]);
        self::assertSame('Stack trace:', $lines[1]);
        self::assertSame('#0 app/Http/Controllers/OrderController.php(28): App\Services\OrderService->charge()', $lines[2]);
        self::assertStringNotContainsString('Vitthas\Laravel', implode("\n", $lines));
    }

    public function test_a_stack_has_only_the_middleware_and_not_what_laravel_puts_between_them(): void
    {
        [$trace] = self::post('/api/orders/1/pay', []);
        $stack = $trace->exceptions()[0]->exception['exception.stacktrace'];

        self::assertStringNotContainsString('Pipeline', $stack);
        self::assertMatchesRegularExpression(
            '~app/Http/Middleware/Maintenance\.php\(12\): .+->handle\(\)\n.+: App\\\\Http\\\\Middleware\\\\Maintenance->handle\(\)~',
            $stack,
        );
    }

    public function test_a_warning_starts_where_the_app_caused_it(): void
    {
        [$trace] = self::trace('GET', '/api/warning');
        $lines = explode("\n", $trace->exceptions()[0]->exception['exception.stacktrace']);

        self::assertStringStartsWith('ErrorException: Undefined array key "api/warning" in routes/api.php:', $lines[0]);
        self::assertStringEndsWith('{closure}()', $lines[2]);
        self::assertStringNotContainsString('HandleExceptions', $lines[2]);
    }

    public function test_secrets_in_a_message_are_hidden(): void
    {
        [$trace] = self::post('/api/orders/1/pay', []);

        self::assertSame(
            'The card service gave no answer for token=[Redacted]',
            $trace->exceptions()[0]->exception['exception.message'],
        );
        self::assertStringNotContainsString('abc123', (string) json_encode($trace->spans));
    }

    public function test_an_exception_in_a_view_points_to_the_view_that_people_wrote(): void
    {
        [$trace] = self::trace('GET', '/broken');

        self::assertSame(['render broken'], array_column($trace->exceptions(), 'name'));
        self::assertStringContainsString(
            '#0 resources/views/broken.blade.php(3): App\Services\OrderService->charge()',
            $trace->exceptions()[0]->exception['exception.stacktrace'],
        );
    }

    public function test_an_exception_that_the_app_answers_with_less_than_500_is_not_an_error(): void
    {
        [$trace, $answer] = self::post('/api/orders', ['number' => 'sold-out']);

        self::assertSame(409, $answer->status);
        self::assertSame([], $trace->exceptions());
        self::assertFalse($trace->get('place the order')->hasFailed);
        self::assertSame('App\Exceptions\OutOfStock', $trace->get('place the order')->attribute('error.type'));
    }

    public function test_input_that_was_not_accepted_says_which_fields_and_rules(): void
    {
        [$trace, $answer] = self::post('/api/orders', ['items' => [['amount' => 0], ['amount' => 'secret']]]);

        self::assertSame(422, $answer->status);
        self::assertSame(
            "number: required\nitems.*.amount: min\nitems.*.amount: integer",
            $trace->get('StoreOrder')->attribute('fw.invalid'),
        );
        self::assertSame([], $trace->exceptions());
        self::assertStringNotContainsString('secret', (string) json_encode($trace->spans));
    }

    public function test_input_that_a_controller_checks_by_itself_says_so_too(): void
    {
        [$trace] = self::post('/api/check', ['email' => 'nobody']);

        self::assertSame('email: email', $trace->get('OrderController@check')->attribute('fw.invalid'));
    }

    public function test_an_answer_that_the_app_aborts_is_an_error_from_500(): void
    {
        [$forbidden] = self::trace('GET', '/api/abort/403');
        [$unavailable] = self::trace('GET', '/api/abort/503');

        self::assertSame([], $forbidden->exceptions());
        self::assertCount(1, $unavailable->exceptions());
        self::assertTrue($unavailable->root()->hasFailed);
    }

    public function test_an_exception_that_the_app_reports_counts_although_the_answer_is_fine(): void
    {
        [$trace, $answer] = self::trace('GET', '/api/report');

        self::assertSame(200, $answer->status);
        self::assertFalse($trace->root()->hasFailed);
        self::assertSame(['Said by the app'], array_map(
            static fn ($span) => $span->exception['exception.message'],
            $trace->exceptions(),
        ));
    }

    public function test_an_exception_that_the_app_records_goes_by_its_answer(): void
    {
        [$fine] = self::trace('GET', '/api/recorded/200');
        [$notFound] = self::trace('GET', '/api/recorded/404');

        self::assertCount(1, $fine->exceptions());
        self::assertSame([], $notFound->exceptions());
    }

    public function test_an_error_that_php_can_not_go_on_from_is_sent_too(): void
    {
        [$trace, $answer] = self::trace('GET', '/api/memory');

        self::assertSame(500, $answer->status);
        self::assertStringStartsWith(
            'Allowed memory size of',
            $trace->exceptions()[0]->exception['exception.message'],
        );
        self::assertSame('GET /api/memory', $trace->root()->name);
    }

    public function test_an_exception_in_a_stream_is_on_the_step_that_sends_the_answer(): void
    {
        [$trace] = self::trace('GET', '/stream-broken');

        self::assertSame(['send the response'], array_column($trace->exceptions(), 'name'));
    }
}
