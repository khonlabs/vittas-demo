package vitthasgin

import (
	"errors"
	"reflect"
	"strings"
	"unsafe"

	"github.com/gin-gonic/gin"

	"github.com/khonlabs/vitthas-demo/sdks/go/internal/core"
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
		measured := measure(handler, names.Last(function, c.Request.Method, route))
		// `c.Handler` and `c.HandlerName` give the last function, so the real one goes behind the one that measures it
		traced = append(traced, func(c *gin.Context) {
			*indexOf(c)++
			measured(c)
		}, handler)
	}
	return traced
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
		request := core.RequestIn(ctx)
		inside, passage := request.Enter(ctx, options)
		if inside != ctx {
			c.Request = c.Request.WithContext(inside)
		}
		returned := false
		defer passage.Catch(&returned)
		handler(c)
		returned = true
		passage.Leave(reported(c, request), c.IsAborted() || c.Writer.Written())
	}
}

// What the function that just returned gave to `c.Error`. Functions behind it have returned before, and took theirs.
func reported(c *gin.Context, request *core.HTTPRequest) error {
	var added []error
	for _, each := range c.Errors[request.TakeErrors(len(c.Errors)):] {
		added = append(added, each.Err)
	}
	if len(added) == 1 {
		return added[0]
	}
	return errors.Join(added...)
}
