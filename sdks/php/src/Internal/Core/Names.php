<?php

declare(strict_types=1);

namespace Vittas\Laravel\Internal\Core;

/**
 * Names of attributes. Those that start with `fw` are the same in every SDK of Vittas,
 * and the others follow the semantic conventions of OpenTelemetry.
 */
final class Names
{
    public const FRAMEWORK = 'fw.name';

    public const LAYER = 'fw.layer';

    public const NATIVE = 'fw.native';

    public const MODULE = 'fw.module';

    public const INVALID = 'fw.invalid';

    public const UNCAUGHT = 'fw.uncaught';

    public const ANSWERED = 'fw.answered_ms';

    public const ERROR_TYPE = 'error.type';

    public const EXCEPTION_TYPE = 'exception.type';

    public const EXCEPTION_MESSAGE = 'exception.message';

    public const EXCEPTION_STACK = 'exception.stacktrace';

    public const METHOD = 'http.request.method';

    public const REQUEST_SIZE = 'http.request.body.size';

    public const RESPONSE_SIZE = 'http.response.body.size';

    public const STATUS = 'http.response.status_code';

    public const ROUTE = 'http.route';

    public const SERVER = 'server.address';

    public const PORT = 'server.port';

    public const URL = 'url.full';

    public const PATH = 'url.path';

    public const SCHEME = 'url.scheme';

    public const DATABASE = 'db.namespace';

    public const DATABASE_SYSTEM = 'db.system.name';

    public const QUERY = 'db.query.text';

    public const MESSAGING_SYSTEM = 'messaging.system';

    public const DESTINATION = 'messaging.destination.name';

    public const GRAPHQL_TYPE = 'graphql.operation.type';

    public const GRAPHQL_NAME = 'graphql.operation.name';

    /** All kinds of jobs share one queue, so the queue is not what a job is known by. */
    public const JOB_QUEUE = 'laravel.job.queue';

    public const JOB_ATTEMPT = 'laravel.job.attempt';

    public const JOB_WAITED = 'laravel.job.waited_ms';
}
