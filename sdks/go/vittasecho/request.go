package vittasecho

import (
	"bufio"
	"context"
	"net"
	"net/http"
	"slices"
	"sync"

	"github.com/labstack/echo/v5"

	"github.com/khonlabs/vittas-poc/sdks/go/internal/core"
)

type tracer struct {
	echo   *echo.Echo
	logger tracedLogger
	// How many functions of `Pre` and `Use` have been looked at already
	before, global int
	// The functions of the app as they were put together the last time
	chain        echo.HandlerFunc
	firstRequest sync.Once
}

// The first function of `Pre`. Echo puts all functions together again whenever the app adds one, and asks this one last.
// So this is where new functions get their steps, and then Echo has to start over.
func (t *tracer) build(next echo.HandlerFunc) echo.HandlerFunc {
	// Echo reads this field at every request, so it may only change while the app sets itself up, as it does now
	t.echo.Logger = t.logger.of(t.echo.Logger)
	// The first one is this function
	before, global := t.echo.PreMiddlewares()[1:], t.echo.Middlewares()
	if t.before < len(before) || t.global < len(global) {
		added := [][]echo.MiddlewareFunc{before[t.before:], global[t.global:]}
		t.before, t.global = len(before), len(global)
		if t.measureAdded(added) {
			return t.chain
		}
	}
	t.chain = t.serve(next)
	return t.chain
}

// Echo has called these functions once by now, and calls them again to start over. One that can only be called once,
// such as a function that registers something, panics then. In that case all of these stay as they are, without steps.
func (t *tracer) measureAdded(added [][]echo.MiddlewareFunc) (isDone bool) {
	originals := [][]echo.MiddlewareFunc{slices.Clone(added[0]), slices.Clone(added[1])}
	defer func() {
		if !isDone {
			_ = recover()
			copy(added[0], originals[0])
			copy(added[1], originals[1])
		}
	}()
	measureAll(added[0])
	measureAll(added[1])
	t.echo.Use()
	return true
}

func (t *tracer) serve(next echo.HandlerFunc) echo.HandlerFunc {
	return func(c *echo.Context) error {
		// An app can set its error handler after it made the app
		t.firstRequest.Do(func() { traceValues(t.echo) })
		c.SetLogger(t.logger.of(c.Logger()))
		ctx := c.Request().Context()
		response, err := echo.UnwrapResponse(c.Response())
		if err != nil {
			return next(c)
		}
		if request := core.RequestIn(ctx); request != nil && !t.isPartOfBatch(ctx, response) {
			path := c.Request().URL.Path
			defer func() { request.FoundRoute(t, path, routeOf(c)) }()
			return next(c)
		}
		ctx, request := core.StartRequest(context.WithValue(ctx, t, true), core.FromHTTP(c.Request()))
		goBack := goInto(ctx, c)
		if core.Upgrades(c.Request()) {
			response.ResponseWriter = upgradeWriter{response.ResponseWriter, func() { request.Upgraded(routeOf(c)) }}
		}
		returned := false
		defer func() {
			goBack()
			if !returned {
				request.Crash(routeOf(c))
			}
		}()
		// Echo would do the same after this function, and the status is not known before that
		if err := next(c); err != nil {
			t.echo.HTTPErrorHandler(c, err)
		}
		returned = true
		status := http.StatusOK
		if response.Committed {
			status = response.Status
		}
		request.End(core.Answer{Route: routeOf(c), Status: status, Size: response.Size, Writer: response})
		return nil
	}
}

// Says whether a handler of this app has made a request of its own and given it to the app, as for each part of a batch.
// Such a one has its own answer. What comes with the answer of the first request still belongs to that one, whether
// this app is inside another one or the handler only moves its request to another route.
func (t *tracer) isPartOfBatch(ctx context.Context, response *echo.Response) bool {
	if ctx.Value(t) == nil {
		return false
	}
	_, err := echo.UnwrapResponse(response.ResponseWriter)
	return err != nil
}

// Gives the request another context until `goBack`. That takes a copy of the request.
func goInto(ctx context.Context, c *echo.Context) (goBack func()) {
	original := c.Request()
	request := original.WithContext(ctx)
	c.SetRequest(request)
	return func() {
		core.HandBack(original, request)
		// Unless the app has put another one in its place
		if c.Request() == request {
			c.SetRequest(original)
		}
	}
}

// The pattern of the route. Echo has patterns for unknown routes too, such as `/orders/*` for a group.
func routeOf(c *echo.Context) string {
	switch route := c.RouteInfo(); {
	case route.Method == echo.RouteNotFound, route.Name == echo.NotFoundRouteName, route.Name == echo.MethodNotAllowedRouteName:
		return ""
	default:
		return c.Path()
	}
}

// Knows when a WebSocket takes over the connection
type upgradeWriter struct {
	http.ResponseWriter
	upgraded func()
}

func (w upgradeWriter) Hijack() (net.Conn, *bufio.ReadWriter, error) {
	connection, buffer, err := http.NewResponseController(w.ResponseWriter).Hijack()
	if err == nil {
		w.upgraded()
	}
	return connection, buffer, err
}

// Unwrap is how `http.ResponseController` reaches the writer inside
func (w upgradeWriter) Unwrap() http.ResponseWriter { return w.ResponseWriter }
