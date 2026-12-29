package core

import (
	"context"
	"fmt"
	"reflect"
	"runtime"
	"strings"

	"go.opentelemetry.io/otel/attribute"
	"go.opentelemetry.io/otel/codes"
	"go.opentelemetry.io/otel/trace"

	"github.com/khonlabs/vittas-poc/sdks/go/internal/clean"
)

// An error that a step ended with
type failure struct {
	err   error
	stack []uintptr
	// The function that returned it, when it is not on the stack any more
	function *Function
	panicked bool
	// It was made for telling the caller what is wrong, over a protocol without a status
	isAnswer bool
}

// What a function panicked with does not have to be an error
type panicValue struct{ value any }

func (p panicValue) Error() string { return fmt.Sprint(p.value) }

func newPanic(value any) *failure {
	err, ok := value.(error)
	if !ok {
		err = panicValue{value}
	}
	return &failure{err: err, stack: callers(), panicked: true}
}

func (f *failure) record(step *Step, outcome outcome) {
	// The methods of the error are code of the app, and the step has to end whatever they do
	defer safely()
	span := step.Span()
	kind := typeOf(f.err)
	span.SetAttributes(attribute.String("error.type", kind))
	if !f.isFailure(step.options.Layer, outcome) {
		if invalid := invalidFields(f.err); invalid != "" {
			span.SetAttributes(attribute.String("fw.invalid", invalid))
		}
		return
	}
	message := messageOf(f.err)
	span.SetStatus(codes.Error, message)
	if step.entry.isNew(f.err) {
		span.AddEvent("exception", trace.WithAttributes(f.describe(kind, message)...))
	}
}

func (f *failure) describe(kind, message string) []attribute.KeyValue {
	stack := f.stack
	for _, err := range causes(f.err) {
		if made := stackOf(err); len(made) > 0 {
			stack = made
		}
	}
	return []attribute.KeyValue{
		attribute.String("exception.type", kind),
		attribute.String("exception.message", message),
		attribute.String("exception.stacktrace", kind+": "+message+describeStack(stack, f.function)),
	}
}

// Go returns errors for things that are expected too, such as an order that does not exist.
// Whether it was expected shows in what the app made of it.
func (f *failure) isFailure(layer Layer, outcome outcome) bool {
	switch {
	case f.panicked:
		return true
	case f.isAnswer:
		return false
	case outcome == abandoned && isWithin(f.err, context.Canceled):
		return false
	case layer == External:
		return true
	case layer == DB:
		// Such as an email address that is already taken
		return outcome != rejected || !isConstraint(f.err)
	// An app often goes on without what it did not find, or with a default for a value that is wrong
	case layer == Provider || layer == Pipe:
		return outcome == failed || outcome == unknown
	default:
		return outcome != rejected
	}
}

// Databases that follow the SQL standard number their errors, and 23 is for data that breaks a rule of a table
func isConstraint(err error) bool { return strings.HasPrefix(sqlState(err), "23") }

func sqlState(err error) string {
	// The methods of an error can fail, such as on a pointer that is nil
	defer func() { _ = recover() }()
	for _, cause := range everythingIn(err) {
		if failed, ok := cause.(interface{ SQLState() string }); ok {
			return failed.SQLState()
		}
	}
	for _, cause := range causes(err) {
		if state := sqlStateField(cause); state != "" {
			return state
		}
	}
	return ""
}

// The driver of MySQL has it in a field instead of a method
func sqlStateField(err error) string {
	value := reflect.Indirect(reflect.ValueOf(err))
	if value.Kind() != reflect.Struct {
		return ""
	}
	field, found := value.Type().FieldByName("SQLState")
	if !found || len(field.Index) > 1 {
		return ""
	}
	state, _ := value.Field(field.Index[0]).Interface().([5]byte)
	return strings.Trim(string(state[:]), "\x00")
}

// From the error that the app sees to the root cause
func causes(err error) []error {
	const enough = 32
	chain := []error{err}
	for len(chain) < enough {
		inside := unwrap(err)
		if len(inside) == 0 || inside[0] == nil {
			return chain
		}
		err = inside[0]
		chain = append(chain, err)
	}
	return chain
}

// The errors right inside of this one
func unwrap(err error) (inside []error) {
	// Such as on a pointer that is nil
	defer func() { _ = recover() }()
	switch wrapped := err.(type) {
	case interface{ Unwrap() error }:
		return []error{wrapped.Unwrap()}
	case interface{ Unwrap() []error }:
		return wrapped.Unwrap()
	}
	return nil
}

// The error and all errors inside of it, in the order of `errors.Is`. That one, like `errors.As`, never comes back
// from an error that has itself inside, and an app that never asks doesn't know that it has one.
func everythingIn(err error) (found []error) {
	const enough = 256
	var look func(err error)
	look = func(err error) {
		if err == nil || len(found) == enough {
			return
		}
		found = append(found, err)
		for _, inside := range unwrap(err) {
			look(inside)
		}
	}
	look(err)
	return found
}

// Types that only hold a text or another error
var generic = map[string]bool{
	"errors.errorString": true, "errors.joinError": true, "fmt.wrapError": true, "fmt.wrapErrors": true,
	"errors.fundamental": true, "errors.withStack": true, "errors.withMessage": true, "errors.Error": true,
}

// The type of the root cause, because the errors around it only add words. Go calls an error without a type of its own `error`.
func typeOf(err error) string {
	if state := sqlState(err); state != "" {
		return state
	}
	chain := causes(err)
	for index := len(chain) - 1; index >= 0; index-- {
		switch cause := chain[index].(type) {
		case panicValue:
			return "panic"
		case runtime.Error:
			return "runtime.Error"
		default:
			if name := strings.TrimLeft(reflect.TypeOf(cause).String(), "*"); !generic[name] {
				return name
			}
		}
	}
	return "error"
}

// In Go, the text of an error holds the text of every error inside it
func messageOf(err error) (text string) {
	defer func() {
		if recover() != nil {
			text = "The error could not say what it is"
		}
	}()
	return clean.Message(err.Error())
}
