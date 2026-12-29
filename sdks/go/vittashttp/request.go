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
	if core.RequestAround(r.Context()) != nil {
		// This app is a part of another one, which measures the request itself
		s.app.ServeHTTP(w, r)
		return
	}
	ctx, request := core.StartRequest(r.Context(), core.FromHTTP(r))
	// The mux says its route with `FoundRoute`
	status := nethttp.Serve(ctx, request, s.app, w, r, func() string { return "" })
	if status < http.StatusBadRequest && routerIn(s.app) == nil && !request.FoundAnyRoute() {
		warnWithoutRoute()
	}
}

var warnWithoutRoute = sync.OnceFunc(func() {
	core.Warn("Cannot see the routes of this app. Give your http.ServeMux to vittashttp.Handler, and the middleware around it to vittashttp.Chain")
})
