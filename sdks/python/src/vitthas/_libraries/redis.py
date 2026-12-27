"""Commands for Redis. Only their name is sent, because the keys often have data of people in them."""

import functools
from dataclasses import replace
from typing import Any

import redis.asyncio.cluster
from redis.exceptions import NoScriptError, WatchError

from vitthas._core.database import database_of
from vitthas._core.functions import measured, patch
from vitthas._core.step import StepOptions


@functools.lru_cache(maxsize=512)
def _describe(command: str, number: Any, host: str, port: int | None) -> StepOptions:
    step = database_of("redis", "redis", str(number), host, port).step(command)
    # redis-py sends a script when the server says that it does not have it, and another client may change what
    # a transaction watches
    return replace(step, expected=(NoScriptError, WatchError))


def _step(client: Any, command: str) -> StepOptions:
    # A cluster has no pool of its own, only its nodes do
    pool = getattr(client, "connection_pool", None)
    options = pool.connection_kwargs if pool is not None else {}
    return _describe(command, options.get("db") or 0, options.get("host") or "", options.get("port"))


def _command(client: Any, *command: Any, **_: Any) -> StepOptions:
    name = command[0]
    return _step(client, (name.decode() if isinstance(name, bytes) else str(name)).upper())


def _pipeline(pipeline: Any, *_: Any, **__: Any) -> StepOptions | None:
    count = len(pipeline)
    return _step(pipeline, f"PIPELINE {count}") if count else None


def _measure_client(kind: Any) -> None:
    patch(kind, "execute_command", lambda original: measured(original, _command))


def _measure_pipeline(kind: Any) -> None:
    patch(kind, "execute", lambda original: measured(original, _pipeline))
    # What a transaction asks before it changes something
    patch(kind, "immediate_execute_command", lambda original: measured(original, _command))


def measure_library() -> None:
    for module in (redis, redis.asyncio):
        _measure_client(module.Redis)
        _measure_client(module.RedisCluster)
        _measure_pipeline(module.client.Pipeline)
        _measure_pipeline(module.cluster.ClusterPipeline)
