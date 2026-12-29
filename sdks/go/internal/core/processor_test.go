package core

import (
	"context"
	"testing"

	"go.opentelemetry.io/otel/propagation"
	sdktrace "go.opentelemetry.io/otel/sdk/trace"
	"go.opentelemetry.io/otel/sdk/trace/tracetest"
	"go.opentelemetry.io/otel/trace"
)

// Such as `otelgin`, which starts a server span from the headers of the caller
func TestARequestThatOtherMiddlewareMeasuresTooIsCountedOnce(t *testing.T) {
	recorder := tracetest.NewSpanRecorder()
	provider := sdktrace.NewTracerProvider(sdktrace.WithSpanProcessor(cleaner{recorder}))
	before := running.Swap(&Runtime{framework: "gin", ownsProvider: true, tracer: tracerOf(provider), firstEntry: func() {}})
	defer running.Store(before)
	for name, headers := range map[string]propagation.MapCarrier{
		"a caller without a trace": {},
		"a caller with a trace":    {"traceparent": "00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01"},
	} {
		for _, scope := range []string{"go.opentelemetry.io/contrib/instrumentation/github.com/gin-gonic/gin/otelgin", "example.com/shop"} {
			t.Run(name+" and "+scope, func(t *testing.T) {
				recorder.Reset()
				ctx, request := StartRequest(context.Background(), Incoming{Method: "GET", Headers: headers})
				_, span := provider.Tracer(scope).Start(propagation.TraceContext{}.Extract(ctx, headers), "GET /orders/:id",
					trace.WithSpanKind(trace.SpanKindServer))
				span.End()
				request.End(Answer{Route: "/orders/:id", Status: 200})
				sent := recorder.Ended()
				inner, own := sent[0], sent[1]
				if inner.SpanKind() != trace.SpanKindInternal || own.SpanKind() != trace.SpanKindServer {
					t.Errorf("got the kinds %v and %v", inner.SpanKind(), own.SpanKind())
				}
				if inner.Parent().SpanID() != own.SpanContext().SpanID() {
					t.Errorf("the span went under %v and not under the request", inner.Parent().SpanID())
				}
				for _, value := range inner.Attributes() {
					if value.Key == aroundKey {
						t.Error("the mark was sent")
					}
				}
			})
		}
	}
}
