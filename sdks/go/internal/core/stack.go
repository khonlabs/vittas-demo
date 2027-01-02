package core

import (
	"fmt"
	"reflect"
	"runtime"
	"strings"
)

// Enough to reach the code of the app from the inside of a library
const maxFrames = 64

// Where the code is right now
func callers() []uintptr {
	stack := make([]uintptr, maxFrames)
	return stack[:runtime.Callers(3, stack)]
}

func isOwn(function string) bool {
	return strings.HasPrefix(function, Scope) && !strings.Contains(function, "_test.")
}

// An error that the app hands over was noticed here and not made here, often in one function that answers for all errors.
// This frame stays in the stack to say so, because the function below it is not enough to tell such errors apart.
const handOver = Scope + "/vittas.RecordError"

// A panic runs deferred functions on top of the code that failed, and the frames of the runtime in between say nothing
func isPanicking(function string) bool {
	return strings.HasPrefix(function, "runtime.") && function != "runtime.main"
}

// The stack in the format of Go, starting where the app or a library was
func describeStack(stack []uintptr, function *Function) string {
	var text strings.Builder
	isShown := function == nil
	frames := runtime.CallersFrames(stack)
	for {
		frame, more := frames.Next()
		hidden := isOwn(frame.Function) && frame.Function != handOver ||
			frame.Function == "" || text.Len() == 0 && isPanicking(frame.Function)
		if !hidden && frame.Function != "runtime.goexit" {
			writeFrame(&text, frame.Function, frame.File, frame.Line)
			isShown = isShown || frame.Function == function.path
		}
		if !more {
			break
		}
	}
	if isShown {
		return text.String()
	}
	// The function has returned the error already, so it is no longer on the stack
	var start strings.Builder
	writeFrame(&start, function.path, function.File, function.Line)
	return start.String() + text.String()
}

func writeFrame(text *strings.Builder, function, file string, line int) {
	fmt.Fprintf(text, "\n%s(...)\n\t%s:%d", function, file, line)
}

// Some libraries of errors remember where each one was made, which is better than where it was noticed.
// They are github.com/pkg/errors and everything that copied it, and github.com/go-errors/errors.
func stackOf(err error) []uintptr {
	if made, ok := err.(interface{ Callers() []uintptr }); ok {
		return made.Callers()
	}
	method := reflect.ValueOf(err).MethodByName("StackTrace")
	if !method.IsValid() || method.Type().NumIn() != 0 || method.Type().NumOut() != 1 {
		return nil
	}
	list := method.Type().Out(0)
	if list.Kind() != reflect.Slice || list.Elem().Kind() != reflect.Uintptr {
		return nil
	}
	frames := method.Call(nil)[0]
	stack := make([]uintptr, frames.Len())
	for index := range stack {
		stack[index] = uintptr(frames.Index(index).Uint())
	}
	return stack
}
