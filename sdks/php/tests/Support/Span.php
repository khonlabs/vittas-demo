<?php

declare(strict_types=1);

namespace Vittas\Laravel\Tests\Support;

/** A span as the receiver got it. */
final class Span
{
    public readonly string $traceId;

    public readonly string $id;

    public readonly ?string $parentId;

    /** The span says that its parent ran in another process. */
    public readonly bool $hasRemoteParent;

    public readonly string $name;

    public readonly int $kind;

    public readonly float $startedAt;

    /** In milliseconds. */
    public readonly float $duration;

    public readonly bool $hasFailed;

    public readonly string $status;

    /** @var array<string, mixed> */
    public readonly array $attributes;

    /** @var array<string, mixed> */
    public readonly array $resource;

    /** @var array<string, string>|null */
    public readonly ?array $exception;

    /**
     * @param  array<string, mixed>  $span
     * @param  list<array<string, mixed>>  $resource
     */
    public function __construct(array $span, array $resource)
    {
        $this->traceId = $span['traceId'];
        $this->id = $span['spanId'];
        $this->parentId = $span['parentSpanId'] ?? null;
        $this->hasRemoteParent = (($span['flags'] ?? 0) & 0x300) === 0x300;
        $this->name = $span['name'];
        $this->kind = $span['kind'];
        $this->startedAt = $span['startTimeUnixNano'] / 1e6;
        $this->duration = ($span['endTimeUnixNano'] - $span['startTimeUnixNano']) / 1e6;
        $this->hasFailed = ($span['status']['code'] ?? 0) === 2;
        $this->status = $span['status']['message'] ?? '';
        $this->attributes = self::read($span['attributes']);
        $this->resource = self::read($resource);
        $exception = $span['events'][0]['attributes'] ?? null;
        $this->exception = $exception === null ? null : self::read($exception);
    }

    public function attribute(string $name): mixed
    {
        return $this->attributes[$name] ?? null;
    }

    /**
     * @param  list<array<string, mixed>>  $attributes
     * @return array<string, mixed>
     */
    public static function read(array $attributes): array
    {
        $values = [];
        foreach ($attributes as ['key' => $key, 'value' => $value]) {
            $values[$key] = isset($value['intValue']) ? (int) $value['intValue'] : reset($value);
        }

        return $values;
    }
}
