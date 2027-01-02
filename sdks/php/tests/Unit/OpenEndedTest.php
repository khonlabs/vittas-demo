<?php

declare(strict_types=1);

namespace Vittas\Laravel\Tests\Unit;

use PHPUnit\Framework\Attributes\DataProvider;
use PHPUnit\Framework\TestCase;
use Vittas\Laravel\Internal\Web\OpenEnded;

/** With the examples that the SDK of every language has to agree with. */
final class OpenEndedTest extends TestCase
{
    public function test_only_the_types_that_stay_open_are_open_ended(): void
    {
        ['openEndedTypes' => $open, 'otherTypes' => $others] = self::examples();

        foreach ($open as $type) {
            self::assertTrue(OpenEnded::is(200, $type), $type);
        }
        foreach ($others as $type) {
            self::assertFalse(OpenEnded::is(200, $type), (string) $type);
        }
    }

    /** @param  array<string, mixed>  $example */
    #[DataProvider('answers')]
    public function test_an_answer_began_when_every_sdk_says(array $example): void
    {
        self::assertEquals($example['answeredMs'], OpenEnded::answeredMs(
            $example['method'],
            $example['statusCode'],
            $example['contentType'],
            $example['headersMs'],
            $example['firstPartMs'],
            $example['endMs'],
        ));
    }

    /** @return iterable<string, array{array<string, mixed>}> */
    public static function answers(): iterable
    {
        foreach (self::examples()['answers'] as $example) {
            yield $example['name'] => [$example];
        }
    }

    /** @return array<string, list<mixed>> */
    private static function examples(): array
    {
        return json_decode((string) file_get_contents(__DIR__.'/../../../open-ended.json'), true);
    }
}
