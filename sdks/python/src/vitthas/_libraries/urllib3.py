"""Requests of urllib3, also for libraries that are built on it, such as requests and the SDK for AWS."""

from collections.abc import Mapping
from typing import Any

from urllib3.connectionpool import HTTPConnectionPool

from vitthas._core.functions import patch
from vitthas._core.safely import safely
from vitthas._core.step import StepOptions, measure

from .outgoing import answered, describe, headers_to_add


@safely
def _describe(pool: HTTPConnectionPool, method: str, url: str) -> StepOptions | None:
    if not url.startswith("/"):
        # The whole address, for a proxy
        return describe(method, url, "urllib3")
    is_usual = pool.port in (None, 443 if pool.scheme == "https" else 80)
    server = pool.host if is_usual else f"{pool.host}:{pool.port}"
    return describe(method, f"{pool.scheme}://{server}{url}", "urllib3")


@safely
def _with_trace(headers: Mapping[str, str]) -> Mapping[str, str] | None:
    added = headers_to_add(headers.keys())
    if not added:
        return headers
    # The map of urllib3 can have a name more than once
    changed: Any = headers.copy() if hasattr(headers, "copy") else dict(headers.items())
    changed.update(added)
    return changed  # type: ignore[no-any-return]


def _around(original: Any) -> Any:
    def urlopen(
        self: HTTPConnectionPool,
        method: str,
        url: str,
        body: Any = None,
        headers: Any = None,
        *args: Any,
        **options: Any,
    ) -> Any:
        with measure(_describe(self, method, url)) as step:
            if headers is None:
                headers = self.headers
            response = original(self, method, url, body, _with_trace(headers) or headers, *args, **options)
            answered(step, response.status)
            return response

    return urlopen


def measure_library() -> None:
    patch(HTTPConnectionPool, "urlopen", _around)
