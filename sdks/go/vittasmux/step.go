package vittasmux

import (
	"net/http"

	"github.com/gorilla/mux"

	"github.com/khonlabs/vittas-poc/sdks/go/internal/core"
	"github.com/khonlabs/vittas-poc/sdks/go/internal/nethttp"
)

var names = core.Names{Middleware: "mux.MiddlewareFunc", Guard: "auth middleware", Handler: "http.HandlerFunc"}

// A function of the app: a handler, or what a middleware made around the next one
type step struct {
	http.Handler
	function *core.Function
	options  core.StepOptions
	// It is the handler of the route
	answers bool
}

func (s *step) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	request := core.RequestAround(r.Context())
	if request == nil {
		s.Handler.ServeHTTP(w, r)
		return
	}
	// A middleware such as a cache can collect the answer in a writer of its own too, and goes on with the same request
	if nethttp.IsFromTheApp(request, w) && !request.IsAbout(r.Method, r.URL.Path) {
		nethttp.ServeFromTheApp(s, w, r, noRoute)
		return
	}
	// Mux finds the whole route before it calls the first function
	route := mux.CurrentRoute(r)
	template := templateOf(route)
	// A `http.StripPrefix` can lead back to the same router, so only the route says how much of the path was taken away
	request.FoundRoute(route, r.URL.Path, template)
	nethttp.Run(request, s.describe(r.Method, template), s.Handler, w, r, nil)
}

func (s *step) describe(method, route string) core.StepOptions {
	if s.answers {
		return names.Last(s.function, method, route)
	}
	if s.function.Name == "" {
		return names.Between(s.function, route)
	}
	return s.options
}

// The template of the route, with those of the routers around it, such as `/orders/{id}`.
// A route that only looks at something else, such as the host, has none.
func templateOf(route *mux.Route) string {
	if route == nil {
		return ""
	}
	template, _ := route.GetPathTemplate()
	return template
}
