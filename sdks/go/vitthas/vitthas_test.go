package vitthas_test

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
	"runtime/pprof"
	"strconv"
	"strings"
	"testing"
	"time"

	"go.opentelemetry.io/otel"
	"go.opentelemetry.io/otel/attribute"
	"go.opentelemetry.io/otel/metric"
	"go.opentelemetry.io/otel/trace"

	"github.com/khonlabs/vitthas-demo/sdks/go/internal/testkit"
	"github.com/khonlabs/vitthas-demo/sdks/go/vitthas"
)

var (
	collector *testkit.Collector
	// Made before the SDK has started, as a variable of a package is
	ordersCreated = vitthas.Counter("orders.created", metric.WithUnit("{order}"))
	printed       strings.Builder
)

func TestMain(m *testing.M) {
	if os.Getenv("CRASH") != "" {
		crash()
	}
	collector = testkit.StartCollector()
	log.SetOutput(&printed)
	vitthas.Start()
	vitthas.Start()
	os.Exit(m.Run())
}

// Runs a job and gives the trace that it made
func run(t *testing.T, work func(context.Context) error) testkit.Trace {
	t.Helper()
	id := testkit.NewTraceID()
	headers := map[string]string{"traceparent": "00-" + id + "-00f067aa0ba902b7-01"}
	_ = vitthas.RunJob(context.Background(), vitthas.Job{Name: "receipts", Headers: headers}, work)
	return collector.Trace(t, id)
}

type OrderMissing struct{ ID int }

func (e *OrderMissing) Error() string { return fmt.Sprintf("order %d is missing", e.ID) }

type Orders struct{}

func (o *Orders) Find(ctx context.Context, id int) (err error) {
	defer vitthas.Trace(&ctx, &err)()
	time.Sleep(2 * time.Millisecond)
	return load(ctx, id)
}

func load(ctx context.Context, id int) (err error) {
	defer vitthas.Trace(&ctx, &err)()
	if id == 404 {
		return fmt.Errorf("load order: %w", &OrderMissing{id})
	}
	return nil
}

func TestStepsThatDidNothingAreLeftOut(t *testing.T) {
	trace := run(t, func(ctx context.Context) error { return new(Orders).Find(ctx, 1) })
	testkit.Equal(t, trace.Outline(), "job receipts\n  provider vitthas_test.Orders.Find")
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
	testkit.Equal(t, trace.Outline(), "job receipts\n  provider vitthas_test.Orders.Find\n    provider vitthas_test.load")
	testkit.Equal(t, strings.Join(trace.Exceptions(), "\n"),
		"vitthas_test.load: vitthas_test.OrderMissing: load order: order 404 is missing")
	for _, span := range trace {
		testkit.Equal(t, span.Failed, true)
		testkit.Equal(t, span.Attributes["error.type"], "vitthas_test.OrderMissing")
	}
	stack := strings.Split(trace.Find(t, "vitthas_test.load").Exceptions[0]["exception.stacktrace"], "\n")
	testkit.Equal(t, stack[0], "vitthas_test.OrderMissing: load order: order 404 is missing")
	testkit.Equal(t, strings.HasSuffix(stack[1], "vitthas_test.load(...)"), true)
	testkit.Equal(t, strings.HasSuffix(stack[3], "vitthas_test.(*Orders).Find(...)"), true)
	if strings.Contains(strings.Join(stack, "\n"), "internal/core") {
		t.Errorf("the stack shows the SDK\n%s", strings.Join(stack, "\n"))
	}
}

func TestAnErrorThatTheAppDealtWithIsNotAFailure(t *testing.T) {
	trace := run(t, func(ctx context.Context) error {
		_ = new(Orders).Find(ctx, 404)
		return nil
	})
	span := trace.Find(t, "vitthas_test.load")
	testkit.Equal(t, span.Failed, false)
	testkit.Equal(t, span.Attributes["error.type"], "vitthas_test.OrderMissing")
	testkit.Equal(t, len(trace.Exceptions()), 0)
}

