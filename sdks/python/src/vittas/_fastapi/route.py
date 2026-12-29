"""Which route a request went to, written like `/orders/{order_id}`."""

from collections.abc import Iterable, Mapping
from typing import Any

from starlette.routing import Host, Match, Mount

from vittas._core.asgi import Scope
from vittas._core.safely import safely

# What the router notes about its choice
_CHOICE = {"app_root_path", "endpoint", "fastapi", "path_params", "route"}


def _pattern(route: object, context: object = None) -> str | None:
    """Since 0.137, a router that is included in another keeps its own paths, and the context has the full one."""
    for source in (getattr(context, "starlette_route", None), context, route):
        if path := getattr(source, "path_format", None):
            return str(path)
    return None


def _noted(scope: Scope, root: str) -> str | None:
    """What the router chose."""
    route, notes = scope.get("route"), scope.get("fastapi")
    if not isinstance(notes, Mapping):
        return _pattern(route)
    if isinstance(file := notes.get("frontend_path"), str):
        # `app.frontend` serves files, and is no route
        return f"{scope['path'].removeprefix(root).removesuffix(file).rstrip('/')}/{{path}}"
    context = notes.get("effective_route_context")
    is_for_route = getattr(context, "original_route", None) is route
    return _pattern(route, context if is_for_route else None)


def _would_choose(routes: Iterable[Any], scope: Scope) -> str | None:
    """Asks the routes in the same order as the router."""
    partial: str | None = None
    for each in routes:
        route, context = each, None
        match, inside = route.matches(scope)
        while match is not Match.NONE and hasattr(route, "original_router"):
            match, inside, route, context = route._match(scope)
        if match is Match.NONE:
            continue
        if isinstance(route, Mount | Host):
            return _within(route, {**scope, **inside})
        if match is Match.FULL:
            return _pattern(route, context)
        partial = partial or _pattern(route, context)
    return partial


def _within(mounted: Mount | Host, scope: Scope) -> str | None:
    """A part of the app that has its own routes, or that only serves files."""
    whole = mounted.path_format if isinstance(mounted, Mount) else "/{path}"
    if not mounted.routes:
        return whole
    inside = _would_choose(mounted.routes, scope)
    return inside and whole.removesuffix("/{path}") + inside


def _with_root(scope: Scope, root: str, pattern: str | None) -> str | None:
    # A proxy may have taken this part away, and then the caller sees a path that the app does not
    has_root = scope["path"] == root or scope["path"].startswith(f"{root}/")
    return f"{root}{pattern}" if pattern and has_root else pattern


@safely
def route_of(app: Any, scope: Scope) -> str | None:
    """`app` is the one that got the request, which can hold others."""
    here = scope.get("root_path", "")
    root = scope.get("app_root_path", here)
    if here == root and (found := _noted(scope, root)) is not None:
        return _with_root(scope, root, found)
    # An app inside another one only knows its own part of the path, and which values the other part had.
    # It is also possible that something answered before the router, or that there is no such route.
    asked = {name: value for name, value in scope.items() if name not in _CHOICE}
    return _with_root(scope, root, _would_choose(getattr(app, "routes", ()), {**asked, "root_path": root}))
