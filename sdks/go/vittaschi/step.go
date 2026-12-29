package vittaschi

import (
	"net/http"
	"strings"

	"github.com/go-chi/chi/v5"

	"github.com/khonlabs/vittas-poc/sdks/go/internal/core"
)

var names = core.Names{Middleware: "http.Handler middleware", Guard: "jwtauth middleware", Handler: "http.HandlerFunc"}

// A function of the app: a handler, or what a middleware made around the next one
type step struct {
	http.Handler
	// Tells the visit where the request is, and says what this step is
	arrive func(*visit, *http.Request) core.StepOptions
}

func (s *step) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	visit := visitOf(ctx)
	if visit == nil {
		s.Handler.ServeHTTP(w, r)
		return
	}
	inside, replaced, passage := visit.request.Enter(ctx, s.arrive(visit, r))
	given := r
	if replaced {
		r = r.WithContext(inside)
	}
	returned := false
	defer passage.Catch(&returned)
	s.Handler.ServeHTTP(w, r)
	returned = true
	if r != given {
		// The middleware before this one looks at its own request for what was found on the way, as the one of OpenTelemetry does
		given.Pattern, given.Form, given.PostForm, given.MultipartForm = r.Pattern, r.Form, r.PostForm, r.MultipartForm
	}
	// A middleware that does not call the next one has answered by itself
	passage.Leave(nil, true)
}

func measureAll(middlewares []func(http.Handler) http.Handler) []func(http.Handler) http.Handler {
	if !core.Started() {
		return middlewares
	}
	measured := make([]func(http.Handler) http.Handler, len(middlewares))
	for index, each := range middlewares {
		function := core.Describe(each)
		options := names.Between(function, "")
		arrive := func(visit *visit, r *http.Request) core.StepOptions {
			visit.pass(r)
			if function.Name == "" {
				return names.Between(function, strings.TrimSuffix(visit.routing.RoutePattern(), "/*"))
			}
			return options
		}
		measured[index] = func(next http.Handler) http.Handler { return &step{each(next), arrive} }
	}
	return measured
}

func measureHandler(handler http.Handler) http.Handler {
	if handler == nil || !core.Started() {
		return handler
	}
	function := core.Describe(handler)
	options := names.Last(function, "", "")
	return &step{handler, func(visit *visit, r *http.Request) core.StepOptions {
		route := visit.arrive()
		if function.Name == "" {
			return names.Last(function, r.Method, route)
		}
		return options
	}}
}

// Measures a function that answers when there is no route. Chi has one of its own when the app gives it nothing.
func measureFallback(handler http.HandlerFunc, name string) http.HandlerFunc {
	if handler == nil || !core.Started() {
		return handler
	}
	options := names.Last(core.Describe(handler), name, "")
	measured := &step{handler, func(visit *visit, r *http.Request) core.StepOptions {
		visit.pass(r)
		return options
	}}
	return measured.ServeHTTP
}

// Measures a router that is not one of this package, so nothing is known about the functions in it
func measureRouter(pattern string, router chi.Routes) func(http.Handler) http.Handler {
	options := core.StepOptions{Name: "router on " + pattern, Layer: core.Handler, Native: "chi.Router", Lazy: true}
	return func(next http.Handler) http.Handler {
		return &step{next, func(visit *visit, _ *http.Request) core.StepOptions {
			visit.enter(router)
			return options
		}}
	}
}
