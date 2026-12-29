# Vittas for Echo

Sends every step of an [Echo](https://echo.labstack.com) 5.2 or later app to Vittas: middleware, guards, binding, handlers, services, database queries and outgoing requests. Also sends its logs and metrics.

```go
import (
	"github.com/khonlabs/vittas-poc/sdks/go/vittasecho"
	"github.com/labstack/echo/v5"
)

func main() {
	e := vittasecho.New()

	e.GET("/", func(c *echo.Context) error { return c.String(200, "Hello") })
	e.Start(":3000")
}
```

`vittasecho.New()` takes the place of `echo.New()`, and `vittasecho.NewWithConfig(config)` that of `echo.NewWithConfig(config)`. Both give a normal `*echo.Echo`.

Names of functions, services, background work, logs, metrics and everything else that is the same for all frameworks are in [the main README](../README.md).

## Limits

- Echo 4 is not supported. It gets no more updates after 31 December 2026
- After the first request, fields such as `e.Validator` and `e.Binder` hold the SDK around yours. So `c.Echo().Validator.(*MyValidator)` in a handler fails. Keep your own type in a variable instead
- Echo calls the outer function of a middleware, the one that gets `next`, whenever you add another one. With the SDK it does so one more time. A middleware that panics then works as usual, but it and those added in the same call have no steps
- `echo.BindBody` and the other functions for a part of a request are a part of the handler. `c.Bind` has a step of its own
- `echo.WrapHandler` and `echo.WrapMiddleware` hide the name of the function that you give them
