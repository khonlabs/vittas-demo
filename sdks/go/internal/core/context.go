package core

import (
	"context"
	"slices"
	"sync"
	"sync/atomic"

	"go.opentelemetry.io/otel/attribute"
	"go.opentelemetry.io/otel/codes"
	"go.opentelemetry.io/otel/trace"
	"go.opentelemetry.io/otel/trace/noop"
)

// StepKey finds what work in a context belongs to: a step, or a request that moves on from one step to the next.
// It is text because a `fiber.Ctx` is a context too, and only text finds what was put in it.
const StepKey = "vittas.step"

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
		if isLeading() {
			return spanOf(c.step)
		}
	}
	return c.Context.Value(key)
}

// Libraries ask for the current span themselves, such as for the trace of a number
func spanOf(step *Step) any {
	if step.isLongOver() {
		return nil
	}
	return stepSpan{step: step}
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
		if isLeading() {
			return spanOf(c.request.now())
		}
	}
	return c.Context.Value(key)
}

// RequestIn gives the request that a context belongs to, if it is measured.
func RequestIn(ctx context.Context) *HTTPRequest {
	request, _ := ctx.Value(requestKey{}).(*HTTPRequest)
	if request == nil || request.now().isLongOver() {
		return nil
	}
	return request
}

// RequestAround also gives the request of this goroutine, when the app went on with a context that knows nothing about it.
func RequestAround(ctx context.Context) *HTTPRequest {
	if request := RequestIn(ctx); request != nil {
		return request
	}
	return RequestIn(contextOf(labelsOfGoroutine()))
}

// The step that work in this context belongs to. What a request or job leaves behind belongs to it for a moment only.
func enclosing(ctx context.Context) *Step {
	if step := stepIn(ctx); step != nil {
		return step
	}
	// Only once, because an app can make the two contexts lead to each other
	if request := requestContextOf(ctx); request != nil {
		return stepIn(request)
	}
	return nil
}

func stepIn(ctx context.Context) *Step {
	if step := anyStepIn(ctx); !step.isLongOver() {
		return step
	}
	return nil
}

func anyStepIn(ctx context.Context) *Step {
	switch found := ctx.Value(StepKey).(type) {
	case *Step:
		return found
	case *HTTPRequest:
		return found.now()
	}
	return nil
}

// A context that is left over from a request or job that has long ended. The app can have put a span of its own into it.
type leftContext struct{ context.Context }

func (c leftContext) Value(key any) any {
	switch key {
	case StepKey, requestKey{}:
		return nil
	case spanKey:
		if isLeading() {
			return nil
		}
	}
	return c.Context.Value(key)
}

// The contexts of frameworks can hide the one of their request, see LookInside
var insideOf atomic.Pointer[[]func(context.Context) context.Context]
var learning sync.Mutex

// LookInside is for a framework whose own context does not give what the context of its request has, such as Gin.
// `find` gives that one, or nil for any other context. Call it once for each framework.
func LookInside(find func(context.Context) context.Context) {
	learning.Lock()
	defer learning.Unlock()
	var known []func(context.Context) context.Context
	if before := insideOf.Load(); before != nil {
		known = slices.Clone(*before)
	}
	known = append(known, find)
	insideOf.Store(&known)
}

func requestContextOf(ctx context.Context) context.Context {
	if known := insideOf.Load(); known != nil {
		for _, find := range *known {
			if request := find(ctx); request != nil {
				return request
			}
		}
	}
	return nil
}

// Whatever a framework uses again for its next request, see KeepValues
var keepers []func(context.Context) context.Context

// KeepValues is for a framework whose own context serves the next request as soon as this one ends, such as Fiber.
// `keep` gives a context with the same values that stays as it is, or nil for any other context.
func KeepValues(keep func(context.Context) context.Context) {
	learning.Lock()
	defer learning.Unlock()
	keepers = append(slices.Clip(keepers), keep)
}

// A context for work that goes on after its request. The SDK looks under what it has put around the context itself.
// What the app put around it cannot be opened.
func lasting(ctx context.Context) context.Context {
	switch own := ctx.(type) {
	case *stepContext:
		return own.step.within(lasting(own.Context))
	case *labeledContext:
		return lasting(own.original)
	}
	learning.Lock()
	known := keepers
	learning.Unlock()
	for _, keep := range known {
		if kept := keep(ctx); kept != nil {
			return kept
		}
	}
	return context.WithoutCancel(ctx)
}

// Shows what the context of the request knows about its trace
type openedContext struct {
	context.Context
	request context.Context
}

func (c *openedContext) Value(key any) any {
	switch key {
	case StepKey, spanKey, requestKey{}:
		return c.request.Value(key)
	}
	return c.Context.Value(key)
}

// The span that new work in this context goes under. The ones of an app with its own OpenTelemetry are not for Vittas.
func currentSpan(ctx context.Context) trace.Span {
	if isLeading() {
		span, _ := ctx.Value(spanKey).(trace.Span)
		return span
	}
	if step := stepIn(ctx); step != nil {
		return stepSpan{step: step}
	}
	return nil
}

// OpenTelemetry finds the span that `currentSpan` gives in this context, and nothing of the app
func onlyOurs(ctx context.Context) context.Context {
	if isLeading() {
		return ctx
	}
	return trace.ContextWithSpan(ctx, currentSpan(ctx))
}

// What new work in this context goes under. The request can move on to its next function at any moment,
// so both have to come from the same answer.
func surroundings(ctx context.Context) (parent trace.Span, around *Step) {
	parent = currentSpan(ctx)
	if own, isStep := parent.(stepSpan); isStep {
		return parent, own.step
	}
	return parent, enclosing(ctx)
}

// WithTrace gives a context that OpenTelemetry can read too. The context of a framework, such as a `*gin.Context`, may not be one,
// and code that has no context at all belongs to what its goroutine works on.
func WithTrace(ctx context.Context) context.Context {
	if anyStepIn(ctx).isLongOver() {
		return leftContext{ctx}
	}
	if currentSpan(ctx) != nil {
		return ctx
	}
	if step := enclosing(ctx); step != nil {
		if request := requestContextOf(ctx); request != nil {
			return &openedContext{ctx, request}
		}
		return step.within(ctx)
	}
	return enclosing(contextOf(labelsOfGoroutine())).within(ctx)
}

// Stands for the span of a step until someone needs it. The step itself decides when it ends.
type stepSpan struct {
	noop.Span
	step *Step
}

// Whoever asks for the id refers to the step, so it has to be sent. Vittas waits a minute for one that never comes.
func (s stepSpan) SpanContext() trace.SpanContext {
	s.step.Keep()
	return s.step.Span().SpanContext()
}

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
