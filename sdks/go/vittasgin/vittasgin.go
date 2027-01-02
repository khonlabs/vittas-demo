// Package vittasgin sends every step of a Gin app to Vittas: middleware, guards, binding, handlers, services, queries and outgoing requests.
package vittasgin

import (
	"context"
	"net/http"
	"slices"
	"sync"
	"weak"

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
		if ctx.Value(t) == weak.Make(c) {
			// Gin has put its own writer back
			c.Writer = watch(c, request)
		}
		t.run(c, request)
		return
	}
	received := c.Request
	// A WebSocket outlives its context of Gin, which holds the connection. Go closes one that the app has forgotten, but not
	// while the SDK holds it.
	ctx, request := core.StartRequest(context.WithValue(ctx, t, weak.Make(c)), core.FromHTTP(received))
	measured := received.WithContext(ctx)
	c.Request = measured
	// Middleware can put another writer in its place, such as one that compresses
	writer := c.Writer
	if request != nil {
		c.Writer = watch(c, request)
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
	request.End(core.Answer{Route: c.FullPath(), Status: writer.Status(), Size: sizeOf(c, writer),
		ContentType: writer.Header().Get("Content-Type"), Writer: writer})
}

// Says whether the app made this request while it answers another one, such as a handler that takes a batch of requests and
// gives each of them to the engine. They can run at the same time, so each one is a request of its own, as over the network.
// An app that only moves its request to another route goes on with the writer of Gin.
func (t *tracer) isSentByTheApp(c *gin.Context) bool {
	first, isKnown := c.Request.Context().Value(t).(weak.Pointer[gin.Context])
	if !isKnown || first == weak.Make(c) {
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

func (t *tracer) run(c *gin.Context, request *core.HTTPRequest) {
	request.FoundRoute(t, c.Request.URL.Path, c.FullPath())
	t.trace(c)
	c.Next()
}
