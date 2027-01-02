"""How the SDK starts and stops with an app. Each test runs one, because a process can only start the SDK once."""

import os
import signal
import socket
import subprocess
import sys
import textwrap
import time
from collections.abc import Callable
from pathlib import Path
from types import SimpleNamespace
from typing import Any

import pytest
from collector import Collector
from fastapi import FastAPI

from vittas._send import process as measures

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
                "OTEL_EXPORTER_OTLP_HEADERS": "x-vittas-key=key",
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
    return [line for line in app.stderr.splitlines() if line.startswith("[vittas]")]


def test_what_is_left_is_sent_when_the_app_ends(run: App, collector: Collector) -> None:
    app = run("""
        import vittas
        vittas.start()
        with vittas.job("work"):
            pass
    """)
    assert (app.returncode, app.stderr) == (0, "")
    assert [span.name for span in collector.spans] == ["work"]
    headers = dict(collector.requests)["/v1/traces"]
    assert headers["x-vittas-key"] == "key"
    assert headers["content-encoding"] == "gzip"


def test_what_is_left_is_sent_when_the_app_is_stopped(run: App, collector: Collector) -> None:
    def stop(process: subprocess.Popen[str]) -> None:
        assert process.stdout is not None
        process.stdout.readline()
        process.send_signal(signal.SIGTERM)

    app = run(
        """
        import time, vittas
        vittas.start()
        with vittas.job("work"):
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
        import vittas
        vittas.start()
        raise RuntimeError("no tea in the house")
    """)
    assert app.returncode == 1
    assert app.stderr.endswith("RuntimeError: no tea in the house\n")
    (span,) = collector.spans
    assert (span.name, span["fw.uncaught"], span.failed) == ("App process", True, True)
    assert span.errors[0]["exception.message"] == "no tea in the house"


def uncaught(collector: Collector) -> dict[str, tuple[str, str]]:
    """The name, the message and the parent of what nobody caught."""
    names = {span.id: span.name for span in collector.spans}
    return {
        span.name: (span.errors[0]["exception.message"], names.get(span.parent, ""))
        for span in collector.spans
        if span["fw.uncaught"]
    }


def test_a_thread_that_ends_with_an_exception_is_sent_and_python_says_what_it_says_without_the_sdk(
    run: App, collector: Collector
) -> None:
    code = """
        import sys, threading, vittas

        def brew():
            raise RuntimeError("no tea")

        {start}
        with vittas.job("work"):
            thread = threading.Thread(target=brew, name="brewing")
            thread.start()
            thread.join()
        # Ends only the thread, and that is no mistake
        thread = threading.Thread(target=sys.exit, args=(1,))
        thread.start()
        thread.join()
        print("still here")
    """
    app = run(code.format(start="vittas.start()"))
    assert (app.returncode, app.stdout) == (0, "still here\n")
    assert app.stderr.startswith("Exception in thread brewing:\n")
    assert app.stderr.endswith("RuntimeError: no tea\n")
    assert uncaught(collector) == {"Thread": ("no tea", "work")}
    (work,) = [span for span in collector.spans if span.name == "work"]
    assert not work.failed


def test_what_an_app_logs_about_the_exception_of_a_thread_belongs_to_what_started_the_thread(
    run: App, collector: Collector
) -> None:
    app = run("""
        import logging, threading, vittas

        def brew():
            raise RuntimeError("no tea")

        threading.excepthook = lambda ended: logging.error("%s ended", ended.thread.name)
        vittas.start()
        with vittas.job("work"):
            thread = threading.Thread(target=brew, name="brewing")
            thread.start()
            thread.join()
    """)
    assert app.returncode == 0
    (line,) = collector.lines
    (work,) = [span for span in collector.spans if span.name == "work"]
    assert (line.message, line.trace, line.span) == ("brewing ended", work.trace, work.id)


def test_an_exception_that_passed_a_step_or_a_job_is_sent_where_it_was_raised(run: App, collector: Collector) -> None:
    app = run("""
        import threading, vittas
        vittas.start()

        @vittas.trace
        def brew(what):
            raise RuntimeError(f"no {what}")

        def work(what):
            with vittas.job("in a thread"):
                brew(what)

        # Its job has failed, and the thread has nothing to add to that
        threads = [threading.Thread(target=work, args=("tea",))]
        with vittas.job("work"):
            threads.append(threading.Thread(target=brew, args=("milk",)))
            for thread in threads:
                thread.start()
                thread.join()
        work("cup")
    """)
    assert app.returncode == 1
    assert uncaught(collector) == {"Thread": ("no milk", "brew"), "App process": ("no cup", "brew")}
    assert sorted((trace.name, trace.failed) for trace in collector.traces()) == [
        ("in a thread", True),
        ("in a thread", True),
        ("work", False),
    ]


