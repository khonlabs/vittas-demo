"""Requests to other services, the same for every library that sends them."""

from collections.abc import Iterable
from urllib.parse import SplitResult, urlsplit

from opentelemetry.trace import Status, StatusCode
from opentelemetry.util.types import AttributeValue

from vittas._core.clean import clean_url
from vittas._core.propagation import trace_headers
from vittas._core.safely import safely
from vittas._core.step import Step, StepOptions


def _port_of(address: SplitResult) -> int | None:
    try:
        return address.port
    except ValueError:
        # Such as `http://shop:80a`, which the library refuses next
        return None


@safely
def describe(method: str, url: str, native: str) -> StepOptions:
    address = urlsplit(url)
    cleaned = clean_url(address)
    attributes: dict[str, AttributeValue] = {"http.request.method": method, "url.full": cleaned.url}
    if address.hostname:
        attributes["server.address"] = address.hostname
    if port := _port_of(address):
        attributes["server.port"] = port
    server = address.netloc.rpartition("@")[2]
    return StepOptions(f"{method} {cleaned.target}", "external", native, attributes, server=server or None)


@safely
def answered(step: Step | None, status: int | None) -> None:
    # An app can answer its own requests, and leave this out
    if step is None or status is None:
        return
    step.span.set_attribute("http.response.status_code", status)
    if status >= 400:
        step.span.set_attribute("error.type", str(status))
        step.span.set_status(Status(StatusCode.ERROR))


@safely
def headers_to_add(given: Iterable[str]) -> dict[str, str]:
    """What the request has to carry so that the other service continues this trace. `given` are the names of the
    headers that it has, because an app can do this by itself."""
    return {} if any(name.lower() == "traceparent" for name in given) else trace_headers()
