<?php

declare(strict_types=1);

namespace Vittas\Laravel\Tests;

final class RequestTest extends AppTestCase
{
    public function test_a_request_shows_everything_that_it_passed_in_order(): void
    {
        [$trace, $answer] = self::post('/api/orders', ['number' => 'A-1', 'items' => [['amount' => 2]]]);

        self::assertSame(201, $answer->status);
        self::assertStringContainsString(<<<'STEPS'
              pipe StoreOrder
              handler OrderController@store
                provider place the order
                  db connect
                  db INSERT orders
                  db COMMIT
            STEPS, $trace->draw());
    }

    public function test_a_request_continues_the_trace_of_its_caller(): void
    {
        [$trace] = self::trace('GET', '/api/health');

        self::assertSame('00f067aa0ba902b7', $trace->root()->parentId);
        self::assertSame(2, $trace->root()->kind);
    }

    public function test_a_request_says_what_was_asked_and_answered(): void
    {
        [$trace] = self::trace('GET', '/api/closure/12345?token=secret-value');
        $root = $trace->root();

        self::assertSame('GET /api/closure/{id}', $root->name);
        self::assertSame('/api/closure/{id}', $root->attribute('http.route'));
        self::assertSame('/api/closure/:id', $root->attribute('url.path'));
        self::assertSame('GET', $root->attribute('http.request.method'));
        self::assertSame(200, $root->attribute('http.response.status_code'));
        self::assertSame(0, $root->attribute('http.request.body.size'));
        self::assertSame(strlen('{"id":"12345"}'), $root->attribute('http.response.body.size'));
        self::assertSame('http', $root->attribute('url.scheme'));
        self::assertSame('127.0.0.1', $root->attribute('server.address'));
        self::assertStringNotContainsString('secret-value', (string) json_encode($trace->spans));
    }

    public function test_every_step_says_which_layer_it_is(): void
    {
        [$trace] = self::post('/api/orders', ['number' => 'A-2']);

        self::assertSame(['laravel'], array_values(array_unique(array_map(static fn ($span) => $span->attribute('fw.name'), $trace->spans))));
        self::assertSame('controller action', $trace->get('OrderController@store')->attribute('fw.native'));
        self::assertSame('App\Http\Controllers', $trace->get('OrderController@store')->attribute('fw.module'));
        self::assertSame('FormRequest', $trace->get('StoreOrder')->attribute('fw.native'));
    }

    public function test_starting_the_app_is_a_step_from_the_moment_php_got_the_request(): void
    {
        [$trace] = self::trace('GET', '/api/health');
        $boot = $trace->get('boot the app');

        self::assertSame($trace->root()->startedAt, $boot->startedAt);
        self::assertGreaterThan(1, $boot->duration);
    }

    public function test_an_address_that_no_route_has_does_not_become_a_route(): void
    {
        [$trace, $answer] = self::trace('GET', '/nope/12345');

        self::assertSame(404, $answer->status);
        self::assertSame('GET', $trace->root()->name);
        self::assertNull($trace->root()->attribute('http.route'));
        self::assertFalse($trace->root()->hasFailed);
        self::assertSame([], $trace->exceptions());
    }

    public function test_a_method_that_no_route_takes_does_not_become_a_route(): void
    {
        [$trace, $answer] = self::trace('PUT', '/api/orders');

        self::assertSame(405, $answer->status);
        self::assertSame('PUT', $trace->root()->name);
    }

    public function test_an_answer_to_options_does_not_carry_the_real_address(): void
    {
        [$trace] = self::trace('OPTIONS', '/api/closure/12345');

        self::assertStringNotContainsString('12345', $trace->draw());
    }

    public function test_a_question_of_a_browser_about_cors_has_the_route_that_it_asks_about(): void
    {
        [$trace, $answer] = self::trace('OPTIONS', '/api/orders/12345/pay', [
            'Origin' => 'https://shop.example.com',
            'Access-Control-Request-Method' => 'POST',
        ]);

        self::assertSame(204, $answer->status);
        self::assertSame('OPTIONS /api/orders/{order}/pay', $trace->root()->name);
    }

