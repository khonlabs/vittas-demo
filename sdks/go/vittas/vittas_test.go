package vittas_test

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"os"
	"runtime"
	"runtime/pprof"
	"slices"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"

	"go.opentelemetry.io/otel"
	"go.opentelemetry.io/otel/attribute"
	"go.opentelemetry.io/otel/codes"
	"go.opentelemetry.io/otel/metric"
	"go.opentelemetry.io/otel/trace"

	"github.com/khonlabs/vittas-poc/sdks/go/internal/core"
	"github.com/khonlabs/vittas-poc/sdks/go/internal/testkit"
	"github.com/khonlabs/vittas-poc/sdks/go/vittas"
)

var (
	collector *testkit.Collector
	// Made before the SDK has started, as a variable of a package is
	ordersCreated = vittas.Counter("orders.created", metric.WithUnit("{order}"))
	printed       strings.Builder
)

func TestMain(m *testing.M) {
	if os.Getenv("CRASH") != "" {
		crash()
	}
	if how := os.Getenv("SURVIVE"); how != "" {
		survives[how]()
		vittas.Flush()
		os.Exit(0)
	}
	collector = testkit.StartCollector()
	vittas.Start()
	vittas.Start()
	// An app may do this before the start as well, but that is easier
	log.SetOutput(&printed)
	os.Exit(m.Run())
}

// Runs a job and gives the trace that it made
func run(t *testing.T, work func(context.Context) error) testkit.Trace {
	t.Helper()
	id := testkit.NewTraceID()
	headers := map[string]string{"traceparent": "00-" + id + "-00f067aa0ba902b7-01"}
	_ = vittas.RunJob(context.Background(), vittas.Job{Name: "receipts", Headers: headers}, work)
	return collector.Trace(t, id)
}

type OrderMissing struct{ ID int }

func (e *OrderMissing) Error() string { return fmt.Sprintf("order %d is missing", e.ID) }

type Orders struct{}

func (o *Orders) Find(ctx context.Context, id int) (err error) {
	defer vittas.Trace(&ctx, &err)()
	time.Sleep(2 * time.Millisecond)
	return load(ctx, id)
}

func load(ctx context.Context, id int) (err error) {
	defer vittas.Trace(&ctx, &err)()
	if id == 404 {
		return fmt.Errorf("load order: %w", &OrderMissing{id})
	}
	return nil
}

func TestStepsThatDidNothingAreLeftOut(t *testing.T) {
	trace := run(t, func(ctx context.Context) error { return new(Orders).Find(ctx, 1) })
	testkit.Equal(t, trace.Outline(), "job receipts\n  provider vittas_test.Orders.Find")
	testkit.Equal(t, trace[0].Resource["service.name"], "orders")
	testkit.Equal(t, trace[0].Resource["service.version"], "1.2.0")
	testkit.Equal(t, trace[0].Resource["process.runtime.name"], "go")
}

func TestAnErrorIsRecordedOnceWhereItWasMade(t *testing.T) {
	trace := run(t, func(ctx context.Context) error {
		if err := new(Orders).Find(ctx, 404); err != nil {
			return fmt.Errorf("send receipt: %w", err)
		}
		return nil
	})
	testkit.Equal(t, trace.Outline(), "job receipts\n  provider vittas_test.Orders.Find\n    provider vittas_test.load")
	testkit.Equal(t, strings.Join(trace.Exceptions(), "\n"),
		"vittas_test.load: vittas_test.OrderMissing: load order: order 404 is missing")
	for _, span := range trace {
		testkit.Equal(t, span.Failed, true)
		testkit.Equal(t, span.Attributes["error.type"], "vittas_test.OrderMissing")
	}
	stack := strings.Split(trace.Find(t, "vittas_test.load").Exceptions[0]["exception.stacktrace"], "\n")
	testkit.Equal(t, stack[0], "vittas_test.OrderMissing: load order: order 404 is missing")
	testkit.Equal(t, strings.HasSuffix(stack[1], "vittas_test.load(...)"), true)
	testkit.Equal(t, strings.HasSuffix(stack[3], "vittas_test.(*Orders).Find(...)"), true)
	if strings.Contains(strings.Join(stack, "\n"), "internal/core") {
		t.Errorf("the stack shows the SDK\n%s", strings.Join(stack, "\n"))
	}
}

