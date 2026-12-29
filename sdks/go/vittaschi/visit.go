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
	routing *chi.Context
	// What the caller asked for. Functions of the app can change the request.
	method, path string

	// `http.TimeoutHandler` answers while the functions behind it still run
	mutex sync.Mutex
	// The pattern of the handler that the request got to
	route string
	// The request as the last function got it
	last *http.Request
	// The router that the request got to last, and how many patterns were found before it
	router chi.Routes
	before int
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

func newVisit(ctx context.Context, request *core.HTTPRequest, r *http.Request, router chi.Routes) *visit {
	v := &visit{Context: ctx, request: request, routing: chi.RouteContext(ctx), method: r.Method, path: pathOf(r), last: r}
	v.enter(router)
	return v
}

func pathOf(r *http.Request) string { return firstOf(r.URL.RawPath, r.URL.Path, "/") }

func firstOf(values ...string) string {
	for _, value := range values {
		if value != "" {
			return value
		}
	}
	return ""
}

func (v *visit) enter(router chi.Routes) {
	v.mutex.Lock()
	defer v.mutex.Unlock()
	v.router, v.before = router, len(v.routing.RoutePatterns)
}

// The request got to a function that can still answer for the ones behind it
func (v *visit) pass(r *http.Request) {
	v.mutex.Lock()
	defer v.mutex.Unlock()
	v.last = r
}

// The request got to its handler, so chi knows the whole pattern
func (v *visit) arrive() (route string) {
	route = v.routing.RoutePattern()
	// Behind a wildcard, the handler can be another router
	if !isWildcard(route) {
		v.mutex.Lock()
		defer v.mutex.Unlock()
		v.route = route
	}
	return route
}

func isWildcard(route string) bool { return strings.HasSuffix(route, "/*") }

// The pattern of the route, or nothing when the app has none for this request
func (v *visit) findRoute() string {
	v.mutex.Lock()
	defer v.mutex.Unlock()
	if v.route != "" {
		return v.route
	}
	chosen := v.routing.RoutePatterns
	if len(chosen) == v.before {
		// The last router has not chosen yet. What is left of the path is in `RoutePath`, except at the first one.
		return find(v.router, chosen, firstOf(v.routing.RouteMethod, v.last.Method), firstOf(v.routing.RoutePath, pathOf(v.last)))
	}
	route := v.routing.RoutePattern()
	if _, isMeasured := v.router.(*Router); !isMeasured && isWildcard(route) {
		// A router of chi itself does not tell when the request goes on to another one, so ask all of them from the start
		return find(v.routing.Routes, nil, firstOf(v.routing.RouteMethod, v.method), v.path)
	}
	return route
}

func find(router chi.Routes, chosen []string, method, path string) string {
	routing := chi.NewRouteContext()
	routing.RoutePatterns = slices.Clone(chosen)
	if router.Find(routing, method, path) == "" {
		return ""
	}
	return routing.RoutePattern()
}
