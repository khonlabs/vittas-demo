package core

import (
	"compress/gzip"
	"context"
	"crypto/rand"
	"encoding/base64"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"go.opentelemetry.io/otel/attribute"
	"go.opentelemetry.io/otel/log"
	"go.opentelemetry.io/otel/metric"
	"go.opentelemetry.io/otel/sdk/resource"
	"go.opentelemetry.io/otel/trace"
	collectorlogs "go.opentelemetry.io/proto/otlp/collector/logs/v1"
	collectormetrics "go.opentelemetry.io/proto/otlp/collector/metrics/v1"
	collectortrace "go.opentelemetry.io/proto/otlp/collector/trace/v1"
	"google.golang.org/protobuf/proto"
)

// Stands in for Vittas. `answer` says what it does with a request, before it takes the data.
type receiver struct {
	*httptest.Server
	answer func(request int) (status int)

	mutex    sync.Mutex
	requests int
	names    []string
	lines    int
	metrics  int
	largest  int
}

func startReceiver(t *testing.T, answer func(request int) int) *receiver {
	r := &receiver{answer: answer}
	r.Server = httptest.NewServer(r)
	t.Cleanup(r.Close)
	return r
}

func (r *receiver) ServeHTTP(w http.ResponseWriter, request *http.Request) {
	r.mutex.Lock()
	r.requests++
	number := r.requests
	r.mutex.Unlock()
	if status := r.answer(number); status != http.StatusOK {
		w.WriteHeader(status)
		return
	}
	unpacked, _ := gzip.NewReader(request.Body)
	body, _ := io.ReadAll(unpacked)
	r.mutex.Lock()
	defer r.mutex.Unlock()
	r.largest = max(r.largest, len(body))
	var spans collectortrace.ExportTraceServiceRequest
	var lines collectorlogs.ExportLogsServiceRequest
	var metrics collectormetrics.ExportMetricsServiceRequest
	switch request.URL.Path {
	case "/v1/logs":
		_ = proto.Unmarshal(body, &lines)
	case "/v1/metrics":
		_ = proto.Unmarshal(body, &metrics)
	default:
		_ = proto.Unmarshal(body, &spans)
	}
	for _, app := range metrics.ResourceMetrics {
		for _, scope := range app.ScopeMetrics {
			r.metrics += len(scope.Metrics)
		}
	}
	for _, app := range spans.ResourceSpans {
		for _, scope := range app.ScopeSpans {
			for _, span := range scope.Spans {
				r.names = append(r.names, span.Name)
			}
		}
	}
	for _, app := range lines.ResourceLogs {
		for _, scope := range app.ScopeLogs {
			r.lines += len(scope.LogRecords)
		}
	}
}

func (r *receiver) got() []string {
	r.mutex.Lock()
	defer r.mutex.Unlock()
	return slices.Clone(r.names)
}

func takesAll(int) int { return http.StatusOK }

func destinationOf(r *receiver) *destination {
	return &destination{connection: newConnection(r.URL), resource: resource.Empty(), env: environment{"OTEL_EXPORTER_OTLP_ENDPOINT": r.URL}}
}

func startTraces(t *testing.T, r *receiver) (outlet, trace.Tracer) {
	sending, provider, _, err := destinationOf(r).sendTraces()
	if err != nil {
		t.Fatal(err)
	}
	return sending, provider.Tracer("test")
}

func (o outlet) sendAll() {
	_ = o.pack(context.Background())
	o.outbox.flush(context.Background())
}

func (o outlet) lost(signal signal) int {
	losses := &o.outbox.connection.losses
	losses.mutex.Lock()
	defer losses.mutex.Unlock()
	return losses.counts[signal]
}

func measure(tracer trace.Tracer, name string, options ...trace.SpanStartOption) {
	_, span := tracer.Start(context.Background(), name, options...)
	span.End()
}

func randomText(length int) string {
	bytes := make([]byte, length)
	_, _ = rand.Read(bytes)
	return base64.StdEncoding.EncodeToString(bytes)[:length]
}

func eventually(t *testing.T, what string, is func() bool) {
	t.Helper()
	for end := time.Now().Add(10 * time.Second); !is(); time.Sleep(5 * time.Millisecond) {
		if time.Now().After(end) {
			t.Fatal("never happened: " + what)
		}
	}
}

