package core

import (
	"context"
	"strings"
	"testing"
	"time"

	"go.opentelemetry.io/otel/propagation"
	sdktrace "go.opentelemetry.io/otel/sdk/trace"
	"go.opentelemetry.io/otel/trace"
	"go.opentelemetry.io/otel/trace/noop"
)

// Such as the one of an app that sets up OpenTelemetry itself
type brokenTracer struct{ noop.Tracer }

func (brokenTracer) Start(context.Context, string, ...trace.SpanStartOption) (context.Context, trace.Span) {
	panic("cannot start a span")
}

func TestAMistakeLeavesTheAppItsContext(t *testing.T) {
	before := running.Swap(&Runtime{tracer: brokenTracer{}, firstEntry: func() {}})
	defer running.Store(before)
	ctx := t.Context()
	inside, request := StartRequest(ctx, Incoming{Method: "GET"})
	if inside != ctx || request != nil {
		t.Errorf("a request got %v and %v", inside, request)
	}
	around := trace.ContextWithSpan(ctx, recordingSpan{})
	inside, step := StartStep(around, StepOptions{Name: "find"})
	if inside != around || step != nil {
		t.Errorf("a step got %v and %v", inside, step)
	}
	entered := &HTTPRequest{step: &Step{runtime: running.Load()}}
	inside, _, passage := entered.Enter(ctx, StepOptions{Name: "Tenant"})
	if inside != ctx || passage != nil {
		t.Errorf("a function got %v and %v", inside, passage)
	}
	ran := false
	if err := RunJob(ctx, BackgroundJob{Name: "receipts"}, func(given context.Context) error { ran = given == ctx; return nil }); err != nil || !ran {
		t.Errorf("the job did not run with its context, and gave %v", err)
	}
}

type recordingSpan struct{ noop.Span }

func (recordingSpan) IsRecording() bool { return true }

// Such as an error that asks a cache with a lock, while the one who has the lock writes to the log
type curious struct {
	request *HTTPRequest
	number  int
}

func (c curious) Error() string { return "curious" }
func (c curious) Is(error) bool { return c.request.now() == nil }

func TestAnErrorCanUseTheRequestThatItFails(t *testing.T) {
	provider := sdktrace.NewTracerProvider()
	before := running.Swap(&Runtime{tracer: provider.Tracer("test"), ownsProvider: true, firstEntry: func() {}})
	defer running.Store(before)
	done := make(chan struct{})
	go func() {
		defer close(done)
		ctx, request := StartRequest(context.Background(), Incoming{Method: "GET", Headers: propagation.MapCarrier{}})
		_, _, outer := request.Enter(ctx, StepOptions{Name: "outer"})
		_, _, inner := request.Enter(ctx, StepOptions{Name: "inner"})
		inner.Leave(curious{request, 1}, true)
		outer.Leave(curious{request, 2}, false)
		request.End(Answer{Status: 500})
	}()
	select {
	case <-done:
	case <-time.After(5 * time.Second):
		t.Fatal("the request never ends")
	}
}

func TestTheNameOfARequestIsShort(t *testing.T) {
	provider := sdktrace.NewTracerProvider()
	before := running.Swap(&Runtime{tracer: provider.Tracer("test"), ownsProvider: true, firstEntry: func() {}})
	defer running.Store(before)
	_, request := StartRequest(t.Context(), Incoming{Method: strings.Repeat("A", 100_000), Headers: propagation.MapCarrier{}})
	defer request.End(Answer{Status: 405})
	if name := request.step.span.(sdktrace.ReadOnlySpan).Name(); len(name) != maxMethod {
		t.Errorf("it has %d letters", len(name))
	}
}