func TestAPanicGoesOnAndIsRecordedWhereItHappened(t *testing.T) {
	id := testkit.NewTraceID()
	job := vitthas.Job{Name: "receipts", Headers: map[string]string{"traceparent": "00-" + id + "-00f067aa0ba902b7-01"}}
	func() {
		defer func() { testkit.Equal(t, fmt.Sprint(recover()), "runtime error: index out of range [3] with length 0") }()
		_ = vitthas.RunJob(context.Background(), job, func(ctx context.Context) error { return pick(ctx, nil, 3) })
	}()
	trace := collector.Trace(t, id)
	testkit.Equal(t, strings.Join(trace.Exceptions(), "\n"),
		"vitthas_test.pick: runtime.Error: runtime error: index out of range [3] with length 0")
	stack := trace.Find(t, "vitthas_test.pick").Exceptions[0]["exception.stacktrace"]
	testkit.Equal(t, strings.HasSuffix(strings.Split(stack, "\n")[1], "vitthas_test.pick(...)"), true)
}

func pick(ctx context.Context, items []int, index int) error {
	defer vitthas.Trace(&ctx, nil)()
	_ = items[index]
	return nil
}

func TestReportedErrorsCountAlthoughTheFunctionReturnsNone(t *testing.T) {
	trace := run(t, func(ctx context.Context) error {
		vitthas.RecordError(ctx, errors.New("the printer is on fire, password=hunter2"))
		return nil
	})
	testkit.Equal(t, strings.Join(trace.Exceptions(), "\n"), "receipts: error: the printer is on fire, password=[Redacted]")
}

func TestJobsThatWaitedTooLongGetTheirOwnTrace(t *testing.T) {
	var headers map[string]string
	trace := run(t, func(ctx context.Context) error {
		headers = vitthas.Headers(ctx)
		return nil
	})
	headers["vitthas-sent-at"] = strconv.FormatInt(time.Now().Add(-2*time.Minute).UnixMilli(), 10)
	job := vitthas.Job{Name: "late", Headers: headers}
	_ = vitthas.RunJob(context.Background(), job, func(ctx context.Context) error {
		own := vitthas.Headers(ctx)["traceparent"]
		testkit.Equal(t, strings.Contains(headers["traceparent"], trace[0].TraceID), true)
		testkit.Equal(t, strings.Contains(own, trace[0].TraceID), false)
		return nil
	})
}

