"""Which route a request went to, written like `/orders/{order_id}`."""

import inspect
from collections.abc import Iterable
from typing import Any

from starlette.routing import Match, Mount

from vitthas._core.asgi import Scope
from vitthas._core.safely import safely


def _pattern(route: object, context: object = None) -> str | None:
    """Since 0.137, a router that is included in another keeps its own paths, and the context has the full one."""
    for source in (getattr(context, "starlette_route", None), context, route):
        if path := getattr(source, "path_format", None):
            return str(path)
    return None


def _chosen(scope: Scope) -> str | None:
    """What the router noted. Only the routes of FastAPI itself have always said which one they are."""
    endpoint = scope["endpoint"]
    context = (scope.get("fastapi") or {}).get("effective_route_context")
    if getattr(original := getattr(context, "original_route", None), "endpoint", None) is endpoint:
        return _pattern(original, context)
    routes = [scope.get("route"), *getattr(scope.get("app"), "routes", ())]
    return _pattern(next((route for route in routes if getattr(route, "endpoint", None) is endpoint), None))


def _would_choose(routes: Iterable[Any], scope: Scope) -> str | None:
    partial: str | None = None
    for each in routes:
        route, context = each, None
        match, inside = route.matches(scope)
        while match is not Match.NONE and hasattr(route, "original_router"):
            match, inside, route, context = route._match(scope)
        if match is Match.NONE:
            continue
        if isinstance(route, Mount):
            return _within({**scope, **inside})
        if match is Match.FULL:
            return _with_root(scope, _pattern(route, context))
        partial = partial or _pattern(route, context)
    return _with_root(scope, partial)


def _within(scope: Scope) -> str | None:
    """A part of the app that has its own routes, or that only serves files."""
    routes = getattr(scope["endpoint"], "routes", None)
    return _with_root(scope, "/{path}") if routes is None else _would_choose(routes, scope)


def _with_root(scope: Scope, pattern: str | None) -> str | None:
    root = scope.get("root_path", "")
    # A proxy may have taken this part away, and then the caller sees a path that the app does not
    return f"{root}{pattern}" if pattern and scope["path"].startswith(root) else pattern


@safely
def route_of(scope: Scope) -> str | None:
    # The routes write into the scope while they are asked
    copy = {name: value for name, value in scope.items() if name != "fastapi"}
    if "endpoint" not in scope:
        # Something answered before the router, or there is no such route
        return _would_choose(scope["app"].routes, copy)
    if found := _chosen(scope):
        return _with_root(scope, found)
    return None if inspect.isroutine(scope["endpoint"]) else _within(copy)