func TestAnErrorThatTheAppDealtWithIsNotAFailure(t *testing.T) {
	trace := run(t, func(ctx context.Context) error {
		_ = new(Orders).Find(ctx, 404)
		return nil
	})
	span := trace.Find(t, "vittas_test.load")
	testkit.Equal(t, span.Failed, false)
	testkit.Equal(t, span.Attributes["error.type"], "vittas_test.OrderMissing")
	testkit.Equal(t, len(trace.Exceptions()), 0)
}

func TestAPanicGoesOnAndIsRecordedWhereItHappened(t *testing.T) {
	id := testkit.NewTraceID()
	job := vittas.Job{Name: "receipts", Headers: map[string]string{"traceparent": "00-" + id + "-00f067aa0ba902b7-01"}}
	func() {
		defer func() { testkit.Equal(t, fmt.Sprint(recover()), "runtime error: index out of range [3] with length 0") }()
		_ = vittas.RunJob(context.Background(), job, func(ctx context.Context) error { return pick(ctx, nil, 3) })
	}()
	trace := collector.Trace(t, id)
	testkit.Equal(t, strings.Join(trace.Exceptions(), "\n"),
		"vittas_test.pick: runtime.Error: runtime error: index out of range [3] with length 0")
	stack := trace.Find(t, "vittas_test.pick").Exceptions[0]["exception.stacktrace"]
	testkit.Equal(t, strings.HasSuffix(strings.Split(stack, "\n")[1], "vittas_test.pick(...)"), true)
}

func pick(ctx context.Context, items []int, index int) error {
	defer vittas.Trace(&ctx, nil)()
	_ = items[index]
	return nil
}

func TestReportedErrorsCountAlthoughTheFunctionReturnsNone(t *testing.T) {
	trace := run(t, func(ctx context.Context) error {
		vittas.RecordError(ctx, errors.New("the printer is on fire, password=hunter2"))
		return nil
	})
	testkit.Equal(t, strings.Join(trace.Exceptions(), "\n"), "receipts: error: the printer is on fire, password=[Redacted]")
}

func answer(ctx context.Context, err error) { vittas.RecordError(ctx, err) }

func TestTheStackOfAReportedErrorStartsWithTheReport(t *testing.T) {
	trace := run(t, func(ctx context.Context) error {
		answer(ctx, errors.New("the printer is on fire"))
		return nil
	})
	stack := strings.Split(trace.Find(t, "receipts").Exceptions[0]["exception.stacktrace"], "\n")
	testkit.Equal(t, stack[1], "github.com/khonlabs/vittas-poc/sdks/go/vittas.RecordError(...)")
	testkit.Equal(t, strings.HasSuffix(stack[3], "vittas_test.answer(...)"), true)
}

func TestJobsThatWaitedTooLongGetTheirOwnTrace(t *testing.T) {
	var headers map[string]string
	trace := run(t, func(ctx context.Context) error {
		headers = vittas.Headers(ctx)
		return nil
	})
	headers["vittas-sent-at"] = strconv.FormatInt(time.Now().Add(-2*time.Minute).UnixMilli(), 10)
	job := vittas.Job{Name: "late", Headers: headers}
	_ = vittas.RunJob(context.Background(), job, func(ctx context.Context) error {
		own := vittas.Headers(ctx)["traceparent"]
		testkit.Equal(t, strings.Contains(headers["traceparent"], trace[0].TraceID), true)
		testkit.Equal(t, strings.Contains(own, trace[0].TraceID), false)
		return nil
	})
}

func TestWorkInTheBackgroundStaysInTheTrace(t *testing.T) {
	done := make(chan struct{})
	trace := run(t, func(ctx context.Context) error {
		ctx, cancel := context.WithCancel(ctx)
		vittas.Go(ctx, "send email", func(ctx context.Context) {
			defer close(done)
			testkit.Equal(t, ctx.Err(), nil)
		})
		cancel()
		<-done
		time.Sleep(5 * time.Millisecond)
		return nil
	})
	testkit.Equal(t, trace.Outline(), "job receipts\n  provider send email")
}

func TestSpansOfTheAppStayInOrder(t *testing.T) {
	trace := run(t, outer)
	testkit.Equal(t, trace.Outline(), "job receipts\n  provider vittas_test.outer\n    own step")
	testkit.Equal(t, trace.Find(t, "own step").Attributes["order.id"], "7")
}

