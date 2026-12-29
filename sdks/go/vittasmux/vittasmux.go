// Package vittasmux sends every step of a Gorilla Mux app to Vittas: middleware, guards, handlers, services, queries and outgoing requests.
package vittasmux

import (
	"net/http"
	"sync"

	"github.com/gorilla/mux"

	"github.com/khonlabs/vittas-poc/sdks/go/internal/core"
	"github.com/khonlabs/vittas-poc/sdks/go/internal/nethttp"
	"github.com/khonlabs/vittas-poc/sdks/go/vittas"
)

// Handler goes around the router where you give it to the server. It sends every step of the app to Vittas, with its logs and metrics.
//
//	http.ListenAndServe(":3000", vittasmux.Handler(r))
//
// It goes around the whole router, because mux calls no middleware for an unknown route or method.
func Handler(router *mux.Router, options ...vittas.Options) http.Handler {
	core.Start("mux", options...)
	// An app that sends no traces is left as it was
	if !core.Started() {
		return router
	}
	prepare(router)
	return &handler{router: router}
}

type handler struct {
	router *mux.Router
	// The app can add routes and middleware until the first request
	complete sync.Once
}

func (h *handler) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	h.complete.Do(func() { prepare(h.router) })
	if core.RequestIn(r.Context()) != nil {
		// Another adapter is around this one, and measures the request itself
		h.router.ServeHTTP(w, r)
		return
	}
	ctx, request := core.StartRequest(r.Context(), core.FromHTTP(r))
	nethttp.Serve(ctx, request, h.router, w, r, noRoute)
}

// The steps tell the request its route, see `step.ServeHTTP`. Without a step there is none.
func noRoute() string { return "" }
