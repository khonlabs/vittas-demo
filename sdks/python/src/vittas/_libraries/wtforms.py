"""The forms of WTForms, also with Flask-WTF."""

from typing import Any

from wtforms.form import Form
from wtforms.validators import ValidationError

from vittas._core.functions import module_of, name_of, patch
from vittas._core.invalid import remember_fields
from vittas._core.safely import safely
from vittas._core.step import Step, StepOptions, current_step, measure

_NATIVE = "WTForms form"


@safely
def _describe(form: Form) -> StepOptions | None:
    around = current_step()
    if around is not None and around.options.native == _NATIVE:
        # A field of a form can be a form as well
        return None
    kind = type(form)
    return StepOptions(f"{name_of(kind)} (body)", "pipe", _NATIVE, module_of(kind), is_lazy=True)


@safely
def _report(form: Form, step: Step) -> None:
    """A form does not raise anything. The page shows it again, with what is wrong."""
    # What is wrong with the whole form has no name
    errors = {name or "__all__": problems for name, problems in form.errors.items()}
    step.report(step.failure_of(remember_fields(ValidationError(), errors), is_answer=True))


def _measure_form(original: Any) -> Any:
    def validate(self: Form, *args: Any, **kwargs: Any) -> Any:
        with measure(_describe(self)) as step:
            is_valid = original(self, *args, **kwargs)
            if not is_valid and step is not None:
                _report(self, step)
            return is_valid

    return validate


def measure_library() -> None:
    patch(Form, "validate", _measure_form)
