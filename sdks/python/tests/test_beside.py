"""An app that measures itself with the packages of OpenTelemetry records the same with and without the SDK, and Vittas
gets every step. Each app runs in a process of its own, because these packages change the framework for good."""

import os
import subprocess
import sys
from pathlib import Path

import pytest
from collector import Collector

HERE = Path(__file__).parent


def _run(
    app: str, endpoint: str, *, is_measured: bool = True, is_set_up: bool = True, sampler: str = "parentbased_always_on"
) -> subprocess.CompletedProcess[str]:
    ran = subprocess.run(
        [sys.executable, HERE / "apps/beside.py", app],
        env={
            "PATH": os.environ["PATH"],
            "PYTHONPATH": str(HERE),
            "OTEL_EXPORTER_OTLP_ENDPOINT": endpoint,
            "OTEL_EXPORTER_OTLP_HEADERS": "x-vittas-key=key",
            "OTEL_SDK_DISABLED": "false",
            "OTEL_TRACES_SAMPLER": sampler,
            **({} if is_measured else {"WITHOUT_VITTAS": "1"}),
            **({} if is_set_up else {"WITHOUT_OWN": "1"}),
        },
        capture_output=True,
        text=True,
        timeout=30,
        check=False,
    )
    assert ran.returncode == 0, ran.stderr
    assert "Skipping" not in ran.stderr
    return ran


def _own_spans(app: str, endpoint: str, *, is_measured: bool = True, is_set_up: bool = True) -> list[str]:
    return sorted(_run(app, endpoint, is_measured=is_measured, is_set_up=is_set_up).stdout.splitlines())


@pytest.mark.parametrize("app", ["fastapi", "django", "flask"])
def test_opentelemetry_of_the_app_records_the_same_and_vittas_gets_every_step(collector: Collector, app: str) -> None:
    collector.clear()
    alone = _own_spans(app, collector.endpoint, is_measured=False)
    assert collector.spans == []
    assert _own_spans(app, collector.endpoint) == alone
    # From the instrumentation, from the app, and from a thread that the app started
    assert any(line.startswith("own < ") for line in alone)
    assert "in a thread < nothing" in alone
    (request,) = (trace for trace in collector.traces() if trace.layer == "request" and "/teas" in trace.name)
    assert request.step("pour").layer == "provider"
    if app == "fastapi":
        messages = [trace for trace in collector.traces() if trace.name.endswith("message")]
        assert [[step.name for step in message.walk()][1:] for message in messages] == [["pour"], ["pour"]]


@pytest.mark.parametrize("app", ["fastapi", "django", "flask"])
def test_vittas_shows_a_request_once_when_the_app_only_turned_these_packages_on(collector: Collector, app: str) -> None:
    collector.clear()
    assert _own_spans(app, collector.endpoint, is_set_up=False) == []
    (request,) = (trace for trace in collector.traces() if "/teas" in trace.name)
    assert request.layer == "request"
    assert not [span for span in collector.spans if str(span["fw.native"]).startswith("opentelemetry.")]
    assert request.step("own").parent == request.step("pour").id
    assert request.step("in a thread").parent == request.step("own").id


@pytest.mark.parametrize("app", ["fastapi", "django", "flask"])
@pytest.mark.parametrize(("sampler", "flag"), [("always_off", "00"), ("always_on", "01")])
def test_the_next_service_hears_what_the_app_decided_and_vittas_gets_every_step(
    collector: Collector, app: str, sampler: str, flag: str
) -> None:
    collector.clear()
    ran = _run(app, collector.endpoint, sampler=sampler)
    (said,) = (line for line in ran.stderr.splitlines() if line.startswith("said "))
    assert set(said.split()[1:]) == {flag}
    assert bool(ran.stdout) == (sampler == "always_on")
    (request,) = (trace for trace in collector.traces() if trace.layer == "request" and "/teas" in trace.name)
    assert request.step("pour").layer == "provider"