// Such as `github.com/exaring/otelpgx`, in an app that has it already
func TestSpansOfOtherInstrumentationKeepValuesInTheApp(t *testing.T) {
	trace := run(t, func(ctx context.Context) error {
		_, span := otel.Tracer("example.com/otelpgx").Start(ctx, "query", trace.WithAttributes(
			attribute.String("db.system.name", "postgresql"),
			attribute.String("db.query.text", "SELECT * FROM members WHERE email = 'ada@example.com'"),
			attribute.String("db.query.parameter.0", "ada@example.com"),
			attribute.String("url.path", "/members/ada@example.com")))
		err := errors.New(`invalid input syntax for type integer: "ada@example.com"`)
		span.RecordError(err)
		span.SetStatus(codes.Error, err.Error())
		span.End()
		return nil
	})
	query := trace.Find(t, "SELECT members")
	testkit.Equal(t, query.Attributes["db.query.text"], "SELECT * FROM members WHERE email = ?")
	testkit.Equal(t, query.Exceptions[0]["exception.message"], `invalid input syntax for type integer: "?"`)
	// These are random, and can have the name in them
	query.TraceID, query.ID, query.ParentID = "", "", ""
	if text := fmt.Sprint(query); strings.Contains(text, "ada") {
		t.Errorf("a value was sent\n%s", text)
	}
}

func outer(ctx context.Context) error {
	defer vittas.Trace(&ctx, nil)()
	_, span := otel.Tracer("orders").Start(ctx, "own step", trace.WithAttributes(attribute.Int("order.id", 7)))
	span.End()
	return nil
}

func TestOutgoingRequestsContinueTheTraceAndHideWhatIsPrivate(t *testing.T) {
	var received http.Header
	bank := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		received = r.Header
		if strings.HasPrefix(r.URL.Path, "/broken") {
			w.WriteHeader(http.StatusBadGateway)
		}
		_, _ = io.WriteString(w, "paid")
	}))
	defer bank.Close()
	host := strings.TrimPrefix(bank.URL, "http://")
	trace := run(t, func(ctx context.Context) error {
		for _, path := range []string{"/charges/tok_9f8e7d6c5b4a?key=secret", "/broken"} {
			request, _ := http.NewRequestWithContext(ctx, http.MethodPost, bank.URL+path, nil)
			response, err := http.DefaultClient.Do(request)
			if err != nil {
				return err
			}
			_, _ = io.ReadAll(response.Body)
			testkit.Equal(t, request.Header.Get("Traceparent"), "")
		}
		_, err := http.Get("http://127.0.0.1:1/?key=secret")
		testkit.Equal(t, err != nil, true)
		return nil
	})
	testkit.Equal(t, trace.Outline(), "job receipts\n  external POST "+host+"/charges/:id\n  external POST "+host+"/broken\n  external GET 127.0.0.1:1/")
	charge := trace.Find(t, "POST "+host+"/charges/:id")
	testkit.Equal(t, charge.Attributes["url.full"], bank.URL+"/charges/:id")
	testkit.Equal(t, charge.Attributes["http.response.status_code"], "200")
	broken := trace.Find(t, "POST "+host+"/broken")
	testkit.Equal(t, broken.Failed, true)
	testkit.Equal(t, broken.Attributes["error.type"], "502")
	testkit.Equal(t, strings.Contains(received.Get("Traceparent"), broken.TraceID+"-"+broken.ID), true)
}

type answering struct{}

func (answering) RoundTrip(*http.Request) (*http.Response, error) {
	return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader("paid"))}, nil
}

func usedMemory() int64 {
	vittas.Flush()
	runtime.GC()
	runtime.GC()
	var stats runtime.MemStats
	runtime.ReadMemStats(&stats)
	return int64(stats.HeapAlloc)
}

// Such as a request that stays open and asks another service again and again
func TestALongJobKeepsNothingOfItsFinishedRequests(t *testing.T) {
	const count = 5_000
	client := http.Client{Transport: vittas.Transport(answering{})}
	var during int64
	run(t, func(ctx context.Context) error {
		for range count {
			request, _ := http.NewRequestWithContext(ctx, http.MethodGet, "http://bank/charges", nil)
			response, _ := client.Do(request)
			_ = response.Body.Close()
		}
		during = usedMemory()
		return nil
	})
	// What the collector of this test keeps is there in both
	if kept := (during - usedMemory()) / count; kept > 200 {
		t.Errorf("each finished request keeps %d bytes until the job ends", kept)
	}
}

