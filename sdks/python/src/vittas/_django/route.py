"""Which route a request went to, written the way Django writes it, such as `/orders/<int:pk>/`."""

import functools
import re

from django.http import HttpRequest
from django.urls import resolve

from vittas._core.safely import safely

# Routes that are regular expressions, such as those of a router of Django REST Framework
_REGEX = re.compile(r"[\^$\\]|\(\?")


def _simplify(route: str) -> str:
    """The same that the admin of Django does to show a route in its documentation."""
    # Takes a while to load, and most apps have no such routes
    from django.contrib.admindocs import utils

    for replace in (
        utils.remove_non_capturing_groups,
        utils.replace_named_groups,
        utils.replace_unnamed_groups,
        utils.replace_metacharacters,
    ):
        route = replace(route)
    return route


@functools.lru_cache(maxsize=1024)
def _readable(route: str) -> str:
    path = _simplify(route) if _REGEX.search(route) else route
    # A group without a name leaves nothing behind
    return re.sub(r"/{2,}", "/", f"/{path}")


@safely
def route_of(request: HttpRequest) -> str | None:
    match = request.resolver_match
    if match is None:
        # Something answered before Django looked for the view
        try:
            match = resolve(request.path_info, getattr(request, "urlconf", None))
        except Exception:
            # Mostly there is none. A path converter is code of the app, which can fail as well.
            return None
    prefix = request.META.get("SCRIPT_NAME", "").rstrip("/")
    return f"{prefix}{_readable(match.route)}"
