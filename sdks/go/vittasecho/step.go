package vittasecho

import (
	"slices"

	"github.com/labstack/echo/v5"

	"github.com/khonlabs/vittas-poc/sdks/go/internal/core"
)

var names = core.Names{Middleware: "echo.MiddlewareFunc", Guard: "echo-jwt middleware", Handler: "echo.HandlerFunc"}

// Puts steps around the functions of a route before Echo joins them into one
type router struct {
	echo.Router
	tracer *tracer
}

func (r router) Add(route echo.Route) (echo.RouteInfo, error) {
	// Most apps have set their own by now
	r.tracer.traceLogger()
	route.Middlewares = slices.Clone(route.Middlewares)
	measureAll(route.Middlewares)
	// Without a handler, Echo answers such a route by itself
	if route.Handler != nil {
		route.Handler = measureHandler(route.Handler)
	}
	return r.Router.Add(route)
}

func measureHandler(handler echo.HandlerFunc) echo.HandlerFunc {
	function := core.Describe(handler)
	if function.Name != "" {
		return measure(handler, names.Last(function, "", ""), nil)
	}
	return measure(handler, core.StepOptions{}, func(c *echo.Context) core.StepOptions {
		return names.Last(function, c.Request().Method, c.Path())
	})
}

func measureAll(middlewares []echo.MiddlewareFunc) {
	for index, each := range middlewares {
		if each == nil {
			continue
		}
		function := core.Describe(each)
		options := names.Between(function, "")
		var describe func(*echo.Context) core.StepOptions
		if function.Name == "" {
			describe = func(c *echo.Context) core.StepOptions { return names.Between(function, c.Path()) }
		}
		middlewares[index] = func(next echo.HandlerFunc) echo.HandlerFunc { return measure(each(next), options, describe) }
	}
}

// `describe` is for a function without a name, which is known by the route
func measure(handler echo.HandlerFunc, options core.StepOptions, describe func(*echo.Context) core.StepOptions) echo.HandlerFunc {
	return func(c *echo.Context) error {
		ctx, options := c.Request().Context(), options
		if describe != nil {
			options = describe(c)
		}
		inside, passage := core.RequestIn(ctx).Enter(ctx, options)
		if inside != ctx {
			c.SetRequest(c.Request().WithContext(inside))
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
