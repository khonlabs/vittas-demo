package core

import (
	"context"
	"testing"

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