    public function test_an_answer_to_head_has_no_body(): void
    {
        [$trace] = self::trace('HEAD', '/api/health');

        self::assertSame('HEAD /api/health', $trace->root()->name);
        self::assertSame(0, $trace->root()->attribute('http.response.body.size'));
    }

    public function test_a_file_has_its_size_and_a_stream_does_not(): void
    {
        [$file, $answer] = self::trace('GET', '/file');
        [$stream] = self::trace('GET', '/stream');

        self::assertSame(strlen($answer->body), $file->root()->attribute('http.response.body.size'));
        self::assertNull($stream->root()->attribute('http.response.body.size'));
    }

    public function test_a_slow_stream_is_a_step_of_its_own(): void
    {
        [$trace] = self::trace('GET', '/stream');

        self::assertGreaterThan(4, $trace->get('send the response')->duration);
        self::assertSame($trace->root(), $trace->parentOf('send the response'));
    }

    public function test_a_view_is_a_step_with_the_queries_that_it_makes(): void
    {
        self::post('/api/orders', ['number' => 'A-3']);
        [$trace, $answer] = self::trace('GET', '/orders/1');

        self::assertSame(200, $answer->status);
        self::assertSame('render orders.show', $trace->parentOf('SELECT items')?->name);
        self::assertSame('make the response', $trace->parentOf('render orders.show')?->name);
    }

    public function test_a_request_that_ends_with_exit_is_sent_too(): void
    {
        [$trace, $answer] = self::trace('GET', '/api/exit');

        self::assertSame('bye', $answer->body);
        self::assertSame('GET /api/exit', $trace->root()->name);
        self::assertFalse($trace->root()->hasFailed);
    }

    public function test_work_after_the_answer_belongs_to_the_request_and_does_not_make_it_longer(): void
    {
        [$trace] = self::trace('GET', '/api/after');
        $root = $trace->root();
        $query = $trace->get('SELECT orders');

        self::assertSame($root->id, $query->parentId);
        self::assertGreaterThanOrEqual($root->startedAt + $root->duration, $query->startedAt);
        self::assertFalse($root->hasFailed);
        self::assertSame(['Closure (api.php:'], array_map(
            static fn ($span) => substr($span->name, 0, 17),
            $trace->exceptions(),
        ));
    }

    public function test_every_process_says_which_app_it_is(): void
    {
        [$trace] = self::trace('GET', '/api/health');
        $resource = $trace->root()->resource;

        self::assertSame('shop', $resource['service.name']);
        self::assertSame('local', $resource['deployment.environment.name']);
        self::assertSame('php', $resource['process.runtime.name']);
        self::assertSame(PHP_VERSION, $resource['process.runtime.version']);
        self::assertStringStartsWith(gethostname().':', $resource['service.instance.id']);
    }

    public function test_a_request_with_a_method_that_can_not_be_one_is_sent_too(): void
    {
        [$trace, $answer] = self::trace('POST', '/edge/method', ['X-HTTP-Method-Override' => 'a-b']);

        self::assertGreaterThanOrEqual(400, $answer->status);
        self::assertSame($answer->status, $trace->root()->attribute('http.response.status_code'));
        self::assertSame('POST', $trace->root()->attribute('http.request.method'));
    }

    public function test_a_request_that_has_used_all_its_memory_is_sent_and_the_app_can_still_clean_up(): void
    {
        $app = self::appWith([]);
        [$trace] = self::trace('GET', '/edge/memory', app: $app);

        self::assertCount(1, $trace->exceptions());
        self::assertCount(500, array_filter($trace->spans, static fn ($span) => $span->name === 'SELECT orders'));
        self::assertFileExists("{$app->storage}/shutdown");
        self::assertSame(1, substr_count($app->output(), 'Allowed memory size'), $app->output());
    }

    public function test_the_stack_of_the_app_gets_two_lines_for_each_middleware_and_no_more(): void
    {
        $plain = (int) self::appWith(['WITHOUT_SDK' => '1'])->send('GET', '/edge/depth')->body;
        $trace = self::trace('GET', '/edge/depth');
        $middleware = 11;

        // Around the middleware of the app and of the route there is one function more than there are middleware
        self::assertLessThanOrEqual($plain + 2 * ($middleware + 2) + 6, (int) $trace[1]->body);
    }
}
