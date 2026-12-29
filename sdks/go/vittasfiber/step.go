package vittasfiber

import (
	"strings"

	"github.com/gofiber/fiber/v3"

	"github.com/khonlabs/vittas-poc/sdks/go/internal/core"
)

var names = core.Names{Middleware: "fiber middleware", Guard: "keyauth middleware", Handler: "handler func"}

// Puts a step around every function. Fiber keeps them in its routes, and has put the routes of mounted apps
// together before the first request.
func measureRoutes(app *fiber.App) {
	ours := core.Describe((*tracer)(nil).serve)
	// A route has a copy for each method, and they share one list of functions
	measured := map[*fiber.Handler]bool{}
	for _, routes := range app.Stack() {
		for _, route := range routes {
			originals := originalsOf(route)
			for index := range route.Handlers {
				place := &route.Handlers[index]
				function := core.Describe(originals[index])
				if measured[place] || *place == nil || function == ours {
					continue
				}
				measured[place] = true
				*place = measure(*place, describe(function))
			}
		}
	}
}

func originalsOf(route *fiber.Route) []fiber.Handler {
	// Since Fiber 3.8, a route of a domain says which functions it was given
	if domain, ok := any(route).(interface{ InnerHandlers() []fiber.Handler }); ok {
		return domain.InnerHandlers()
	}
	return route.Handlers
}

func describe(function *core.Function) *core.Function {
	// Fiber made this one around a handler of `net/http` or Express, whose name it does not tell
	if strings.HasPrefix(function.Name, "adapt") && strings.HasSuffix(function.File, "/adapter.go") {
		return &core.Function{}
	}
	return function
}

func measure(handler fiber.Handler, function *core.Function) fiber.Handler {
	between, last := names.Between(function, ""), names.Last(function, "", "")
	return func(c fiber.Ctx) error {
		ctx, options := c.Context(), last
		switch {
		case c.IsMiddleware() && function.Name == "":
			options = names.Between(function, c.Route().Path)
		case c.IsMiddleware():
			options = between
		case function.Name == "":
			options = names.Last(function, c.Method(), c.Route().Path)
		}
		inside, replaced, passage := core.RequestIn(ctx).Enter(ctx, options)
		if replaced {
			c.SetContext(inside)
		}
		returned := false
		defer passage.Catch(&returned)
		err := handler(c)
		returned = true
		// A middleware that does not call the next one has answered by itself
		passage.Leave(err, true)
		return err
	}
}