func TestARequestWhoseAnswerNobodyClosedEndsWithItsJob(t *testing.T) {
	client := http.Client{Transport: vittas.Transport(answering{})}
	trace := run(t, func(ctx context.Context) error {
		request, _ := http.NewRequestWithContext(ctx, http.MethodGet, "http://bank/charges", nil)
		_, err := client.Do(request)
		return err
	})
	testkit.Equal(t, trace.Outline(), "job receipts\n  external GET bank/charges")
}

type keepsConnections struct {
	answering
	closed *bool
}

func (k keepsConnections) CloseIdleConnections() { *k.closed = true }

func TestAClientCanStillCloseItsConnections(t *testing.T) {
	var closed bool
	client := http.Client{Transport: vittas.Transport(keepsConnections{closed: &closed})}
	client.CloseIdleConnections()
	testkit.Equal(t, closed, true)
}

// `net/http` promises that the values of trailers can be written while the body is sent
func TestTrailersThatTheAppAddsWhileItSendsArrive(t *testing.T) {
	other := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = io.Copy(io.Discard, r.Body)
		_, _ = io.WriteString(w, r.Trailer.Get("X-Sum"))
	}))
	defer other.Close()
	run(t, func(ctx context.Context) error {
		reader, writer := io.Pipe()
		request, _ := http.NewRequestWithContext(ctx, http.MethodPost, other.URL, reader)
		request.Trailer = http.Header{"X-Sum": nil}
		go func() {
			_, _ = io.WriteString(writer, "a large file")
			request.Trailer.Set("X-Sum", "42")
			_ = writer.Close()
		}()
		response, err := (&http.Client{Transport: vittas.Transport(nil)}).Do(request)
		if err != nil {
			return err
		}
		defer response.Body.Close()
		body, _ := io.ReadAll(response.Body)
		testkit.Equal(t, string(body), "42")
		testkit.Equal(t, response.Request, request)
		return nil
	})
}

func TestAnAnswerWithoutABodyStillSaysSo(t *testing.T) {
	other := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(http.StatusNoContent) }))
	defer other.Close()
	trace := run(t, func(ctx context.Context) error {
		request, _ := http.NewRequestWithContext(ctx, http.MethodGet, other.URL, nil)
		response, err := vittas.Transport(nil).RoundTrip(request)
		testkit.Equal(t, response.Body == http.NoBody, true)
		return err
	})
	testkit.Equal(t, strings.HasPrefix(trace.Outline(), "job receipts\n  external GET 127.0.0.1"), true)
}

func TestARequestWithoutHeadersIsRefusedAndNotAPanic(t *testing.T) {
	run(t, func(ctx context.Context) error {
		request, _ := http.NewRequestWithContext(ctx, http.MethodGet, "http://bank/charges", nil)
		request.Header = nil
		_, err := vittas.Transport(nil).RoundTrip(request)
		testkit.Equal(t, fmt.Sprint(err), "http: nil Request.Header")
		return nil
	})
}

type lineBroken int

func (e lineBroken) Error() string { return fmt.Sprintf("line %d is broken", int(e)) }

func readLine(ctx context.Context, number int) (err error) {
	defer vittas.Trace(&ctx, &err)()
	return lineBroken(number)
}

// Such as an import of a large file that skips what it cannot read
func TestAJobWithManyFailuresTellsAboutTheLastOnes(t *testing.T) {
	trace := run(t, func(ctx context.Context) error {
		for number := range 2_000 {
			_ = readLine(ctx, number)
		}
		return errors.New("half of the file is broken")
	})
	exceptions := trace.Exceptions()
	testkit.Equal(t, len(exceptions) <= 101, true)
	testkit.Equal(t, slices.Contains(exceptions, "vittas_test.readLine: vittas_test.lineBroken: line 1999 is broken"), true)
	testkit.Equal(t, slices.Contains(exceptions, "receipts: error: half of the file is broken"), true)
	// The others still say that they failed
	testkit.Equal(t, trace.Find(t, "vittas_test.readLine").Attributes["error.type"], "vittas_test.lineBroken")
}

