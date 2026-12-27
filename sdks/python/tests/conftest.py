from collections.abc import Iterator

import pytest
from collector import Collector

from vitthas import _start
from vitthas._core import step


@pytest.fixture(scope="session")
def collector() -> Iterator[Collector]:
    """The SDK can only start once in a process, so all tests of a file share one receiver."""
    collector = Collector()
    # The tests of an app send nothing, and here it is what we want to see
    _start.is_test = lambda: False
    # A machine that is busy for a millisecond must not add a step to what a test expects.
    # What the apps want to show takes longer than this.
    step._NOTABLE_NS = 20_000_000
    yield collector
    collector.close()
