<?php

declare(strict_types=1);

namespace Vittas\Laravel\Internal\Database;

use Illuminate\Contracts\Redis\Connector;
use Illuminate\Redis\Connections\Connection;

/** Connects to Redis like Laravel does. Laravel replaces the events when the app has turned on its own. */
final class TracedConnector implements Connector
{
    public function __construct(private readonly Connector $own, private readonly RedisEvents $events) {}

    /**
     * @param  array<string, mixed>  $config
     * @param  array<string, mixed>  $options
     */
    public function connect(array $config, array $options): Connection
    {
        return $this->watch($this->own->connect($config, $options));
    }

    /**
     * @param  array<mixed>  $config
     * @param  array<string, mixed>  $clusterOptions
     * @param  array<string, mixed>  $options
     */
    public function connectToCluster(array $config, array $clusterOptions, array $options): Connection
    {
        return $this->watch($this->own->connectToCluster($config, $clusterOptions, $options));
    }

    private function watch(Connection $connection): Connection
    {
        $connection->setEventDispatcher($this->events);

        return $connection;
    }
}
