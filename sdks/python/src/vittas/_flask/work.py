"""What a view of Flask uses: the body of the request, templates and the answer."""

from collections.abc import Callable
from typing import Any

from flask import templating
from flask.json.provider import DefaultJSONProvider
from werkzeug.wrappers import Request, Response

from vittas._core.functions import measured, patch
from vittas._core.step import StepOptions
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
        return follow_parts(parts, _STREAM) if self.is_streamed else parts

    return iter_encoded


def measure_work() -> None:
    patch(Request, "get_json", _measure_with(_JSON))
    patch(Request, "_load_form_data", _measure_with(_FORM))
    patch(templating, "_render", _measure_with(_VIEW))
    patch(DefaultJSONProvider, "response", _measure_with(_WRITE))
    patch(Response, "iter_encoded", _measure_parts)