func TestARequestThatGotNoAnswerFails(t *testing.T) {
	trace := run(t, func(ctx context.Context) error {
		request, _ := http.NewRequestWithContext(ctx, http.MethodGet, "http://127.0.0.1:1/orders?key=secret", nil)
		_, err := (&http.Client{Transport: vittas.Transport(nil)}).Do(request)
		return err
	})
	testkit.Equal(t, strings.Join(trace.Exceptions(), "\n"),
		"GET 127.0.0.1:1/orders: syscall.Errno: dial tcp 127.0.0.1:1: connect: connection refused")
	if text := fmt.Sprint(trace); strings.Contains(text, "secret") {
		t.Errorf("the key was sent\n%s", text)
	}
}

// The race detector fails this test when they touch the same thing
func TestAnErrorCanBeReportedWhileTheRequestEnds(t *testing.T) {
	request := httptest.NewRequest(http.MethodGet, "/orders", nil)
	ctx, measured := core.StartRequest(request.Context(), core.FromHTTP(request))
	var both sync.WaitGroup
	both.Go(func() { vittas.RecordError(ctx, errors.New("the printer is on fire")) })
	both.Go(func() { measured.End(core.Answer{Status: http.StatusInternalServerError}) })
	both.Wait()
}

func TestLinesOfTheLogBelongToTheirStep(t *testing.T) {
	trace := run(t, write)
	step := trace.Find(t, "vittas_test.write")
	lines := collector.Logs(t, func(line testkit.Log) bool { return line.TraceID == step.TraceID })
	testkit.Equal(t, len(lines), 1)
	line := lines[0]
	testkit.Equal(t, line.SpanID, step.ID)
	testkit.Equal(t, line.Level, "error")
	testkit.Equal(t, line.Message, "could not pay")
	testkit.Equal(t, line.Attributes["order.id"], "7")
	testkit.Equal(t, line.Attributes["order.password"], "[Redacted]")
	testkit.Equal(t, line.Attributes["exception.type"], "vittas_test.OrderMissing")
	testkit.Equal(t, strings.Contains(line.Attributes["user"], "hunter2"), false)
	testkit.Equal(t, strings.Contains(line.Attributes["user"], "Ada"), true)
	if output := printed.String(); !strings.Contains(output, " ERROR could not pay user=") ||
		!strings.Contains(output, " order.id=7 order.password=1234 order.reason=\"order 7 is missing\"\n") {
		t.Errorf("the app printed something else\n%s", output)
	}
}

func write(ctx context.Context) error {
	defer vittas.Trace(&ctx, nil)()
	user := struct {
		Name     string `json:"name"`
		Password string `json:"password"`
	}{"Ada", "hunter2"}
	slog.With("user", user).WithGroup("order").
		ErrorContext(ctx, "could not pay", "id", 7, "password", "1234", "reason", &OrderMissing{7})
	return nil
}

// Every app has code that passes no context on
func TestCodeWithoutAContextBelongsToTheStepOnItsGoroutine(t *testing.T) {
	bank := httptest.NewServer(http.HandlerFunc(func(http.ResponseWriter, *http.Request) {}))
	defer bank.Close()
	name := "GET " + strings.TrimPrefix(bank.URL, "http://")
	trace := run(t, func(ctx context.Context) error {
		log.Print("in the job")
		pay(ctx, bank.URL)
		done := make(chan struct{})
		go func() {
			defer close(done)
			slog.Info("on another goroutine")
		}()
		<-done
		pprof.Do(ctx, pprof.Labels("work", "report"), func(context.Context) {})
		log.Print("after labels of the app")
		return nil
	})
	testkit.Equal(t, trace.Outline(), "job receipts\n  provider vittas_test.pay\n    external "+name)
	log.Print("after the job " + trace[0].TraceID)
	line := collector.Logs(t, func(line testkit.Log) bool { return line.Message == "after the job "+trace[0].TraceID })[0]
	testkit.Equal(t, line.TraceID, "")
	job, pay := trace.Find(t, "receipts"), trace.Find(t, "vittas_test.pay")
	for message, step := range map[string]string{
		"in the job": job.ID, "in the service": pay.ID, "on another goroutine": job.ID, "after labels of the app": job.ID,
	} {
		line := collector.Logs(t, func(line testkit.Log) bool { return line.Message == message && line.TraceID == job.TraceID })[0]
		testkit.Equal(t, line.SpanID, step)
	}
}