@pytest.mark.parametrize("loop", ["asyncio", "uvloop"])
def test_a_task_that_nobody_waits_for_is_sent_when_it_fails(run: App, collector: Collector, loop: str) -> None:
    app = run(f"""
        import asyncio, gc, vittas, {loop}
        vittas.start()

        async def brew():
            raise RuntimeError("no tea")

        def pour():
            raise RuntimeError("no cup")

        async def main():
            with vittas.job("work"):
                task = asyncio.create_task(brew())
                asyncio.get_running_loop().call_later(0.01, pour)
            await asyncio.sleep(0.05)
            with vittas.job("another"):
                del task
                gc.collect()
            print("still here")

        with asyncio.Runner(loop_factory={loop}.new_event_loop) as runner:
            runner.run(main())
    """)
    assert (app.returncode, app.stdout) == (0, "still here\n"), app.stderr
    assert "Task exception was never retrieved" in app.stderr
    # Older versions of Python and uvloop do not tell where the work began
    assert uncaught(collector) == {
        "Task that nobody waited for": ("no tea", "work" if sys.version_info >= (3, 12) else ""),
        "Callback of the event loop": ("no cup", "work" if loop == "asyncio" else ""),
    }


def test_an_exception_that_the_app_handles_later_is_not_sent(run: App, collector: Collector) -> None:
    app = run("""
        import asyncio, gc, vittas
        vittas.start()

        async def brew():
            raise RuntimeError("no tea")

        async def main():
            with vittas.job("work"):
                task = asyncio.create_task(brew())
                await asyncio.sleep(0.05)
                try:
                    await task
                except RuntimeError as error:
                    print(error)
                await asyncio.gather(brew(), brew(), return_exceptions=True)
                try:
                    await asyncio.gather(brew(), brew())
                except RuntimeError as error:
                    print(error)
            left = asyncio.create_task(asyncio.sleep(10))
            await asyncio.sleep(0)
            left.cancel()

        asyncio.run(main())
        gc.collect()
    """)
    assert (app.returncode, app.stdout, app.stderr) == (0, "no tea\nno tea\n", "")
    assert uncaught(collector) == {}


def test_what_the_app_does_about_such_exceptions_itself_still_happens(run: App, collector: Collector) -> None:
    app = run("""
        import asyncio, threading

        def brew():
            raise RuntimeError("no tea")

        async def brew_slowly():
            brew()

        def before(ended):
            print("thread:", ended.exc_value)

        threading.excepthook = before

        async def main():
            loop = asyncio.get_running_loop()

            def handle(given, about):
                print("task:", about["exception"], given is loop)

            loop.set_exception_handler(handle)
            import vittas
            vittas.start()
            assert loop.get_exception_handler() is handle
            thread = threading.Thread(target=brew)
            thread.start()
            thread.join()
            asyncio.create_task(brew_slowly())
            await asyncio.sleep(0.05)

        asyncio.run(main())
    """)
    assert (app.returncode, app.stdout, app.stderr) == (0, "thread: no tea\ntask: no tea True\n", "")
    assert uncaught(collector) == {"Thread": ("no tea", ""), "Task that nobody waited for": ("no tea", "")}


