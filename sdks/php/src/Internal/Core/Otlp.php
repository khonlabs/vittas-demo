<?php

declare(strict_types=1);

namespace Vittas\Laravel\Internal\Core;

use BackedEnum;
use Stringable;
use Throwable;
use UnitEnum;

/** How OTLP writes values in JSON. Whatever an app gives has to end up as something, because one value must not cost the rest. */
final class Otlp
{
    /** Longer text is a payload that slipped in, not a description of the problem. */
    private const MAX_LENGTH = 16_384;

    /** Vittas keeps no more of them. */
    private const MAX_ATTRIBUTES = 128;

    private const FLAGS = JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE | JSON_INVALID_UTF8_SUBSTITUTE
        | JSON_PARTIAL_OUTPUT_ON_ERROR;

    /**
     * @param  array<string, mixed>  $attributes
     * @return list<array{key: string, value: array<string, string|float|bool>}>
     */
    public static function attributes(array $attributes): array
    {
        $written = [];
        foreach (array_slice($attributes, 0, self::MAX_ATTRIBUTES, preserve_keys: true) as $name => $value) {
            $written[] = ['key' => (string) $name, 'value' => match (true) {
                is_string($value) => ['stringValue' => substr($value, 0, self::MAX_LENGTH)],
                is_int($value) => ['intValue' => (string) $value],
                is_float($value) && is_finite($value) => ['doubleValue' => $value],
                is_bool($value) => ['boolValue' => $value],
                default => ['stringValue' => substr(self::text($value), 0, self::MAX_LENGTH)],
            }];
        }

        return $written;
    }

    public static function json(mixed $value): string
    {
        return (string) json_encode($value, self::FLAGS);
    }

    /** The text of a value that is not one, such as an object. */
    public static function text(mixed $value): string
    {
        try {
            return match (true) {
                $value === null => 'null',
                is_scalar($value) || $value instanceof Stringable => (string) $value,
                $value instanceof BackedEnum => (string) $value->value,
                $value instanceof UnitEnum => $value->name,
                default => self::json($value),
            };
        } catch (Throwable) {
            // The class of the app says what it looks like, and can fail
            return get_debug_type($value);
        }
    }
}