func TestABusyAppLosesNothingToASlowNetwork(t *testing.T) {
	r := startReceiver(t, func(int) int { time.Sleep(100 * time.Millisecond); return http.StatusOK })
	sending, tracer := startTraces(t, r)
	const steps = 30_000
	start := time.Now()
	for index := range steps {
		if index%100 == 0 {
			// 15,000 in a second
			time.Sleep(time.Until(start.Add(time.Duration(index) * time.Second / 15_000)))
		}
		measure(tracer, "SELECT orders")
	}
	sending.sendAll()
	if got := len(r.got()); got != steps {
		t.Errorf("%d of %d steps arrived", got, steps)
	}
}

func TestDataWaitsUntilVittasIsBack(t *testing.T) {
	// Some proxies answer 404 while the receiver behind them restarts
	for _, status := range []int{http.StatusNotFound, http.StatusTooManyRequests, http.StatusServiceUnavailable, 521} {
		t.Run(fmt.Sprint(status), func(t *testing.T) {
			t.Parallel()
			r := startReceiver(t, func(request int) int {
				if request == 1 {
					return status
				}
				return http.StatusOK
			})
			sending, tracer := startTraces(t, r)
			measure(tracer, "first")
			_ = sending.pack(context.Background())
			measure(tracer, "second")
			sending.sendAll()
			if got := r.got(); !slices.Equal(got, []string{"first", "second"}) {
				t.Errorf("got %q", got)
			}
		})
	}
}

func TestDataIsDroppedWhenVittasWillNeverTakeIt(t *testing.T) {
	r := startReceiver(t, func(request int) int {
		if request == 1 {
			return http.StatusBadRequest
		}
		return http.StatusOK
	})
	sending, tracer := startTraces(t, r)
	measure(tracer, "first")
	sending.sendAll()
	measure(tracer, "second")
	_ = sending.pack(context.Background())
	eventually(t, "the second step arrives", func() bool { return slices.Equal(r.got(), []string{"second"}) })
}

func TestAnAppThatEndsDoesNotWaitForAReceiverThatIsAway(t *testing.T) {
	r := startReceiver(t, takesAll)
	r.Close()
	sending, tracer := startTraces(t, r)
	measure(tracer, "work")
	start := time.Now()
	flushAll([]outlet{sending})
	flushAll([]outlet{sending})
	if took := time.Since(start); took > time.Second {
		t.Errorf("it took %v", took)
	}
}

func TestAReceiverThatHangsHoldsUpTheEndForTwoSeconds(t *testing.T) {
	release := make(chan struct{})
	r := startReceiver(t, func(int) int { <-release; return http.StatusOK })
	defer close(release)
	sending, tracer := startTraces(t, r)
	measure(tracer, "work")
	start := time.Now()
	flushAll([]outlet{sending})
	if took := time.Since(start); took < exitTimeout || took > exitTimeout+time.Second {
		t.Errorf("it took %v", took)
	}
}

func TestMemoryHasALimitAndWhatIsLostIsCounted(t *testing.T) {
	release := make(chan struct{})
	r := startReceiver(t, func(int) int { <-release; return http.StatusOK })
	sending, tracer := startTraces(t, r)
	const steps = 3_000
	for index := range steps {
		// Random text hardly gets smaller by compression
		measure(tracer, "large", trace.WithAttributes(attribute.String("payload", randomText(maxValueLength))))
		if index%500 == 0 {
			_ = sending.pack(context.Background())
		}
	}
	_ = sending.pack(context.Background())
	sending.outbox.mutex.Lock()
	waiting := sending.outbox.bytes
	sending.outbox.mutex.Unlock()
	if waiting < maxWaitingBytes || waiting > maxWaitingBytes+maxBodyBytes {
		t.Errorf("%d bytes are waiting", waiting)
	}
	lost := sending.lost(forTraces)
	if lost == 0 {
		t.Error("nothing was lost")
	}
	close(release)
	sending.sendAll()
	if got := len(r.got()); got+lost != steps {
		t.Errorf("%d arrived and %d are lost, of %d", got, lost, steps)
	}
	if r.largest > maxBodyBytes {
		t.Errorf("one request had %d bytes", r.largest)
	}
}

