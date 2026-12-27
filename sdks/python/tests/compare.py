"""Runs a sample app twice, each time in a process of its own."""

import os
import subprocess
import sys
from pathlib import Path

_WITH_SDK = {
    "OTEL_EXPORTER_OTLP_HEADERS": "x-vitthas-key=key",
    # Nothing listens here
    "OTEL_EXPORTER_OTLP_ENDPOINT": "http://127.0.0.1:9",
}


def _ask(app: str, env: dict[str, str]) -> subprocess.Popen[str]:
    script = Path(__file__).with_name("answers.py")
    given = {name: value for name, value in os.environ.items() if not name.startswith(("OTEL_", "SHOP_"))}
    # Some answers have a set in them, which has another order in every process
    return subprocess.Popen(
        [sys.executable, "-W", "ignore", script, app],
        stdout=subprocess.PIPE,
        text=True,
        env={**given, "PYTHONHASHSEED": "0", **env},
    )


def assert_same_answers(app: str) -> None:
    processes = [_ask(app, _WITH_SDK), _ask(app, {})]
    with_sdk, without = [process.communicate()[0].splitlines() for process in processes]
    assert [process.returncode for process in processes] == [0, 0]
    assert len(with_sdk) > 1_000
    # Not as one text, because pytest takes minutes to describe where they are different
    assert [pair for pair in zip(with_sdk, without, strict=True) if pair[0] != pair[1]] == []
