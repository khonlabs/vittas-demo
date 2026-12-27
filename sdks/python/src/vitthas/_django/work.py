"""What a view of Django uses: the body of the request, forms, templates, signals and tasks."""

from typing import Any

from django.core.exceptions import ValidationError
from django.db.models.signals import post_init, pre_init
from django.dispatch import Signal
from django.http import HttpRequest, JsonResponse

from vitthas._core.files import is_app_module
from vitthas._core.functions import measured, module_of, name_of, patch
from vitthas._core.imports import when_imported
from vitthas._core.job import job_right_here
from vitthas._core.safely import safely
from vitthas._core.stand_in import StandIn
from vitthas._core.step import Step, StepOptions, current_step, measure

_BODY = StepOptions("parse body", "pipe", "request.POST", is_lazy=True)
_WRITE = StepOptions("write response", "request", "JsonResponse", is_lazy=True)
_VIEW = StepOptions("render view", "request", "Template.render()", is_lazy=True)
_JINJA = StepOptions("render view", "request", "Jinja2", is_lazy=True)
# Runs for every row that a query gives
_EACH_ROW = (pre_init, post_init)


@safely
def _form(form: Any, *_: Any) -> StepOptions:
    kind = type(form)
    return StepOptions(f"{kind.__qualname__} (body)", "pipe", "Django form", module_of(kind), is_lazy=True)


@safely
def _report_form(form: Any, step: Step) -> None:
    """A form does not raise anything. The page shows it again, with what is wrong."""
    if form.is_bound and form._errors:
        step.report(step.failure_of(ValidationError(form._errors.as_data()), is_answer=True))


def _measure_forms() -> None:
    from django.forms.forms import BaseForm

    def around(original: Any) -> Any:
        def full_clean(self: BaseForm) -> None:
            with measure(_form(self)) as step:
                original(self)
                if step is not None:
                    _report_form(self, step)

        return full_clean

    patch(BaseForm, "full_clean", around)


def _page(options: StepOptions) -> Any:
    def describe(*_: Any, **__: Any) -> StepOptions | None:
        # Each field of a form has a template of its own
        around = current_step()
        return None if around is not None and around.options is options else options

    return lambda original: measured(original, describe)


def _measure_templates() -> None:
    from django.template.backends.django import Template

    patch(Template, "render", _page(_VIEW))


def _measure_jinja() -> None:
    from django.template.backends.jinja2 import Template

    patch(Template, "render", _page(_JINJA))


class _Receiver(StandIn):
    """Stands for a function that a signal calls. Whoever sent the signal gets it back, next to what it said."""

    def __init__(self, receiver: Any) -> None:
        super().__init__(receiver)
        options = StepOptions(name_of(receiver), "provider", "signal receiver", module_of(receiver), is_lazy=True)
        self._run = measured(receiver, options)

    def __call__(self, *args: Any, **kwargs: Any) -> Any:
        return self._run(*args, **kwargs)


@safely
def _measured_receivers(receivers: list[Any]) -> list[Any]:
    return [
        _Receiver(receiver) if is_app_module(getattr(receiver, "__module__", "")) else receiver
        for receiver in receivers
    ]


def _measure_signals(original: Any) -> Any:
    def _live_receivers(self: Signal, sender: Any) -> Any:
        found = original(self, sender)
        if current_step() is None or self in _EACH_ROW:
            return found
        return tuple(_measured_receivers(receivers) or receivers for receivers in found)

    return _live_receivers


@safely
def _task(task: Any) -> StepOptions:
    return StepOptions(task.name, "job", "@task", module_of(task.func))


def _run_task(task: Any) -> Any:
    options = _task(task)
    return measure(None) if options is None else job_right_here(options)


def _measure_tasks() -> None:
    from django.tasks.base import Task

    def around(original: Any) -> Any:
        def call(self: Task, *args: Any, **kwargs: Any) -> Any:
            with _run_task(self):
                return original(self, *args, **kwargs)

        return call

    def around_async(original: Any) -> Any:
        async def acall(self: Task, *args: Any, **kwargs: Any) -> Any:
            with _run_task(self):
                return await original(self, *args, **kwargs)

        return acall

    patch(Task, "call", around)
    patch(Task, "acall", around_async)


def measure_work() -> None:
    patch(HttpRequest, "_load_post_and_files", lambda original: measured(original, _BODY))
    patch(JsonResponse, "__init__", lambda original: measured(original, _WRITE))
    patch(Signal, "_live_receivers", _measure_signals)
    when_imported("django.forms.forms", _measure_forms)
    when_imported("django.template.backends.django", _measure_templates)
    when_imported("django.template.backends.jinja2", _measure_jinja)
    when_imported("django.tasks.base", _measure_tasks)
