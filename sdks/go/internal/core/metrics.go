package core

import (
	"context"
	"runtime"
	"runtime/metrics"
	"slices"
	"sync"
	"sync/atomic"
	"time"
	"weak"

	"go.opentelemetry.io/otel/attribute"
	"go.opentelemetry.io/otel/metric"
	"go.opentelemetry.io/otel/metric/noop"
)

// The metrics of the SDK and those that the app makes with it. An app can make them before the SDK has started, as variables
// of a package, so they get here once it has.
type measuring struct {
	mutex sync.Mutex
	meter metric.Meter
	// What has to wait for the start
	waiting []func(metric.Meter)
}

var measures measuring

// Calls it once, as soon as there is a meter
func (m *measuring) with(start func(metric.Meter)) {
	m.mutex.Lock()
	defer m.mutex.Unlock()
	if m.meter == nil {
		m.waiting = append(m.waiting, start)
		return
	}
	start(m.meter)
}

func startMeasuring(meter metric.Meter) {
	measures.mutex.Lock()
	measures.meter = meter
	waiting := measures.waiting
	measures.waiting = nil
	measures.mutex.Unlock()
	for _, start := range waiting {
		start(meter)
	}
	measureRuntime()
}

type counter struct {
	noop.Float64Counter
	made atomic.Pointer[metric.Float64Counter]
}

func (c *counter) Add(ctx context.Context, value float64, options ...metric.AddOption) {
	if made := c.made.Load(); made != nil {
		(*made).Add(measuredIn(ctx), value, options...)
	}
}

func (c *counter) Enabled(ctx context.Context) bool {
	made := c.made.Load()
	return made != nil && (*made).Enabled(ctx)
}

// Counter counts something that happens in the app.
func Counter(name string, options ...metric.Float64CounterOption) metric.Float64Counter {
	counter := &counter{}
	measures.with(func(meter metric.Meter) {
		made, err := meter.Float64Counter(name, options...)
		if err != nil {
			Warn("Cannot make the counter %s: %v", name, err)
			return
		}
		counter.made.Store(&made)
	})
	return counter
}

type histogram struct {
	noop.Float64Histogram
	made atomic.Pointer[metric.Float64Histogram]
}

func (h *histogram) Record(ctx context.Context, value float64, options ...metric.RecordOption) {
	if made := h.made.Load(); made != nil {
		(*made).Record(measuredIn(ctx), value, options...)
	}
}

func (h *histogram) Enabled(ctx context.Context) bool {
	made := h.made.Load()
	return made != nil && (*made).Enabled(ctx)
}

// Histogram measures something whose size matters. Vittas shows its percentiles.
func Histogram(name string, options ...metric.Float64HistogramOption) metric.Float64Histogram {
	histogram := &histogram{}
	measures.with(func(meter metric.Meter) {
		made, err := meter.Float64Histogram(name, options...)
		if err != nil {
			Warn("Cannot make the histogram %s: %v", name, err)
			return
		}
		histogram.made.Store(&made)
	})
	return histogram
}

// A measurement remembers the step that took it, which must not be one that only the app knows
func measuredIn(ctx context.Context) (ours context.Context) {
	ours = ctx
	defer safely()
	return onlyOurs(ctx)
}

// Gauge reads a value that goes up and down each time metrics are sent.
func Gauge(name string, read func() float64, options ...metric.Float64ObservableGaugeOption) {
	options = append(options, metric.WithFloat64Callback(func(_ context.Context, observer metric.Float64Observer) error {
		defer safely()
		observer.Observe(read())
		return nil
	}))
	measures.with(func(meter metric.Meter) {
		if _, err := meter.Float64ObservableGauge(name, options...); err != nil {
			Warn("Cannot make the gauge %s: %v", name, err)
		}
	})
}

// Metrics are sent every 30 seconds. A pool that is only looked at that often hides a rush of a few seconds.
const lookInterval = time.Second

// What a slow request cannot tell about itself, because the whole process is short of something
func measureRuntime() {
	Gauge("process.memory.usage", residentMemory,
		metric.WithUnit("By"), metric.WithDescription("Memory that the process holds"))
	Gauge("process.cpu.utilization", processorShare(),
		metric.WithUnit("1"), metric.WithDescription("Share of all processors of the machine"))
	Gauge("go.goroutine.count", func() float64 { return float64(runtime.NumGoroutine()) },
		metric.WithUnit("{goroutine}"), metric.WithDescription("Work that runs at the same time"))
	waits := newDistribution("/sched/latencies:seconds")
	Gauge("go.schedule.duration.p99", func() float64 { return waits.next().percentile(0.99) },
		metric.WithUnit("s"), metric.WithDescription("How long the slowest 1% of work waited for a processor"))
	pauses := newDistribution("/sched/pauses/total/gc:seconds")
	pause := Histogram("go.gc.pause.duration", metric.WithUnit("s"),
		metric.WithDescription("How long the app stood still to free memory"),
		metric.WithExplicitBucketBoundaries(0.00001, 0.00005, 0.0001, 0.0005, 0.001, 0.005, 0.01, 0.05, 0.1, 0.5, 1))
	measures.with(measurePools)
	go func() {
		for range time.Tick(lookInterval) {
			pauses.next().each(func(seconds float64) { pause.Record(context.Background(), seconds) })
			pools.look()
		}
	}()
}

// What the Go runtime got from the system and did not give back
func goMemory() float64 {
	sample := []metrics.Sample{{Name: "/memory/classes/total:bytes"}, {Name: "/memory/classes/heap/released:bytes"}}
	metrics.Read(sample)
	return float64(sample[0].Value.Uint64() - sample[1].Value.Uint64())
}