func TestWorkInTheBackgroundStaysInTheTrace(t *testing.T) {
	done := make(chan struct{})
	trace := run(t, func(ctx context.Context) error {
		ctx, cancel := context.WithCancel(ctx)
		vitthas.Go(ctx, "send email", func(ctx context.Context) {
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
	testkit.Equal(t, trace.Outline(), "job receipts\n  provider vitthas_test.outer\n    own step")
	testkit.Equal(t, trace.Find(t, "own step").Attributes["order.id"], "7")
}

func outer(ctx context.Context) error {
	defer vitthas.Trace(&ctx, nil)()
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

func TestARequestThatGotNoAnswerFails(t *testing.T) {
	trace := run(t, func(ctx context.Context) error {
		request, _ := http.NewRequestWithContext(ctx, http.MethodGet, "http://127.0.0.1:1/orders?key=secret", nil)
		_, err := (&http.Client{Transport: vitthas.Transport(nil)}).Do(request)
		return err
	})
	testkit.Equal(t, strings.Join(trace.Exceptions(), "\n"),
		"GET 127.0.0.1:1/orders: syscall.Errno: dial tcp 127.0.0.1:1: connect: connection refused")
	if text := fmt.Sprint(trace); strings.Contains(text, "secret") {
		t.Errorf("the key was sent\n%s", text)
	}
}

func TestLinesOfTheLogBelongToTheirStep(t *testing.T) {
	trace := run(t, write)
	step := trace.Find(t, "vitthas_test.write")
	lines := collector.Logs(t, func(line testkit.Log) bool { return line.TraceID == step.TraceID })
	testkit.Equal(t, len(lines), 1)
	line := lines[0]
	testkit.Equal(t, line.SpanID, step.ID)
	testkit.Equal(t, line.Level, "error")
	testkit.Equal(t, line.Message, "could not pay")
	testkit.Equal(t, line.Attributes["order.id"], "7")
	testkit.Equal(t, line.Attributes["order.password"], "[Redacted]")
	testkit.Equal(t, line.Attributes["exception.type"], "vitthas_test.OrderMissing")
	testkit.Equal(t, strings.Contains(line.Attributes["user"], "hunter2"), false)
	testkit.Equal(t, strings.Contains(line.Attributes["user"], "Ada"), true)
	if output := printed.String(); !strings.Contains(output, " ERROR could not pay user=") ||
		!strings.Contains(output, " order.id=7 order.password=1234 order.reason=\"order 7 is missing\"\n") {
		t.Errorf("the app printed something else\n%s", output)
	}
}

func write(ctx context.Context) error {
	defer vitthas.Trace(&ctx, nil)()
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
	testkit.Equal(t, trace.Outline(), "job receipts\n  provider vitthas_test.pay\n    external "+name)
	log.Print("after the job " + trace[0].TraceID)
	line := collector.Logs(t, func(line testkit.Log) bool { return line.Message == "after the job "+trace[0].TraceID })[0]
	testkit.Equal(t, line.TraceID, "")
	job, pay := trace.Find(t, "receipts"), trace.Find(t, "vitthas_test.pay")
	for message, step := range map[string]string{
		"in the job": job.ID, "in the service": pay.ID, "on another goroutine": job.ID, "after labels of the app": job.ID,
	} {
		line := collector.Logs(t, func(line testkit.Log) bool { return line.Message == message && line.TraceID == job.TraceID })[0]
		testkit.Equal(t, line.SpanID, step)
	}
}

func pay(ctx context.Context, address string) {
	defer vitthas.Trace(&ctx, nil)()
	log.Print("in the service")
	response, err := http.Get(address)
	if err == nil {
		_ = response.Body.Close()
	}
}

func TestThePackageLogIsSentToo(t *testing.T) {
	log.Print("connected to postgres://app:s3cret@db/shop")
	line := collector.Logs(t, func(line testkit.Log) bool { return strings.HasPrefix(line.Message, "connected") })[0]
	testkit.Equal(t, line.Message, "connected to postgres://app:[Redacted]@db/shop")
	testkit.Equal(t, line.Logger, "log")
	testkit.Equal(t, line.Level, "info")
	testkit.Equal(t, strings.HasSuffix(printed.String(), " connected to postgres://app:s3cret@db/shop\n"), true)
}

func TestJSONLinesOfOtherLoggersAreRead(t *testing.T) {
	var output strings.Builder
	text := `{"level":"warn","logger":"payments","msg":"slow bank","took":12.5,"token":"abc","error":"timeout"}` + "\n"
	_, _ = vitthas.LogWriter(&output).Write([]byte(text))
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
	vitthas.Gauge("queue.length", func() float64 { return 4 })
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
	duration := vitthas.Histogram("email.duration", metric.WithUnit("ms"))
	duration.Record(context.Background(), 5000)
	trace := run(t, func(ctx context.Context) error {
		send(ctx, duration)
		return nil
	})
	// The step is too short to be sent, but its measurement needs it
	step := trace.Find(t, "vitthas_test.send")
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
	defer vitthas.Trace(&ctx, nil)()
	duration.Record(ctx, 120)
}

func TestFieldsThatBreakTheirRulesAreNamedWithoutTheirValue(t *testing.T) {
	trace := run(t, func(ctx context.Context) error {
		_ = parse(ctx)
		return nil
	})
	testkit.Equal(t, trace.Find(t, "vitthas_test.parse").Attributes["fw.invalid"], "amount: Expected number")
}

func parse(ctx context.Context) (err error) {
	defer vitthas.Trace(&ctx, &err)()
	return json.Unmarshal([]byte(`{"amount": "secret"}`), &struct {
		Amount int `json:"amount"`
	}{})
}
