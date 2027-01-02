package core

import (
	"context"

	"go.opentelemetry.io/otel/attribute"
)

// Operation is what a caller of GraphQL asks for. Every request has the same address and is answered with status 200,
// so the operation says which request it is, and the resolvers say how it went.
type Operation struct {
	// Kind is `query`, `mutation` or `subscription`.
	Kind string
	Name string
}

func (o Operation) describe() []attribute.KeyValue {
	return []attribute.KeyValue{
		attribute.String("graphql.operation.type", o.Kind),
		attribute.String("graphql.operation.name", o.Name),
	}
}

// Describe gives the request of a context the name of the operation.
func (o Operation) Describe(ctx context.Context) {
	defer safely()
	if request := RequestIn(ctx); request != nil && !request.step.entry.isAnswered() {
		request.step.Describe(o.describe()...)
	}
}

// Run does the work of an operation. One that came over a WebSocket has no request, so it is a job.
func (o Operation) Run(ctx context.Context, work func(context.Context)) {
	if isInside(ctx) {
		work(ctx)
		return
	}
	options := StepOptions{Name: o.Kind + " " + o.Name, Layer: Job, Native: "GraphQL operation", Attributes: o.describe()}
	_ = runJob(ctx, context.Background(), options, func(ctx context.Context) error {
		work(ctx)
		return nil
	})
}

// What comes over a WebSocket is asked for after the request that opened it was answered
func isInside(ctx context.Context) bool {
	ctx = WithTrace(ctx)
	if step := enclosing(ctx); step != nil {
		return !step.entry.isAnswered()
	}
	return currentSpan(ctx) != nil
}

// Resolve measures a resolver. `isAnswer` says whether an error was made for the caller to read, which is no failure.
func (o Operation) Resolve(ctx context.Context, options StepOptions, isAnswer func(error) bool, resolve func(context.Context) error) (err error) {
	// A resolver of a subscription can run on its own, when an event arrives
	o.Run(ctx, func(ctx context.Context) { err = measureResolver(ctx, options, isAnswer, resolve) })
	return err
}

func measureResolver(ctx context.Context, options StepOptions, isAnswer func(error) bool, resolve func(context.Context) error) (err error) {
	outer := ctx
	inside, step := StartStep(ctx, options)
	if step == nil {
		return resolve(ctx)
	}
	inside, goroutine := occupy(inside)
	returned := false
	defer func() {
		goroutine.leave()
		if returned {
			return
		}
		if value := recover(); value != nil {
			step.breakEntry(newPanic(value))
			panic(value)
		}
		step.End(nil)
	}()
	err = resolve(&resolverContext{Context: inside, outer: outer, step: step})
	returned = true
	step.resolved(err, isAnswer)
	return err
}

func (s *Step) resolved(err error, isAnswer func(error) bool) {
	defer safely()
	if err == nil {
		s.End(nil)
		return
	}
	problem := &failure{err: err, stack: callers(), function: s.options.Function}
	if isAnswer(err) || invalidFields(err) != "" {
		problem.isAnswer = true
		s.end(problem)
		return
	}
	s.breakEntry(problem)
}

// Ends the step, and makes its request or job fail whatever the status of the answer is
func (s *Step) breakEntry(problem *failure) {
	defer safely()
	if s.entry != nil {
		s.entry.fail(problem)
	}
	s.end(problem)
}

// A GraphQL server goes on with the context of a resolver for the fields inside its result.
// Their resolvers run after this one, so they are not a part of it.
type resolverContext struct {
	context.Context
	outer context.Context
	step  *Step
}

func (c *resolverContext) Value(key any) any {
	if (key == StepKey || key == spanKey) && c.step.hasEnded() {
		return c.outer.Value(key)
	}
	return c.Context.Value(key)
}

func (s *Step) hasEnded() bool {
	s.mutex.Lock()
	defer s.mutex.Unlock()
	return s.ended
}
