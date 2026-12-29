package core

import (
	"context"
	"runtime/pprof"
	"sync"
	"unsafe"
)

// Code that passes no context on, such as `log.Println` or `db.Query`, still runs on the goroutine of its request.
// Go keeps one thing for a goroutine and hands it to those that it starts: the labels for its profiler.
// So every request gets labels of its own. They are empty and do not show in a profile. Only their address matters.
type goroutine struct{ labels, before unsafe.Pointer }

// The context that belongs to each address, while its request, job or step runs
var occupied sync.Map

// Until it leaves, work on this goroutine that has no context belongs to this one.
// The context gets the labels too, because `pprof.Do` goes back to those that it finds there.
func occupy(ctx context.Context) (context.Context, goroutine) {
	before := labelsOfGoroutine()
	// A goroutine that a request started keeps the empty ones of that request for as long as it runs
	if !areEmpty(before) {
		// The app gave this goroutine labels itself, and its profiles have to stay as they are
		return ctx, goroutine{}
	}
	ctx = &labeledContext{pprof.WithLabels(ctx, pprof.LabelSet{}), ctx}
	pprof.SetGoroutineLabels(ctx)
	labels := labelsOfGoroutine()
	if labels != nil {
		occupied.Store(labels, ctx)
	}
	return ctx, goroutine{labels, before}
}

type labeledContext struct {
	context.Context
	// The context without the labels
	original context.Context
}

func (g goroutine) leave() {
	if g.labels == nil {
		return
	}
	occupied.Delete(g.labels)
	if labelsOfGoroutine() == g.labels {
		pprof.SetGoroutineLabels(contextOf(g.before))
	}
}

func contextOf(labels unsafe.Pointer) context.Context {
	if ctx, ok := occupied.Load(labels); ok {
		return ctx.(context.Context)
	}
	return context.Background()
}
