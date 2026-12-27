<?php

declare(strict_types=1);

namespace Vitthas\Laravel\Internal\Core;

/** What the caller of a request or job got. */
enum Outcome
{
    /** The work goes on after the caller got its answer, or nobody asked for it. */
    case Unknown;

    case Succeeded;

    /** The app works correctly, and says that the caller made a mistake. */
    case Rejected;

    case Failed;

    /** The caller did not wait for the answer. */
    case Abandoned;

    public static function of(int $status): self
    {
        return match (true) {
            $status >= 500 => self::Failed,
            $status >= 400 => self::Rejected,
            default => self::Succeeded,
        };
    }
}
