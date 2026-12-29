package core

import (
	"context"
	"testing"

	"go.opentelemetry.io/otel/propagation"
	sdktrace "go.opentelemetry.io/otel/sdk/trace"
	"go.opentelemetry.io/otel/sdk/trace/tracetest"
	"go.opentelemetry.io/otel/trace"
)

// A request that goes on to its next function each time someone asks which one runs
type movingRequest struct {
	context.Context
	request *HTTPRequest
}

func (c movingRequest) Value(key any) any {
	value := c.Context.Value(key)
	if key == spanKey || key == StepKey {
		_, _, passage := c.request.Enter(c.Context, StepOptions{Name: "next", Layer: Middleware, Lazy: true})
		passage.Leave(nil, false)
	}
	return value
}

func TestWorkOfAnotherGoroutineGoesUnderAStepThatIsSent(t *testing.T) {
	recorder := tracetest.NewSpanRecorder()
	provider := sdktrace.NewTracerProvider(sdktrace.WithSpanProcessor(cleaner{recorder}))
	before := running.Swap(&Runtime{framework: "gin", ownsProvider: true, tracer: tracerOf(provider), firstEntry: func() {}})
	defer running.Store(before)
	ways := map[string]func(context.Context){
		"a step": func(ctx context.Context) {
			_, step := StartStep(ctx, StepOptions{Name: "query", Layer: DB})
			step.End(nil)
		},
		"a request": func(ctx context.Context) {
			_, request := StartRequest(ctx, Incoming{Method: "GET", Headers: propagation.MapCarrier{}})
			request.End(Answer{Status: 200})
		},
		"a span of the app": func(ctx context.Context) {
			_, span := provider.Tracer("app").Start(ctx, "query")
			span.End()
		},
	}
	for name, start := range ways {
		t.Run(name, func(t *testing.T) {
			recorder.Reset()
			ctx, request := StartRequest(context.Background(), Incoming{Method: "GET", Headers: propagation.MapCarrier{}})
			_, _, passage := request.Enter(ctx, StepOptions{Name: "handler", Layer: Handler, Lazy: true})
			start(movingRequest{ctx, request})
			passage.Leave(nil, false)
			request.End(Answer{Status: 200})
			sent := map[trace.SpanID]bool{{}: true}
			for _, span := range recorder.Ended() {
				sent[span.SpanContext().SpanID()] = true
			}
			for _, span := range recorder.Ended() {
				if !sent[span.Parent().SpanID()] {
					t.Errorf("%s went under a step that was not sent", span.Name())
				}
			}
		})
	}
}