func pay(ctx context.Context, address string) {
	defer vittas.Trace(&ctx, nil)()
	log.Print("in the service")
	response, err := http.Get(address)
	if err == nil {
		_ = response.Body.Close()
	}
}

// An app often starts its worker when the first request needs it, and the worker then runs for as long as the app
func TestAWorkerThatARequestStartedHasJobsOfItsOwn(t *testing.T) {
	jobs, done := make(chan string), make(chan struct{})
	run(t, func(context.Context) error {
		go func() {
			defer close(done)
			for name := range jobs {
				_ = vittas.RunJob(context.Background(), vittas.Job{Name: name}, func(context.Context) error {
					log.Print("working on " + name)
					return nil
				})
			}
		}()
		return nil
	})
	jobs <- "first"
	jobs <- "second"
	close(jobs)
	<-done
	lineOf := func(name string) testkit.Log {
		return collector.Logs(t, func(line testkit.Log) bool { return line.Message == "working on "+name })[0]
	}
	for _, name := range []string{"first", "second"} {
		line := lineOf(name)
		if line.TraceID == "" {
			t.Fatalf("the line of the %s job belongs to nothing", name)
		}
		testkit.Equal(t, collector.Trace(t, line.TraceID).Outline(), "job "+name)
	}
}

func TestEveryErrorOfALineIsSent(t *testing.T) {
	logger := slog.New(vittas.LogHandler(slog.NewJSONHandler(io.Discard, nil)))
	// Loggers that got the error before the line
	logger.With("error", &OrderMissing{8}).WithGroup("order").With("id", 8).Error("error of the logger")
	logger.Error("two errors", "error", &OrderMissing{9}, "cause", errors.New("the bank is closed"))
	lineOf := func(message string) testkit.Log {
		return collector.Logs(t, func(line testkit.Log) bool { return line.Message == message })[0]
	}
	line := lineOf("error of the logger")
	testkit.Equal(t, line.Attributes["exception.type"], "vittas_test.OrderMissing")
	testkit.Equal(t, line.Attributes["exception.message"], "order 8 is missing")
	testkit.Equal(t, line.Attributes["order.id"], "8")
	line = lineOf("two errors")
	testkit.Equal(t, line.Attributes["exception.message"], "order 9 is missing")
	testkit.Equal(t, line.Attributes["cause"], "the bank is closed")
}

func TestThePackageLogIsSentToo(t *testing.T) {
	run(t, func(context.Context) error {
		log.Print("connected to postgres://app:s3cret@db/shop")
		return nil
	})
	line := collector.Logs(t, func(line testkit.Log) bool { return strings.HasPrefix(line.Message, "connected") })[0]
	testkit.Equal(t, line.Message, "connected to postgres://app:[Redacted]@db/shop")
	testkit.Equal(t, line.Logger, "log")
	testkit.Equal(t, line.Level, "info")
	testkit.Equal(t, strings.HasSuffix(printed.String(), " connected to postgres://app:s3cret@db/shop\n"), true)
}

func TestWhatTheAppHidesInItsLogStaysHidden(t *testing.T) {
	var output strings.Builder
	hide := func(groups []string, value slog.Attr) slog.Attr {
		switch path := strings.Join(append(groups, value.Key), "."); {
		case path == "customer.email":
			return slog.String("email", "a***")
		case path == "customer.address.street":
			return slog.Attr{}
		case path == slog.MessageKey:
			value.Value = slog.StringValue(strings.ReplaceAll(value.Value.String(), "Ada", "A."))
		}
		return value
	}
	options := &slog.HandlerOptions{ReplaceAttr: hide}
	for _, handler := range []slog.Handler{slog.NewJSONHandler(&output, options), slog.NewTextHandler(&output, options)} {
		id := testkit.NewTraceID()
		logger := slog.New(vittas.LogHandler(handler)).With("id", id).WithGroup("customer").With("plan", "pro")
		logger.Info("Ada signed in", "email", "ada@example.com", slog.Group("address", "street", "Main Street 1", "city", "London"))
		line := collector.Logs(t, func(line testkit.Log) bool { return line.Attributes["id"] == id })[0]
		testkit.Equal(t, line.Message, "A. signed in")
		testkit.Equal(t, fmt.Sprint(line.Attributes), fmt.Sprint(testkit.Attributes{
			"id": id, "customer.plan": "pro", "customer.email": "a***", "customer.address.city": "London",
		}))
	}
	testkit.Equal(t, strings.Contains(output.String(), "ada@example.com"), false)
}

