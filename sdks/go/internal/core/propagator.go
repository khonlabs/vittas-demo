package core

import (
	"context"

	"go.opentelemetry.io/otel/propagation"
	"go.opentelemetry.io/otel/trace"
)

// Continues the trace of the caller. Vittas gets every step, also of a trace that the caller did not choose to record.
// Other services get to know what the caller chose, because many of them record a trace only when they are told to.
type propagator struct{ propagation.TraceContext }

func (p propagator) Inject(ctx context.Context, headers propagation.TextMapCarrier) {
	own := trace.SpanContextFromContext(ctx)
	if step := enclosing(ctx); step != nil && step.entry.isUnsampled() && own.TraceID() == step.Span().SpanContext().TraceID() {
		ctx = trace.ContextWithSpanContext(ctx, own.WithTraceFlags(own.TraceFlags()&^trace.FlagsSampled))
	}
	p.TraceContext.Inject(ctx, headers)
}
