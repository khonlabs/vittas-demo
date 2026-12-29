"""What a view of Flask uses: the body of the request, templates and the answer."""

from collections.abc import Callable
from json import JSONDecodeError
from typing import Any

from flask import templating
from flask.json.provider import DefaultJSONProvider
from werkzeug.exceptions import BadRequest
from werkzeug.wrappers import Request, Response

from vittas._core.functions import measured, patch
from vittas._core.invalid import remember_fields
from vittas._core.safely import safely
from vittas._core.step import StepOptions, measure
from vittas._core.wsgi import follow_parts

_JSON = StepOptions("parse body", "pipe", "request.get_json()", is_lazy=True)
_FORM = StepOptions("parse body", "pipe", "request.form", is_lazy=True)
_VIEW = StepOptions("render view", "request", "render_template()", is_lazy=True)
_WRITE = StepOptions("write response", "request", "jsonify()", is_lazy=True)
_STREAM = StepOptions("write response", "request", "streamed response", is_lazy=True)


def _measure_with(options: StepOptions) -> Callable[[Any], Any]:
    return lambda original: measured(original, options)


def _measure_parts(original: Any) -> Any:
    def iter_encoded(self: Response) -> Any:
        parts = original(self)
        # Not `is_streamed`, which asks for the length, and that can be code of the app
        return parts if self.is_sequence else follow_parts(parts, _STREAM)

    return iter_encoded


class _Unreadable:
    code = "json_invalid"


@safely
def _explain(error: BadRequest) -> None:
    """Flask leaves out why it could not read the body."""
    cause: BaseException | None = error
    while cause is not None:
        if isinstance(cause, JSONDecodeError):
            remember_fields(error, {"body": _Unreadable()})
            return
        cause = cause.__cause__ or cause.__context__


def _measure_json(original: Any) -> Any:
    def get_json(self: Request, *args: Any, **kwargs: Any) -> Any:
        with measure(_JSON):
            try:
                return original(self, *args, **kwargs)
            except BadRequest as error:
                _explain(error)
                raise

    return get_json


def measure_work() -> None:
    patch(Request, "get_json", _measure_json)
    patch(Request, "_load_form_data", _measure_with(_FORM))
    patch(templating, "_render", _measure_with(_VIEW))
    patch(DefaultJSONProvider, "response", _measure_with(_WRITE))
    patch(Response, "iter_encoded", _measure_parts)