@pytest.mark.skipif(sys.platform != "linux", reason="The others do not tell what a process may use")
@pytest.mark.parametrize(
    ("limit", "share"), [("max 100000", 0.25), ("250000 100000", 0.25), ("150000 100000", 0.5), ("50000 100000", 0.5)]
)
def test_the_use_of_processors_is_a_share_of_what_the_process_may_use(
    limit: str, share: float, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    (tmp_path / "group").write_text("0::/shop\n")
    (tmp_path / "shop").mkdir()
    (tmp_path / "shop/cpu.max").write_text(f"{limit}\n")
    clock = SimpleNamespace(process_time=iter([0.0, 5.0]).__next__, monotonic=iter([0.0, 10.0]).__next__)
    monkeypatch.setattr(measures, "_GROUP", tmp_path / "group")
    monkeypatch.setattr(measures, "_GROUPS", tmp_path)
    monkeypatch.setattr(measures, "time", clock)
    monkeypatch.setattr(os, "sched_getaffinity", lambda _: {0, 3})
    assert measures._processor_share()() == share


def test_without_a_key_the_app_runs_and_hears_about_it_once(run: App, collector: Collector) -> None:
    app = run(
        """
        import vittas
        vittas.start()
        vittas.start()
        with vittas.job("work"), vittas.trace("step"):
            print(vittas.headers())
        vittas.counter("orders").add(1)
        vittas.flush()
        """,
        OTEL_EXPORTER_OTLP_HEADERS="",
    )
    assert (app.returncode, app.stdout) == (0, "{}\n")
    assert len(said(app)) == 1
    assert "No API key is set" in said(app)[0]
    assert not collector.requests


def test_an_address_that_is_none_does_not_stop_the_app(run: App) -> None:
    app = run("import vittas; vittas.start(); print('fine')", OTEL_EXPORTER_OTLP_ENDPOINT="nonsense")
    assert (app.returncode, app.stdout) == (0, "fine\n")
    assert said(app) == [
        '[vittas] Could not start. Your app keeps running without sending anything: "nonsense" is not an address, '
        "such as http://localhost:4318"
    ]


def test_an_app_ends_in_time_and_says_once_that_nobody_answers(run: App) -> None:
    began = time.monotonic()
    app = run(
        """
        import logging, vittas
        vittas.start()
        for _ in range(3):
            with vittas.job("work"):
                logging.getLogger("shop").warning("hello")
            vittas.flush()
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
        import time, vittas
        vittas.start()
        with vittas.job("work"):
            pass
        began = time.monotonic()
        # As servers do, which send themselves a signal after they have stopped
        for _ in range(3):
            vittas.flush()
        print(time.monotonic() - began)
        """,
        OTEL_EXPORTER_OTLP_ENDPOINT="http://127.0.0.1:9",
    )
    assert float(app.stdout) < 2.5
    assert len(said(app)) == 1


def test_a_key_that_was_revoked_is_said_in_plain_words(run: App, collector: Collector) -> None:
    collector.status = 401
    app = run("import vittas; vittas.start()\nwith vittas.job('work'): pass")
    assert said(app) == [
        "[vittas] The API key is wrong or has been revoked. Find the key on your project's Connect page."
    ]


def test_data_is_sent_again_after_a_404(run: App, collector: Collector) -> None:
    """Some proxies answer that while the receiver behind them restarts."""
    collector.status = 404

    def come_back(_: subprocess.Popen[str]) -> None:
        while not collector.requests:
            time.sleep(0.01)
        # The first one has its answer by then, and the next one comes after half a second
        time.sleep(0.1)
        collector.status = 200

    app = run("import vittas; vittas.start()\nwith vittas.job('work'): pass", come_back, OTEL_METRICS_EXPORTER="none")
    assert [span.name for span in collector.spans] == ["work"]
    assert len(collector.requests) == 2
    assert said(app) == []


def test_settings_can_come_from_a_file(run: App, collector: Collector, tmp_path: Path) -> None:
    (tmp_path / ".env").write_text("export OTEL_SERVICE_NAME='tea house'\nPASSWORD=hunter2\n")
    run("import vittas; vittas.start()\nwith vittas.job('work'): pass", OTEL_SERVICE_NAME="")
    # An empty variable is set, and says that the app has no name
    run("import vittas, os; os.environ.pop('OTEL_SERVICE_NAME'); vittas.start()\nwith vittas.job('work'): pass")
    assert collector.spans[-1].resource["service.name"] == "tea house"


OWN_OPENTELEMETRY = """
        from opentelemetry import trace
        from opentelemetry.sdk.trace import TracerProvider
        from opentelemetry.sdk.trace.export import ConsoleSpanExporter, SimpleSpanProcessor
        provider = TracerProvider()
        provider.add_span_processor(SimpleSpanProcessor(ConsoleSpanExporter(formatter=lambda span: span.name + "\\n")))
        trace.set_tracer_provider(provider)
"""
OWN_START = """
        import vittas
        vittas.start()
"""


@pytest.mark.parametrize("start", [OWN_OPENTELEMETRY + OWN_START, OWN_START + OWN_OPENTELEMETRY])
def test_an_app_with_its_own_opentelemetry_keeps_it_and_vittas_runs_beside_it(
    run: App, collector: Collector, start: str
) -> None:
    app = run(f"""{start}
        tracer = trace.get_tracer("shop")
        with tracer.start_as_current_span("own"), vittas.job("work"):
            with tracer.start_as_current_span("own query"):
                print(trace.get_current_span().parent is not None)
    """)
    assert app.stdout.splitlines() == ["True", "own query", "own"]
    assert said(app) == []
    assert [span.name for span in collector.spans] == ["work"]


def test_copies_of_the_process_send_what_they_measured(run: App, collector: Collector) -> None:
    app = run("""
        import multiprocessing, vittas
        vittas.start()

        def work(number):
            with vittas.job(f"work {number}"):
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


def test_a_copy_does_not_wait_for_what_a_thread_was_doing_when_it_was_made(run: App, collector: Collector) -> None:
    app = run("""
        import os, signal, threading, vittas
        from vittas._core import step
        from vittas._send import pools
        vittas.start()

        def hold():
            with step._lock, pools._lock:
                is_held.set()
                is_copied.wait()

        is_held, is_copied = threading.Event(), threading.Event()
        threading.Thread(target=hold).start()
        is_held.wait()
        child = os.fork()
        is_copied.set()
        if child == 0:
            signal.alarm(5)
            with vittas.job("work"):
                pass
            pools.look()
            vittas.flush()
            os._exit(0)
        print(os.waitpid(child, 0)[1])
    """)
    assert (app.returncode, app.stdout) == (0, "0\n"), app.stderr
    assert [span.name for span in collector.spans] == ["work"]


@pytest.mark.parametrize("is_sentry_first", [True, False])
def test_threads_do_their_work_when_sentry_measures_them_as_well(
    run: App, collector: Collector, is_sentry_first: bool
) -> None:
    app = run(f"""
        import threading, time, sentry_sdk, vittas

        starts = [sentry_sdk.init, vittas.start]
        for start in starts if {is_sentry_first} else reversed(starts):
            start()

        @vittas.trace
        def send_mail():
            time.sleep(0.01)
            print("sent")

        class Mailer(threading.Thread):
            def run(self):
                send_mail()

        with vittas.job("work"):
            for thread in threading.Thread(target=send_mail), Mailer(), threading.Timer(0, send_mail):
                thread.start()
                thread.join()
    """)
    assert (app.stdout, app.stderr) == ("sent\n" * 3, "")
    (work,) = collector.traces()
    assert [step.name for step in work.children] == ["send_mail"] * 3


def test_an_answer_in_parts_is_followed_when_sentry_put_something_around_it(run: App, collector: Collector) -> None:
    app = run("""
        import time, sentry_sdk
        sentry_sdk.init()

        import django
        from django.conf import settings
        from django.http import StreamingHttpResponse
        from django.urls import path
        from vittas import trace

        @trace
        def find_orders():
            time.sleep(0.01)

        def rows(request):
            def make():
                yield b"x" * 100
                find_orders()
                raise RuntimeError("half way")
            return StreamingHttpResponse(make())

        urlpatterns = [path("rows/", rows)]
        settings.configure(ROOT_URLCONF=__name__, ALLOWED_HOSTS=["*"], INSTALLED_APPS=["vittas.django"])
        django.setup()

        from django.core.wsgi import get_wsgi_application
        from wsgiref.util import setup_testing_defaults
        environ = {"PATH_INFO": "/rows/"}
        setup_testing_defaults(environ)
        answer = get_wsgi_application()(environ, lambda *_: None)
        try:
            list(answer)
        except RuntimeError as error:
            print(error)
        answer.close()
    """)
    assert (app.stdout, said(app)) == ("half way\n", [])
    (request,) = collector.traces()
    assert (request.name, request.failed, request["http.response.body.size"]) == ("GET /rows/", True, 100)
    (writing,) = [step for step in request.children if step.name == "write response"]
    assert [step.name for step in writing.children] == ["find_orders"]


def test_a_time_limit_reaches_the_app_also_when_the_sdk_is_at_work(run: App, collector: Collector) -> None:
    app = run("""
        import random, signal, vittas
        vittas.start()

        class TooLate(Exception):
            pass

        def stop(*_):
            raise TooLate

        @vittas.trace
        def look():
            pass

        signal.signal(signal.SIGALRM, stop)
        random.seed(1)
        seen = 0
        for _ in range(300):
            try:
                with vittas.job("work"):
                    signal.setitimer(signal.ITIMER_REAL, random.uniform(0.0005, 0.003))
                    for _ in range(100_000):
                        look()
            except TooLate:
                seen += 1
        print(seen)
    """)
    assert (app.stdout, said(app)) == ("300\n", [])


def test_a_copy_for_one_piece_of_work_ends_soon_when_vittas_is_silent(run: App, collector: Collector) -> None:
    with socket.create_server(("127.0.0.1", 0)) as silent:
        app = run(
            """
            import multiprocessing, time, vittas
            vittas.start()

            def work():
                with vittas.job("work"):
                    pass

            process = multiprocessing.get_context("fork").Process(target=work)
            began = time.monotonic()
            process.start()
            process.join()
            print(time.monotonic() - began)
            """,
            OTEL_EXPORTER_OTLP_ENDPOINT=f"http://127.0.0.1:{silent.getsockname()[1]}",
        )
    assert float(app.stdout) < 1.5


@pytest.mark.parametrize("command", ["migrate", "test"])
def test_a_command_of_django_sends_nothing_whatever_the_project_calls_it(
    run: App, collector: Collector, command: str
) -> None:
    app = run(f"""
        import sys, vittas
        from django.conf import settings
        from django.core.management import ManagementUtility

        sys.argv = ["shop", "{command}"]
        databases = {{"default": {{"ENGINE": "django.db.backends.sqlite3", "NAME": ":memory:"}}}}
        settings.configure(INSTALLED_APPS=["vittas.django"], DATABASES=databases)
        ManagementUtility(sys.argv).execute()
        with vittas.job("work"):
            pass
    """)
    assert app.returncode == 0 or command == "test", app.stderr
    assert (collector.spans, said(app)) == ([], [])


def test_what_the_app_put_around_psycopg_keeps_working(run: App, collector: Collector) -> None:
    app = run("""
        import functools, psycopg, vittas

        def around(name, original):
            def connect(*args, **kwargs):
                print(name)
                return original(*args, **kwargs)
            return functools.wraps(original)(connect)

        class Method:
            # What wrapt puts there, which the packages of OpenTelemetry use
            def __init__(self, original):
                self.original = original

            def __get__(self, owner, kind):
                return around(f"by {kind.__name__}", self.original.__get__(owner, kind))

        class Tea(psycopg.Connection):
            pass

        psycopg.connect = around("by name", psycopg.connect)
        psycopg.Connection.connect = Method(vars(psycopg.Connection)["connect"])
        vittas.start()
        with vittas.job("work"):
            for connect in psycopg.connect, psycopg.Connection.connect, Tea.connect:
                try:
                    connect("host=127.0.0.1 port=1")
                except psycopg.OperationalError:
                    pass
    """)
    assert (app.stdout, said(app)) == ("by name\nby Connection\nby Tea\n", []), app.stderr
    (work,) = collector.traces()
    assert [step.name for step in work.children] == ["connect"] * 3


def test_a_copy_counts_from_zero(run: App, collector: Collector) -> None:
    app = run("""
        import os, vittas
        vittas.start()
        orders = vittas.counter("orders")
        orders.add(3)
        child = os.fork()
        if child == 0:
            orders.add(1)
            vittas.flush()
            os._exit(0)
        os.waitpid(child, 0)
    """)
    assert app.returncode == 0, app.stderr
    assert sorted(point.as_int for name, _, point, _ in collector.metrics if name == "orders") == [1, 3]


def test_a_number_that_takes_long_to_read_keeps_nothing_waiting(run: App, collector: Collector) -> None:
    app = run("""
        import time, vittas
        vittas.start()
        vittas.gauge("queue", lambda: time.sleep(30))
        with vittas.job("work"):
            pass
        began = time.monotonic()
        vittas.flush()
        print(time.monotonic() - began)
    """)
    assert app.returncode == 0
    assert float(app.stdout) < 1.5
    assert [span.name for span in collector.spans] == ["work"]


def test_nothing_is_lost_while_vittas_restarts(run: App, collector: Collector) -> None:
    collector.status = 503

    def come_back(_: subprocess.Popen[str]) -> None:
        while len(collector.requests) < 3:
            time.sleep(0.01)
        time.sleep(0.1)
        collector.status = 200

    app = run(
        """
        import time, vittas
        vittas.start()
        for number in range(30):
            with vittas.job(f"work {number}"):
                time.sleep(0.1)
        """,
        come_back,
        OTEL_METRICS_EXPORTER="none",
    )
    assert app.returncode == 0
    assert sorted(span.name for span in collector.spans) == sorted(f"work {number}" for number in range(30))


@pytest.mark.parametrize(
    "broken",
    [
        "import fastapi.routing; del fastapi.routing.APIRoute",
        "import starlette.applications; del starlette.applications.Starlette.build_middleware_stack",
        "import os, tempfile; os.chdir(folder := tempfile.mkdtemp()); os.rmdir(folder)",
        "import sys; sys.stderr = None",
        "import sys; sys.argv = []",
    ],
)
def test_an_app_runs_in_a_world_that_we_did_not_expect(run: App, broken: str) -> None:
    app = run(f"""
        from fastapi import FastAPI
        import vittas.fastapi
        {broken}
        app = FastAPI()
        print(vittas.fastapi.vittas(app) is app)
    """)
    assert (app.returncode, app.stdout) == (0, "True\n"), app.stderr


def test_an_event_loop_is_only_watched_while_metrics_are_sent(run: App) -> None:
    code = """
        import asyncio
        from fastapi import FastAPI
        from vittas._send.process import loop_delay
        from vittas.fastapi import vittas

        app = vittas(FastAPI())

        async def nothing(*_):
            return {"type": "http.request", "body": b""}

        async def main():
            scope = {"type": "http", "method": "GET", "path": "/", "query_string": b"", "headers": []}
            await app(scope, nothing, nothing)
            await asyncio.sleep(0.1)
            print(len(loop_delay._delays) > 0)

        asyncio.run(main())
    """
    assert run(code).stdout == "True\n"
    assert run(code, OTEL_METRICS_EXPORTER="none").stdout == "False\n"


def test_the_tests_of_an_app_send_nothing(run: App, collector: Collector) -> None:
    app = run("import sys, types; sys.modules['pytest'] = types.ModuleType('pytest')\nimport vittas; vittas.start()")
    assert (app.returncode, app.stderr) == (0, "")
    assert not collector.requests


OWN_FASTAPI = """
        import asyncio
        from asgi import ask
        from fastapi import FastAPI
        from opentelemetry import trace
        from opentelemetry.sdk.trace import TracerProvider
        from opentelemetry.sdk.trace.export import ConsoleSpanExporter, SimpleSpanProcessor
        from vittas.fastapi import vittas
"""
measures_itself = pytest.mark.skipif(
    not hasattr(FastAPI(), "_telemetry"), reason="FastAPI measures requests itself since 0.142"
)


@measures_itself
def test_a_fastapi_app_with_a_destination_of_its_own_keeps_its_traces_whole(run: App, collector: Collector) -> None:
    app = run(
        f"""{OWN_FASTAPI}
        own = TracerProvider()
        line = lambda span: f"{{span.name}} {{span.parent is not None}}\\n"
        own.add_span_processor(SimpleSpanProcessor(ConsoleSpanExporter(formatter=line)))
        app = vittas(FastAPI(telemetry={{"tracer_provider": own, "operation_spans": False}}))

        @app.get("/teas")
        async def teas():
            with own.get_tracer("shop").start_as_current_span("own"):
                return trace.get_current_span().parent.span_id == asked[-1].span_id

        asked = []

        @app.middleware("http")
        async def ask_first(request, call_next):
            asked.append(trace.get_current_span().get_span_context())
            return await call_next(request)

        print(asyncio.run(ask(app, "GET", "/teas")).body.decode())
        """,
        PYTHONPATH=str(Path(__file__).parent),
    )
    assert app.returncode == 0, app.stderr
    assert "true" in app.stdout
    request = next(span for span in collector.spans if span.layer == "request")
    assert (request.parent, request.name) == ("", "GET /teas")


@measures_itself
def test_fastapi_does_not_send_the_same_requests_to_vittas_itself(run: App) -> None:
    app = run(
        f"""{OWN_FASTAPI}
        app = vittas(FastAPI())
        print(app._telemetry["auto_configure"])
        """,
        PYTHONPATH=str(Path(__file__).parent),
        FASTAPI_OTEL_AUTO_CONFIGURE="true",
    )
    assert (app.returncode, app.stdout) == (0, "False\n"), app.stderr
