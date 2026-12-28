package vittasfiber

import (
	"sync"

	"github.com/gofiber/fiber/v3"
	"github.com/valyala/fasthttp"

	"github.com/khonlabs/vittas-poc/sdks/go/internal/core"
)

type tracer struct {
	app *fiber.App
	// Does what has to wait until the app has set itself up
	firstRequest sync.Once
}

// The first function of the app
func (t *tracer) serve(c fiber.Ctx) error {
	// This app is mounted on another one, which measures it
	if c.App() != t.app {
		return c.Next()
	}
	t.firstRequest.Do(func() {
		measureRoutes(t.app)
		traceLogger()
	})
	// The server refused the request, such as for a body that is too large. Fiber still runs middleware, and answers by itself.
	isRefused := c.Response().StatusCode() != fiber.StatusOK
	ctx, request := core.StartRequest(c.Context(), incoming(c))
	c.SetContext(ctx)
	// A `fiber.Ctx` is a context too, but it does not look into the one that it holds
	c.Locals(core.StepKey, request)
	endpoint := c.Endpoint()
	returned := false
	defer func() {
		if returned {
			return
		}
		value := recover()
		request.Crash(routeOf(c, endpoint))
		// `runtime.Goexit` ends the goroutine without a panic
		if value != nil {
			core.PanicAgain(value)
		}
	}()
	err := c.Next()
	// Fiber would do the same after this function, and the status is not known before that
	if err != nil && !isRefused {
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
	request.End(core.Answer{Route: routeOf(c, endpoint), Status: response.StatusCode(), Size: sizeOf(response)})
	return err
}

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

// The pattern of the route, also when a guard rejected the request before its handler. `expected` is the one from before,
// for a request that took too long, whose context still belongs to the function that works on it.
func routeOf(c fiber.Ctx, expected *fiber.Route) string {
	if !c.IsAbandoned() {
		if route := c.Endpoint(); route != nil {
			expected = route
		}
	}
	if expected == nil {
		return ""
	}
	return expected.Path
}

func sizeOf(response *fasthttp.Response) int64 {
	if response.IsBodyStream() {
		// Less than 0 when it is not known
		return int64(response.Header.ContentLength())
	}
	return int64(len(response.Body()))
}

type header interface {
	Peek(name string) []byte
	Set(name, value string)
}

// How OpenTelemetry reads and writes the headers of a request
type headers struct{ header }

func (h headers) Get(name string) string { return string(h.Peek(name)) }

// Keys is only for formats that have no fixed names
func (h headers) Keys() []string { return nil }
