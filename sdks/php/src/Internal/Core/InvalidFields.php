<?php

declare(strict_types=1);

namespace Vitthas\Laravel\Internal\Core;

use Illuminate\Support\Str;
use Illuminate\Validation\ValidationException;
use Illuminate\Validation\Validator;
use ReflectionException;
use ReflectionProperty;

/**
 * The declared fields that were not accepted and the rules they broke, such as `items.*.amount: min`.
 * Never the value, and not the message either, because it can contain the value.
 */
final class InvalidFields
{
    /** Enough to see what is wrong, even when every item of a long list is. */
    private const MAX = 20;

    public static function in(ValidationException $thrown): string
    {
        $validator = $thrown->validator;
        $declared = self::declaredNames($validator);
        $lines = [];
        foreach ($validator instanceof Validator ? $validator->failed() : [] as $field => $rules) {
            $name = $declared[$field] ?? self::withoutPositions((string) $field);
            foreach (array_keys($rules) as $rule) {
                $lines[] = $name.': '.Str::snake(class_basename((string) $rule));
            }
        }
        // What the app says with `ValidationException::withMessages()` has no rules
        foreach ($lines === [] ? array_keys($thrown->errors()) : [] as $field) {
            $lines[] = self::withoutPositions((string) $field);
        }

        return implode("\n", array_slice(array_values(array_unique($lines)), 0, self::MAX));
    }

    /**
     * Laravel makes one field of each item in a list. When the keys come from the user, only the rule
     * itself has the name that the app gave to the field.
     *
     * @return array<string, string>
     */
    private static function declaredNames(mixed $validator): array
    {
        if (! $validator instanceof Validator) {
            return [];
        }
        try {
            $expanded = (new ReflectionProperty(Validator::class, 'implicitAttributes'))->getValue($validator);
        } catch (ReflectionException) {
            // Laravel keeps this to itself, so any version can change it
            return [];
        }
        $names = [];
        foreach (is_array($expanded) ? $expanded : [] as $name => $fields) {
            $names += array_fill_keys($fields, (string) $name);
        }

        return $names;
    }

    private static function withoutPositions(string $field): string
    {
        return (string) preg_replace('/(?<=\.|^)\d+(?=\.|$)/', '*', $field);
    }
}
