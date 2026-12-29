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
	// Its router, or the one around that
	app      *mux.Router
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
	// Mux finds the whole route before it calls the first function
	route := routeOf(r)
	request.FoundRoute(s.app, r.URL.Path, route)
	nethttp.Run(request, s.describe(r.Method, route), s.Handler, w, r, nil)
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
func routeOf(r *http.Request) string {
	route := mux.CurrentRoute(r)
	if route == nil {
		return ""
	}
	template, _ := route.GetPathTemplate()
	return template
}
