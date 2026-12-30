package core

import (
	"context"
	"net/http"

	"go.opentelemetry.io/otel/trace"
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
	// Its step has ended, and the function goes on
	waiting
	afterNext
)

// Enter starts a function of the chain. It becomes a sibling of the function that called it, not a child.
// The context stays the same, unless the app has put something else into it. `replaced` says so, because comparing
// the two panics when the app has a context of a type that Go can't compare.
func (r *HTTPRequest) Enter(ctx context.Context, options StepOptions) (inside context.Context, replaced bool, passage *Passage) {
	if r == nil {
		return ctx, false, nil
	}
	inside = ctx
	defer safely()
	if RequestIn(ctx) != r {
		// The app went on with a new context
		ctx, replaced = &requestContext{ctx, r}, true
	}
	parent, follows := r.parentIn(ctx)
	entered := &Passage{request: r, options: options, step: newStep(ctx, r.step.runtime, options, r.step, parent)}
	r.enter(entered)
	if !follows {
		ctx, replaced = entered.step.within(ctx), true
	}
	return ctx, replaced, entered
}

// The span that the next function goes under. `follows` says that the context always gives the step that runs now.
func (r *HTTPRequest) parentIn(ctx context.Context) (parent trace.Span, follows bool) {
	found := currentSpan(ctx)
	span, isStep := found.(stepSpan)
	if !isStep {
		return found, false
	}
	if ctx.Value(StepKey) == any(r) {
		return r.span, true
	}
	// The app put its own span around the function before this one, so it is around this one as well
	if span.step == r.now() && span.step.parent != nil {
		return span.step.parent, false
	}
	return r.span, false
}

// The connection goes on with another protocol, and the function that made it do so still runs
func (r *HTTPRequest) endCurrent() {
	r.mutex.Lock()
	defer r.mutex.Unlock()
	if r.current != nil {
		r.current.step.end(nil)
		r.current.state = waiting
	}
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

// Answered says that no function behind this one has run, so whatever the caller got came from here.
func (p *Passage) Answered() bool {
	if p == nil {
		return false
	}
	p.request.mutex.Lock()
	defer p.request.mutex.Unlock()
	return p.state == beforeNext
}

// IsLast says that no function behind this one still runs, as it does after a timeout.
func (p *Passage) IsLast() bool {
	if p == nil {
		return true
	}
	p.request.mutex.Lock()
	defer p.request.mutex.Unlock()
	return p.request.current == p
}

// The functions behind this one have returned
func (p *Passage) goOn() {
	before := p.step
	options := p.options
	options.afterNext, options.Lazy = true, true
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
		problem = &failure{err: err, function: p.options.Function}
	}
	p.end(problem, answered)
}

func (p *Passage) end(problem *failure, answered bool) {
	passing := problem
	// These call methods of the error. One that logs, or that waits for someone who does, needs the lock of the request.
	if p.passedBy().isBehind(problem) {
		problem = nil
	}
	if problem != nil && problem.stack == nil {
		problem.stack = callers()
	}
	p.leave(problem, passing, answered).end(problem)
}

func (p *Passage) passedBy() *failure {
	p.request.mutex.Lock()
	defer p.request.mutex.Unlock()
	return p.passing
}

// Gives the step that has to end
func (p *Passage) leave(problem, passing *failure, answered bool) *Step {
	p.request.mutex.Lock()
	defer p.request.mutex.Unlock()
	// Who answered the request is worth knowing, however fast it was
	if p.state == beforeNext && answered {
		p.step.Keep()
	}
	// It failed without waiting for the functions behind it, as a timeout does
	if p.state == waiting && problem != nil {
		p.goOn()
	}
	// After a timeout, the functions behind this one still run
	if p.request.current != p {
		p.request.forget(p)
		return p.step
	}
	p.request.current = p.outer
	if p.outer != nil {
		p.outer.passing = passing
		p.outer.goOn()
	}
	return p.step
}

// A WebSocket can send its messages through the same mux for hours, several at a time. Without this, each function
// would keep the ones from before in memory for as long as the request takes.
func (r *HTTPRequest) forget(ended *Passage) {
	for later := r.current; later != nil; later = later.outer {
		if later.outer == ended {
			later.outer = ended.outer
			return
		}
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
	// A function behind this one has recorded the panic. Letting it pass keeps the stack short that the app prints.
	if passing := p.passingPanic(); passing != nil {
		p.finish(passing)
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

func (p *Passage) passingPanic() *failure {
	p.request.mutex.Lock()
	defer p.request.mutex.Unlock()
	if p.passing == nil || !p.passing.panicked {
		return nil
	}
	return p.passing
}

func (p *Passage) finish(problem *failure) {
	defer safely()
	p.end(problem, true)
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
