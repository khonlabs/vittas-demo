# Vitthas for Echo

Sends every step of an [Echo](https://echo.labstack.com) 5.2 or later app to Vitthas: middleware, guards, binding, handlers, services, database queries and outgoing requests. Also sends its logs and metrics.

```go
import (
	"github.com/khonlabs/vitthas-demo/sdks/go/vitthasecho"
	"github.com/labstack/echo/v5"
)

func main() {
	e := vitthasecho.New()

	e.GET("/", func(c *echo.Context) error { return c.String(200, "Hello") })
	e.Start(":3000")
}
```

`vitthasecho.New()` takes the place of `echo.New()`, and `vitthasecho.NewWithConfig(config)` that of `echo.NewWithConfig(config)`. Both give a normal `*echo.Echo`.

Names of functions, services, background work, logs, metrics and everything else that is the same for all frameworks are in [the main README](../README.md).

## Limits

- Echo 4 is not supported. It gets no more updates after 31 December 2026
- After the first request, fields such as `e.Validator` and `e.Binder` hold the SDK around yours. Code that needs your own type has to keep it in a variable
- `echo.BindBody` and the other functions for a part of a request are a part of the handler. `c.Bind` has a step of its own
- `echo.WrapHandler` and `echo.WrapMiddleware` hide the name of the function that you give them