// The share of all processors that this process used since the last time it was asked
func processorShare() func() float64 {
	used, at := processorTime(), time.Now()
	return func() float64 {
		nowUsed, now := processorTime(), time.Now()
		share := (nowUsed - used).Seconds() / now.Sub(at).Seconds() / float64(runtime.NumCPU())
		used, at = nowUsed, now
		return share
	}
}

// Go counts from the start of the process, and what matters is what happened since the last look
type distribution struct {
	sample  [1]metrics.Sample
	known   []uint64
	buckets []float64
	counts  []uint64
}

func newDistribution(name string) *distribution {
	d := &distribution{sample: [1]metrics.Sample{{Name: name}}}
	d.next()
	return d
}

func (d *distribution) next() *distribution {
	metrics.Read(d.sample[:])
	if d.sample[0].Value.Kind() != metrics.KindFloat64Histogram {
		return d
	}
	histogram := d.sample[0].Value.Float64Histogram()
	d.buckets = histogram.Buckets
	d.counts = make([]uint64, len(histogram.Counts))
	for index, count := range histogram.Counts {
		d.counts[index] = count
		if index < len(d.known) {
			d.counts[index] -= d.known[index]
		}
	}
	d.known = append(d.known[:0], histogram.Counts...)
	return d
}

// The first and the last bucket have no end
func (d *distribution) valueOf(bucket int) float64 {
	low, high := d.buckets[bucket], d.buckets[bucket+1]
	switch {
	case bucket == 0:
		return max(high, 0)
	case bucket == len(d.counts)-1:
		return low
	default:
		return (low + high) / 2
	}
}

func (d *distribution) percentile(share float64) float64 {
	var total, seen uint64
	for _, count := range d.counts {
		total += count
	}
	for bucket, count := range d.counts {
		seen += count
		if count > 0 && float64(seen) >= share*float64(total) {
			return d.valueOf(bucket)
		}
	}
	return 0
}

func (d *distribution) each(report func(float64)) {
	for bucket, count := range d.counts {
		for range count {
			report(d.valueOf(bucket))
		}
	}
}

// PoolUse is what a pool of connections says about itself.
type PoolUse struct {
	// Used connections run a query or belong to a transaction
	Used int
	// Waited is how long queries have waited for a free connection since the pool was made, all together
	Waited time.Duration
}

type poolMeter struct {
	mutex sync.Mutex
	known []*watchedPool
	sums  map[string]poolAverage
	looks float64
}

// `waiting` is how many queries and transactions can't go on until a connection is free
type poolAverage struct{ used, waiting float64 }

type watchedPool struct {
	name string
	// Nothing when the app has let go of the pool
	read func() (use PoolUse, exists bool)
	last PoolUse
	at   time.Time
}

var pools = &poolMeter{sums: map[string]poolAverage{}}

// WatchPool measures a pool for as long as the app has it. Pools with the same name are added up.
func WatchPool[Pool any](name string, pool *Pool, read func(*Pool) PoolUse) {
	pointer := weak.Make(pool)
	pools.mutex.Lock()
	defer pools.mutex.Unlock()
	pools.known = append(pools.known, &watchedPool{name: name, last: read(pool), at: time.Now(), read: func() (PoolUse, bool) {
		if pool := pointer.Value(); pool != nil {
			return read(pool), true
		}
		return PoolUse{}, false
	}})
}

// Pools count how long queries have waited, but not how many wait right now.
// The time that they waited in a second, all together, is how many of them were waiting on average.
func (p *watchedPool) look() (average poolAverage, exists bool) {
	use, exists := p.read()
	now := time.Now()
	average = poolAverage{used: float64(use.Used), waiting: (use.Waited - p.last.Waited).Seconds() / now.Sub(p.at).Seconds()}
	p.last, p.at = use, now
	return average, exists
}

func (m *poolMeter) look() {
	defer safely()
	m.mutex.Lock()
	defer m.mutex.Unlock()
	m.looks++
	m.known = slices.DeleteFunc(m.known, func(pool *watchedPool) bool {
		average, exists := pool.look()
		if exists {
			sum := m.sums[pool.name]
			m.sums[pool.name] = poolAverage{sum.used + average.used, sum.waiting + average.waiting}
		}
		return !exists
	})
}

// The average of each pool since the last time this was called
func (m *poolMeter) averages() map[string]poolAverage {
	m.look()
	m.mutex.Lock()
	defer m.mutex.Unlock()
	averages := map[string]poolAverage{}
	for name, sum := range m.sums {
		averages[name] = poolAverage{sum.used / m.looks, sum.waiting / m.looks}
	}
	m.sums, m.looks = map[string]poolAverage{}, 0
	return averages
}

// A query that waits for a connection looks slow, although the database never saw it
func measurePools(meter metric.Meter) {
	defer safely()
	connections, _ := meter.Float64ObservableGauge("db.client.connection.count",
		metric.WithUnit("{connection}"), metric.WithDescription("Busy with a query or a transaction"))
	queue, _ := meter.Float64ObservableGauge("db.client.connection.pending_requests",
		metric.WithUnit("{request}"), metric.WithDescription("Queries that wait until one is free"))
	_, _ = meter.RegisterCallback(func(_ context.Context, observer metric.Observer) error {
		for name, use := range pools.averages() {
			pool := attribute.String("db.client.connection.pool.name", name)
			observer.ObserveFloat64(connections, use.used,
				metric.WithAttributes(pool, attribute.String("db.client.connection.state", "used")))
			observer.ObserveFloat64(queue, use.waiting, metric.WithAttributes(pool))
		}
		return nil
	}, connections, queue)
}
