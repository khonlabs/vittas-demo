package core

import (
	"context"
	"sync/atomic"

	sdklog "go.opentelemetry.io/otel/sdk/log"
	sdktrace "go.opentelemetry.io/otel/sdk/trace"
	"go.opentelemetry.io/otel/trace"
)

const (
	// Above this, new steps and log lines are dropped. Better than using memory without end while the app measures
	// faster than one goroutine can write.
	maxQueue = 8_192
	// Requests and jobs still have room when there is none for their steps, so that they are counted right
	maxQueueOfEntries = 2 * maxQueue
	maxBatch          = 2_048
)

// Counts what waits in a queue of OpenTelemetry, which does not say when it had to drop something
type queue struct {
	signal     signal
	connection *connection
	length     atomic.Int64
}

func (q *queue) enter(limit int64) bool {
	if q.length.Add(1) <= limit {
		return true
	}
	q.length.Add(-1)
	q.connection.losses.add(q.signal, 1)
	return false
}

func (q *queue) leave(count int) { q.length.Add(-int64(count)) }

type spanQueue struct {
	sdktrace.SpanProcessor
	queue *queue
}

func (s spanQueue) OnEnd(span sdktrace.ReadOnlySpan) {
	limit := int64(maxQueue)
	if kind := span.SpanKind(); kind == trace.SpanKindServer || kind == trace.SpanKindConsumer {
		limit = maxQueueOfEntries
	}
	if s.queue.enter(limit) {
		s.SpanProcessor.OnEnd(span)
	}
}

type logQueue struct {
	sdklog.Processor
	queue *queue
}

func (l logQueue) OnEmit(ctx context.Context, line *sdklog.Record) error {
	if !l.queue.enter(maxQueue) {
		return nil
	}
	return l.Processor.OnEmit(ctx, line)
}