func TestRequestsStillHaveRoomWhenTheirStepsHaveNone(t *testing.T) {
	connection := newConnection("")
	queue := newQueue(forTraces, connection)
	for range maxQueue {
		queue.enter(1, 1)
	}
	if queue.enter(1, 1) || !queue.enter(1, roomOfEntries) {
		t.Error("a request has the same room as a step")
	}
	queue.leave(2, 2)
	if !queue.enter(1, 1) {
		t.Error("there is no room after some have left")
	}
	if lost := connection.losses.counts[forTraces]; lost != 1 {
		t.Errorf("%d are lost", lost)
	}
}

func TestFewButLongLinesHaveNoMoreRoomThanManyShortOnes(t *testing.T) {
	queue := newQueue(forLogs, newConnection(""))
	entered := 0
	for entered < 1_000 && queue.enter(1<<20, 1) {
		entered++
	}
	if entered != 32 {
		t.Errorf("%d lines of 1 MB wait", entered)
	}
	queue.leave(1, 1<<20)
	if !queue.enter(1<<20, 1) {
		t.Error("there is no room after one has left")
	}
}

func TestALongLogArrivesInSeveralParts(t *testing.T) {
	r := startReceiver(t, takesAll)
	sending, loggers, err := destinationOf(r).sendLogs()
	if err != nil {
		t.Fatal(err)
	}
	const lines = 2_500
	for range lines {
		var line log.Record
		line.SetBody(attribute.StringValue(strings.Repeat("ก", 6_700)))
		loggers.Logger("test").Emit(context.Background(), line)
	}
	// Nobody has to flush, because this is a lot although it is few
	eventually(t, "all lines arrive", func() bool {
		r.mutex.Lock()
		defer r.mutex.Unlock()
		return r.lines == lines
	})
	if sending.queue.length.Load() != 0 || sending.queue.weight.Load() != 0 {
		t.Errorf("%d lines with %d bytes are still counted", sending.queue.length.Load(), sending.queue.weight.Load())
	}
	if r.largest > maxBodyBytes {
		t.Errorf("one request had %d bytes", r.largest)
	}
}

func TestManyNumbersArriveInSeveralParts(t *testing.T) {
	r := startReceiver(t, takesAll)
	sending, meters, err := destinationOf(r).sendMetrics()
	if err != nil {
		t.Fatal(err)
	}
	const metrics = 40
	for index := range metrics {
		counter, _ := meters.Meter("test").Int64Counter(fmt.Sprintf("number.%d", index))
		for user := range 1_000 {
			counter.Add(context.Background(), 1, metric.WithAttributes(attribute.String("user", fmt.Sprintf("%d %s", user, randomText(100)))))
		}
	}
	sending.sendAll()
	if r.metrics != metrics || r.requests < 2 || r.largest > maxBodyBytes {
		t.Errorf("%d of %d metrics arrived in %d requests of up to %d bytes", r.metrics, metrics, r.requests, r.largest)
	}
}

func TestABatchLargerThanVittasTakesArrivesInParts(t *testing.T) {
	r := startReceiver(t, takesAll)
	sending, tracer := startTraces(t, r)
	const steps = 900
	for range steps {
		measure(tracer, "large", trace.WithAttributes(attribute.String("payload", randomText(maxValueLength))))
	}
	sending.sendAll()
	if got := len(r.got()); got != steps || r.requests < 2 || r.largest > maxBodyBytes {
		t.Errorf("%d of %d arrived in %d requests of up to %d bytes", got, steps, r.requests, r.largest)
	}
}

func TestSomethingThatCannotBeWrittenTakesNothingElseWithIt(t *testing.T) {
	to := &outbox{signal: forTraces, connection: newConnection("")}
	var written []int
	post(context.Background(), to, []int{1, 2, 3, 4, 5}, func(_ context.Context, some []int) error {
		if slices.Contains(some, 4) {
			return errors.New("4 is broken")
		}
		written = append(written, some...)
		return nil
	})
	if !slices.Equal(written, []int{1, 2, 3, 5}) {
		t.Errorf("%v were written", written)
	}
}

func TestABusyLogLosesNothingToASlowNetwork(t *testing.T) {
	r := startReceiver(t, func(int) int { time.Sleep(100 * time.Millisecond); return http.StatusOK })
	sending, loggers, err := destinationOf(r).sendLogs()
	if err != nil {
		t.Fatal(err)
	}
	const lines = 30_000
	logger := loggers.Logger("test")
	start := time.Now()
	for index := range lines {
		if index%100 == 0 {
			time.Sleep(time.Until(start.Add(time.Duration(index) * time.Second / 15_000)))
		}
		var line log.Record
		line.SetBody(attribute.StringValue(strings.Repeat("loading an order ", 3)))
		logger.Emit(context.Background(), line)
	}
	sending.sendAll()
	if r.lines != lines {
		t.Errorf("%d of %d lines arrived", r.lines, lines)
	}
}

