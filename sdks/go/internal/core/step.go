package core

import (
	"context"
	"slices"
	"sync"
	"time"

	"go.opentelemetry.io/otel/attribute"
	"go.opentelemetry.io/otel/trace"
)

// Notable is how long work takes that helps to explain a slow request, also when it calls nothing else.
// Only tests change it, because on a busy machine anything can take a millisecond.
var Notable = time.Millisecond

// Work that starts itself again and again, such as polling, puts every round inside the one before it.
// Without an end, the first request that started it would keep every round in memory for as long as the app runs.
const maxDepth = 100

// StepOptions says what a step is.
type StepOptions struct {
	Name  string
	Layer Layer
	// Native is what the framework calls this step.
	Native     string
	Attributes []attribute.KeyValue
	// Kind is only for a step whose layer does not say it.
	Kind trace.SpanKind
	// It is what a middleware does after the functions behind it, see Passage
	afterNext bool
	// Lazy steps are only sent when they took a millisecond, failed, or something ran inside them.
	Lazy bool
	// Function is where the code of the step is. An error in Go does not say where it was made, so this has to.
	Function *Function
	// StartedAt is for work that is known only after it was done.
	StartedAt time.Time
}

// Vittas counts each server span as a request. The layer of a request also has steps, such as writing the answer,
// so only StartRequest makes a server span.
var kinds = map[Layer]trace.SpanKind{
	Job:      trace.SpanKindConsumer,
	DB:       trace.SpanKindClient,
	External: trace.SpanKindClient,
}

// Step is one part of a request or job.
type Step struct {
	runtime *Runtime
	options StepOptions
	// The span it goes under, which can be one that the app made with OpenTelemetry
	parent    trace.Span
	around    *Step
	entry     *entry
	depth     int
	startedAt time.Time

	mutex   sync.Mutex
	span    trace.Span
	kept    bool
	ended   bool
	endedAt time.Time
	// It failed, and nobody knows yet what the caller got for it
	undecided bool
	// What the app said about it with RecordError
	reported *failure
}

// StartStep starts a step inside the request or job of the context. Outside of one it gives nil, which can be used like any other step.
func StartStep(ctx context.Context, options StepOptions) (inside context.Context, step *Step) {
	// Also when something goes wrong here, the app goes on with its own context
	inside = ctx
	defer safely()
	runtime := running.Load()
	if runtime == nil {
		return ctx, nil
	}
	traced := WithTrace(ctx)
	parent, around := surroundings(traced)
	if parent == nil || !isLocal(parent) {
		return ctx, nil
	}
	step = newStep(traced, runtime, options, around, parent)
	return step.within(ctx), step
}

// The trace of another service is not a request of this one
func isLocal(span trace.Span) bool {
	_, isStep := span.(stepSpan)
	return isStep || span.IsRecording()
}

func newStep(ctx context.Context, runtime *Runtime, options StepOptions, around *Step, parent trace.Span) *Step {
	step := &Step{runtime: runtime, options: options, around: around, parent: parent, startedAt: options.StartedAt}
	if step.startedAt.IsZero() {
		step.startedAt = time.Now()
	}
	if around != nil {
		step.depth = around.depth + 1
		step.entry = around.entry
	}
	if step.depth > maxDepth {
		return nil
	}
	if !options.Lazy {
		step.span = step.start(ctx)
		step.Keep()
	}
	return step
}

// Requests and jobs are always sent, and can go on with the trace of another service
func (s *Step) begin(ctx context.Context) {
	s.startedAt = time.Now()
	s.span = s.start(ctx)
}

func (s *Step) isLongOver() bool { return s != nil && s.entry.isLongOver(s.isRunning) }

// Says whether this step is not over, or one around it is not
func (s *Step) isRunning() bool {
	for step := s; step != nil; step = step.around {
		step.mutex.Lock()
		ended := step.ended
		step.mutex.Unlock()
		if !ended {
			return true
		}
	}
	return false
}

func (s *Step) within(ctx context.Context) context.Context {
	if s == nil {
		return ctx
	}
	return &stepContext{Context: ctx, step: s}
}

