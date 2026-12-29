package core

import (
	"context"
	"testing"

	"go.opentelemetry.io/otel/attribute"
	"go.opentelemetry.io/otel/propagation"
	sdktrace "go.opentelemetry.io/otel/sdk/trace"
	"go.opentelemetry.io/otel/trace"
)

// Throws every span away, so only the work inside a request counts
type nothing struct{}

func (nothing) OnStart(context.Context, sdktrace.ReadWriteSpan) {}
func (nothing) OnEnd(sdktrace.ReadOnlySpan)                     {}
func (nothing) Shutdown(context.Context) error                  { return nil }
func (nothing) ForceFlush(context.Context) error                { return nil }

func TestARequestThatTheAppMeasuresItselfGetsItsRoute(t *testing.T) {
	provider := sdktrace.NewTracerProvider()
	before := running.Swap(&Runtime{framework: "http", tracer: tracerOf(provider), firstEntry: func() {}})
	defer running.Store(before)
	for name, each := range map[string]struct {
		kind       trace.SpanKind
		known      []attribute.KeyValue
		want       string
		isExpected bool
	}{
		"without a route":           {kind: trace.SpanKindServer, want: "/users/{name}", isExpected: true},
		"with a route":              {trace.SpanKindServer, []attribute.KeyValue{attribute.String("http.route", "/own")}, "/own", true},
		"a span that is no request": {kind: trace.SpanKindInternal},
	} {
		t.Run(name, func(t *testing.T) {
			ctx, span := provider.Tracer("app").Start(context.Background(), "GET", trace.WithSpanKind(each.kind), trace.WithAttributes(each.known...))
			_, request := StartRequest(ctx, Incoming{Method: "GET", Path: "/users/ada", Headers: propagation.MapCarrier{}})
			request.End(Answer{Route: "/users/{name}", Status: 200})
			attributes := attribute.NewSet(span.(sdktrace.ReadOnlySpan).Attributes()...)
			if route, found := attributes.Value("http.route"); found != each.isExpected || found && route.AsString() != each.want {
				t.Errorf("the route is %q", route.AsString())
			}
			span.End()
		})
	}
}

func BenchmarkRequest(b *testing.B) {
	provider := sdktrace.NewTracerProvider(sdktrace.WithSpanProcessor(cleaner{nothing{}}))
	before := running.Swap(&Runtime{framework: "gin", ownsProvider: true, tracer: tracerOf(provider), firstEntry: func() {}})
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
	before := running.Swap(&Runtime{framework: "http", ownsProvider: true, tracer: tracerOf(provider), firstEntry: func() {}})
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
