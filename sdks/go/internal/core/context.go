package core

import (
	"context"

	"go.opentelemetry.io/otel/attribute"
	"go.opentelemetry.io/otel/codes"
	"go.opentelemetry.io/otel/trace"
	"go.opentelemetry.io/otel/trace/noop"
)

// StepKey finds what work in a context belongs to: a step, or a request that moves on from one step to the next.
// It is text because a `*gin.Context` and a `fiber.Ctx` are contexts too, and only text finds what was put in them.
const StepKey = "vitthas.step"

// OpenTelemetry does not export the key of the current span, so ask which one it reads
var spanKey = func() any {
	asked := &askedKey{Context: context.Background()}
	trace.SpanFromContext(asked)
	return asked.key
}()

type askedKey struct {
	context.Context
	key any
}

func (c *askedKey) Value(key any) any {
	c.key = key
	return nil
}

// The usual way, `trace.ContextWithSpan`, needs a span for every step. Most steps are too short to be sent,
// so this one makes the span when someone asks for its id.
type stepContext struct {
	context.Context
	step *Step
}

func (c *stepContext) Value(key any) any {
	switch key {
	case StepKey:
		return c.step
	case spanKey:
		return stepSpan{step: c.step}
	}
	return c.Context.Value(key)
}

// The functions that a request passes through all get the same context, and each of them is another step
type requestContext struct {
	context.Context
	request *HTTPRequest
}

type requestKey struct{}

func (c *requestContext) Value(key any) any {
	switch key {
	case StepKey, requestKey{}:
		return c.request
	case spanKey:
		return stepSpan{step: c.request.now()}
	}
	return c.Context.Value(key)
}

// RequestIn gives the request that a context belongs to, if it is measured.
func RequestIn(ctx context.Context) *HTTPRequest {
	request, _ := ctx.Value(requestKey{}).(*HTTPRequest)
	return request
}

// The step that work in this context belongs to
func enclosing(ctx context.Context) *Step {
	switch found := ctx.Value(StepKey).(type) {
	case *Step:
		return found
	case *HTTPRequest:
		return found.now()
	}
	return nil
}

// The span that new work in this context goes under
func currentSpan(ctx context.Context) trace.Span {
	span, _ := ctx.Value(spanKey).(trace.Span)
	return span
}

// WithTrace gives a context that OpenTelemetry can read too. The context of a framework, such as a `*gin.Context`, may not be one,
// and code that has no context at all belongs to what its goroutine works on.
func WithTrace(ctx context.Context) context.Context {
	if ctx.Value(spanKey) != nil {
		return ctx
	}
	step := enclosing(ctx)
	if step == nil {
		step = enclosing(contextOf(labelsOfGoroutine()))
	}
	return step.within(ctx)
}

// Stands for the span of a step until someone needs it. The step itself decides when it ends.
type stepSpan struct {
	noop.Span
	step *Step
}

func (s stepSpan) SpanContext() trace.SpanContext             { return s.step.Span().SpanContext() }
func (s stepSpan) IsRecording() bool                          { return true }
func (s stepSpan) SetAttributes(values ...attribute.KeyValue) { s.step.Span().SetAttributes(values...) }
func (s stepSpan) SetName(name string)                        { s.step.Span().SetName(name) }
func (s stepSpan) SetStatus(code codes.Code, text string)     { s.step.Span().SetStatus(code, text) }
func (s stepSpan) AddLink(link trace.Link)                    { s.step.Span().AddLink(link) }
func (s stepSpan) TracerProvider() trace.TracerProvider       { return s.step.Span().TracerProvider() }
func (s stepSpan) AddEvent(name string, options ...trace.EventOption) {
	s.step.Span().AddEvent(name, options...)
}
func (s stepSpan) RecordError(err error, options ...trace.EventOption) {
	s.step.Span().RecordError(err, options...)
}
