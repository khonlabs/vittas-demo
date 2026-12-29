package vittasfiber

import (
	"path"
	"reflect"
	"slices"

	"github.com/gofiber/fiber/v3"

	"github.com/khonlabs/vittas-poc/sdks/go/internal/core"
)

var (
	names = core.Names{Middleware: "fiber middleware", Guard: "keyauth middleware", Handler: "handler func"}

	measuring = core.Describe(measure(nil, &core.Function{}, &fiber.Route{}))
	// Where Fiber turns handlers of `net/http`, fasthttp and Express into its own
	adapters = path.Join(path.Dir(core.Describe(fiber.New).File), "adapter.go")
)

// Fiber keeps the functions of the app in its routes, and has put the routes of mounted apps together before the first request.
// A mistake here must not reach that request, and leaves the other routes as they were.
func (t *tracer) prepare() {
	defer func() {
		if mistake := recover(); mistake != nil {
			core.Warn("Could not measure every function of the app. Your app keeps working as usual. Please report this: %v", mistake)
		}
	}()
	traceLogger()
	serving := core.Describe(t.serve)
	for _, routes := range t.app.Stack() {
		for _, route := range routes {
			measureRoute(route, serving)
		}
	}
}

func measureRoute(route *fiber.Route, serving *core.Function) {
	originals := slices.Clone(originalsOf(route))
	if len(originals) != len(route.Handlers) {
		return
	}
	handlers := slices.Clone(route.Handlers)
	for index, handler := range handlers {
		switch function := core.Describe(handler); {
		// Other requests read this route while they wait for the first one
		case function == serving:
			return
		// An app that has served requests of its own before it was mounted is measured already
		case function.File != measuring.File:
			handlers[index] = measure(handler, nameOf(core.Describe(originals[index])), route)
		}
	}
	keepOriginals(route, originals)
	// A new list, because the app that the route was mounted from has the same one and may serve requests of its own
	route.Handlers = handlers
}

func originalsOf(route *fiber.Route) []fiber.Handler {
	// Since Fiber 3.8, a route of a domain says which functions it was given
	if domain, ok := any(route).(interface{ InnerHandlers() []fiber.Handler }); ok {
		return domain.InnerHandlers()
	}
	return route.Handlers
}

// The OpenAPI middleware of Fiber 3.8 reads from the functions of a route what they do and which of them ask for a login.
// Fiber has a field for the functions behind those that it calls, and gives nobody a way to set it.
func keepOriginals(route *fiber.Route, originals []fiber.Handler) {
	field := reflect.ValueOf(route).Elem().FieldByName("docHandlers")
	if field.IsValid() && field.Type() == reflect.TypeFor[[]fiber.Handler]() {
		*(*[]fiber.Handler)(field.Addr().UnsafePointer()) = originals
	}
}

func nameOf(function *core.Function) *core.Function {
	// It does not tell the name of the function inside
	if function.File == adapters {
		return &core.Function{}
	}
	return function
}

func measure(handler fiber.Handler, function *core.Function, route *fiber.Route) fiber.Handler {
	between, last := names.Between(function, route.Path), names.Last(function, route.Method, route.Path)
	return func(c fiber.Ctx) error {
		// After a timeout, the answer is on its way and the context no longer belongs to this function alone
		if c.IsAbandoned() {
			return handler(c)
		}
		current := exchangeOf(c)
		if current == nil {
			return handler(c)
		}
		options := last
		if c.IsMiddleware() {
			options = between
		}
		// A context that the app made from nothing stays as it is. Work in it is found by its goroutine.
		// So does one of a type that Go cannot compare, because the next lines could not tell whether it was replaced.
		ctx := c.Context()
		if core.RequestIn(ctx) != current.request || !reflect.ValueOf(ctx).Comparable() {
			ctx = current.context
		}
		inside, passage := current.request.Enter(ctx, options)
		// Something else has put a span into the context, so the step gets one of its own
		isMoved := inside != ctx
		if isMoved {
			setContext(inside, c)
		}
		returned := false
		defer passage.Catch(&returned)
		err := handler(c)
		returned = true
		if isMoved && !c.IsAbandoned() && c.Context() == inside {
			setContext(ctx, c)
		}
		// A middleware that does not call the next one has answered by itself
		passage.Leave(err, true)
		return err
	}
}
