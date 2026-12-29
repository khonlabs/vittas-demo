package vittaschi

import (
	"bufio"
	"net"
	"net/http"
	"strings"

	"github.com/go-chi/chi/v5"
	"github.com/go-chi/chi/v5/middleware"

	"github.com/khonlabs/vittas-poc/sdks/go/internal/core"
)

// The first middleware of every router
func serve(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		// This router belongs to another one that is measured already
		if core.RequestIn(r.Context()) != nil {
			next.ServeHTTP(w, r)
			return
		}
		ctx, request := core.StartRequest(r.Context(), core.FromHTTP(r))
		r = r.WithContext(ctx)
		// Functions of the app can change the request, and the path decides the route
		method, path := r.Method, firstOf(r.URL.RawPath, r.URL.Path)
		route := func() string { return routeOf(chi.RouteContext(ctx), method, path) }
		writer := middleware.NewWrapResponseWriter(w, r.ProtoMajor)
		w = writer
		if core.Upgrades(r) {
			w = upgradeWriter{writer, func() { request.Upgraded(route()) }}
		}
		returned := false
		defer func() {
			if !returned {
				request.Crash(route())
			}
		}()
		next.ServeHTTP(w, r)
		returned = true
		status := writer.Status()
		if status == 0 {
			status = http.StatusOK
		}
		request.End(core.Answer{Route: route(), Status: status, Size: int64(writer.BytesWritten()), Writer: w})
	})
}

func firstOf(values ...string) string {
	for _, value := range values {
		if value != "" {
			return value
		}
	}
	return "/"
}

// The pattern of the route. Chi finds it step by step, so it is not complete when a middleware answered before the last one.
func routeOf(routing *chi.Context, method, path string) string {
	pattern := routing.RoutePattern()
	if pattern == "" || strings.HasSuffix(pattern, "/*") {
		return routing.Routes.Find(chi.NewRouteContext(), method, path)
	}
	return pattern
}

// Knows when a WebSocket takes over the connection
type upgradeWriter struct {
	middleware.WrapResponseWriter
	upgraded func()
}

func (w upgradeWriter) Hijack() (net.Conn, *bufio.ReadWriter, error) {
	connection, buffer, err := http.NewResponseController(w.WrapResponseWriter).Hijack()
	if err == nil {
		w.upgraded()
	}
	return connection, buffer, err
}

func (w upgradeWriter) Flush() { _ = http.NewResponseController(w.WrapResponseWriter).Flush() }
