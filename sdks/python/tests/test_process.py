"""How the SDK starts and stops with an app. Each test runs one, because a process can only start the SDK once."""

import os
import signal
import subprocess
import sys
import textwrap
import time
from collections.abc import Callable
from pathlib import Path
from typing import Any

import pytest
from collector import Collector

App = Callable[..., subprocess.CompletedProcess[str]]


@pytest.fixture
def run(collector: Collector, tmp_path: Path) -> App:
    """Runs an app in a folder of its own, with the variables of the Connect page."""
    collector.clear()
    collector.status = 200

    def run_app(code: str, before: Callable[[subprocess.Popen[str]], None] | None = None, **env: str) -> Any:
        file = tmp_path / "app.py"
        file.write_text(textwrap.dedent(code))
        process = subprocess.Popen(
            [sys.executable, file],
            cwd=tmp_path,
            env={
                "PATH": os.environ["PATH"],
                "OTEL_EXPORTER_OTLP_ENDPOINT": collector.endpoint,
                "OTEL_EXPORTER_OTLP_HEADERS": "x-vitthas-key=key",
                "OTEL_SERVICE_NAME": "shop",
                **env,
            },
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
        )
        if before is not None:
            before(process)
        out, err = process.communicate(timeout=20)
        return subprocess.CompletedProcess(process.args, process.returncode, out, err)

    return run_app


def said(app: Any) -> list[str]:
    """What the SDK told the developer."""
    return [line for line in app.stderr.splitlines() if line.startswith("[vitthas]")]


def test_what_is_left_is_sent_when_the_app_ends(run: App, collector: Collector) -> None:
    app = run("""
        import vitthas
        vitthas.start()
        with vitthas.job("work"):
            pass
    """)
    assert (app.returncode, app.stderr) == (0, "")
    assert [span.name for span in collector.spans] == ["work"]
    headers = dict(collector.requests)["/v1/traces"]
    assert headers["x-vitthas-key"] == "key"
    assert headers["content-encoding"] == "gzip"


def test_what_is_left_is_sent_when_the_app_is_stopped(run: App, collector: Collector) -> None:
    def stop(process: subprocess.Popen[str]) -> None:
        assert process.stdout is not None
        process.stdout.readline()
        process.send_signal(signal.SIGTERM)

    app = run(
        """
        import time, vitthas
        vitthas.start()
        with vitthas.job("work"):
            pass
        print("ready", flush=True)
        time.sleep(30)
        """,
        stop,
    )
    assert app.returncode == -signal.SIGTERM
    assert [span.name for span in collector.spans] == ["work"]


def test_an_exception_that_ends_the_app_is_sent_and_still_ends_it(run: App, collector: Collector) -> None:
    app = run("""
        import vitthas
        vitthas.start()
        raise RuntimeError("no tea in the house")
    """)
    assert app.returncode == 1
    assert app.stderr.endswith("RuntimeError: no tea in the house\n")
    (span,) = collector.spans
    assert (span.name, span["fw.uncaught"], span.failed) == ("App process", True, True)
    assert span.errors[0]["exception.message"] == "no tea in the house"


def test_without_a_key_the_app_runs_and_hears_about_it_once(run: App, collector: Collector) -> None:
    app = run(
        """
        import vitthas
        vitthas.start()
        vitthas.start()
        with vitthas.job("work"), vitthas.trace("step"):
            print(vitthas.headers())
        vitthas.counter("orders").add(1)
        vitthas.flush()
        """,
        OTEL_EXPORTER_OTLP_HEADERS="",
    )
    assert (app.returncode, app.stdout) == (0, "{}\n")
    assert len(said(app)) == 1
    assert "No API key is set" in said(app)[0]
    assert not collector.requests


def test_an_address_that_is_none_does_not_stop_the_app(run: App) -> None:
    app = run("import vitthas; vitthas.start(); print('fine')", OTEL_EXPORTER_OTLP_ENDPOINT="nonsense")
    assert (app.returncode, app.stdout) == (0, "fine\n")
    assert said(app) == [
        '[vitthas] Could not start. Your app keeps running without sending anything: "nonsense" is not an address, '
        "such as http://localhost:4318"
    ]


