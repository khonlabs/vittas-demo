<?php

declare(strict_types=1);

namespace Vitthas\Laravel\Internal\Work;

use Throwable;
use Vitthas\Laravel\Internal\Core\Code;
use Vitthas\Laravel\Internal\Core\Entry;
use Vitthas\Laravel\Internal\Core\Kind;
use Vitthas\Laravel\Internal\Core\Layer;
use Vitthas\Laravel\Internal\Core\Names;
use Vitthas\Laravel\Internal\Core\Outcome;
use Vitthas\Laravel\Internal\Core\Parentage;
use Vitthas\Laravel\Internal\Core\Step;
use Vitthas\Laravel\Internal\Send\Sdk;

/**
 * Background work that no request waits for, such as a job of a queue or a run of a schedule.
 * The same work inside a request, such as a job of the driver `sync`, is a step of that request.
 */
final class Jobs
{
    /** @var list<array{object, Entry|Step|null}> what runs now, with what Laravel calls it */
    private array $running = [];

    public function __construct(private readonly Sdk $sdk) {}

    /**
     * @param  object  $owner  stands for the work when it ends
     * @param  class-string|null  $class  that does the work, when it is one of the app
     * @param  array<string, string|int>  $attributes
     * @param  bool  $isMessage  it came from outside, so a command that waits for such work is not a part of it
     */
    public function begin(
        object $owner,
        string $name,
        string $native,
        ?string $class = null,
        array $attributes = [],
        ?Parentage $parent = null,
        Kind $kind = Kind::Internal,
        bool $isMessage = false,
    ): void {
        if ($class !== null && class_exists($class) && Code::isOfApp($class)) {
            $attributes[Names::MODULE] = Code::moduleOf($class);
        }
        $around = Entry::current();
        $isAlone = $around === null || ($isMessage && $around->root->native === Commands::NATIVE);
        $this->running[] = [$owner, $isAlone
            ? Entry::begin($name, Layer::Job, $native, $attributes, $kind, $this->sdk->outbox, $parent)
            : Step::start($name, Layer::Provider, $native, $attributes)];
    }

    /** Says that work failed which goes on, and may end as if all was well. */
    public function fail(object $owner, ?Throwable $thrown): void
    {
        $last = end($this->running);
        if ($last === false || $last[0] !== $owner || $thrown === null) {
            return;
        }
        if ($last[1] instanceof Entry) {
            $last[1]->fail($thrown);
        } elseif ($last[1] !== null) {
            $last[1]->report($last[1]->entry->failureOf($thrown));
        }
    }

    /**
     * Laravel can say twice how the same work ended, and only the first time counts.
     *
     * @param  bool  $hasFailed  for work that says so without an exception
     */
    public function end(object $owner, ?Throwable $thrown = null, bool $hasFailed = false): void
    {
        $last = end($this->running);
        if ($last === false || $last[0] !== $owner) {
            return;
        }
        array_pop($this->running);
        if ($last[1] instanceof Step) {
            $last[1]->end($thrown);
        } elseif ($last[1] !== null) {
            $this->endEntry($last[1], $thrown, $hasFailed || $thrown !== null);
        }
    }

    private function endEntry(Entry $entry, ?Throwable $thrown, bool $hasFailed): void
    {
        if ($thrown !== null) {
            $failure = $entry->failureOf($thrown);
            $entry->returnTo($entry->root, $failure->hasStep ? null : $failure);
            $entry->root->report($failure);
        }
        $entry->decide($hasFailed ? Outcome::Failed : Outcome::Succeeded);
        $this->sdk->endEntry($entry);
        $this->sdk->flushSometimes();
    }
}
