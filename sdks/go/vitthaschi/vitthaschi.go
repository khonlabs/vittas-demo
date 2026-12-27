// Package vitthaschi sends every step of a chi app to Vitthas: middleware, guards, binding, handlers, services, queries and outgoing requests.
package vitthaschi

import (
	"net/http"

	"github.com/go-chi/chi/v5"

	"github.com/khonlabs/vitthas-demo/sdks/go/internal/core"
	"github.com/khonlabs/vitthas-demo/sdks/go/vitthas"
)

// Router is a router of chi that measures the functions it is given. Chi puts them together as soon as it gets them,
// so there is no way to look into a router afterwards.
type Router struct{ *chi.Mux }

var _ chi.Router = (*Router)(nil)

// NewRouter takes the place of `chi.NewRouter`, also for routers that you mount on another one.
// It sends every step of the app to Vitthas, with its logs and metrics.
//
//	r := vitthaschi.NewRouter()
func NewRouter(options ...vitthas.Options) *Router {
	core.Start("chi", options...)
	mux := chi.NewRouter()
	if core.Started() {
		traceValues()
		mux.Use(serve)
	}
	return &Router{mux}
}

// Use adds middleware, see `chi.Mux.Use`.
func (r *Router) Use(middlewares ...func(http.Handler) http.Handler) {
	r.Mux.Use(measureAll(middlewares)...)
}

// With adds middleware for the next route, see `chi.Mux.With`.
func (r *Router) With(middlewares ...func(http.Handler) http.Handler) chi.Router {
	return &Router{r.Mux.With(measureAll(middlewares)...).(*chi.Mux)}
}

// Group is for routes that share middleware, see `chi.Mux.Group`.
func (r *Router) Group(add func(chi.Router)) chi.Router {
	group := r.With()
	if add != nil {
		add(group)
	}
	return group
}

// Route adds a router for a part of the app, see `chi.Mux.Route`.
func (r *Router) Route(pattern string, add func(chi.Router)) chi.Router {
	if add == nil {
		// Chi says what is wrong with that
		return r.Mux.Route(pattern, nil)
	}
	router := NewRouter()
	add(router)
	r.Mount(pattern, router)
	return router
}

// Mount adds another router or handler, see `chi.Mux.Mount`.
func (r *Router) Mount(pattern string, handler http.Handler) {
	switch mounted := handler.(type) {
	case *Router:
		r.Mux.Mount(pattern, mounted.Mux)
	case nil, *chi.Mux:
		// A router of chi itself has to stay one, so that both agree on what a route is
		r.Mux.Mount(pattern, handler)
	default:
		r.Mux.Mount(pattern, measureHandler(handler))
	}
}

// Handle adds a route for every method, see `chi.Mux.Handle`.
func (r *Router) Handle(pattern string, handler http.Handler) {
	r.Mux.Handle(pattern, measureHandler(handler))
}

// HandleFunc adds a route for every method, see `chi.Mux.HandleFunc`.
func (r *Router) HandleFunc(pattern string, handler http.HandlerFunc) { r.Handle(pattern, handler) }

// Method adds a route, see `chi.Mux.Method`.
func (r *Router) Method(method, pattern string, handler http.Handler) {
	r.Mux.Method(method, pattern, measureHandler(handler))
}

// MethodFunc adds a route, see `chi.Mux.MethodFunc`.
func (r *Router) MethodFunc(method, pattern string, handler http.HandlerFunc) {
	r.Method(method, pattern, handler)
}

// Connect adds a route for CONNECT.
func (r *Router) Connect(pattern string, handler http.HandlerFunc) {
	r.Method(http.MethodConnect, pattern, handler)
}

// Delete adds a route for DELETE.
func (r *Router) Delete(pattern string, handler http.HandlerFunc) {
	r.Method(http.MethodDelete, pattern, handler)
}

// Get adds a route for GET.
func (r *Router) Get(pattern string, handler http.HandlerFunc) {
	r.Method(http.MethodGet, pattern, handler)
}

// Head adds a route for HEAD.
func (r *Router) Head(pattern string, handler http.HandlerFunc) {
	r.Method(http.MethodHead, pattern, handler)
}

// Options adds a route for OPTIONS.
func (r *Router) Options(pattern string, handler http.HandlerFunc) {
	r.Method(http.MethodOptions, pattern, handler)
}

// Patch adds a route for PATCH.
func (r *Router) Patch(pattern string, handler http.HandlerFunc) {
	r.Method(http.MethodPatch, pattern, handler)
}

// Post adds a route for POST.
func (r *Router) Post(pattern string, handler http.HandlerFunc) {
	r.Method(http.MethodPost, pattern, handler)
}

// Put adds a route for PUT.
func (r *Router) Put(pattern string, handler http.HandlerFunc) {
	r.Method(http.MethodPut, pattern, handler)
}

// Query adds a route for QUERY, which chi knows since 5.5.
func (r *Router) Query(pattern string, handler http.HandlerFunc) {
	r.Method("QUERY", pattern, handler)
}

// Trace adds a route for TRACE.
func (r *Router) Trace(pattern string, handler http.HandlerFunc) {
	r.Method(http.MethodTrace, pattern, handler)
}

// NotFound answers requests without a route, see `chi.Mux.NotFound`.
func (r *Router) NotFound(handler http.HandlerFunc) {
	r.Mux.NotFound(measureHandler(handler).ServeHTTP)
}

// MethodNotAllowed answers requests whose route has other methods, see `chi.Mux.MethodNotAllowed`.
func (r *Router) MethodNotAllowed(handler http.HandlerFunc) {
	r.Mux.MethodNotAllowed(measureHandler(handler).ServeHTTP)
}
