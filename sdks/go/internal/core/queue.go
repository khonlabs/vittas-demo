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
	// The same for about how many bytes they have
	maxQueueWeight = 32 << 20
	// Requests and jobs still have room when there is none for their steps, so that they are counted right
	roomOfEntries = 2
	// So many go together, or so many bytes
	maxBatch       = 2_048
	maxBatchWeight = 2 << 20
)

// Counts what waits in a queue of OpenTelemetry, which does not say when it had to drop something and only looks at the number
type queue struct {
	signal     signal
	connection *connection
	length     atomic.Int64
	weight     atomic.Int64
	// Gets something when there is enough for a batch, although the number is still small
	heavy chan struct{}
}

func newQueue(signal signal, connection *connection) *queue {
	return &queue{signal: signal, connection: connection, heavy: make(chan struct{}, 1)}
}

// Has OpenTelemetry write what waits whenever it is enough for a batch
func (q *queue) writeWhenHeavy(write func(context.Context) error) {
	for range q.heavy {
		_ = write(context.Background())
	}
}

// Says no when there is no room. Several goroutines can pass together, so it can be a little more.
func (q *queue) enter(weight, room int64) bool {
	if q.length.Load() >= room*maxQueue || q.weight.Load() >= room*maxQueueWeight {
		q.connection.losses.add(q.signal, 1)
		return false
	}
	q.length.Add(1)
	if after := q.weight.Add(weight); after >= maxBatchWeight && after-weight < maxBatchWeight {
		select {
		case q.heavy <- struct{}{}:
		default:
		}
	}
	return true
}

func (q *queue) leave(count int, weight int64) {
	q.length.Add(-int64(count))
	q.weight.Add(-weight)
}

type spanQueue struct {
	sdktrace.SpanProcessor
	queue *queue
}

func (s spanQueue) OnEnd(span sdktrace.ReadOnlySpan) {
	room := int64(1)
	if kind := span.SpanKind(); kind == trace.SpanKindServer || kind == trace.SpanKindConsumer {
		room = roomOfEntries
	}
	if s.queue.enter(weightOfSpan(span), room) {
		s.SpanProcessor.OnEnd(span)
	}
}

type logQueue struct {
	sdklog.Processor
	queue *queue
}

func (l logQueue) OnEmit(ctx context.Context, line *sdklog.Record) error {
	if !l.queue.enter(weightOfLine(line), 1) {
		return nil
	}
	return l.Processor.OnEmit(ctx, line)
}
