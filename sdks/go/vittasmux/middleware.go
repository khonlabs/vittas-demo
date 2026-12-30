package vittasmux

import (
	"net/http"
	"reflect"
	"sync"
	"unsafe"

	"github.com/gorilla/mux"

	"github.com/khonlabs/vittas-poc/sdks/go/internal/core"
)

// Mux joins the middleware of its routers again for every request, and has no way to see the functions in them.
// This field of `mux.Router` has the list. It has been the same since 1.6.1, and an app is left as it was when it is not there.
var middlewareField, isKnown = findField()

func findField() (reflect.StructField, bool) {
	field, found := reflect.TypeFor[mux.Router]().FieldByName("middlewares")
	isKnown := found && len(field.Index) == 1 && field.Type.Kind() == reflect.Slice &&
		field.Type.Elem().Kind() == reflect.Interface && reflect.TypeFor[*measured]().Implements(field.Type.Elem())
	return field, isKnown
}

func middlewareOf(router *mux.Router) reflect.Value {
	return reflect.NewAt(middlewareField.Type, unsafe.Add(unsafe.Pointer(router), middlewareField.Offset)).Elem()
}

// What mux calls a middleware
type middleware interface {
	Middleware(next http.Handler) http.Handler
}

// Takes the place of a middleware in the list of a router. The last one of each list has none, and measures the handler of the route.
type measured struct {
	middleware
	function *core.Function
	// For a function with a name, which is the same step on every route
	options core.StepOptions
}

// Middleware is what mux calls for each request, before any function of the app runs.
func (m *measured) Middleware(next http.Handler) http.Handler {
	if m.middleware == nil {
		return measureHandler(next)
	}
	made := m.middleware.Middleware(next)
	// It has nothing to do for this route when it gave back the next one
	if made == nil || hasSteps(made) && made == next {
		return made
	}
	return &step{Handler: made, function: m.function, options: m.options}
}

func measureHandler(last http.Handler) http.Handler {
	// Without a handler, mux answers that nothing is there
	if last == nil || hasSteps(last) {
		return last
	}
	return &step{Handler: last, function: core.Describe(last), answers: true}
}

// Says whether a handler takes care of its steps itself, as a router inside another one does
func hasSteps(of http.Handler) bool {
	switch of.(type) {
	case *step, *mux.Router, *handler:
		return true
	}
	return false
}

var preparing sync.Mutex

// Puts steps around the middleware of a router and of all routers inside it. It changes nothing when there is nothing new,
// because another server can be using the same router already.
func prepare(app *mux.Router) {
	if !isKnown {
		return
	}
	preparing.Lock()
	defer preparing.Unlock()
	measureMiddleware(app)
	seen := map[*mux.Route]bool{}
	_ = app.Walk(func(route *mux.Route, router *mux.Router, _ []*mux.Route) error {
		if seen[route] {
			// A router can be inside itself
			return mux.SkipRouter
		}
		seen[route] = true
		measureMiddleware(router)
		if inside, isRouter := route.GetHandler().(*mux.Router); isRouter && inside == nil {
			// Mux would look into it, and stop the start of the app
			return mux.SkipRouter
		}
		return nil
	})
}

func measureMiddleware(router *mux.Router) {
	list := middlewareOf(router)
	if isMeasured(list) {
		return
	}
	complete := reflect.MakeSlice(list.Type(), 0, list.Len()+1)
	for _, each := range list.Seq2() {
		own, isOurs := each.Interface().(*measured)
		if isOurs && own.middleware == nil {
			// The app has added more after it
			continue
		}
		if !isOurs {
			original := each.Interface().(middleware)
			function := core.Describe(original)
			own = &measured{original, function, names.Between(function, "")}
		}
		complete = reflect.Append(complete, reflect.ValueOf(own))
	}
	list.Set(reflect.Append(complete, reflect.ValueOf(&measured{})))
}

// The app only adds to the end of the list, where the one for the handler was
func isMeasured(list reflect.Value) bool {
	if list.Len() == 0 {
		return false
	}
	last, isOurs := list.Index(list.Len() - 1).Interface().(*measured)
	return isOurs && last.middleware == nil
}
