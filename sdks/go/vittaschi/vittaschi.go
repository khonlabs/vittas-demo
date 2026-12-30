// Package vittaschi sends every step of a chi app to Vittas: middleware, guards, binding, handlers, services, queries and outgoing requests.
package vittaschi

import (
	"net/http"

	"github.com/go-chi/chi/v5"

	"github.com/khonlabs/vittas-poc/sdks/go/internal/core"
	"github.com/khonlabs/vittas-poc/sdks/go/vittas"
)

// Router is a router of chi that measures the functions it is given. Chi puts them together as soon as it gets them,
// so there is no way to look into a router afterwards.
type Router struct {
	*chi.Mux
	// It has a router that is not one of this package, see Mount
	hasOther bool
}

var _ chi.Router = (*Router)(nil)

// NewRouter takes the place of `chi.NewRouter`, also for routers that you mount on another one.
// It sends every step of the app to Vittas, with its logs and metrics.
//
//	r := vittaschi.NewRouter()
func NewRouter(options ...vittas.Options) *Router {
	core.Start("chi", options...)
	router := &Router{Mux: chi.NewRouter()}
	if core.Started() {
		traceValues()
		router.Mux.Use(router.serve)
	}
	return router
}

// Use adds middleware, see `chi.Mux.Use`.
func (r *Router) Use(middlewares ...func(http.Handler) http.Handler) {
	if r.hasOther {
		// Chi says this too, but does not know about a router that went to a group of its own
		panic("chi: all middlewares must be defined before routes on a mux")
	}
	r.Mux.Use(measureAll(middlewares)...)
}

// With adds middleware for the next route, see `chi.Mux.With`.
func (r *Router) With(middlewares ...func(http.Handler) http.Handler) chi.Router {
	return &Router{Mux: r.Mux.With(measureAll(middlewares)...).(*chi.Mux)}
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
		// Chi only shares its pages for unknown routes with a router of its own type
		r.Mux.Mount(pattern, mounted.Mux)
	case chi.Routes:
		// It has to stay what it is, so that chi can look into it. The step goes around it, as middleware does.
		mux := r.Mux
		if core.Started() {
			mux = mux.With(measureRouter(pattern, mounted)).(*chi.Mux)
			r.hasOther = true
		}
		mux.Mount(pattern, handler)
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
	fallback := measureFallback(handler, "not found")
	if fallback == nil || !core.Started() {
		r.Mux.NotFound(fallback)
		return
	}
	// A router without routes comes here right away, without its middleware
	alone := r.serve(fallback)
	r.Mux.NotFound(func(w http.ResponseWriter, request *http.Request) {
		if visitOf(request.Context()) == nil {
			alone.ServeHTTP(w, request)
			return
		}
		fallback(w, request)
	})
}

// MethodNotAllowed answers requests whose route has other methods, see `chi.Mux.MethodNotAllowed`.
func (r *Router) MethodNotAllowed(handler http.HandlerFunc) {
	r.Mux.MethodNotAllowed(measureFallback(handler, "method not allowed"))
}
