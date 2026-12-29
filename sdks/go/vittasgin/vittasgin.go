// Package vittasgin sends every step of a Gin app to Vittas: middleware, guards, binding, handlers, services, queries and outgoing requests.
package vittasgin

import (
	"bufio"
	"context"
	"net"
	"net/http"
	"slices"
	"sync"

	"github.com/gin-gonic/gin"

	"github.com/khonlabs/vittas-poc/sdks/go/internal/core"
	"github.com/khonlabs/vittas-poc/sdks/go/vittas"
)

type tracer struct {
	engine *gin.Engine
	// The functions of each route, with their steps around them
	chains sync.Map
}

// Use sends every step of the app to Vittas, with its logs and metrics. Call it before you add routes:
//
//	r := gin.Default()
//	vittasgin.Use(r)
func Use(engine *gin.Engine, options ...vittas.Options) {
	core.Start("gin", options...)
	// An app that sends no traces is left as it was
	if !core.Started() || slices.ContainsFunc(engine.Handlers, isOurs) {
		return
	}
	if len(engine.Routes()) > 0 {
		core.Warn("Routes that were added before vittasgin.Use are not measured, so call it right after gin.New or gin.Default")
	}
	t := &tracer{engine: engine}
	traceValues()
	lookInside()
	// In front of middleware that was added before, such as the logger of `gin.Default`
	engine.Handlers = append(gin.HandlersChain{t.serve}, engine.Handlers...)
	// Gin puts the functions for unknown routes together here
	engine.Use()
}

// A `*gin.Context` is a context too, but by default it does not look into the one of its request
var lookInside = sync.OnceFunc(func() { core.LookInside(contextOfRequest) })

func contextOfRequest(ctx context.Context) context.Context {
	if request, _ := ctx.Value(gin.ContextRequestKey).(*http.Request); request != nil {
		return request.Context()
	}
	return nil
}

var ours = core.Describe((*tracer)(nil).serve)

func isOurs(handler gin.HandlerFunc) bool { return core.Describe(handler) == ours }

func (t *tracer) serve(c *gin.Context) {
	ctx := c.Request.Context()
	// `HandleContext` starts again with the same request, and an app can be a part of another one
	if request := core.RequestIn(ctx); request != nil && !t.isSentByTheApp(c) {
		t.run(c, request)
		return
	}
	received := c.Request
	ctx, request := core.StartRequest(context.WithValue(ctx, t, c), core.FromHTTP(received))
	measured := received.WithContext(ctx)
	c.Request = measured
	// Middleware can put another writer in its place, such as one that compresses
	writer := c.Writer
	if core.Upgrades(received) {
		c.Writer = upgradeWriter{writer, func() { request.Upgraded(c.FullPath()) }}
	}
	returned := false
	defer func() {
		core.HandBack(received, measured)
		if !returned {
			request.Crash(c.FullPath())
		}
	}()
	t.run(c, request)
	returned = true
	request.End(core.Answer{Route: c.FullPath(), Status: writer.Status(), Size: sizeOf(c, writer), Writer: writer})
}

// Says whether the app made this request while it answers another one, such as a handler that takes a batch of requests and
// gives each of them to the engine. They can run at the same time, so each one is a request of its own, as over the network.
// An app that only moves its request to another route goes on with the writer of Gin.
func (t *tracer) isSentByTheApp(c *gin.Context) bool {
	first, _ := c.Request.Context().Value(t).(*gin.Context)
	if first == nil || first == c {
		return false
	}
	writer, canUnwrap := c.Writer.(interface{ Unwrap() http.ResponseWriter })
	if !canUnwrap {
		return false
	}
	_, isOfGin := writer.Unwrap().(gin.ResponseWriter)
	return !isOfGin
}

// Gin writes its own page for an unknown route after every function has returned
func sizeOf(c *gin.Context, writer gin.ResponseWriter) int64 {
	if !writer.Written() && c.FullPath() != "" {
		return 0
	}
	return int64(writer.Size())
}

// Knows when a WebSocket takes over the connection
type upgradeWriter struct {
	gin.ResponseWriter
	upgraded func()
}

func (w upgradeWriter) Hijack() (net.Conn, *bufio.ReadWriter, error) {
	connection, buffer, err := w.ResponseWriter.Hijack()
	if err == nil {
		w.upgraded()
	}
	return connection, buffer, err
}

// Unwrap is how `http.ResponseController` reaches the writer inside
func (w upgradeWriter) Unwrap() http.ResponseWriter { return w.ResponseWriter }

func (t *tracer) run(c *gin.Context, request *core.HTTPRequest) {
	request.FoundRoute(t, c.Request.URL.Path, c.FullPath())
	t.trace(c)
	c.Next()
}
