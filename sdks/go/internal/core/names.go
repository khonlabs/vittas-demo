package core

import (
	"context"
	"reflect"
	"strings"

	"go.opentelemetry.io/otel/attribute"
)

// Names is what a framework calls the functions that a request passes through.
type Names struct{ Middleware, Guard, Handler string }

// Between describes a function that runs before the one that answers. `place` is what it runs on, such as `/orders`.
func (n Names) Between(function *Function, place string) StepOptions {
	options := StepOptions{Name: function.Name, Layer: Middleware, Native: n.Middleware, Function: function, Attributes: function.module()}
	if function.Name == "" {
		options.Name = "middleware on " + firstOf(place, "/")
		options.Lazy = true
		return options
	}
	options.Layer = LayerOf(function.Name)
	if options.Layer == Guard {
		options.Native = n.Guard
	}
	return options
}

// Last describes the function that answers. Without a name of its own, it is known by its route.
func (n Names) Last(function *Function, method, route string) StepOptions {
	return StepOptions{Name: firstOf(function.Name, strings.TrimSpace(method+" "+route)), Layer: Handler, Native: n.Handler,
		Function: function, Attributes: function.module()}
}

// AnsweringErrors describes a function that makes the answer after another one has failed.
func AnsweringErrors(function *Function) StepOptions {
	return StepOptions{Name: firstOf(function.Name, "error handler"), Layer: Middleware, Native: "error handler",
		Function: function, Attributes: function.module(), Lazy: function.Name == ""}
}

// The package of the function, which is what groups code in Go
func (f *Function) module() []attribute.KeyValue {
	if f.Package == "" || f.Package == "main" {
		return nil
	}
	return []attribute.KeyValue{attribute.String("fw.module", f.Package)}
}

// Binding describes the work of reading a part of a request, such as its `body`, into a value of the app.
func Binding(target any, part, native string) StepOptions {
	name := "bind"
	if target != nil {
		kind := reflect.TypeOf(target)
		// A type with a name can contain itself, as in `type tree []tree`
		for kind.Name() == "" && (kind.Kind() == reflect.Pointer || kind.Kind() == reflect.Slice) {
			kind = kind.Elem()
		}
		if kind.Name() != "" && kind.PkgPath() != "" {
			name = strings.TrimPrefix(kind.String(), "main.")
		}
	}
	return StepOptions{Name: name + " (" + part + ")", Layer: Pipe, Native: native, Lazy: true}
}

// Writing describes the work of turning a value into the answer, which takes long when the value is large.
func Writing(name, native string) StepOptions {
	return StepOptions{Name: name, Layer: Request, Native: native, Lazy: true}
}

// Measure does a part of a request as a step of its own.
func Measure(ctx context.Context, options StepOptions, work func() error) error {
	_, step := StartStep(ctx, options)
	// After a panic, the function around it says what went wrong
	defer step.End(nil)
	err := work()
	step.End(err)
	return err
}
