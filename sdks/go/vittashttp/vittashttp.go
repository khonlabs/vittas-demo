// Package vittashttp sends every step of an app that uses only `net/http` to Vittas: middleware, guards, handlers, services, queries and outgoing requests.
package vittashttp

import (
	"net/http"
	"slices"

	"github.com/khonlabs/vittas-poc/sdks/go/internal/core"
	"github.com/khonlabs/vittas-poc/sdks/go/vittas"
)

// Handler goes around the app, where the server gets it. It sends every request to Vittas, with the handler that
// the `http.ServeMux` chooses and the logs and metrics of the app. Like in `http.Server`, nil is `http.DefaultServeMux`.
//
//	http.ListenAndServe(":3000", vittashttp.Handler(mux))
func Handler(app http.Handler, options ...vittas.Options) http.Handler {
	if app == nil {
		app = http.DefaultServeMux
	}
	core.Start("http", options...)
	if !core.Started() {
		return app
	}
	return &server{measured(app)}
}

// Chain puts middleware around a mux or a handler, so that each of them is a step. The first one runs first.
//
//	vittashttp.Handler(vittashttp.Chain(mux, Logging, RequireUser))
//	mux.Handle("POST /orders", vittashttp.Chain(http.HandlerFunc(create), RequireAdmin))
func Chain(handler http.Handler, middlewares ...func(http.Handler) http.Handler) http.Handler {
	chained := measured(handler)
	behind := routerIn(chained)
	for _, middleware := range slices.Backward(middlewares) {
		made := middleware(chained)
		switch {
		case isNothing(made):
			chained = made
		// One that is turned off gives back what it got. Two functions cannot be compared.
		case isNothing(chained) || made != chained:
			chained = &step{made, describeMiddleware(middleware), behind}
		}
	}
	return chained
}

// Puts a step around a handler, unless it takes care of that itself. A mux has a step for each of its handlers.
// This does not depend on whether the SDK runs, because an app often makes its routes before it calls Handler.
func measured(handler http.Handler) http.Handler {
	if isNothing(handler) {
		return handler
	}
	switch known := handler.(type) {
	case *server, *step, *router:
		return handler
	case routes:
		return &router{known}
	}
	return &step{handler, func(r *http.Request) core.StepOptions { return describeHandler(handler, r, r.Pattern) }, nil}
}

// `http.ServeMux` refuses these, and has to see that there is nothing
func isNothing(handler http.Handler) bool {
	function, isFunction := handler.(http.HandlerFunc)
	return handler == nil || isFunction && function == nil
}

// The mux that a chain of middleware leads to, if it leads to one
func routerIn(handler http.Handler) *router {
	switch known := handler.(type) {
	case *router:
		return known
	case *step:
		return known.behind
	case *server:
		return routerIn(known.app)
	default:
		return nil
	}
}
