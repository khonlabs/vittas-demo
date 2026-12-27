package core

import (
	"errors"
	"reflect"
	"sync"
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

// The request or job that steps belong to. Whether an error in one of them is a failure depends on how it ends:
// a service that finds nothing returns an error as well, and the caller gets a 404 for it.
type entry struct {
	mutex   sync.Mutex
	waiting []func(outcome)
	ended   bool
	// Errors that were recorded. The same one passes through several steps but is a single event.
	recorded []error
	// What went wrong although the answer says that all is well, as in GraphQL
	hidden *failure
}

func (e *entry) hasEnded() bool {
	if e == nil {
		return false
	}
	e.mutex.Lock()
	defer e.mutex.Unlock()
	return e.ended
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

// Does the work when it is known how the request or job ended. Says no when it already has, or when there is none.
func (e *entry) wait(work func(outcome)) bool {
	if e == nil {
		return false
	}
	e.mutex.Lock()
	defer e.mutex.Unlock()
	if !e.ended {
		e.waiting = append(e.waiting, work)
	}
	return !e.ended
}

// Work that failed first goes first, so an error is recorded in the deepest step
func (e *entry) decide(outcome outcome) {
	e.mutex.Lock()
	waiting := e.waiting
	e.waiting, e.ended = nil, true
	e.mutex.Unlock()
	for _, work := range waiting {
		work(outcome)
	}
}

// Says whether this error is a new event, and remembers it
func (e *entry) isNew(err error) bool {
	if e == nil {
		return true
	}
	e.mutex.Lock()
	defer e.mutex.Unlock()
	for _, known := range e.recorded {
		if isSame(err, known) {
			return false
		}
	}
	e.recorded = append(e.recorded, err)
	return true
}

// An error that wraps another one tells about the same event
func isSame(err, known error) bool { return isWithin(err, known) || isWithin(known, err) }

func isWithin(err, target error) bool {
	// Comparing some values panics, and `errors.Is` knows which ones
	return reflect.TypeOf(target).Comparable() && errors.Is(err, target)
}
