"""A receiver that keeps what it gets, so tests see exactly what leaves the app."""

import gzip
import threading
import time
from collections.abc import Callable, Iterator
from dataclasses import dataclass, field
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import Any

from opentelemetry.proto.collector.logs.v1.logs_service_pb2 import ExportLogsServiceRequest
from opentelemetry.proto.collector.metrics.v1.metrics_service_pb2 import ExportMetricsServiceRequest
from opentelemetry.proto.collector.trace.v1.trace_service_pb2 import ExportTraceServiceRequest

KINDS = {1: "internal", 2: "server", 3: "client", 4: "producer", 5: "consumer"}


def read(value: Any) -> Any:
    match value.WhichOneof("value"):
        case "array_value":
            return [read(item) for item in value.array_value.values]
        case "kvlist_value":
            return read_all(value.kvlist_value.values)
        case None:
            return None
        case kind:
            return getattr(value, kind)


def read_all(attributes: Any) -> dict[str, Any]:
    return {each.key: read(each.value) for each in attributes}


@dataclass
class Span:
    trace: str
    id: str
    parent: str
    name: str
    kind: str
    ms: float
    started_at: int
    ended_at: int
    failed: bool
    message: str
    attributes: dict[str, Any]
    events: list[dict[str, Any]]
    links: int
    scope: str
    resource: dict[str, Any]
    children: list["Span"] = field(default_factory=list)

    def __getitem__(self, name: str) -> Any:
        return self.attributes.get(name)

    @property
    def layer(self) -> Any:
        return self["fw.layer"]

    @property
    def errors(self) -> list[dict[str, Any]]:
        return [event for event in self.events if event["name"] == "exception"]

    def walk(self) -> Iterator["Span"]:
        yield self
        for child in self.children:
            yield from child.walk()

    def step(self, name: str) -> "Span":
        found = [span for span in self.walk() if span.name == name]
        assert len(found) == 1, f"{len(found)} steps are named {name}:\n{self.tree()}"
        return found[0]

    def tree(self) -> str:
        """The steps as text, which is the easiest way to compare a whole request."""

        def lines(span: "Span", depth: int) -> Iterator[str]:
            mark = " !" if span.failed else ""
            yield f"{'  ' * depth}{span.name} [{span.layer}: {span['fw.native']}]{mark}"
            for child in span.children:
                yield from lines(child, depth + 1)

        return "\n".join(lines(self, 0))


@dataclass
class Line:
    trace: str
    span: str
    level: str
    message: str
    logger: str
    attributes: dict[str, Any]
    resource: dict[str, Any]


class Collector:
    def __init__(self) -> None:
        self.spans: list[Span] = []
        self.lines: list[Line] = []
        self.metrics: list[tuple[str, dict[str, Any], Any, dict[str, Any]]] = []
        self.requests: list[tuple[str, dict[str, str]]] = []
        self.bodies: list[bytes] = []
        self.status = 200
        # What an answer has in its head besides the status
        self.headers: dict[str, str] = {}
        self._changed = threading.Condition()
        collector = self

        class Handler(BaseHTTPRequestHandler):
            protocol_version = "HTTP/1.1"

            def do_POST(self) -> None:
                body = self.rfile.read(int(self.headers["content-length"]))
                collector.bodies.append(body)
                if self.headers.get("content-encoding") == "gzip":
                    body = gzip.decompress(body)
                collector.requests.append((self.path, {k.lower(): v for k, v in self.headers.items()}))
                if collector.status == 200:
                    collector._receive(self.path, body)
                self.send_response(collector.status)
                for name, value in {**collector.headers, "content-length": "0"}.items():
                    self.send_header(name, value)
                self.end_headers()

            def log_message(self, *_: Any) -> None:
                pass

        self._server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self._server.daemon_threads = True
        threading.Thread(target=self._server.serve_forever, daemon=True).start()

    @property
    def endpoint(self) -> str:
        return f"http://127.0.0.1:{self._server.server_port}"

    def close(self) -> None:
        self._server.shutdown()
        self._server.server_close()

    def _receive(self, path: str, body: bytes) -> None:
        with self._changed:
            match path:
                case "/v1/traces":
                    self._read_traces(ExportTraceServiceRequest.FromString(body))
                case "/v1/logs":
                    self._read_logs(ExportLogsServiceRequest.FromString(body))
                case "/v1/metrics":
                    self._read_metrics(ExportMetricsServiceRequest.FromString(body))
            self._changed.notify_all()

    def _read_traces(self, request: Any) -> None:
        for resource in request.resource_spans:
            about = read_all(resource.resource.attributes)
            for scope in resource.scope_spans:
                for span in scope.spans:
                    self.spans.append(
                        Span(
                            trace=span.trace_id.hex(),
                            id=span.span_id.hex(),
                            parent=span.parent_span_id.hex(),
                            name=span.name,
                            kind=KINDS[span.kind],
                            ms=(span.end_time_unix_nano - span.start_time_unix_nano) / 1e6,
                            started_at=span.start_time_unix_nano,
                            ended_at=span.end_time_unix_nano,
                            failed=span.status.code == 2,
                            message=span.status.message,
                            attributes=read_all(span.attributes),
                            events=[{"name": e.name, **read_all(e.attributes)} for e in span.events],
                            links=len(span.links),
                            scope=scope.scope.name,
                            resource=about,
                        )
                    )

    def _read_logs(self, request: Any) -> None:
        for resource in request.resource_logs:
            for scope in resource.scope_logs:
                for record in scope.log_records:
                    self.lines.append(
                        Line(
                            trace=record.trace_id.hex(),
                            span=record.span_id.hex(),
                            level=record.severity_text,
                            message=read(record.body),
                            logger=scope.scope.name,
                            attributes=read_all(record.attributes),
                            resource=read_all(resource.resource.attributes),
                        )
                    )

    def _read_metrics(self, request: Any) -> None:
        for resource in request.resource_metrics:
            for scope in resource.scope_metrics:
                for metric in scope.metrics:
                    for point in getattr(metric, metric.WhichOneof("data")).data_points:
                        self.metrics.append(
                            (metric.name, read_all(point.attributes), point, read_all(resource.resource.attributes))
                        )

    def wait_for(self, find: Callable[[], Any], timeout: float = 10) -> Any:
        """Waits until `find` gives something."""
        until = time.monotonic() + timeout
        with self._changed:
            while not (found := find()):
                left = until - time.monotonic()
                assert left > 0, f"Nothing came. There are {[span.name for span in self.spans]}"
                self._changed.wait(left)
            return found

    def traces(self) -> list[Span]:
        """The first span of every trace, with the others inside it in the order in which they started."""
        by_id = {span.id: span for span in self.spans}
        for span in self.spans:
            span.children = []
        roots = []
        for span in sorted(self.spans, key=lambda span: span.started_at):
            around = by_id.get(span.parent)
            (around.children if around else roots).append(span)
        return roots

    def clear(self) -> None:
        with self._changed:
            self.spans.clear()
            self.lines.clear()
            self.metrics.clear()
            self.requests.clear()
            self.bodies.clear()