func TestTheKeyStaysWithVittasWhenAProxyWantsPeopleToSignIn(t *testing.T) {
	var asked atomic.Int64
	page := httptest.NewServer(http.HandlerFunc(func(http.ResponseWriter, *http.Request) { asked.Add(1) }))
	defer page.Close()
	proxy := httptest.NewServer(http.RedirectHandler(strings.Replace(page.URL, "127.0.0.1", "localhost", 1), http.StatusFound))
	defer proxy.Close()
	sending, tracer := startTraces(t, &receiver{Server: proxy})
	text := said(t, func() {
		measure(tracer, "work")
		sending.sendAll()
	})
	if asked.Load() != 0 || !strings.Contains(text, "answered HTTP 302") {
		t.Errorf("the page was asked %d times, and the app was told %q", asked.Load(), text)
	}
}

func TestVittasCanMoveToAnotherAddressOfItsHost(t *testing.T) {
	r := startReceiver(t, takesAll)
	proxy := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, request *http.Request) {
		http.Redirect(w, request, r.URL+request.URL.Path, http.StatusPermanentRedirect)
	}))
	defer proxy.Close()
	sending, tracer := startTraces(t, &receiver{Server: proxy})
	measure(tracer, "work")
	sending.sendAll()
	if got := r.got(); !slices.Equal(got, []string{"work"}) {
		t.Errorf("got %q", got)
	}
}

// Keeps what the SDK says to people
func said(t *testing.T, work func()) string {
	before := os.Stderr
	read, write, err := os.Pipe()
	if err != nil {
		t.Fatal(err)
	}
	os.Stderr = write
	defer func() { os.Stderr = before }()
	work()
	// It is written on another goroutine
	time.Sleep(200 * time.Millisecond)
	_ = write.Close()
	text, _ := io.ReadAll(read)
	return string(text)
}

func TestARefusalIsSaidOnce(t *testing.T) {
	c := newConnection("vittas")
	text := said(t, func() {
		// Each of them is about one batch, and the next one can be fine
		for _, signal := range []signal{forLogs, forTraces, forLogs} {
			if c.answered(signal, http.StatusRequestEntityTooLarge) || c.isAway(signal) {
				t.Errorf("%s are not sent any more", signal)
			}
			c.answered(signal, http.StatusOK)
		}
		for range 3 {
			c.answered(forLogs, http.StatusNotFound)
			c.answered(forTraces, http.StatusNotFound)
		}
		c.answered(forTraces, http.StatusOK)
		c.answered(forLogs, http.StatusOK)
	})
	want := "[vittas] vittas answered HTTP 413 instead of accepting logs\n" +
		"[vittas] vittas answered HTTP 404 instead of accepting logs\n" +
		"[vittas] Sending data works again\n"
	if text != want {
		t.Errorf("it said %q", text)
	}
}

func TestWhatIsLostIsSaidAgainOnlyWhenItChanged(t *testing.T) {
	c := newConnection("vittas")
	text := said(t, func() {
		for _, left := range []map[signal]int{
			{forTraces: 3, forMetrics: 1},
			// The second time reads the metrics again
			{forTraces: 3, forMetrics: 2},
			{forTraces: 4, forMetrics: 3},
			{},
			{forTraces: 4},
		} {
			c.sayLeft(left)
		}
	})
	var counts []string
	for line := range strings.Lines(text) {
		counts = append(counts, strings.Fields(line)[1])
	}
	if !slices.Equal(counts, []string{"3", "4", "4"}) {
		t.Errorf("it said %q", text)
	}
}

func TestAnAppThatEndsTooSoonSaysHowMuchIsLost(t *testing.T) {
	release := make(chan struct{})
	r := startReceiver(t, func(int) int { <-release; return http.StatusOK })
	sending, tracer := startTraces(t, r)
	for range 5_000 {
		measure(tracer, "work")
	}
	text := said(t, func() {
		flushAll([]outlet{sending})
		close(release)
		flushAll([]outlet{sending})
	})
	if strings.Count(text, "have not reached") != 1 || !strings.Contains(text, "5000 steps have not reached "+r.URL) {
		t.Errorf("it said %q", text)
	}
}
