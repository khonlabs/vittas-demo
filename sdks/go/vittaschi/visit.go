package vittaschi

import (
	"context"
	"net/http"
	"slices"
	"strings"
	"sync"

	"github.com/go-chi/chi/v5"

	"github.com/khonlabs/vittas-poc/sdks/go/internal/core"
)

// One request on its way through the routers of an app. It is the context of the request, so every step finds it there.
//
// Chi finds a route one router at a time. When a guard answers, the routers behind it were never asked,
// so the visit remembers how far the request got, and asks them at the end.
type visit struct {
	context.Context
	request *core.HTTPRequest
	// Tells the framework around this app the route, when there is one
	tell func(route string)

	// `http.TimeoutHandler` answers while the functions behind it still run
	mutex sync.Mutex
	// How many functions are at work, and whether the request came back from all that wait for the ones behind them
	running  int
	returned bool

	// The pattern of the handler that the request got to
	route string
	// The request and what chi knows about it, as the last function got them
	last    *http.Request
	routing *chi.Context
	// The router that the request got to last
	at place
	// The one before it, when `at` is a router of chi itself. That one does not tell when the request goes on to another.
	before place
}

// Where a router starts to look for the route
type place struct {
	router chi.Routes
	// What the routers before this one have found
	patterns     []string
	method, path string
}

// The rest of the pattern, or nothing when the app has no route there
func (p place) find() string {
	routing := chi.NewRouteContext()
	routing.RoutePatterns = slices.Clone(p.patterns)
	if p.router.Find(routing, p.method, p.path) == "" {
		return ""
	}
	return routing.RoutePattern()
}

type visitKey struct{}

func (v *visit) Value(key any) any {
	if key == (visitKey{}) {
		return v
	}
	return v.Context.Value(key)
}

func visitOf(ctx context.Context) *visit {
	found, _ := ctx.Value(visitKey{}).(*visit)
	return found
}

func firstOf(values ...string) string {
	for _, value := range values {
		if value != "" {
			return value
		}
	}
	return ""
}

func routingOf(r *http.Request) *chi.Context {
	if routing := chi.RouteContext(r.Context()); routing != nil {
		return routing
	}
	// The app calls its functions without a router, as with `r.Middlewares().Handler(h)`
	return chi.NewRouteContext()
}

// Remembers the request as a function got it. Middleware can change where chi looks, or give it a context of its own.
func (v *visit) see(r *http.Request) {
	v.last, v.routing = r, routingOf(r)
	v.at.method = firstOf(v.routing.RouteMethod, r.Method)
	// What is left of the path is in `RoutePath`, except at the first router
	v.at.path = firstOf(v.routing.RoutePath, r.URL.RawPath, r.URL.Path, "/")
}

// Says whether chi brought the request here, and not a handler that sends one of its own
func (v *visit) leadsTo(r *http.Request) bool {
	v.mutex.Lock()
	defer v.mutex.Unlock()
	return chi.RouteContext(r.Context()) == v.routing
}

// The request got to a router of this package
func (v *visit) enter(router *Router, r *http.Request) {
	v.mutex.Lock()
	defer v.mutex.Unlock()
	v.route = ""
	v.at = place{router: router, patterns: slices.Clip(routingOf(r).RoutePatterns)}
	v.see(r)
}

// The request got to a router that is not one of this package
func (v *visit) enterOther(router chi.Routes, r *http.Request) {
	v.mutex.Lock()
	defer v.mutex.Unlock()
	v.route = ""
	v.see(r)
	v.before = v.at
	v.at = place{router: router, patterns: slices.Clip(v.routing.RoutePatterns)}
}

// The request got to a function that can still answer for the ones behind it
func (v *visit) pass(r *http.Request) {
	v.mutex.Lock()
	defer v.mutex.Unlock()
	v.see(r)
}

// The request got to its handler, so chi knows the whole pattern
func (v *visit) arrive(r *http.Request) (route string) {
	v.mutex.Lock()
	defer v.mutex.Unlock()
	v.routing = routingOf(r)
	v.route = v.routing.RoutePattern()
	if v.tell != nil {
		// The connection of a WebSocket goes on before the handler returns
		v.tell(v.route)
	}
	return v.route
}

// Puts the visit around the functions of the app, to know when all have returned that wait for the ones behind them
func (v *visit) around(app http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		defer func() {
			v.mutex.Lock()
			defer v.mutex.Unlock()
			v.returned = true
		}()
		app.ServeHTTP(w, r)
	})
}

func (v *visit) count(functions int) {
	v.mutex.Lock()
	defer v.mutex.Unlock()
	v.running += functions
}

func isWildcard(route string) bool { return strings.HasSuffix(route, "/*") }

// The pattern of the route, or nothing when the app has none for this request
func (v *visit) findRoute() string {
	v.mutex.Lock()
	defer v.mutex.Unlock()
	// Chi may still write to its context then
	isLate := v.returned && v.running > 0
	if v.route != "" {
		if isLate || !isWildcard(v.route) {
			return v.route
		}
		// The handler of a wildcard can be another router
		return v.routing.RoutePattern()
	}
	_, isMeasured := v.at.router.(*Router)
	if isLate {
		if isMeasured {
			return v.at.find()
		}
		return v.before.find()
	}
	// The last function may have changed where chi looks
	v.see(v.last)
	if isMeasured || len(v.routing.RoutePatterns) <= len(v.at.patterns) {
		return v.at.find()
	}
	if route := v.routing.RoutePattern(); !isWildcard(route) {
		return route
	}
	// It can be the route, or lead to another router that the request did not get to
	return v.before.find()
}
