package core

import (
	"bytes"
	"compress/gzip"
	"context"
	"errors"
	"io"
	"iter"
	"net/http"
	"strconv"
	"sync"
	"time"

	sdklog "go.opentelemetry.io/otel/sdk/log"
	sdkmetric "go.opentelemetry.io/otel/sdk/metric"
	"go.opentelemetry.io/otel/sdk/metric/metricdata"
	sdktrace "go.opentelemetry.io/otel/sdk/trace"
)

const (
	// Enough for about 200,000 steps, because they are compressed. Dropping new data is better than using memory without end.
	maxWaitingBytes = 16 << 20
	// Vittas takes at most 16 MB at a time, before compression. A batch has less, and only a single item can have more.
	maxBodyBytes   = 4 << 20
	maxVittasTakes = 16 << 20
	sendTimeout    = 5 * time.Second
	// Most restarts of Vittas take a moment. Later tries come less often, but an app still notices soon that it is back.
	firstRest   = time.Second
	longestRest = 5 * time.Second
	// A proxy that limits requests can ask for a longer rest, but not for one without end
	longestAskedRest = time.Minute
	maxRedirects     = 3
)

// Batches of one kind of data on their way to Vittas, one after the other. A batch waits here until Vittas has it,
// so a restart of Vittas loses nothing. Sending a batch twice is safe, because Vittas knows the bytes it already has.
//
// The exporters of OpenTelemetry send a batch and wait for the answer, and meanwhile their queue overflows.
// So this stands in for the network: they only write the data, and get their answer at once.
type outbox struct {
	signal     signal
	connection *connection
	client     *http.Client

	mutex   sync.Mutex
	changed *sync.Cond
	waiting []parcel
	bytes   int64
	// How many batches came in and how many are done with, since the start
	posted, settled int
}

// A batch, and how many steps, log lines or readings are in it
type parcel struct {
	request *http.Request
	items   int
}

// Tells how many are in the batch that an exporter sends with this context
type itemsKey struct{}

func newOutbox(signal signal, connection *connection, transport http.RoundTripper) *outbox {
	o := &outbox{signal: signal, connection: connection, client: &http.Client{Transport: transport, Timeout: sendTimeout, CheckRedirect: followOnlyAtHome}}
	o.changed = sync.NewCond(&o.mutex)
	go o.work()
	return o
}

// A proxy that wants people to sign in answers with the address of its page. Following it would give the key to another
// host, and the page would look as if Vittas had taken the data. Only another address of Vittas itself is followed,
// such as the one with `https`, and only when the data goes there too.
func followOnlyAtHome(next *http.Request, before []*http.Request) error {
	first := before[0]
	if next.Method == first.Method && next.URL.Hostname() == first.URL.Hostname() && len(before) < maxRedirects {
		return nil
	}
	return http.ErrUseLastResponse
}

var errTooLarge = errors.New("the data is larger than Vittas takes at a time")

// RoundTrip keeps the request of an exporter for later.
func (o *outbox) RoundTrip(request *http.Request) (*http.Response, error) {
	defer request.Body.Close()
	items, _ := request.Context().Value(itemsKey{}).(int)
	if request.ContentLength > maxVittasTakes || request.ContentLength > maxBodyBytes && items > 1 {
		return nil, errTooLarge
	}
	body, err := compress(request.Body)
	if err != nil {
		return nil, err
	}
	// The exporter gives up on its own request long before this one has to
	batch, err := http.NewRequest(request.Method, request.URL.String(), bytes.NewReader(body))
	if err != nil {
		return nil, err
	}
	batch.Header = request.Header.Clone()
	batch.Header.Set("Content-Encoding", "gzip")

	o.mutex.Lock()
	defer o.mutex.Unlock()
	o.waiting = append(o.waiting, parcel{batch, items})
	o.bytes += batch.ContentLength
	o.posted++
	o.changed.Broadcast()
	return &http.Response{StatusCode: http.StatusOK, Header: http.Header{}, Body: http.NoBody, Request: request}, nil
}

var compressors = sync.Pool{New: func() any {
	writer, _ := gzip.NewWriterLevel(nil, gzip.BestSpeed)
	return writer
}}

// The exporters can compress too, but only so well that it is most of the work of sending
func compress(from io.Reader) ([]byte, error) {
	var body bytes.Buffer
	writer := compressors.Get().(*gzip.Writer)
	defer compressors.Put(writer)
	writer.Reset(&body)
	if _, err := io.Copy(writer, from); err != nil {
		return nil, err
	}
	if err := writer.Close(); err != nil {
		return nil, err
	}
	// It can wait for long, and a buffer has up to twice the memory that it needs
	return bytes.Clone(body.Bytes()), nil
}

func (o *outbox) isFull() bool {
	o.mutex.Lock()
	defer o.mutex.Unlock()
	return o.bytes >= maxWaitingBytes
}

func (o *outbox) work() {
	for tries := 0; ; tries++ {
		batch := o.first()
		status, asked := o.send(batch)
		again := o.connection.answered(o.signal, status)
		o.mutex.Lock()
		if !again {
			o.waiting[0] = parcel{}
			o.waiting = o.waiting[1:]
			o.bytes -= batch.ContentLength
			o.settled++
		}
		// Also when it failed, because then nobody has to wait for it
		o.changed.Broadcast()
		o.mutex.Unlock()
		if again {
			time.Sleep(restAfter(tries, asked))
		} else {
			tries = -1
		}
	}
}

