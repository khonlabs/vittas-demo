package core

import (
	"context"
	"errors"
	"fmt"
	"testing"

	"go.opentelemetry.io/otel/codes"
	"go.opentelemetry.io/otel/propagation"
	sdktrace "go.opentelemetry.io/otel/sdk/trace"
	"go.opentelemetry.io/otel/sdk/trace/tracetest"
)

// The names of the packages count, because no driver of a database is needed for this
type sqliteError struct{ code int }

func (e *sqliteError) Error() string { return "UNIQUE constraint failed: users.email" }
func (e *sqliteError) Code() int     { return e.code }

type sqliteFieldError struct{ Code int }

func (e sqliteFieldError) Error() string { return "UNIQUE constraint failed: users.email" }

type serverError struct{ number int32 }

func (e serverError) Error() string         { return "Violation of UNIQUE KEY constraint" }
func (e serverError) SQLErrorNumber() int32 { return e.number }

func TestDataThatBreaksARuleOfATableIsKnownInEveryDatabase(t *testing.T) {
	for _, each := range []struct {
		err  error
		want bool
	}{
		{&sqliteError{2067}, true}, {&sqliteError{19}, true}, {&sqliteError{5}, false}, {(*sqliteError)(nil), false},
		{sqliteFieldError{19}, true}, {sqliteFieldError{1}, false},
		{serverError{2627}, true}, {serverError{1205}, false},
		{fmt.Errorf("saving the user: %w", &sqliteError{2067}), true},
		{errors.New("sqlite is broken"), false},
	} {
		if is := isConstraint(each.err); is != each.want {
			t.Errorf("%T %+v: got %v", each.err, each.err, is)
		}
	}
}

func record(t *testing.T, work func(ctx context.Context)) map[string]sdktrace.ReadOnlySpan {
	t.Helper()
	recorder := tracetest.NewSpanRecorder()
	provider := sdktrace.NewTracerProvider(sdktrace.WithSpanProcessor(cleaner{recorder}))
	before := running.Swap(&Runtime{framework: "http", ownsProvider: true, tracer: tracerOf(provider), firstEntry: func() {}})
	defer running.Store(before)
	ctx, request := StartRequest(context.Background(), Incoming{Method: "GET", Headers: propagation.MapCarrier{}})
	work(ctx)
	request.End(Answer{Status: 500})
	spans := map[string]sdktrace.ReadOnlySpan{}
	for _, span := range recorder.Ended() {
		spans[span.Name()] = span
	}
	return spans
}

func TestWorkThatWasCanceledBecauseOtherWorkFailedIsNoFailure(t *testing.T) {
	end := func(ctx context.Context, name string, err error) {
		_, step := StartStep(ctx, StepOptions{Name: name, Layer: External})
		step.End(err)
	}
	canceled := fmt.Errorf("asking for the price: %w", context.Canceled)
	both := record(t, func(ctx context.Context) {
		end(ctx, "price", canceled)
		end(ctx, "bank", errors.New("the bank refused"))
		end(ctx, "both", errors.Join(context.Canceled, errors.New("cannot clean up")))
	})
	for name, want := range map[string]codes.Code{"price": codes.Unset, "bank": codes.Error, "both": codes.Error} {
		if got := both[name].Status().Code; got != want {
			t.Errorf("%s has the status %v", name, got)
		}
	}
	// Without another reason, it is what went wrong
	alone := record(t, func(ctx context.Context) { end(ctx, "price", canceled) })
	if got := alone["price"].Status().Code; got != codes.Error {
		t.Errorf("the only failure has the status %v", got)
	}
}
