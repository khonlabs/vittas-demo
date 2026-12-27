<?php

declare(strict_types=1);

namespace Vitthas\Laravel\Internal\Core;

/** What part of a request or job a step is. The same names in every SDK of Vitthas. */
enum Layer: string
{
    case Request = 'request';
    case Job = 'job';
    case Middleware = 'middleware';
    case Guard = 'guard';
    case Pipe = 'pipe';
    case Handler = 'handler';
    case Provider = 'provider';
    case Db = 'db';
    case External = 'external';
}
