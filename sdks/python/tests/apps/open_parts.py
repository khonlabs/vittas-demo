"""Answers that stay open, which the apps next to this file give in the same way."""

import asyncio
import logging
import time

# How long an app takes until the first part, and then until the end
FIRST_PART = 0.3
REST = 0.3
LATER_WORK = "looked up the second part"

log = logging.getLogger("shop")
logging.basicConfig(level=logging.INFO)

# The type of each answer that is made in parts, by its address
TYPES = {
    "events": "text/event-stream",
    "tools": "text/event-stream",
    "words": "application/x-ndjson",
    "export": "text/csv",
    "broken": "text/event-stream",
    "silence": "text/event-stream",
}


def parts(name):
    if name == "silence":
        # Without a part from time to time, a server with threads never finds out that the caller has left
        while True:
            yield b": still here\n\n"
            time.sleep(0.05)
    time.sleep(FIRST_PART)
    yield b"data: 1\n\n"
    time.sleep(REST)
    if name == "broken":
        raise RuntimeError("The model stopped")
    log.info(LATER_WORK)
    yield b"data: 2\n\n"


async def parts_async(name):
    if name == "silence":
        await asyncio.Event().wait()
    await asyncio.sleep(FIRST_PART)
    yield b"data: 1\n\n"
    await asyncio.sleep(REST)
    if name == "broken":
        raise RuntimeError("The model stopped")
    log.info(LATER_WORK)
    yield b"data: 2\n\n"
