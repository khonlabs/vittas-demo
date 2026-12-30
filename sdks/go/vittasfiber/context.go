package vittasfiber

import (
	"context"
	"sync"

	"github.com/gofiber/fiber/v3"

	"github.com/khonlabs/vittas-poc/sdks/go/internal/core"
)

// A `fiber.Ctx` is a context too, and serves another request as soon as this one ends. Work that goes on after the request,
// as with `vittas.Go`, would read the values of that one.
var keepValues = sync.OnceFunc(func() {
	core.KeepValues(func(ctx context.Context) context.Context {
		c, isFiber := ctx.(fiber.Ctx)
		if !isFiber {
			return nil
		}
		kept := &keptContext{context.WithoutCancel(c.Context()), map[any]any{}}
		if request := c.RequestCtx(); request != nil {
			request.VisitUserValuesAll(func(key, value any) { kept.values[key] = value })
		}
		return kept
	})
})

type keptContext struct {
	context.Context
	// What the request had in its `Locals`
	values map[any]any
}

func (k *keptContext) Value(key any) any {
	if value, ok := k.values[key]; ok {
		return value
	}
	return k.Context.Value(key)
}
