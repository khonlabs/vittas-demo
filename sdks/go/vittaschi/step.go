package vittaschi

import (
	"net/http"
	"strings"

	"github.com/go-chi/chi/v5"

	"github.com/khonlabs/vittas-poc/sdks/go/internal/core"
	"github.com/khonlabs/vittas-poc/sdks/go/internal/nethttp"
)

var names = core.Names{Middleware: "http.Handler middleware", Guard: "jwtauth middleware", Handler: "http.HandlerFunc"}

// A function of the app: a handler, or what a middleware made around the next one
type step struct {
	http.Handler
	// Tells the visit where the request is, and says what this step is
	arrive func(*visit, *http.Request) core.StepOptions
}

func (s *step) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	visit := visitOf(r.Context())
	if visit == nil {
		s.Handler.ServeHTTP(w, r)
		return
	}
	visit.count(1)
	defer visit.count(-1)
	nethttp.Run(visit.request, s.arrive(visit, r), s.Handler, w, r, nil)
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
				return names.Between(function, strings.TrimSuffix(chi.RouteContext(r.Context()).RoutePattern(), "/*"))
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
		route := visit.arrive(r)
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
		return &step{next, func(visit *visit, r *http.Request) core.StepOptions {
			visit.enterOther(router, r)
			return options
		}}
	}
}
