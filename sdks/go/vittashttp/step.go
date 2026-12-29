package vittashttp

import (
	"net/http"
	"sync"

	"github.com/khonlabs/vittas-poc/sdks/go/internal/core"
	"github.com/khonlabs/vittas-poc/sdks/go/internal/nethttp"
)

var names = core.Names{Middleware: "http.Handler middleware", Guard: "auth middleware", Handler: "http.Handler"}

// A function of the app: a handler, or what a middleware made around the next one
type step struct {
	http.Handler
	describe func(*http.Request) core.StepOptions
	// The mux behind a middleware, which knows the route when the middleware does not let the request through
	behind *router
}

func (s *step) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	request := core.RequestAround(r.Context())
	if request == nil {
		s.Handler.ServeHTTP(w, r)
		return
	}
	if isFromTheApp(request, w, r) {
		// The app gave it to its mux, which has nothing of ours around it
		nethttp.ServeFromTheApp(s, w, r, func() string { return routeOf(r.Pattern) })
		return
	}
	run(request, s.describe(r), s.Handler, w, r, r.Pattern, s.behind)
}

// `pattern` is what is known about the route before the handler runs
func run(request *core.HTTPRequest, options core.StepOptions, handler http.Handler, w http.ResponseWriter, r *http.Request, pattern string, behind *router) {
	nethttp.Run(request, options, handler, w, r, func(answered bool) {
		switch {
		case !answered:
		case behind != nil:
			_, found := behind.find(r)
			behind.tell(request, r, found)
		case r.Pattern != pattern:
			// There is a mux in the handler, where nobody can see it
			request.FoundRoute(r, r.URL.Path, routeOf(r.Pattern))
		}
	})
}

// The options of the SDK can name the layer, and are known when the first request comes
func describeMiddleware(middleware func(http.Handler) http.Handler) func(*http.Request) core.StepOptions {
	function := core.Describe(middleware)
	if function.Name == "" {
		return func(r *http.Request) core.StepOptions { return names.Between(function, routeOf(r.Pattern)) }
	}
	options := sync.OnceValue(func() core.StepOptions { return names.Between(function, "") })
	return func(*http.Request) core.StepOptions { return options() }
}

func describeHandler(handler http.Handler, r *http.Request, pattern string) core.StepOptions {
	function := core.Describe(handler)
	if isWrapped(function) || isShared(function, pattern) {
		unnamed := *function
		unnamed.Name = ""
		function = &unnamed
	}
	if route := routeOf(pattern); route != "" {
		return names.Last(function, r.Method, route)
	}
	return names.Last(function, "", "handler")
}

// The first pattern that the function of each name answered, or an empty one when there were more
var answered sync.Map

// Many apps have one function that turns all of theirs into handlers, such as `mux.HandleFunc("GET /orders", wrap(list))`.
// Every handler would be called `wrap` then. The same goes for functions without a name in a method such as `routes`.
func isShared(function *core.Function, pattern string) bool {
	if !isMade(function) || pattern == "" {
		return false
	}
	first, _ := answered.LoadOrStore(function.Name, pattern)
	if first != pattern && first != "" {
		answered.Store(function.Name, "")
	}
	return first != pattern
}

// Says whether another function made this one, which then has the name of that one.
// The package is only known for a function that no other one made, and a type has no file.
func isMade(function *core.Function) bool {
	return function.Name != "" && function.Package == "" && function.File != ""
}

var wrapped sync.Map

// `RequireUser(create)` gives a function whose name is `RequireUser`. The handler in it does the work, and has no name that anyone can see.
// `CreateOrder(store)` gives one too, and its name is the right one, so what the name says about the layer decides.
func isWrapped(function *core.Function) bool {
	if !isMade(function) {
		return false
	}
	if known, ok := wrapped.Load(function); ok {
		return known.(bool)
	}
	is := core.LayerOf(function.Name) != core.Middleware
	wrapped.Store(function, is)
	return is
}
