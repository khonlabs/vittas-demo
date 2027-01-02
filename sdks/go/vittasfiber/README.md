# Vittas for Fiber

Sends every step of a [Fiber](https://gofiber.io) 3.6 or later app to Vittas: middleware, guards, binding, handlers, services, database queries and outgoing requests. Also sends its logs and metrics.

```go
import (
	"github.com/gofiber/fiber/v3"
	"github.com/khonlabs/vittas-poc/sdks/go/vittasfiber"
)

func main() {
	app := vittasfiber.New(fiber.Config{})

	app.Get("/", func(c fiber.Ctx) error { return c.SendString("Hello") })
	app.Listen(":3000")
}
```

`vittasfiber.New(config)` takes the place of `fiber.New(config)` and gives a normal `*fiber.App`. Apps that you mount on it are measured too.

Names of functions, services, background work, logs, metrics and everything else that is the same for all frameworks are in [the main README](../README.md).

## See the service layer

Give your services the context of the request:

```go
order, err := orders.Find(c.Context(), strings.Clone(c.Params("id")))
```

A `fiber.Ctx` is a context too, but Fiber uses it for the next request as soon as this one ends. A library that still reads it by then, such as go-redis while it opens a connection, gets the values of someone else.

`vittas.Go(c, ...)` is safe, because it copies the values of `c` first. It can't do that for a context that you made from `c`, such as `context.WithTimeout(c, ...)`. Make that one from `c.Context()`.

## Outgoing requests

The default client of Fiber is measured by itself. Any other client that is built on fasthttp needs one line:

```go
payments := client.New()
vittasfiber.TraceClient(payments.FasthttpClient())
```

## Limits

- Fiber 2 is not supported
- An app that `vittasfiber.New` made is not measured when you mount it on one that `fiber.New` made
- With `SkipUnmatchedRoutes`, Fiber answers unknown routes before any function runs, so they are not seen
- Binding of a query, form or address is a part of the handler. Bodies of JSON, XML, MessagePack and CBOR have a step of their own
- The time of a streamed answer ends when the handler returns, unless it is one that stays open, such as server-sent events
- A route that you add after the first request is measured as a part of the request, and its functions have no steps
- When the first thing you register is `app.Use("*", ...)`, that function has no step. `app.Use(...)` has one
- The proxy middleware uses a client of its own. Give it one that is measured: `proxy.WithClient(vittasfiber.TraceClient(&fasthttp.Client{...}))`
- `app.Config()` gives your `Views` and `StructValidator` inside a type of the SDK, so keep your own variable when you need their type