func TestWhatIsLoggedNextToOneMessageHasALimitForAllOfItTogether(t *testing.T) {
	id, payload := testkit.NewTraceID(), strings.Repeat("x", 8_000)
	slog.New(vittas.LogHandler(slog.NewJSONHandler(io.Discard, nil))).Warn("an order", "id", id,
		slog.Group("first", "payload", payload, "total", 3), "second", []string{payload, payload}, "third", payload, "err", errors.New("no room"))
	line := collector.Logs(t, func(line testkit.Log) bool { return line.Attributes["id"] == id })[0]
	testkit.Equal(t, len(line.Attributes["first.payload"]), 8_000)
	testkit.Equal(t, line.Attributes["first.total"], "3")
	if second := len(line.Attributes["second"]); second < 8_000 || second > 8_384 {
		t.Errorf("the second value has %d letters", second)
	}
	testkit.Equal(t, line.Attributes["third"], "")
	testkit.Equal(t, line.Attributes["exception.message"], "no room")
}

func TestJSONLinesOfOtherLoggersAreRead(t *testing.T) {
	var output strings.Builder
	text := `{"level":"warn","logger":"payments","msg":"slow bank","took":12.5,"token":"abc","error":"timeout"}` + "\n"
	_, _ = vittas.LogWriter(&output).Write([]byte(text))
	testkit.Equal(t, output.String(), text)
	line := collector.Logs(t, func(line testkit.Log) bool { return line.Logger == "payments" })[0]
	testkit.Equal(t, line.Message, "slow bank")
	testkit.Equal(t, line.Level, "warn")
	testkit.Equal(t, line.Attributes["took"], "12.5")
	testkit.Equal(t, line.Attributes["token"], "[Redacted]")
	testkit.Equal(t, line.Attributes["exception.message"], "timeout")
}

func TestMetricsOfTheAppAndOfTheProcess(t *testing.T) {
	ordersCreated.Add(context.Background(), 2, metric.WithAttributes(attribute.String("plan", "pro")))
	vittas.Gauge("queue.length", func() float64 { return 4 })
	created := collector.Metrics(t, "orders.created")[0]
	testkit.Equal(t, created.Value, 2)
	testkit.Equal(t, created.Attributes["plan"], "pro")
	testkit.Equal(t, collector.Metrics(t, "queue.length")[0].Value, 4)
	if memory := collector.Metrics(t, "process.memory.usage")[0].Value; memory < 1<<20 || memory > 1<<32 {
		t.Errorf("the process holds %v bytes", memory)
	}
	for _, name := range []string{"process.cpu.utilization", "go.goroutine.count", "go.schedule.duration.p99"} {
		if value := collector.Metrics(t, name)[0].Value; value < 0 {
			t.Errorf("%s is %v", name, value)
		}
	}
}

func TestAMeasurementSaysWhichStepTookIt(t *testing.T) {
	duration := vittas.Histogram("email.duration", metric.WithUnit("ms"))
	duration.Record(context.Background(), 5000)
	trace := run(t, func(ctx context.Context) error {
		send(ctx, duration)
		return nil
	})
	// The step is too short to be sent, but its measurement needs it
	step := trace.Find(t, "vittas_test.send")
	found := testkit.Wait(t, collector, func(_ []testkit.Span, _ []testkit.Log, metrics []testkit.Metric) (found []testkit.Exemplar) {
		for _, metric := range metrics {
			if metric.Name == "email.duration" {
				found = append(found, metric.Exemplars...)
			}
		}
		return found
	})
	for _, exemplar := range found {
		testkit.Equal(t, exemplar, testkit.Exemplar{TraceID: step.TraceID, SpanID: step.ID, Value: 120})
	}
}

func send(ctx context.Context, duration metric.Float64Histogram) {
	defer vittas.Trace(&ctx, nil)()
	duration.Record(ctx, 120)
}

