package core

import (
	"context"
	"testing"

	"go.opentelemetry.io/otel/propagation"
	sdktrace "go.opentelemetry.io/otel/sdk/trace"
)

// Throws every span away, so only the work inside a request counts
type nothing struct{}

func (nothing) OnStart(context.Context, sdktrace.ReadWriteSpan) {}
func (nothing) OnEnd(sdktrace.ReadOnlySpan)                     {}
func (nothing) Shutdown(context.Context) error                  { return nil }
func (nothing) ForceFlush(context.Context) error                { return nil }

// Libraries that use OpenTelemetry send to Vittas in these tests
func always() bool { return true }

func BenchmarkRequest(b *testing.B) {
	provider := sdktrace.NewTracerProvider(sdktrace.WithSpanProcessor(cleaner{nothing{}}))
	before := running.Swap(&Runtime{framework: "gin", isLeading: always, tracer: tracerOf(provider), firstEntry: func() {}})
	defer running.Store(before)
	names := Names{"gin.HandlerFunc", "auth HandlerFunc", "handler func"}
	var functions []StepOptions
	for range 5 {
		functions = append(functions, names.Between(&Function{Name: "shop.Tenant", Package: "example.com/shop"}, ""))
	}
	functions = append(functions, names.Last(&Function{Name: "shop.Get", Package: "example.com/shop"}, "GET", "/orders/:id"))
	b.ReportAllocs()
	for b.Loop() {
		ctx, request := StartRequest(context.Background(), Incoming{Method: "GET", Scheme: "http", Host: "localhost:3000", Path: "/orders/7", Headers: propagation.MapCarrier{}})
		var run func(int)
		run = func(index int) {
			if index == len(functions) {
				return
			}
			_, _, passage := request.Enter(ctx, functions[index])
			run(index + 1)
			passage.Leave(nil, true)
		}
		run(0)
		request.End(Answer{Route: "/orders/:id", Status: 200, Size: 10})
	}
}

// Like the messages of a WebSocket that go through the mux of the app, where the next one starts before the last one ends
func TestALongRequestForgetsFunctionsThatHaveEnded(t *testing.T) {
	provider := sdktrace.NewTracerProvider(sdktrace.WithSpanProcessor(cleaner{nothing{}}))
	before := running.Swap(&Runtime{framework: "http", isLeading: always, tracer: tracerOf(provider), firstEntry: func() {}})
	defer running.Store(before)
	ctx, request := StartRequest(context.Background(), Incoming{Method: "GET", Path: "/socket", Headers: propagation.MapCarrier{}})
	_, _, last := request.Enter(ctx, StepOptions{Name: "first"})
	for range 1000 {
		_, _, next := request.Enter(ctx, StepOptions{Name: "next"})
		last.Leave(nil, true)
		last = next
	}
	kept := 0
	for passage := request.current; passage != nil; passage = passage.outer {
		kept++
	}
	if kept != 1 {
		t.Errorf("%d functions are still in memory", kept)
	}
	last.Leave(nil, true)
	if request.current != nil {
		t.Error("A function is still running")
	}
	request.End(Answer{Status: 101})
}
