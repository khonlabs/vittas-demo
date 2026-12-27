<?php

declare(strict_types=1);

namespace Vitthas\Laravel\Internal\Core;

/** Which side of a call a step is on, as OpenTelemetry numbers it. */
enum Kind: int
{
    case Internal = 1;
    case Server = 2;
    case Client = 3;
    case Producer = 4;
    case Consumer = 5;
}
