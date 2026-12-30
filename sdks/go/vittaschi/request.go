package vittaschi

import (
	"net/http"

	"github.com/khonlabs/vittas-poc/sdks/go/internal/core"
	"github.com/khonlabs/vittas-poc/sdks/go/internal/nethttp"
)

// The first middleware of every router
func (r *Router) serve(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, request *http.Request) {
		ctx := request.Context()
		known := visitOf(ctx)
		if isFromTheApp(known, w, request) {
			r.serveFromTheApp(next, w, request)
			return
		}
		if known != nil {
			// This router belongs to another one
			known.enter(r, request)
			next.ServeHTTP(w, request)
			return
		}
		if outer := core.RequestIn(ctx); outer != nil {
			r.serveInside(outer, next, w, request)
			return
		}
		ctx, measured := core.StartRequest(ctx, core.FromHTTP(request))
		visit := &visit{Context: ctx, request: measured}
		visit.enter(r, request)
		nethttp.Serve(visit, measured, visit.around(next), w, request, visit.findRoute)
	})
}

// Says whether a handler made this request itself, as one for batches does
func isFromTheApp(known *visit, w http.ResponseWriter, request *http.Request) bool {
	around := core.RequestAround(request.Context())
	if !nethttp.IsFromTheApp(around, w) {
		return false
	}
	if known == nil {
		// A cache between the other framework and this router collects the answer too, but goes on with the same request
		return !around.IsAbout(request.Method, request.URL.Path)
	}
	return !known.leadsTo(request)
}

// The app of another framework is around this one, and measures the request itself
func (r *Router) serveInside(outer *core.HTTPRequest, next http.Handler, w http.ResponseWriter, request *http.Request) {
	path := firstOf(request.URL.RawPath, request.URL.Path, "/")
	visit := &visit{Context: request.Context(), request: outer, tell: func(route string) { outer.FoundRoute(r, path, route) }}
	visit.enter(r, request)
	defer func() { visit.tell(visit.findRoute()) }()
	visit.around(next).ServeHTTP(w, request.WithContext(visit))
}

// A handler for batches sends other requests through the router
func (r *Router) serveFromTheApp(next http.Handler, w http.ResponseWriter, request *http.Request) {
	visit := &visit{}
	nethttp.ServeFromTheApp(http.HandlerFunc(func(w http.ResponseWriter, request *http.Request) {
		visit.Context = request.Context()
		visit.request = core.RequestIn(visit.Context)
		visit.enter(r, request)
		visit.around(next).ServeHTTP(w, request.WithContext(visit))
	}), w, request, visit.findRoute)
}
