<?php

declare(strict_types=1);

namespace Vitthas\Laravel\Internal\Core;

/** How OTLP writes values in JSON. */
final class Otlp
{
    /** Longer text is a payload that slipped in, not a description of the problem. */
    private const MAX_LENGTH = 16_384;

    /**
     * @param  array<string, mixed>  $attributes
     * @return list<array{key: string, value: array<string, string|float|bool>}>
     */
    public static function attributes(array $attributes): array
    {
        $written = [];
        foreach ($attributes as $name => $value) {
            $written[] = ['key' => (string) $name, 'value' => match (true) {
                is_int($value) => ['intValue' => (string) $value],
                is_float($value) && is_finite($value) => ['doubleValue' => $value],
                is_bool($value) => ['boolValue' => $value],
                default => ['stringValue' => substr((string) $value, 0, self::MAX_LENGTH)],
            }];
        }

        return $written;
    }
}
