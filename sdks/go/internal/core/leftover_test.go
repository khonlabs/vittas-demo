package core

import (
	"context"
	"testing"
	"time"

	"go.opentelemetry.io/otel/propagation"
	sdktrace "go.opentelemetry.io/otel/sdk/trace"
	"go.opentelemetry.io/otel/sdk/trace/tracetest"
	"go.opentelemetry.io/otel/trace"
)

// Nobody can wait for so long in a test
func (e *entry) letPass(passed time.Duration) {
	endedAt := e.endedAt.Load().Add(-passed)
	e.endedAt.Store(&endedAt)
}

func startsIn(ctx context.Context, name string) (context.Context, *Step) {
	return StartStep(ctx, StepOptions{Name: name, Layer: Provider})
}

// A request whose handler has returned, and what works in its context after that
func TestWhatARequestLeavesBehindBelongsToItForAMoment(t *testing.T) {
	recorder := tracetest.NewSpanRecorder()
	provider := sdktrace.NewTracerProvider(sdktrace.WithSpanProcessor(cleaner{recorder}))
	before := running.Swap(&Runtime{framework: "gin", isLeading: always, tracer: tracerOf(provider), firstEntry: func() {}})
	defer running.Store(before)
	start := func() (context.Context, *HTTPRequest) {
		ctx, request := StartRequest(context.Background(), Incoming{Method: "GET", Headers: propagation.MapCarrier{}})
		request.goroutine.leave()
		return ctx, request
	}

	t.Run("what starts within 5 seconds belongs to it, and later work does not", func(t *testing.T) {
		ctx, request := start()
		request.End(Answer{Status: 200})
		if _, step := startsIn(ctx, "soon after"); step == nil {
			t.Error("work right after the request is not a part of it")
		}
		request.step.entry.letPass(6 * time.Second)
		if _, step := startsIn(ctx, "a later round"); step != nil {
			t.Error("a later round is a part of the request")
		}
		if headers := Headers(ctx); len(headers) > 0 {
			t.Errorf("a message for a queue carries %v", headers)
		}
		if trace.SpanContextFromContext(ctx).IsValid() {
			t.Error("a number goes under the request")
		}
		if _, span := provider.Tracer("app").Start(ctx, "span of the app"); span.SpanContext().TraceID() == request.span.SpanContext().TraceID() {
			t.Error("a span of the app goes under the request")
		}
		if RequestIn(ctx) != nil {
			t.Error("a handler that runs in this context would be a part of the request")
		}
	})

	t.Run("a step that still goes on is followed for 10 minutes", func(t *testing.T) {
		ctx, request := start()
		request.End(Answer{Status: 200})
		inside, _ := startsIn(ctx, "report")
		request.step.entry.letPass(time.Minute)
		if _, step := startsIn(ctx, "a later round"); step != nil {
			t.Error("a later round is a part of the request")
		}
		ended, query := startsIn(inside, "query")
		if query == nil {
			t.Fatal("what the report calls is not a part of the request")
		}
		query.End(nil)
		if _, step := startsIn(ended, "what the query left behind"); step == nil {
			t.Error("the report around it goes on, but it is not a part of the request")
		}
		request.step.entry.letPass(9*time.Minute + time.Second)
		if _, step := startsIn(inside, "another query"); step != nil {
			t.Error("a step without an end keeps its request for ever")
		}
	})

	t.Run("a span that the app left open there is not the place of anything", func(t *testing.T) {
		ctx, request := start()
		ctx, _ = provider.Tracer("app").Start(ctx, "polls")
		request.End(Answer{Status: 200})
		request.step.entry.letPass(6 * time.Second)
		if span := currentSpan(WithTrace(ctx)); span != nil {
			t.Errorf("new work goes under %v", span)
		}
	})

	t.Run("a connection that is still open has no limit", func(t *testing.T) {
		ctx, request := start()
		request.step.entry.accept()
		if _, step := startsIn(ctx, "message"); step == nil {
			t.Error("work on an open connection is not a part of its request")
		}
	})
}
