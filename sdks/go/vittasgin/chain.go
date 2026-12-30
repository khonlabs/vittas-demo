package vittasgin

import (
	"context"
	"reflect"
	"strings"
	"time"
	"unsafe"

	"github.com/gin-gonic/gin"

	"github.com/khonlabs/vittas-poc/sdks/go/internal/core"
)

var names = core.Names{Middleware: "gin.HandlerFunc", Guard: "auth HandlerFunc", Handler: "handler func"}

// Gin has no way to see each function of a chain, so the chain of a request is replaced by one that measures them.
// These two fields of `gin.Context` say which functions run and where it is. They have been the same since the first version.
var handlersField, indexField, isKnown = findFields()

func findFields() (handlers, index uintptr, isKnown bool) {
	context := reflect.TypeFor[gin.Context]()
	list, hasList := context.FieldByName("handlers")
	position, hasPosition := context.FieldByName("index")
	isKnown = hasList && hasPosition && len(list.Index) == 1 && len(position.Index) == 1 &&
		list.Type == reflect.TypeFor[gin.HandlersChain]() && position.Type.Kind() == reflect.Int8
	return list.Offset, position.Offset, isKnown
}

func handlersOf(c *gin.Context) *gin.HandlersChain {
	return (*gin.HandlersChain)(unsafe.Add(unsafe.Pointer(c), handlersField))
}

func indexOf(c *gin.Context) *int8 { return (*int8)(unsafe.Add(unsafe.Pointer(c), indexField)) }

// Gin counts with small numbers, and from this one on a request counts as aborted
const abortIndex = 63

type chainKey struct {
	first  *gin.HandlerFunc
	length int
}

// Gin has one chain for each route, so it is prepared only once
func (t *tracer) trace(c *gin.Context) {
	if !isKnown {
		return
	}
	handlers := handlersOf(c)
	if len(*handlers)+1 >= abortIndex {
		return
	}
	key := chainKey{&(*handlers)[0], len(*handlers)}
	traced, ok := t.chains.Load(key)
	if !ok {
		traced, _ = t.chains.LoadOrStore(key, t.wrap(c, *handlers))
	}
	*handlers = traced.(gin.HandlersChain)
}

func (t *tracer) wrap(c *gin.Context, handlers gin.HandlersChain) gin.HandlersChain {
	last := len(handlers) - 1
	route := c.FullPath()
	// Without `NoRoute`, an unknown route has only middleware
	hasHandler := route != "" || len(handlers) > len(t.engine.Handlers)
	traced := gin.HandlersChain{handlers[0]}
	for index, handler := range handlers[1:] {
		if handler == nil {
			traced = append(traced, nil)
			continue
		}
		function := describe(handler)
		if index+1 < last || !hasHandler {
			traced = append(traced, measure(handler, names.Between(function, route)))
			continue
		}
		measured := measure(handler, answering(function, c.Request.Method, route))
		// `c.Handler` and `c.HandlerName` give the last function, so the real one goes behind the one that measures it
		traced = append(traced, func(c *gin.Context) {
			*indexOf(c)++
			measured(c)
		}, handler)
	}
	return traced
}

// The function of `NoRoute` or `NoMethod` answers requests with any method
func answering(function *core.Function, method, route string) core.StepOptions {
	if route == "" {
		return names.Last(function, "unknown route", "")
	}
	return names.Last(function, method, route)
}

func describe(handler gin.HandlerFunc) *core.Function {
	function := core.Describe(handler)
	// What `gin.Recovery` returns is made by `gin.CustomRecovery`
	if own, isRecovery := strings.CutPrefix(function.Name, "Custom"); isRecovery && own == "Recovery" {
		renamed := *function
		renamed.Name = own
		return &renamed
	}
	return function
}

func measure(handler gin.HandlerFunc, options core.StepOptions) gin.HandlerFunc {
	return func(c *gin.Context) {
		ctx := c.Request.Context()
		request := core.RequestAround(ctx)
		// What the function before this one reported is not the fault of this one
		if !isTimeUp(ctx) {
			request.Report(newErrors(c, request))
		}
		inside, replaced, passage := request.Enter(ctx, options)
		if replaced {
			c.Request = c.Request.WithContext(inside)
		}
		returned := false
		defer passage.Catch(&returned)
		handler(c)
		returned = true
		if isTimeUp(ctx) {
			passage.Leave(nil, false)
			return
		}
		passage.Leave(newErrors(c, request), c.IsAborted() || c.Writer.Written())
	}
}

// Middleware that limits the time runs the functions behind it on another goroutine, and answers when the time is up.
// From then on only that middleware may read the `gin.Context`, and what was given to `c.Error` is found when it returns.
func isTimeUp(ctx context.Context) bool {
	// The context hears about it a moment later than the clock
	deadline, hasDeadline := ctx.Deadline()
	return ctx.Err() != nil || hasDeadline && !time.Now().Before(deadline)
}
