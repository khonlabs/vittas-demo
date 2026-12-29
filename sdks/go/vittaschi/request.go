package vittaschi

import (
	"net/http"

	"github.com/khonlabs/vittas-poc/sdks/go/internal/core"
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
		r.measure(next, w, request)
	})
}

func (r *Router) measure(next http.Handler, w http.ResponseWriter, request *http.Request) {
	ctx, measured := core.StartRequest(request.Context(), core.FromHTTP(request))
	visit := newVisit(ctx, measured, request, r)
	answer := &writer{ResponseWriter: w}
	if core.Upgrades(request) {
		answer.upgraded = func() { measured.Upgraded(visit.findRoute()) }
	}
	returned := false
	defer func() {
		if !returned {
			measured.Crash(visit.findRoute())
		}
	}()
	next.ServeHTTP(answer.likeTheOneBelow(), request.WithContext(visit))
	returned = true
	// `net/http` answers with this status when the app says nothing
	answer.answered(http.StatusOK)
	measured.End(core.Answer{Route: visit.findRoute(), Status: answer.status, Size: answer.size, Writer: answer})
}