func (o *outbox) first() *http.Request {
	o.mutex.Lock()
	defer o.mutex.Unlock()
	for len(o.waiting) == 0 {
		o.changed.Wait()
	}
	return o.waiting[0].request
}

// The status is 0 when nobody answered
func (o *outbox) send(batch *http.Request) (status int, retryAfter string) {
	defer safely()
	request := batch.Clone(context.Background())
	request.Body, _ = batch.GetBody()
	response, err := o.client.Do(request)
	if err != nil {
		return 0, ""
	}
	defer response.Body.Close()
	// A connection is only used again when the answer was read
	_, _ = io.CopyN(io.Discard, response.Body, 64<<10)
	return response.StatusCode, response.Header.Get("Retry-After")
}

func restAfter(tries int, asked string) time.Duration {
	rest := min(firstRest<<min(tries, 10), longestRest)
	// It can also be a date, and then this is 0
	seconds, _ := strconv.Atoi(asked)
	return max(rest, time.Duration(min(seconds, int(longestAskedRest/time.Second)))*time.Second)
}

// Waits until everything that is here now has arrived, unless Vittas is not answering anyway. Says whether it has.
func (o *outbox) flush(ctx context.Context) bool {
	defer context.AfterFunc(ctx, func() {
		o.mutex.Lock()
		defer o.mutex.Unlock()
		o.changed.Broadcast()
	})()
	o.mutex.Lock()
	defer o.mutex.Unlock()
	last := o.posted
	for o.settled < last && ctx.Err() == nil && !o.connection.isAway(o.signal) {
		o.changed.Wait()
	}
	return o.settled >= last
}

// How many steps, log lines or readings have not arrived
func (o *outbox) left() (items int) {
	o.mutex.Lock()
	defer o.mutex.Unlock()
	for _, batch := range o.waiting {
		items += batch.items
	}
	return items
}

// Has the exporter write a batch into the outbox. One that is too large goes in halves, and so does one with something
// in it that cannot be written, so that everything else still arrives.
func post[Item any](ctx context.Context, to *outbox, batch []Item, export func(context.Context, []Item) error) {
	if len(batch) == 0 {
		return
	}
	if to.isFull() {
		to.connection.losses.add(to.signal, len(batch))
		return
	}
	// Writing takes no time worth a limit, and a limit that has passed would lose the data
	err := export(context.WithValue(context.WithoutCancel(ctx), itemsKey{}, len(batch)), batch)
	if err == nil {
		return
	}
	if len(batch) == 1 {
		to.connection.unwritable(to.signal, err)
		return
	}
	half := len(batch) / 2
	post(ctx, to, batch[:half], export)
	post(ctx, to, batch[half:], export)
}

// These say that everything went well, because OpenTelemetry would print each error

type spanExporter struct {
	sdktrace.SpanExporter
	queue  *queue
	outbox *outbox
}

func (e spanExporter) ExportSpans(ctx context.Context, spans []sdktrace.ReadOnlySpan) error {
	for some, weight := range batchesOf(spans, weightOfSpan) {
		post(ctx, e.outbox, some, e.SpanExporter.ExportSpans)
		e.queue.leave(len(some), weight)
	}
	return nil
}

// Splits what OpenTelemetry took together by its number. Writing all of it at once could take a lot of memory.
func batchesOf[Item any](items []Item, weightOf func(Item) int64) iter.Seq2[[]Item, int64] {
	return func(yield func([]Item, int64) bool) {
		var first int
		var weight int64
		for index, item := range items {
			weight += weightOf(item)
			if weight >= maxBatchWeight || index == len(items)-1 {
				if !yield(items[first:index+1], weight) {
					return
				}
				first, weight = index+1, 0
			}
		}
	}
}

type logExporter struct {
	sdklog.Exporter
	queue  *queue
	outbox *outbox
}

func (e logExporter) Export(ctx context.Context, lines []sdklog.Record) error {
	for some, weight := range batchesOf(lines, func(line sdklog.Record) int64 { return weightOfLine(&line) }) {
		post(ctx, e.outbox, some, e.Exporter.Export)
		e.queue.leave(len(some), weight)
	}
	return nil
}

type metricExporter struct {
	sdkmetric.Exporter
	outbox *outbox
}

func (e metricExporter) Export(ctx context.Context, values *metricdata.ResourceMetrics) error {
	// Each one alone, so that too many of them can be split
	var metrics []metricdata.ScopeMetrics
	for _, scope := range values.ScopeMetrics {
		for _, metric := range scope.Metrics {
			metrics = append(metrics, metricdata.ScopeMetrics{Scope: scope.Scope, Metrics: []metricdata.Metrics{metric}})
		}
	}
	post(ctx, e.outbox, metrics, func(ctx context.Context, some []metricdata.ScopeMetrics) error {
		return e.Exporter.Export(ctx, &metricdata.ResourceMetrics{Resource: values.Resource, ScopeMetrics: joined(some)})
	})
	return nil
}

// Puts metrics of the same scope next to each other together again
func joined(metrics []metricdata.ScopeMetrics) (scopes []metricdata.ScopeMetrics) {
	for _, metric := range metrics {
		if last := len(scopes) - 1; last >= 0 && scopes[last].Scope == metric.Scope {
			scopes[last].Metrics = append(scopes[last].Metrics, metric.Metrics...)
		} else {
			scopes = append(scopes, metric)
		}
	}
	return scopes
}
