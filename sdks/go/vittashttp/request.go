package vittashttp

import (
	"net/http"
	"sync"

	"github.com/khonlabs/vittas-poc/sdks/go/internal/core"
	"github.com/khonlabs/vittas-poc/sdks/go/internal/nethttp"
)

// What the server gets in place of the app
type server struct{ app http.Handler }

func (s *server) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	if around := core.RequestAround(r.Context()); isFromTheApp(around, w, r) {
		nethttp.ServeFromTheApp(s.app, w, r, noRoute)
		return
	} else if around != nil {
		// This app is a part of another one, which measures the request itself
		s.app.ServeHTTP(w, r)
		return
	}
	if r.Method == "PRI" {
		// `h2c.NewHandler` of golang.org/x/net takes over this connection, and all requests that come over it would become one
		warnAboutH2C()
		s.app.ServeHTTP(w, r)
		return
	}
	ctx, request := core.StartRequest(r.Context(), core.FromHTTP(r))
	// The mux says its route with `FoundRoute`
	status := nethttp.Serve(ctx, request, s.app, w, r, noRoute)
	if status < http.StatusBadRequest && routerIn(s.app) == nil && !request.FoundAnyRoute() {
		warnWithoutRoute()
	}
}

func noRoute() string { return "" }

// Says whether a handler made this request itself and gave it to the app, as one for batches does.
// A middleware that collects the answer before it sends it, such as a cache, goes on with the request of the caller.
func isFromTheApp(around *core.HTTPRequest, w http.ResponseWriter, r *http.Request) bool {
	return nethttp.IsFromTheApp(around, w) && r.URL != nil && !around.IsAbout(r.Method, r.URL.Path)
}

var warnAboutH2C = sync.OnceFunc(func() {
	core.Warn("Cannot see the requests of a connection with HTTP/2. If your app uses h2c.NewHandler, put it around vittashttp.Handler")
})

var warnWithoutRoute = sync.OnceFunc(func() {
	core.Warn("Cannot see the routes of this app. Give your http.ServeMux to vittashttp.Handler, and the middleware around it to vittashttp.Chain")
})
