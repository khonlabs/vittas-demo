"""Which route a request went to, written the way Flask writes it, such as `/orders/<int:order_id>`."""

import re
from typing import Any

from werkzeug.exceptions import MethodNotAllowed
from werkzeug.routing.exceptions import WebsocketMismatch

from vittas._core.safely import safely

# `<name>`, `<int:name>` and `<regex('[a-z]+'):name>`
_VARIABLE = re.compile(r"<(?:[^<>]*:)?(\w+)>")


def _accepts(rule: Any, path: str) -> bool:
    """Only looks at the shape of the path. A converter is code of the app, which can query a database, and the
    request is over."""
    parts = _VARIABLE.split(rule.rule)
    shape = [f"(?:{rule._converters[part].regex})" if at % 2 else re.escape(part) for at, part in enumerate(parts)]
    return re.fullmatch("".join(shape), path) is not None


def _rule_beside(request: Any, adapter: Any) -> Any:
    """The route is there, and only answers other methods, or only a WebSocket."""
    problem, rules = request.routing_exception, adapter.map.iter_rules() if adapter else ()
    if isinstance(problem, MethodNotAllowed):
        methods = set(problem.valid_methods or ())
        rules = [rule for rule in rules if rule.methods and not methods.isdisjoint(rule.methods)]
    elif isinstance(problem, WebsocketMismatch):
        rules = [rule for rule in rules if rule.websocket != adapter.websocket]
    else:
        return None
    # The one that leaves the least open, as `/orders/new` does next to `/orders/<id>`
    return min(
        (rule for rule in rules if _accepts(rule, request.path)), key=lambda rule: len(rule.arguments), default=None
    )


@safely
def route_of(context: Any) -> str | None:
    request = context.request
    rule = request.url_rule or _rule_beside(request, context.url_adapter)
    # An app that is mounted in another one only knows its own part of the path
    return None if rule is None else f"{request.root_path.rstrip('/')}{rule.rule}"
