"""Where in the code an exception was raised."""

import sys
from types import CodeType, FrameType, TracebackType
from typing import NamedTuple

from .causes import causes_of
from .files import file_of, is_own

# Enough to reach the code of the app from the inside of a library
_MAX_FRAMES = 64


class Frame(NamedTuple):
    """One call. Keeps no variables of the app, unlike the frames of Python."""

    code: CodeType
    line: int
    module: str
    # Only tells calls of the same function apart
    call: int


def _frame(frame: FrameType, line: int | None) -> Frame:
    return Frame(frame.f_code, line or 0, frame.f_globals.get("__name__") or "", id(frame))


def _callers_of(caught_in: FrameType) -> list[Frame]:
    """Who called the function that an exception was caught in, starting with the outermost.
    An exception only knows the way from there to where it was raised."""
    callers: list[Frame] = []
    current: FrameType | None = sys._getframe(1)
    while current is not None and current is not caught_in:
        current = current.f_back
    while current is not None and len(callers) < _MAX_FRAMES:
        current = current.f_back
        if current is not None:
            callers.append(_frame(current, current.f_lineno))
    return callers[::-1]


def _raised_through(trace: TracebackType | None) -> list[Frame]:
    frames = []
    while trace is not None:
        frames.append(_frame(trace.tb_frame, trace.tb_lineno))
        trace = trace.tb_next
    return frames


def _join(outer: list[Frame], inner: list[Frame]) -> list[Frame]:
    """An exception that was made from another one was raised in a function that the other one passed through."""
    if not inner:
        return outer
    for index in range(len(outer) - 1, -1, -1):
        if outer[index].call == inner[0].call:
            return outer[:index] + inner
    return outer + inner


def stack_of(error: BaseException, root: BaseException) -> list[Frame]:
    """From the outermost call to where the root cause was raised. Has to be asked while the exception is handled,
    because frameworks clear it afterwards."""
    trace = error.__traceback__
    frames = _callers_of(trace.tb_frame) if trace else []
    chain = causes_of(error)
    for cause in chain if any(each is root for each in chain) else [*chain, root]:
        frames = _join(frames, _raised_through(cause.__traceback__))
    return [frame for frame in frames if not is_own(frame.module)][-_MAX_FRAMES:]


def describe_stack(frames: list[Frame]) -> str:
    """In the format of Python, without the lines of code."""
    lines = [
        f'\n  File "{file_of(frame.code.co_filename, frame.module)}", line {frame.line}, in {frame.code.co_qualname}'
        for frame in frames
    ]
    return "Traceback (most recent call last):" + "".join(lines)
