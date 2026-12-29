"""Which app and which process the data comes from."""

import os
import platform
import re
import socket
import sys
from datetime import UTC, datetime
from pathlib import Path

from opentelemetry.sdk.resources import Resource

from .settings import Settings
from .version import deployed_version, project_file


def _about_process() -> dict[str, str]:
    """Every process counts its metrics from zero, so the receiver has to tell them apart. Traces, logs and metrics
    say the same, so what a process measured can be shown next to the requests that it handled."""
    return {
        "service.instance.id": f"{socket.gethostname()}:{os.getpid()}",
        "process.creation.time": datetime.now(UTC).isoformat(timespec="milliseconds").replace("+00:00", "Z"),
    }


class AppResource(Resource):
    """Servers such as Gunicorn load the app once and then copy the process. All three kinds of data keep this one
    object, so it is changed in place to tell the copies apart."""

    def __init__(self, attributes: dict[str, str]) -> None:
        super().__init__(attributes)
        names_itself = "service.instance.id" in attributes
        if not names_itself:
            self._enter_process()
            if hasattr(os, "register_at_fork"):
                os.register_at_fork(after_in_child=self._enter_process)

    def _enter_process(self) -> None:
        super().__init__({**(self.attributes or {}), **_about_process()})

    def merge(self, other: Resource) -> Resource:
        """OpenTelemetry does the same for some attributes, each kind of data for itself."""
        return self

    # There is one for the whole process, and exporters ask for this with every span
    __hash__ = object.__hash__

    def __eq__(self, other: object) -> bool:
        return self is other


def _own_name(folder: Path) -> str:
    name = project_file(folder).get("name")
    # Without a project file, the folder is what the developer calls the app. In an image it often has a name for all.
    return name if isinstance(name, str) else re.sub(r"^(?:app|code|src|workspace)$", "", folder.name)


def _current_folder() -> Path:
    try:
        return Path.cwd()
    except OSError:
        # Someone deleted it while the app runs
        return Path("/")


def describe_app(framework: str, settings: Settings, fallback_name: str) -> AppResource:
    folder = _current_folder()
    options = settings.options
    declared = settings.declared_attributes
    environment = (
        options.get("environment")
        or declared.get("deployment.environment.name")
        or settings.first("APP_ENV", "ENVIRONMENT", "PYTHON_ENV")
    )
    values = {
        "host.name": socket.gethostname(),
        "process.runtime.name": sys.implementation.name,
        "process.runtime.version": platform.python_version(),
        **declared,
        "service.name": options.get("service") or declared.get("service.name") or fallback_name or _own_name(folder),
        "deployment.environment.name": environment,
        "service.version": options.get("version")
        or declared.get("service.version")
        or deployed_version(settings.env, environment, folder)
        or "",
        "fw.name": framework,
    }
    # An app can set a number here, such as a version
    return AppResource({name: str(value) for name, value in values.items() if value})
