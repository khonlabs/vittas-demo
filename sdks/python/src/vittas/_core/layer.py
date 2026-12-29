"""The layers that every framework is described with."""

import re
from typing import Literal

Layer = Literal["request", "job", "middleware", "guard", "pipe", "handler", "provider", "db", "external"]

# Names that people use for functions that check permissions, and for those that read or check input
_GUARD = re.compile(
    r"auth|guard|permission|jwt|csrf|(?<![a-z])acl|rbac|current_?(?:\w{1,40}_)?user|login_?required", re.IGNORECASE
)
_CHECK = re.compile(r"(?:require|ensure|verify|check|is|has|can|only|protect|restrict)(?=[A-Z_])")
_PIPE = re.compile(r"valid|schema|parse|sanitiz", re.IGNORECASE)


def layer_of(name: str, fallback: Layer) -> Layer:
    """Frameworks that use the same kind of function for everything do not say which one checks permissions,
    so the name decides. A wrong guess can be corrected with the `layers` option."""
    word = name.lstrip("_")
    # Such as `RequireRole` for a class and `require_role` for a function
    if _GUARD.search(name) or _CHECK.match(word[:1].lower() + word[1:]):
        return "guard"
    return "pipe" if _PIPE.search(name) else fallback
