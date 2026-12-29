package core

import (
	"context"
	"strconv"
	"time"

	"go.opentelemetry.io/otel/attribute"
	"go.opentelemetry.io/otel/propagation"
)

// TraceCaller measures the function that calls it until the function that it returns is called.
func TraceCaller(ctx *context.Context, err *error) (end func()) {
	end = func() {}
	defer safely()
	if !Started() || ctx == nil || *ctx == nil {
		return end
	}
	// Skips `runtime.Callers`, this function and the public one that calls it
	function := caller(3)
	native := "service function"
	if function.isMethod {
		native = "service method"
	}
	inside, step := StartStep(*ctx, StepOptions{Name: firstOf(function.Name, "anonymous function"), Layer: Provider, Native: native, Lazy: true})
	if step == nil {
		return end
	}
	inside, goroutine := occupy(inside)
	*ctx = inside
	return func() {
		goroutine.leave()
		if value := recover(); value != nil {
			step.panicked(value)
			panic(value)
		}
		if err == nil {
			step.End(nil)
		} else {
			step.End(*err)
		}
	}
}

// Only for a function that `defer` calls. The panic itself goes on afterwards.
func (s *Step) panicked(value any) {
	defer safely()
	s.fail(newPanic(value))
}

// RecordError says what went wrong, for a handler that answers by itself instead of returning the error.
func RecordError(ctx context.Context, err error) {
	defer safely()
	step := enclosing(WithTrace(ctx))
	if step == nil || err == nil {
		return
	}
	if step.report(&failure{err: err, stack: callers()}) {
		return
	}
	// The function goes on after its step has ended, such as behind a `http.TimeoutHandler` that gave up
	function := caller(3)
	_, late := StartStep(ctx, StepOptions{Name: firstOf(function.Name, "anonymous function"), Layer: Provider, Native: "after the answer", Function: function})
	late.End(err)
}

// Says whether it was in time
func (s *Step) report(problem *failure) bool {
	s.mutex.Lock()
	defer s.mutex.Unlock()
	if s.ended {
		return false
	}
	s.reported = problem
	return true
}

// Report says what went wrong in the function that runs now, for a framework where that does not end the function.
func (r *HTTPRequest) Report(err error) {
	if r == nil || err == nil {
		return
	}
	defer safely()
	r.mutex.Lock()
	step, function := r.step, (*Function)(nil)
	if r.current != nil {
		step, function = r.current.step, r.current.options.Function
	}
	r.mutex.Unlock()
	if step != nil {
		step.report(&failure{err: err, stack: callers(), function: function})
	}
}

// Go runs work that the caller does not wait for, such as sending an email after the answer.
func Go(ctx context.Context, name string, run func(context.Context)) {
	inside, step := StartStep(lasting(ctx), StepOptions{Name: name, Layer: Provider, Native: "goroutine"})
	if step == nil {
		go run(inside)
		return
	}
	go func() {
		inside, goroutine := occupy(inside)
		defer func() {
			goroutine.leave()
			if value := recover(); value != nil {
				// Nothing catches this, so the process ends before the request does
				step.Describe(attribute.Bool("fw.uncaught", true))
				step.panicked(value)
				step.entry.decide(failed)
				PanicAgain(value)
			}
			step.End(nil)
		}()
		run(inside)
	}()
}

// BackgroundJob says what a job is and who asked for it.
type BackgroundJob struct {
	// Name is the name of the queue or the schedule, such as `receipts`.
	Name string
	// Headers carry the trace of the request that asked for this job, as `Headers` gave them. Without them, the job gets its own trace.
	Headers map[string]string
}

const (
	// When a message was sent, in milliseconds since 1970
	sentAtHeader = "vittas-sent-at"
	// A trace with a longer gap in the middle says little about either end, so the job gets a trace of its own
	maxWait = time.Minute
)

func (j BackgroundJob) parent() context.Context {
	sentAt, err := strconv.ParseInt(j.Headers[sentAtHeader], 10, 64)
	if err == nil && time.Since(time.UnixMilli(sentAt)) > maxWait {
		return context.Background()
	}
	return propagation.TraceContext{}.Extract(context.Background(), propagation.MapCarrier(j.Headers))
}

// Headers gives what a message has to carry so that whoever handles it continues this trace. Empty outside of one.
func Headers(ctx context.Context) map[string]string {
	headers := propagation.MapCarrier{}
	SendContext(ctx, headers)
	if len(headers) > 0 {
		headers[sentAtHeader] = strconv.FormatInt(time.Now().UnixMilli(), 10)
	}
	return headers
}

// RunJob runs one background job, such as a message of a queue or a run of a schedule.
func RunJob(ctx context.Context, job BackgroundJob, run func(context.Context) error) error {
	return runJob(ctx, job.parent(), StepOptions{Name: job.Name, Layer: Job, Native: "job"}, run)
}

func runJob(ctx, parent context.Context, options StepOptions, run func(context.Context) error) (err error) {
	inside, step := startJob(ctx, parent, options)
	if step == nil {
		return run(ctx)
	}
	inside, goroutine := occupy(inside)
	returned := false
	defer func() {
		goroutine.leave()
		if returned {
			step.endJob(err)
			return
		}
		value := recover()
		if value == nil {
			// `runtime.Goexit` ends the goroutine without a panic
			step.endJob(nil)
			return
		}
		step.panicked(value)
		step.entry.decide(failed)
		PanicAgain(value)
	}()
	err = run(inside)
	returned = true
	return err
}

func startJob(ctx, parent context.Context, options StepOptions) (inside context.Context, step *Step) {
	inside = ctx
	defer safely()
	runtime := running.Load()
	if runtime == nil {
		return ctx, nil
	}
	runtime.firstEntry()
	started := &Step{runtime: runtime, entry: newEntry(parent), kept: true, options: options}
	started.begin(parent)
	return started.within(ctx), started
}

func (s *Step) endJob(err error) {
	defer safely()
	hidden := s.entry.failure()
	switch {
	case err != nil:
		s.End(err)
	case hidden != nil:
		s.end(hidden)
	default:
		s.entry.decide(succeeded)
		s.End(nil)
	}
	s.entry.decide(failed)
}
