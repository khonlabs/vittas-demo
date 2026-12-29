package vittashttp

import (
	"net/http"
	"strings"

	"github.com/khonlabs/vittas-poc/sdks/go/internal/core"
	"github.com/khonlabs/vittas-poc/sdks/go/internal/nethttp"
)

// A `http.ServeMux`, or a type of the app that embeds one
type routes interface {
	http.Handler
	Handler(*http.Request) (handler http.Handler, pattern string)
}

// Asks a mux what it will do with a request before it does it. So the mux stays the one of the app, with its own handlers,
// and the app can add routes to it at any time.
type router struct{ routes }

func (m *router) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	request := core.RequestAround(r.Context())
	if request == nil {
		m.routes.ServeHTTP(w, r)
		return
	}
	if isFromTheApp(request, w, r) {
		nethttp.ServeFromTheApp(m, w, r, noRoute)
		return
	}
	handler, pattern := m.find(r)
	m.tell(request, r, pattern)
	switch handler.(type) {
	case *server, *step, *router:
		// They have steps of their own
		m.routes.ServeHTTP(w, r)
		return
	}
	if pattern == "" {
		// The page of the mux for unknown routes
		m.routes.ServeHTTP(w, r)
		return
	}
	run(request, describeHandler(handler, r, pattern), m.routes, w, r, pattern, nil)
}

// The handler for a request and its pattern, which is empty when there is none. A mux can lead to another one.
func (m *router) find(r *http.Request) (handler http.Handler, pattern string) {
	handler, pattern = m.Handler(r)
	for {
		mux, isMux := handler.(*http.ServeMux)
		if !isMux {
			return handler, pattern
		}
		inner, innerPattern := mux.Handler(r)
		if innerPattern == "" {
			return handler, pattern
		}
		handler, pattern = inner, innerPattern
	}
}

// Only the first time in a request, because a mux can lead back to itself
func (m *router) tell(request *core.HTTPRequest, r *http.Request, pattern string) {
	if !request.IsRoutedBy(m) {
		request.FoundRoute(m, r.URL.Path, routeOf(pattern))
	}
}

// Turns `GET example.com/orders/{id}` into `/orders/{id}`
func routeOf(pattern string) string {
	start := strings.Index(pattern, "/")
	if start < 0 {
		return ""
	}
	return pattern[start:]
}
