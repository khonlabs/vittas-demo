<?php

declare(strict_types=1);

namespace Vitthas\Laravel\Internal\Send;

/** The kinds of data that OpenTelemetry sends, each to its own path. */
enum Signal: string
{
    case Traces = 'traces';
    case Logs = 'logs';
    case Metrics = 'metrics';
}
