package vittasfiber

import (
	"context"
	"sync"
	"sync/atomic"

	"github.com/gofiber/fiber/v3"
	"github.com/valyala/fasthttp"

	"github.com/khonlabs/vittas-poc/sdks/go/internal/core"
)

type tracer struct {
	app *fiber.App
	// Does what has to wait until the app has set itself up
	firstRequest sync.Once
}

// One request, from the first app that measures it to its answer
type exchange struct {
	request *core.HTTPRequest
	context context.Context
	// The context that an app around this one had set, which gets its request back
	before any
	// The route that is meant to answer, for a request that takes too long
	expected *fiber.Route
	// Where the request went, when it did not stay on the way that it started on
	last atomic.Pointer[fiber.Route]
}

type exchangeKey struct{}

func exchangeOf(c fiber.Ctx) *exchange {
	current, _ := c.Locals(exchangeKey{}).(*exchange)
	return current
}

// The first function of the app
func (t *tracer) serve(c fiber.Ctx) error {
	isMounted := c.App() != t.app
	if !isMounted {
		t.firstRequest.Do(t.prepare)
	}
	if current := exchangeOf(c); current != nil {
		return current.goOn(c)
	}
	// The app around this one is not measured
	if isMounted {
		return c.Next()
	}
	return t.measure(c)
}

// The request is measured already. This app is mounted on another one or got the request from it,
// or a middleware changed the path and let the routing start again. Whoever called this one wants the error.
func (e *exchange) goOn(c fiber.Ctx) error {
	err := c.Next()
	if !c.IsAbandoned() {
		e.last.Store(c.Endpoint())
	}
	return err
}

func (t *tracer) measure(c fiber.Ctx) error {
	// The server refused the request, such as for a body that is too large. Fiber still runs middleware, and answers by itself.
	isRefused := c.Response().StatusCode() != fiber.StatusOK
	before, own := c.RequestCtx().UserValue(contextKey()), c.Route()
	ctx, request := core.StartRequest(c.Context(), incoming(c))
	if request == nil {
		return c.Next()
	}
	current := &exchange{request: request, context: ctx, before: before, expected: c.Endpoint()}
	setContext(ctx, c)
	c.Locals(exchangeKey{}, current)
	// A `fiber.Ctx` is a context too, but it does not look into the one that it holds
	c.Locals(core.StepKey, request)
	returned := false
	defer func() {
		if returned {
			return
		}
		value := recover()
		request.Crash(current.pattern(c))
		current.leave(c)
		// `runtime.Goexit` ends the goroutine without a panic
		if value != nil {
			core.PanicAgain(value)
		}
	}()
	err := c.Next()
	// Fiber would do the same after this function, and the status is not known before that
	if err != nil && !isRefused {
		hideRoute(c, own)
		if t.app.ErrorHandler(c, err) != nil {
			_ = c.SendStatus(fiber.StatusInternalServerError)
		}
		err = nil
	}
	returned = true
	response := c.Response()
	if late := c.RequestCtx().LastTimeoutErrorResponse(); late != nil {
		response = late
	}
	answer := core.Answer{Route: current.pattern(c), Status: response.StatusCode(), Size: sizeOf(response),
		ContentType: string(response.Header.ContentType())}
	current.leave(c)
	if c.RequestCtx().Hijacked() && answer.Status == fiber.StatusSwitchingProtocols {
		request.Upgraded(c.RequestCtx().Conn())
	}
	endsLater := watchBody(response, request, func(size int64, isBroken bool) {
		answer.Size, answer.IsBroken = size, isBroken
		request.End(answer)
	})
	if !endsLater {
		request.End(answer)
	}
	return err
}

// An error handler can ask for the last route that matched. Without the SDK, there is none when no function of the app has run.
func hideRoute(c fiber.Ctx, own *fiber.Route) {
	if custom, ok := c.(fiber.CustomCtx); ok && !c.IsAbandoned() && c.Route() == own && len(own.Handlers) == 1 {
		custom.Reset(c.RequestCtx())
	}
}

// The pattern of the route, also when a guard rejected the request before its handler
func (e *exchange) pattern(c fiber.Ctx) string {
	route := e.last.Load()
	switch {
	case route != nil:
	// The function that took too long still works with the context
	case c.IsAbandoned():
		route = e.expected
	default:
		route = c.Endpoint()
	}
	if route == nil {
		return ""
	}
	return route.Path
}

// An app that got the request from another one gives it back as it was, and the other one may hand it to the next app
func (e *exchange) leave(c fiber.Ctx) {
	if c.IsAbandoned() {
		return
	}
	values := c.RequestCtx()
	values.RemoveUserValue(exchangeKey{})
	values.RemoveUserValue(core.StepKey)
	values.SetUserValue(contextKey(), e.before)
}

// Fiber forgets a context that was set with `SetContext` when an app is done with the request, also one that belongs to
// the app around it. So the SDK puts its own right where Fiber looks for it.
func setContext(ctx context.Context, c fiber.Ctx) { c.RequestCtx().SetUserValue(contextKey(), ctx) }

// Fiber does not export the key of the context, so look which one it uses
var contextKey = sync.OnceValue(func() (found any) {
	app := fiber.New()
	var request fasthttp.RequestCtx
	c := app.AcquireCtx(&request)
	c.SetContext(context.Background())
	request.VisitUserValuesAll(func(key, _ any) { found = key })
	app.ReleaseCtx(c)
	return found
})

// The texts of a request are only valid until it ends, so they are copied
func incoming(c fiber.Ctx) core.Incoming {
	request, scheme := c.Request(), "http"
	if c.RequestCtx().IsTLS() {
		scheme = "https"
	}
	size := request.Header.ContentLength()
	// How fasthttp says that there is no such header, which means no body. It says -1 for a body in chunks.
	if size == -2 {
		size = 0
	}
	return core.Incoming{Method: c.Method(), Scheme: scheme, Host: string(request.Host()), Path: string(request.URI().Path()),
		Size: int64(size), Headers: headers{&request.Header}}
}

func sizeOf(response *fasthttp.Response) int64 {
	if response.IsBodyStream() {
		// Less than 0 when it is not known
		return int64(response.Header.ContentLength())
	}
	return int64(len(response.Body()))
}
