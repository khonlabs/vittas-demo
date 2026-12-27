<?php

declare(strict_types=1);

namespace Vitthas\Laravel\Tests\Support;

use PHPUnit\Framework\Assert;

/** All spans of one trace. */
final class Trace
{
    /** @var list<Span> */
    public readonly array $spans;

    /** @param  list<Span>  $spans */
    public function __construct(array $spans)
    {
        usort($spans, static fn (Span $one, Span $other) => $one->startedAt <=> $other->startedAt);
        $this->spans = $spans;
    }

    public function find(string $name): ?Span
    {
        foreach ($this->spans as $span) {
            if ($span->name === $name) {
                return $span;
            }
        }

        return null;
    }

    public function get(string $name): Span
    {
        $span = $this->find($name);
        Assert::assertNotNull($span, "There is no step \"{$name}\" in\n".$this->draw());

        return $span;
    }

    /** The request or job itself. */
    public function root(): Span
    {
        $ids = array_column($this->spans, 'id');
        foreach ($this->spans as $span) {
            if (! in_array($span->parentId, $ids, true)) {
                return $span;
            }
        }
        Assert::fail('The trace has no root');
    }

    public function parentOf(string $name): ?Span
    {
        $parentId = $this->get($name)->parentId;
        foreach ($this->spans as $span) {
            if ($span->id === $parentId) {
                return $span;
            }
        }

        return null;
    }

    /** @return list<Span> those that have the event of an exception */
    public function exceptions(): array
    {
        return array_values(array_filter($this->spans, static fn (Span $span) => $span->exception !== null));
    }

    /** The steps the way Vitthas shows them, such as "guard RequireUser" with two spaces for each level. */
    public function draw(?Span $from = null, int $depth = 0): string
    {
        $from ??= $this->root();
        $text = str_repeat('  ', $depth).$from->attribute('fw.layer').' '.$from->name.($from->hasFailed ? ' (failed)' : '')."\n";
        foreach ($this->spans as $span) {
            if ($span->parentId === $from->id) {
                $text .= $this->draw($span, $depth + 1);
            }
        }

        return $text;
    }
}
