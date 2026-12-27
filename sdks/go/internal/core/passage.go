package core

import (
	"context"
	"net/http"
)

// Passage is one function of the chain that a request passes through, such as a middleware.
//
// A middleware works twice, before it calls the functions behind it and after they return.
// Those are two steps, so neither of them counts the time of the others. The second one is only sent when it did something.
type Passage struct {
	request *HTTPRequest
	options StepOptions
	// The function that called this one
	outer *Passage

	// The rest belongs to the lock of the request
	step  *Step
	state state
	// What went wrong in the functions behind this one, which passes through it on the way out
	passing *failure
}

type state int

const (
	beforeNext state = iota
	waiting
	afterNext
)

// Enter starts a function of the chain. It becomes a sibling of the function that called it, not a child.
// The context stays the same, unless something else has put a span into it.
func (r *HTTPRequest) Enter(ctx context.Context, options StepOptions) (_ context.Context, passage *Passage) {
	if r == nil {
		return ctx, nil
	}
	defer safely()
	around := currentSpan(ctx)
	span, isStep := around.(stepSpan)
	isMoved := isStep && span.step == r.now()
	if isStep || around == nil {
		around = stepSpan{step: r.step}
	}
	passage = &Passage{request: r, options: options, step: newStep(ctx, r.step.runtime, options, r.step, around)}
	r.enter(passage)
	if !isMoved {
		ctx = passage.step.within(ctx)
	}
	return ctx, passage
}

func (r *HTTPRequest) enter(passage *Passage) {
	r.mutex.Lock()
	defer r.mutex.Unlock()
	outer := r.current
	if outer != nil && outer.state != waiting {
		outer.step.end(nil)
		outer.state = waiting
	}
	passage.outer = outer
	r.current = passage
}

// Step gives the step that runs now.
func (p *Passage) Step() *Step {
	if p == nil {
		return nil
	}
	p.request.mutex.Lock()
	defer p.request.mutex.Unlock()
	return p.step
}

// The functions behind this one have returned
func (p *Passage) goOn() {
	before := p.step
	options := p.options
	options.Name += " after next()"
	options.Lazy = true
	p.step = newStep(context.Background(), before.runtime, options, before.around, before.parent)
	p.state = afterNext
}

// Leave ends the function. `answered` says that it answered the request itself, instead of calling the function behind it.
func (p *Passage) Leave(err error, answered bool) {
	if p == nil {
		return
	}
	defer safely()
	var problem *failure
	if err != nil {
		problem = &failure{err: err, stack: callers(), function: p.options.Function}
	}
	p.end(problem, answered)
}

func (p *Passage) end(problem *failure, answered bool) {
	p.request.mutex.Lock()
	defer p.request.mutex.Unlock()
	passing := problem
	if p.passing.isBehind(problem) {
		problem = nil
	}
	// Who answered the request is worth knowing, however fast it was
	if p.state == beforeNext && answered {
		p.step.Keep()
	}
	// It failed without waiting for the functions behind it, as a timeout does
	if p.state == waiting && problem != nil {
		p.goOn()
	}
	p.step.end(problem)
	// After a timeout, the functions behind this one still run
	if p.request.current != p {
		return
	}
	p.request.current = p.outer
	if p.outer != nil {
		p.outer.passing = passing
		p.outer.goOn()
	}
}

// Says whether an error that a function returned is this one, which it got from a function behind it
func (f *failure) isBehind(returned *failure) bool {
	if f == nil || returned == nil {
		return false
	}
	// A function that caught a panic often makes an error of its own from it
	return f.panicked && !returned.panicked || isSame(returned.err, f.err)
}

// Catch goes after `defer` around the function. It ends a function that panicked, and lets the panic go on to the app.
func (p *Passage) Catch(returned *bool) {
	if p == nil || *returned {
		return
	}
	value := recover()
	if value == nil {
		// `runtime.Goexit` ends the goroutine without a panic
		p.Leave(nil, false)
		return
	}
	p.panicked(value)
	panic(value)
}

func (p *Passage) panicked(value any) {
	defer safely()
	// How a handler tells `net/http` to close the connection, which is no error
	if value == http.ErrAbortHandler {
		p.end(nil, true)
		return
	}
	p.end(newPanic(value), true)
}
