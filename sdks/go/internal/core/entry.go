package core

import (
	"context"
	"reflect"
	"slices"
	"sync"
	"sync/atomic"
	"time"

	"go.opentelemetry.io/otel/trace"
)

// What the caller of a request or job got
type outcome int

const (
	// The work goes on after the caller got its answer, or nobody asked for it
	unknown outcome = iota
	succeeded
	// The app works correctly, and says that the caller made a mistake
	rejected
	failed
	// The caller did not wait for the answer
	abandoned
)

func outcomeOf(status int) outcome {
	switch {
	case status >= 500:
		return failed
	case status >= 400:
		return rejected
	default:
		return succeeded
	}
}

// An app that goes on after so many failures, such as an import that skips broken lines, has dealt with the first ones.
// Without a limit, a job that runs for days would keep all of them in memory.
const maxFailures = 100

const (
	// Work that starts this long after its request or job is not a part of it anymore. A goroutine that it started can run
	// for as long as the app does.
	maxLeftover = 5 * time.Second
	// A step that began before can take longer, such as an import. But one with a loop in it may never end either.
	maxLongWork = 10 * time.Minute
)

// A step that failed before the request or job around it has ended
type failedStep struct {
	step    *Step
	failure *failure
}

func (f failedStep) decide(outcome outcome) { f.step.decide(f.failure, outcome) }

// The request or job that steps belong to. Whether an error in one of them is a failure depends on how it ends:
// a service that finds nothing returns an error as well, and the caller gets a 404 for it.
type entry struct {
	mutex sync.Mutex
	// When the caller had the whole answer
	endedAt atomic.Pointer[time.Time]
	// The caller knows how it went, so later failures don't wait for that
	answered bool
	// Steps that the app may forget to end, such as a query whose rows it never closes
	open map[*Step]struct{}
	// The latest failures
	waiting []failedStep
	// The latest errors that were recorded. The same one passes through several steps but is a single event.
	recorded []error
	// What went wrong although the answer says that all is well, as in GraphQL
	hidden *failure
	// The service that asked for it does not record this trace
	unsampled bool
}

// `callers` has the trace of whoever asked for this request or job, if there is one
func newEntry(callers context.Context) *entry {
	caller := trace.SpanContextFromContext(callers)
	return &entry{unsampled: caller.IsRemote() && !caller.IsSampled()}
}

// Says whether what runs now only has the context of the request or job because nothing replaced it.
// `isRunning` is about the step around the work.
func (e *entry) isLongOver(isRunning func() bool) bool {
	if e == nil {
		return false
	}
	endedAt := e.endedAt.Load()
	if endedAt == nil {
		return false
	}
	passed := time.Since(*endedAt)
	return passed > maxLongWork || passed > maxLeftover && !isRunning()
}

func (e *entry) isUnsampled() bool { return e != nil && e.unsampled }

func (e *entry) isAnswered() bool {
	if e == nil {
		return false
	}
	e.mutex.Lock()
	defer e.mutex.Unlock()
	return e.answered
}

func (e *entry) fail(problem *failure) {
	e.mutex.Lock()
	defer e.mutex.Unlock()
	if e.hidden == nil {
		e.hidden = problem
	}
}

func (e *entry) failure() *failure {
	e.mutex.Lock()
	defer e.mutex.Unlock()
	return e.hidden
}

// Ends the step together with the request or job, unless it ends before
func (e *entry) watch(step *Step) {
	if e == nil {
		return
	}
	e.mutex.Lock()
	defer e.mutex.Unlock()
	if e.endedAt.Load() != nil {
		return
	}
	if e.open == nil {
		e.open = map[*Step]struct{}{}
	}
	e.open[step] = struct{}{}
}

func (e *entry) forget(step *Step) {
	if e == nil {
		return
	}
	e.mutex.Lock()
	defer e.mutex.Unlock()
	delete(e.open, step)
}

// Decides about a failure when it is known how the request or job ended
func (e *entry) decideLater(failed failedStep) {
	if e == nil {
		failed.decide(unknown)
		return
	}
	e.mutex.Lock()
	result := unknown
	if !e.answered {
		e.waiting = append(e.waiting, failed)
		if len(e.waiting) <= maxFailures {
			e.mutex.Unlock()
			return
		}
		failed, e.waiting = e.waiting[0], e.waiting[1:]
		result = succeeded
	}
	e.mutex.Unlock()
	failed.decide(result)
}

// Decides about every failure, because the request or job has ended
func (e *entry) decide(outcome outcome) {
	if e == nil {
		return
	}
	e.mutex.Lock()
	open, now := e.open, time.Now()
	e.open = nil
	e.endedAt.Store(&now)
	waiting, hidden := e.answer()
	e.mutex.Unlock()
	for step := range open {
		step.End(nil)
	}
	decideAll(waiting, hidden, outcome)
}

// The app has accepted a connection that can stay open for hours. What fails on it shows right away and not at its end.
func (e *entry) accept() {
	e.mutex.Lock()
	waiting, hidden := e.answer()
	e.mutex.Unlock()
	decideAll(waiting, hidden, succeeded)
}

func (e *entry) answer() (waiting []failedStep, hidden *failure) {
	waiting = e.waiting
	e.waiting, e.answered = nil, true
	return waiting, e.hidden
}

// Work that failed first goes first, so an error is recorded in the deepest step
func decideAll(waiting []failedStep, hidden *failure, outcome outcome) {
	// When one of several functions fails, an app often cancels the others, which then fail because of that
	hasReason := hidden != nil && !hidden.isCanceled() ||
		slices.ContainsFunc(waiting, func(failed failedStep) bool { return !failed.failure.isCanceled() })
	for _, failed := range waiting {
		failed.failure.isFollowUp = hasReason && failed.failure.isCanceled()
		failed.decide(outcome)
	}
}

// Says whether this error is a new event, and remembers it
func (e *entry) isNew(err error) bool {
	if e == nil {
		return true
	}
	e.mutex.Lock()
	defer e.mutex.Unlock()
	// Too many others came after it
	if !e.answered {
		return false
	}
	for _, known := range e.recorded {
		if isSame(err, known) {
			return false
		}
	}
	e.recorded = append(e.recorded, err)
	if len(e.recorded) > maxFailures {
		e.recorded = e.recorded[1:]
	}
	return true
}

// An error that wraps another one tells about the same event
func isSame(err, known error) bool { return isWithin(err, known) || isWithin(known, err) }

func isWithin(err, target error) (is bool) {
	// Comparing some values panics, such as a struct with a list behind an interface
	defer func() {
		if recover() != nil {
			is = false
		}
	}()
	canCompare := reflect.TypeOf(target).Comparable()
	return slices.ContainsFunc(everythingIn(err), func(inside error) bool {
		if canCompare && inside == target {
			return true
		}
		asked, canSay := inside.(interface{ Is(error) bool })
		return canSay && asked.Is(target)
	})
}
