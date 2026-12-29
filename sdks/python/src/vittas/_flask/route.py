"""Which route a request went to, written the way Flask writes it, such as `/orders/<int:order_id>`."""

from typing import Any

from werkzeug.exceptions import MethodNotAllowed

from vittas._core.safely import safely


def _rule_for_other_method(context: Any) -> Any:
    """The route is there, and only answers other methods."""
    problem = context.request.routing_exception
    if not isinstance(problem, MethodNotAllowed) or not problem.valid_methods:
        return None
    try:
        rule, _ = context.url_adapter.match(method=next(iter(problem.valid_methods)), return_rule=True)
    except Exception:
        # A converter is code of the app, which can fail
        return None
    return rule


@safely
def route_of(context: Any) -> str | None:
    request = context.request
    rule = request.url_rule or _rule_for_other_method(context)
    # An app that is mounted in another one only knows its own part of the path
    return None if rule is None else f"{request.root_path.rstrip('/')}{rule.rule}"
