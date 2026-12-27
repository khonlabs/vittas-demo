"""Sends spans to the receiver."""

import gzip
import os
from collections.abc import Sequence

from opentelemetry.sdk.trace import ReadableSpan
from opentelemetry.sdk.trace.export import SpanExporter, SpanExportResult

from .connection import Route
from .encode import encode_spans
from .settings import API_KEY_HEADER


class OwnExporter(SpanExporter):
    def __init__(self, endpoint: str, api_key: str, route: Route) -> None:
        self._endpoint = endpoint
        self._route = route
        self._headers = {
            "content-type": "application/x-protobuf",
            "content-encoding": "gzip",
            API_KEY_HEADER: api_key,
        }
        # The variable that the exporters for logs and metrics read as well
        self._certificate = os.environ.get("OTEL_EXPORTER_OTLP_CERTIFICATE") or None

    def export(self, spans: Sequence[ReadableSpan]) -> SpanExportResult:
        # The fastest level is almost as small, because spans repeat themselves
        body = gzip.compress(encode_spans(spans), compresslevel=1, mtime=0)
        self._route.post(self._endpoint, data=body, headers=self._headers, verify=self._certificate)
        return SpanExportResult.SUCCESS