func TestFieldsThatBreakTheirRulesAreNamedWithoutTheirValue(t *testing.T) {
	trace := run(t, func(ctx context.Context) error {
		_ = parse(ctx)
		return nil
	})
	testkit.Equal(t, trace.Find(t, "vittas_test.parse").Attributes["fw.invalid"], "amount: Expected number")
}

func parse(ctx context.Context) (err error) {
	defer vittas.Trace(&ctx, &err)()
	return json.Unmarshal([]byte(`{"amount": "secret"}`), &struct {
		Amount int `json:"amount"`
	}{})
}

func TestALineThatPassesTwoWritersIsSentOnce(t *testing.T) {
	message := "sent once " + testkit.NewTraceID()
	_, _ = vittas.LogWriter(log.Writer()).Write([]byte(message + "\n"))
	log.Print("the end of " + message)
	collector.Logs(t, func(line testkit.Log) bool { return line.Message == "the end of "+message })
	testkit.Equal(t, len(collector.Logs(t, func(line testkit.Log) bool { return line.Message == message })), 1)
}

func TestALineAboutAnErrorHidesTheValuesInIt(t *testing.T) {
	const query = "Failed query: insert into users values ($1)\nparams: ada@example.com"
	logger := slog.New(vittas.LogHandler(slog.NewTextHandler(io.Discard, nil)))
	lineOf := func(write func(id string)) testkit.Log {
		id := testkit.NewTraceID()
		write(id)
		return collector.Logs(t, func(line testkit.Log) bool { return line.Attributes["id"] == id })[0]
	}
	line := lineOf(func(id string) {
		logger.Error(query, "id", id, "reason", query, slog.Group("inside", "list", []string{query}), "at", 7)
	})
	testkit.Equal(t, line.Message, "Failed query: insert into users values ($1)")
	testkit.Equal(t, strings.Contains(fmt.Sprint(line), "ada@"), false)
	testkit.Equal(t, line.Attributes["at"], "7")
	// Also when it is no error, but has one
	line = lineOf(func(id string) { logger.Warn("trying again: "+query, "id", id, "error", errors.New(query)) })
	testkit.Equal(t, strings.Contains(fmt.Sprint(line), "ada@"), false)
	testkit.Equal(t, strings.Contains(line.Attributes["exception.stacktrace"], "vittas_test.go"), true)
	line = lineOf(func(id string) { logger.Error("no mail to ada@example.com", "id", id) })
	testkit.Equal(t, line.Message, "no mail to ?")
	// What the app writes on purpose stays as it is
	line = lineOf(func(id string) { logger.Info("sent to ada@example.com\nparams: none", "id", id) })
	testkit.Equal(t, line.Message, "sent to ada@example.com\nparams: none")
}

func TestOtherServicesHearWhetherTheCallerRecordsTheTrace(t *testing.T) {
	for _, flag := range []string{"00", "01"} {
		id := testkit.NewTraceID()
		sent := map[string]string{}
		headers := map[string]string{"traceparent": "00-" + id + "-00f067aa0ba902b7-" + flag}
		_ = vittas.RunJob(context.Background(), vittas.Job{Name: "receipts", Headers: headers}, func(ctx context.Context) error {
			sent["message"] = vittas.Headers(ctx)["traceparent"]
			request, _ := http.NewRequestWithContext(ctx, http.MethodGet, "http://bank.example", nil)
			response, _ := vittas.Transport(roundTrip(func(request *http.Request) { sent["request"] = request.Header.Get("traceparent") })).RoundTrip(request)
			return response.Body.Close()
		})
		// Vittas gets all of it either way, and it stays one trace
		trace := collector.Trace(t, id)
		testkit.Equal(t, trace.Outline(), "job receipts\n  external GET bank.example")
		testkit.Equal(t, sent["message"], "00-"+id+"-"+trace.Entry().ID+"-"+flag)
		testkit.Equal(t, sent["request"], "00-"+id+"-"+trace.Find(t, "GET bank.example").ID+"-"+flag)
	}
}

type roundTrip func(*http.Request)

func (r roundTrip) RoundTrip(request *http.Request) (*http.Response, error) {
	r(request)
	return &http.Response{StatusCode: http.StatusOK, Body: http.NoBody}, nil
}
