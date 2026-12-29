package nethttp

import (
	"net/http"
	"reflect"

	"go.opentelemetry.io/otel/propagation"

	"github.com/khonlabs/vittas-poc/sdks/go/internal/core"
)

// IsFromTheApp says whether a handler sent this through its own router, as one for batches does. `around` is the request
// that the handler works on.
//
// Only the writer tells. A `http.StripPrefix` that leads back to the router goes on with the one that the app got, or with
// one around it. A handler for batches collects the answers in a writer of its own.
func IsFromTheApp(around *core.HTTPRequest, w http.ResponseWriter) bool {
	return around != nil && around.Writer != nil && !leadsToTheCaller(w)
}

// ServeFromTheApp is Serve for such a request. It becomes a request of its own, inside the one around it.
func ServeFromTheApp(app http.Handler, w http.ResponseWriter, r *http.Request, findRoute func() string) {
	incoming := core.FromHTTP(r)
	// A copy of the request around it still has the headers of the caller, who did not send this one
	incoming.Headers = propagation.MapCarrier{}
	// It often has no context, and then belongs to what its goroutine works on
	ctx, request := core.StartRequest(core.WithTrace(r.Context()), incoming)
	Serve(ctx, request, app, w, r, findRoute)
}

// When in doubt it does, because counting a request twice is worse than showing two as one.
func leadsToTheCaller(w http.ResponseWriter) bool {
	for {
		if _, isOurs := w.(interface{ isOfTheSDK() }); isOurs {
			return true
		}
		wrapper, isWrapper := w.(interface{ Unwrap() http.ResponseWriter })
		if !isWrapper {
			return holdsAnother(w)
		}
		w = wrapper.Unwrap()
	}
}

var writerType = reflect.TypeFor[http.ResponseWriter]()

// Many writers of middleware have no `Unwrap`. The one that they hold shows that they are no end.
func holdsAnother(w http.ResponseWriter) bool {
	value := reflect.Indirect(reflect.ValueOf(w))
	if value.Kind() != reflect.Struct {
		return value.IsValid()
	}
	for index := range value.NumField() {
		field := value.Field(index)
		if field.Type().Implements(writerType) && !field.IsZero() {
			return true
		}
	}
	return false
}
