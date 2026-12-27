<?php

declare(strict_types=1);

namespace Vitthas\Laravel\Tests;

final class GraphQlTest extends AppTestCase
{
    public function test_a_request_is_known_by_its_operation(): void
    {
        [$named] = self::post('/graphql', ['query' => 'query FindOrder { order(id: 1) { id } }']);
        [$nameless] = self::post('/graphql', ['query' => 'mutation { pay(id: 1) }']);

        self::assertSame('query FindOrder', $named->root()->name);
        self::assertSame('query', $named->root()->attribute('graphql.operation.type'));
        self::assertSame('FindOrder', $named->root()->attribute('graphql.operation.name'));
        self::assertSame('GraphQLController', $named->parentOf('SELECT orders')?->name);
        self::assertSame('mutation pay', $nameless->root()->name);
    }

    public function test_an_operation_has_failed_although_the_answer_says_200(): void
    {
        [$trace, $answer] = self::post('/graphql', ['query' => '{ broken }']);

        self::assertSame(200, $answer->status);
        self::assertTrue($trace->root()->hasFailed);
        self::assertSame('LogicException', $trace->root()->attribute('error.type'));
        self::assertCount(1, $trace->exceptions());
    }

    public function test_a_query_that_asks_for_the_wrong_thing_is_not_a_failure(): void
    {
        [$trace] = self::post('/graphql', ['query' => '{ nope }']);

        self::assertFalse($trace->root()->hasFailed);
        self::assertSame([], $trace->exceptions());
    }
}