// Span gives the span of the step. Most lazy steps are never sent, so it is made when something first needs it.
func (s *Step) Span() trace.Span {
	s.mutex.Lock()
	defer s.mutex.Unlock()
	if s.span == nil {
		s.span = s.start(context.Background())
	}
	return s.span
}

func (s *Step) start(ctx context.Context) trace.Span {
	options := s.options
	kind := options.Kind
	if kind == trace.SpanKindUnspecified {
		kind = kinds[options.Layer]
	}
	if s.parent != nil {
		ctx = trace.ContextWithSpan(ctx, s.parent)
	}
	attributes := slices.Concat(options.Attributes, []attribute.KeyValue{
		attribute.String("fw.name", s.runtime.framework),
		attribute.String("fw.layer", string(options.Layer)),
		attribute.String("fw.native", options.Native),
	})
	name := options.Name
	if options.afterNext {
		name += " after next()"
	}
	_, span := s.runtime.tracer.Start(ctx, name,
		trace.WithTimestamp(s.startedAt), trace.WithSpanKind(kind), trace.WithAttributes(attributes...))
	return span
}

// Describe adds what is known only after the step has started.
func (s *Step) Describe(attributes ...attribute.KeyValue) {
	if s != nil {
		s.Span().SetAttributes(attributes...)
	}
}

// Rename gives the step a name that is known only after it has started.
func (s *Step) Rename(name string) {
	if s != nil {
		s.Span().SetName(name)
	}
}

// Keep makes sure that the step is sent, however short it was, because something ran inside it.
// It may already have ended when work it left behind starts.
func (s *Step) Keep() {
	if s == nil {
		return
	}
	s.mutex.Lock()
	known := s.kept
	s.kept = true
	isReady := !known && s.ended && !s.undecided
	s.mutex.Unlock()
	if known {
		return
	}
	s.around.Keep()
	if isReady {
		s.send()
	}
}

func (s *Step) send() { s.Span().End(trace.WithTimestamp(s.endedAt)) }

// End ends the step. An error waits until it is known what the caller got for it.
func (s *Step) End(err error) {
	if s == nil {
		return
	}
	defer safely()
	var problem *failure
	if err != nil {
		problem = &failure{err: err, stack: callers(), function: s.options.Function}
	}
	s.end(problem)
}

func (s *Step) end(problem *failure) {
	if problem == nil {
		problem = s.reportedFailure()
	}
	if problem == nil {
		s.finish(false)
	} else {
		s.fail(problem)
	}
}

// Another goroutine may report an error at any moment
func (s *Step) reportedFailure() *failure {
	s.mutex.Lock()
	defer s.mutex.Unlock()
	return s.reported
}

// EndWithEntry ends the step together with its request or job, if nothing has ended it before.
func (s *Step) EndWithEntry() {
	if s != nil {
		s.entry.watch(s)
	}
}

// Discard is for work that turned out to be none, so the step is never sent.
func (s *Step) Discard() {
	if s == nil {
		return
	}
	s.mutex.Lock()
	s.ended = true
	s.mutex.Unlock()
	s.entry.forget(s)
}

// The clock of the machine can jump, and a step that ends before it started is not accepted
func (s *Step) now() time.Time { return s.startedAt.Add(time.Since(s.startedAt)) }

// Says whether this was the first time
func (s *Step) finish(undecided bool) bool {
	s.mutex.Lock()
	if s.ended {
		s.mutex.Unlock()
		return false
	}
	s.ended, s.undecided, s.endedAt = true, undecided, s.now()
	isKept := s.kept
	s.mutex.Unlock()
	s.entry.forget(s)
	switch {
	case undecided:
	case isKept:
		s.send()
	case s.endedAt.Sub(s.startedAt) >= Notable:
		s.Keep()
	}
	return true
}

func (s *Step) fail(failure *failure) {
	if s.finish(true) {
		s.entry.decideLater(failedStep{s, failure})
	}
}

func (s *Step) decide(failure *failure, outcome outcome) {
	defer safely()
	// Also when describing the error goes wrong
	defer s.sendDecided()
	failure.record(s, outcome)
}

func (s *Step) sendDecided() {
	s.mutex.Lock()
	s.undecided = false
	isKept := s.kept
	s.mutex.Unlock()
	if isKept {
		s.send()
	} else {
		s.Keep()
	}
}
