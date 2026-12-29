// Package core measures requests, jobs and the steps inside them. The packages for each framework only tell it when a step starts and ends.
package core

import (
	"sync/atomic"

	"go.opentelemetry.io/otel/trace"
)

const (
	// Version is the version of the SDK. Every module of the SDK has the same one.
	Version = "0.13.0"
	// Scope is the name of the tracer that makes the spans of the SDK.
	Scope = "github.com/khonlabs/vittas-poc/sdks/go"
)

// Layer is what kind of step something is. Every framework has the same ones.
type Layer string

// The layers, from the outside of a request to the inside.
const (
	Request    Layer = "request"
	Job        Layer = "job"
	Middleware Layer = "middleware"
	Guard      Layer = "guard"
	Pipe       Layer = "pipe"
	Handler    Layer = "handler"
	Provider   Layer = "provider"
	DB         Layer = "db"
	External   Layer = "external"
)

// Runtime is what the SDK knows once it has started.
type Runtime struct {
	framework string
	// False when the app has already set up OpenTelemetry, so the SDK controls only the spans it creates
	ownsProvider bool
	tracer       trace.Tracer
	layers       map[string]Layer
	flush        func()
	// Does at the first request or job what has to wait until the app has set itself up
	firstEntry func()
}

// Without an API key it stays empty, and the app runs unmeasured
var running atomic.Pointer[Runtime]

// Started says whether anything is measured.
func Started() bool { return running.Load() != nil }

// Flush sends waiting data now, and waits two seconds at most.
func Flush() {
	if runtime := running.Load(); runtime != nil {
		runtime.flush()
	}
}
