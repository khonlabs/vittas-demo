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
		if visit := visitOf(ctx); visit != nil {
			// This router belongs to another one
			visit.enter(r)
			next.ServeHTTP(w, request)
			return
		}
		if outer := core.RequestIn(ctx); outer != nil {
			// The app of another framework is around this one, and measures the request itself
			visit := newVisit(ctx, outer, request, r)
			next.ServeHTTP(w, request.WithContext(visit))
			outer.FoundRoute(r, visit.path, visit.findRoute())
			return
		}
		ctx, measured := core.StartRequest(ctx, core.FromHTTP(request))
		visit := newVisit(ctx, measured, request, r)
		nethttp.Serve(visit, measured, next, w, request, visit.findRoute)
	})
}
