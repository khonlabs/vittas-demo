package vittasecho

import (
	"bufio"
	"log/slog"
	"net"
	"net/http"
	"sync"

	"github.com/labstack/echo/v5"

	"github.com/khonlabs/vittas-poc/sdks/go/internal/core"
)

type tracer struct {
	echo *echo.Echo
	// The logger of Echo, which also sends its lines
	logger *slog.Logger
	// How many functions of `Pre` and `Use` have a step already
	before, global int
	// The functions of the app as they were put together the last time
	chain        echo.HandlerFunc
	firstRequest sync.Once
}

// The first function of `Pre`. Echo puts all functions together again whenever the app adds one, and asks this one last.
// So this is where new functions get their steps, and then Echo has to start over.
func (t *tracer) build(next echo.HandlerFunc) echo.HandlerFunc {
	t.traceLogger()
	// The first one is this function
	before, global := t.echo.PreMiddlewares()[1:], t.echo.Middlewares()
	if t.before < len(before) || t.global < len(global) {
		measureAll(before[t.before:])
		measureAll(global[t.global:])
		t.before, t.global = len(before), len(global)
		t.echo.Use()
		return t.chain
	}
	t.chain = t.serve(next)
	return t.chain
}

func (t *tracer) serve(next echo.HandlerFunc) echo.HandlerFunc {
	return func(c *echo.Context) error {
		// An app sets its validator, renderer and logger after it made the app
		t.firstRequest.Do(func() {
			traceValues(t.echo)
			if t.echo.Logger != t.logger {
				t.logger = traced(t.echo.Logger)
			}
		})
		c.SetLogger(t.logger)
		ctx := c.Request().Context()
		response, err := echo.UnwrapResponse(c.Response())
		// This app belongs to another one that is measured already
		if err != nil || core.RequestIn(ctx) != nil {
			return next(c)
		}
		ctx, request := core.StartRequest(ctx, core.FromHTTP(c.Request()))
		c.SetRequest(c.Request().WithContext(ctx))
		if core.Upgrades(c.Request()) {
			response.ResponseWriter = upgradeWriter{response.ResponseWriter, func() { request.Upgraded(routeOf(c)) }}
		}
		returned := false
		defer func() {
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
