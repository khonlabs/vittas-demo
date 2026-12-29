package vittaschi

import (
	"net/http"
	"strings"
	"sync"

	"github.com/go-chi/chi/v5"
	"github.com/go-chi/render"

	"github.com/khonlabs/vittas-poc/sdks/go/internal/core"
)

var names = core.Names{Middleware: "http.Handler middleware", Guard: "jwtauth middleware", Handler: "http.HandlerFunc"}

// A handler of the app, or what a middleware made around the next one
type step struct {
	http.Handler
	options core.StepOptions
	// For a function without a name, which is known by the route
	describe func(*http.Request) core.StepOptions
}

func (s *step) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	ctx, options := r.Context(), s.options
	if s.describe != nil {
		options = s.describe(r)
	}
	inside, replaced, passage := core.RequestIn(ctx).Enter(ctx, options)
	if replaced {
		r = r.WithContext(inside)
	}
	returned := false
	defer passage.Catch(&returned)
	s.Handler.ServeHTTP(w, r)
	returned = true
	// A middleware that does not call the next one has answered by itself
	passage.Leave(nil, true)
}

func patternOf(r *http.Request) string { return chi.RouteContext(r.Context()).RoutePattern() }

func measureAll(middlewares []func(http.Handler) http.Handler) []func(http.Handler) http.Handler {
	if !core.Started() {
		return middlewares
	}
	measured := make([]func(http.Handler) http.Handler, len(middlewares))
	for index, each := range middlewares {
		function := core.Describe(each)
		options := names.Between(function, "")
		var describe func(r *http.Request) core.StepOptions
		if function.Name == "" {
			describe = func(r *http.Request) core.StepOptions {
				return names.Between(function, strings.TrimSuffix(patternOf(r), "/*"))
			}
		}
		measured[index] = func(next http.Handler) http.Handler { return &step{each(next), options, describe} }
	}
	return measured
}

func measureHandler(handler http.Handler) http.Handler {
	if handler == nil || !core.Started() {
		return handler
	}
	function := core.Describe(handler)
	if function.Name != "" {
		return &step{Handler: handler, options: names.Last(function, "", "")}
	}
	return &step{Handler: handler, describe: func(r *http.Request) core.StepOptions {
		return names.Last(function, r.Method, patternOf(r))
	}}
}

// The package `render` keeps what reads a request and writes an answer in variables that an app may replace
var traceValues = sync.OnceFunc(func() {
	decode, respond := render.Decode, render.Respond
	render.Decode = func(r *http.Request, target any) error {
		return core.Measure(r.Context(), core.Binding(target, "body", "render.Decode"), func() error { return decode(r, target) })
	}
	render.Respond = func(w http.ResponseWriter, r *http.Request, value any) {
		_ = core.Measure(r.Context(), core.Writing("write response", "render.Respond"), func() error {
			respond(w, r, value)
			return nil
		})
	}
})