def test_an_app_ends_in_time_and_says_once_that_nobody_answers(run: App) -> None:
    began = time.monotonic()
    app = run(
        """
        import logging, vitthas
        vitthas.start()
        for _ in range(3):
            with vitthas.job("work"):
                logging.getLogger("shop").warning("hello")
            vitthas.flush()
        """,
        OTEL_EXPORTER_OTLP_ENDPOINT="http://127.0.0.1:1",
    )
    assert app.returncode == 0
    assert len(said(app)) == 1
    assert "Cannot send data to http://127.0.0.1:1" in said(app)[0]
    assert time.monotonic() - began < 9


def test_an_app_waits_only_once_when_nobody_answers(run: App) -> None:
    app = run(
        """
        import time, vitthas
        vitthas.start()
        with vitthas.job("work"):
            pass
        began = time.monotonic()
        # As servers do, which send themselves a signal after they have stopped
        for _ in range(3):
            vitthas.flush()
        print(time.monotonic() - began)
        """,
        OTEL_EXPORTER_OTLP_ENDPOINT="http://127.0.0.1:9",
    )
    assert float(app.stdout) < 2.5
    assert len(said(app)) == 1


def test_a_key_that_was_revoked_is_said_in_plain_words(run: App, collector: Collector) -> None:
    collector.status = 401
    app = run("import vitthas; vitthas.start()\nwith vitthas.job('work'): pass")
    assert said(app) == [
        "[vitthas] The API key is wrong or has been revoked. Find the key on your project's Connect page."
    ]


def test_settings_can_come_from_a_file(run: App, collector: Collector, tmp_path: Path) -> None:
    (tmp_path / ".env").write_text("export OTEL_SERVICE_NAME='tea house'\nPASSWORD=hunter2\n")
    run("import vitthas; vitthas.start()\nwith vitthas.job('work'): pass", OTEL_SERVICE_NAME="")
    # An empty variable is set, and says that the app has no name
    run("import vitthas, os; os.environ.pop('OTEL_SERVICE_NAME'); vitthas.start()\nwith vitthas.job('work'): pass")
    assert collector.spans[-1].resource["service.name"] == "tea house"


def test_an_app_with_its_own_opentelemetry_keeps_it(run: App, collector: Collector) -> None:
    app = run("""
        import time
        from opentelemetry import trace
        from opentelemetry.sdk.trace import TracerProvider
        from opentelemetry.sdk.trace.export import ConsoleSpanExporter, SimpleSpanProcessor
        provider = TracerProvider()
        provider.add_span_processor(SimpleSpanProcessor(ConsoleSpanExporter(formatter=lambda span: span.name + "\\n")))
        trace.set_tracer_provider(provider)

        import vitthas
        vitthas.start()
        with vitthas.job("work"), vitthas.trace("step"):
            with trace.get_tracer("shop").start_as_current_span("own"):
                pass
    """)
    assert app.stdout.split() == ["own", "step", "work"]
    assert len(said(app)) == 1
    assert "already sets up OpenTelemetry" in said(app)[0]
    assert not collector.spans


def test_copies_of_the_process_send_what_they_measured(run: App, collector: Collector) -> None:
    app = run("""
        import multiprocessing, vitthas
        vitthas.start()

        def work(number):
            with vitthas.job(f"work {number}"):
                pass

        if __name__ == "__main__":
            work(0)
            context = multiprocessing.get_context("fork")
            children = [context.Process(target=work, args=(number,)) for number in (1, 2)]
            for child in children:
                child.start()
            for child in children:
                child.join()
    """)
    assert app.returncode == 0, app.stderr
    assert sorted(span.name for span in collector.spans) == ["work 0", "work 1", "work 2"]
    assert len({span.resource["service.instance.id"] for span in collector.spans}) == 3


def test_the_tests_of_an_app_send_nothing(run: App, collector: Collector) -> None:
    app = run("import sys, types; sys.modules['pytest'] = types.ModuleType('pytest')\nimport vitthas; vitthas.start()")
    assert (app.returncode, app.stderr) == (0, "")
    assert not collector.requests
