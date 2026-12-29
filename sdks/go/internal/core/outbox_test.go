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

	"go.opentelemetry.io/otel"
	"go.opentelemetry.io/otel/attribute"
	"go.opentelemetry.io/otel/log"
	"go.opentelemetry.io/otel/sdk/resource"
	"go.opentelemetry.io/otel/trace"
	collectorlogs "go.opentelemetry.io/proto/otlp/collector/logs/v1"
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
	if request.URL.Path == "/v1/logs" {
		_ = proto.Unmarshal(body, &lines)
	} else {
		_ = proto.Unmarshal(body, &spans)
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
	queue := &queue{signal: forTraces, connection: connection}
	for range maxQueue {
		queue.enter(maxQueue)
	}
	if queue.enter(maxQueue) || !queue.enter(maxQueueOfEntries) {
		t.Error("a request has the same room as a step")
	}
	queue.leave(2)
	if !queue.enter(maxQueue) {
		t.Error("there is no room after some have left")
	}
	if lost := connection.losses.counts[forTraces]; lost != 1 {
		t.Errorf("%d are lost", lost)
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
	sending, err := destinationOf(r).sendLogs()
	if err != nil {
		t.Fatal(err)
	}
	const lines = 30_000
	logger := otel.GetLoggerProvider().Logger("test")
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
	measure(tracer, "work")
	sending.sendAll()
	if asked.Load() != 0 || !sending.outbox.connection.isKnown(forTraces) {
		t.Errorf("the page was asked %d times, and the app was told: %v", asked.Load(), sending.outbox.connection.isKnown(forTraces))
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

func TestReadingTheMetricsAgainIsNoNewLoss(t *testing.T) {
	c := newConnection("vittas")
	text := said(t, func() {
		c.sayLeft(map[signal]int{forMetrics: 1})
		c.sayLeft(map[signal]int{forMetrics: 2})
		c.sayLeft(map[signal]int{})
		c.sayLeft(map[signal]int{forMetrics: 1})
	})
	if count := strings.Count(text, "have not reached"); count != 2 {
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
	text := said(t, func() { flushAll([]outlet{sending}) })
	if !strings.Contains(text, "5000 steps have not reached "+r.URL) {
		t.Errorf("it said %q", text)
	}
	if text := said(t, func() { flushAll([]outlet{sending}) }); text != "" {
		t.Errorf("it said %q again", text)
	}
	measure(tracer, "work")
	if text := said(t, func() { flushAll([]outlet{sending}) }); !strings.Contains(text, "5001 steps have not reached") {
		t.Errorf("it said %q after one more", text)
	}
	close(release)
	if text := said(t, func() { flushAll([]outlet{sending}) }); strings.Contains(text, "steps have not") {
		t.Errorf("it said %q although everything arrived", text)
	}
}
