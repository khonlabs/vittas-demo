// Package beside proves that an app with its own OpenTelemetry sends the same with the SDK as without it, and Vittas gets everything too.
// It has a process of its own, because OpenTelemetry has one place for the setup of an app.
package beside

import (
	"context"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"slices"
	"strings"
	"testing"

	"go.opentelemetry.io/otel"
	"go.opentelemetry.io/otel/attribute"
	"go.opentelemetry.io/otel/metric"
	"go.opentelemetry.io/otel/propagation"
	sdkmetric "go.opentelemetry.io/otel/sdk/metric"
	"go.opentelemetry.io/otel/sdk/metric/metricdata"
	sdktrace "go.opentelemetry.io/otel/sdk/trace"
	"go.opentelemetry.io/otel/sdk/trace/tracetest"
	"go.opentelemetry.io/otel/trace"

	"github.com/khonlabs/vittas-poc/sdks/go/internal/core"
	"github.com/khonlabs/vittas-poc/sdks/go/internal/nethttp"
	"github.com/khonlabs/vittas-poc/sdks/go/internal/testkit"
	"github.com/khonlabs/vittas-poc/sdks/go/vittas"
)

var (
	collector *testkit.Collector
	// What the app sends to its own place
	recorder = tracetest.NewSpanRecorder()
	reader   = sdkmetric.NewManualReader()
	paid     = vittas.Counter("orders.paid")
	took     = vittas.Histogram("orders.duration")
)

func setUpTheApp() {
	otel.SetTracerProvider(sdktrace.NewTracerProvider(sdktrace.WithSpanProcessor(recorder)))
	otel.SetTextMapPropagator(propagation.TraceContext{})
	otel.SetMeterProvider(sdkmetric.NewMeterProvider(sdkmetric.WithReader(reader)))
}

// The app sets itself up after the SDK, and in a second process before it
func TestMain(m *testing.M) {
	collector = testkit.StartCollector()
	if os.Getenv("APP_FIRST") != "" {
		setUpTheApp()
		vittas.Start()
	} else {
		vittas.Start()
		setUpTheApp()
	}
	os.Exit(m.Run())
}

func TestItIsTheSameWhenTheAppIsFirst(t *testing.T) {
	if os.Getenv("APP_FIRST") != "" {
		// This is that process
		return
	}
	child := exec.Command(os.Args[0], "-test.v")
	child.Env = append(os.Environ(), "APP_FIRST=1")
	if output, err := child.CombinedOutput(); err != nil {
		t.Errorf("%v\n%s", err, output)
	}
}

// Like `otelhttp.NewHandler`
func measuredByTheApp(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		ctx := otel.GetTextMapPropagator().Extract(r.Context(), propagation.HeaderCarrier(r.Header))
		ctx, span := otel.Tracer("app").Start(ctx, "server", trace.WithSpanKind(trace.SpanKindServer))
		defer span.End()
		next.ServeHTTP(w, r.WithContext(ctx))
	})
}

// Like `otelhttp.NewTransport`
type clientOfTheApp struct{ next http.RoundTripper }

func (c clientOfTheApp) RoundTrip(r *http.Request) (*http.Response, error) {
	ctx, span := otel.Tracer("app").Start(r.Context(), "client", trace.WithSpanKind(trace.SpanKindClient))
	defer span.End()
	r = r.Clone(ctx)
	otel.GetTextMapPropagator().Inject(ctx, propagation.HeaderCarrier(r.Header))
	return c.next.RoundTrip(r)
}

func withVittas(app http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		ctx, request := core.StartRequest(r.Context(), core.FromHTTP(r))
		nethttp.Serve(ctx, request, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			nethttp.Run(request, core.StepOptions{Name: "handler", Layer: core.Handler}, app, w, r, nil)
		}), w, r, func() string { return "/orders/{id}" })
	})
}

func load(ctx context.Context) (err error) {
	defer vittas.Trace(&ctx, &err)()
	ctx, span := otel.Tracer("app").Start(ctx, "load")
	defer span.End()
	span.SetAttributes(attribute.String("customer", "ada@example.com"))
	took.Record(ctx, 7)
	return check(ctx)
}

func check(ctx context.Context) (err error) {
	defer vittas.Trace(&ctx, &err)()
	trace.SpanFromContext(ctx).AddEvent("checking")
	return errors.New("the stock is empty")
}

func orders(client *http.Client, address string) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		request, _ := http.NewRequestWithContext(r.Context(), http.MethodGet, address, nil)
		response, err := client.Do(request)
		if err == nil {
			_, _ = io.Copy(io.Discard, response.Body)
			response.Body.Close()
		}
		paid.Add(r.Context(), 1)
		if load(r.Context()) != nil {
			w.WriteHeader(http.StatusInternalServerError)
		}
	})
}

// What the app has recorded about its requests, without ids and times
func recorded() (all []string) {
	spans := recorder.Ended()
	names := map[trace.SpanID]string{}
	for _, span := range spans {
		names[span.SpanContext().SpanID()] = span.Name()
	}
	for _, span := range spans {
		parent := names[span.Parent().SpanID()]
		if parent == "" && span.Parent().IsValid() {
			parent = "unknown"
		}
		all = append(all, fmt.Sprintf("%s in %q %v %v %d", span.Name(), parent, span.Attributes(), span.Status().Code, len(span.Events())))
	}
	slices.Sort(all)
	return all
}

// The trace that reached another service, for a request of the app
type bank struct {
	*httptest.Server
	got []string
}

func startBank(t *testing.T) *bank {
	b := &bank{}
	b.Server = httptest.NewServer(http.HandlerFunc(func(_ http.ResponseWriter, r *http.Request) {
		b.got = append(b.got, r.Header.Get("Traceparent"))
	}))
	t.Cleanup(b.Close)
	return b
}

func traceOf(header string) string {
	parts := strings.Split(header, "-")
	if len(parts) != 4 {
		return ""
	}
	return parts[1]
}

func TestAnAppWithItsOwnOpenTelemetrySendsTheSameWithVittas(t *testing.T) {
	bank := startBank(t)
	ask := func(app http.Handler, id string) []string {
		recorder.Reset()
		server := httptest.NewServer(app)
		defer server.Close()
		request, _ := http.NewRequest(http.MethodGet, server.URL+"/orders/7", nil)
		if id != "" {
			request.Header.Set("Traceparent", "00-"+id+"-00f067aa0ba902b7-01")
		}
		response, err := (&http.Client{Transport: &http.Transport{}}).Do(request)
		if err != nil {
			t.Fatal(err)
		}
		response.Body.Close()
		return recorded()
	}
	plain := &http.Client{Transport: clientOfTheApp{&http.Transport{}}}
	for name, client := range map[string]*http.Client{
		"client around ours": {Transport: clientOfTheApp{vittas.Transport(&http.Transport{})}},
		"client inside ours": {Transport: vittas.Transport(clientOfTheApp{&http.Transport{}})},
		"SDK around the app": {Transport: clientOfTheApp{vittas.Transport(&http.Transport{})}},
	} {
		t.Run(name, func(t *testing.T) {
			id := testkit.NewTraceID()
			want := ask(measuredByTheApp(orders(plain, bank.URL)), id)
			app := measuredByTheApp(withVittas(orders(client, bank.URL)))
			if strings.HasPrefix(name, "SDK around") {
				app = withVittas(measuredByTheApp(orders(client, bank.URL)))
			}
			got := ask(app, id)
			testkit.Equal(t, strings.Join(got, "\n"), strings.Join(want, "\n"))
			testkit.Equal(t, len(got), 3)
			// The other service continues the trace of the app, as without the SDK
			client := slices.IndexFunc(recorder.Ended(), func(span sdktrace.ReadOnlySpan) bool { return span.Name() == "client" })
			testkit.Equal(t, strings.Contains(bank.got[len(bank.got)-1], recorder.Ended()[client].SpanContext().SpanID().String()), true)

			sent := collector.Trace(t, id)
			testkit.Equal(t, sent.Outline(), "request GET /orders/{id}\n  handler handler\n    external GET "+strings.TrimPrefix(bank.URL, "http://")+
				"\n    provider beside.load\n      provider beside.check")
			testkit.Equal(t, strings.Join(sent.Exceptions(), "\n"), "beside.check: error: the stock is empty")
			testkit.Equal(t, strings.Contains(fmt.Sprint(sent), "ada@example.com"), false)
		})
	}
	// Without a caller, both start a trace, and neither knows about the other one
	ask(measuredByTheApp(withVittas(orders(plain, bank.URL))), "")
	for _, span := range recorder.Ended() {
		if span.Name() == "server" {
			testkit.Equal(t, span.Parent().IsValid(), false)
		}
	}
}

func TestOneOfTwoTracesIsSentToOtherServices(t *testing.T) {
	bank := startBank(t)
	client := &http.Client{Transport: vittas.Transport(&http.Transport{})}
	var own string
	_ = vittas.RunJob(context.Background(), vittas.Job{Name: "receipts"}, func(ctx context.Context) error {
		own = traceOf(vittas.Headers(ctx)["traceparent"])
		send := func(headers http.Header) {
			request, _ := http.NewRequestWithContext(ctx, http.MethodGet, bank.URL, nil)
			request.Header = headers
			response, err := client.Do(request)
			if err == nil {
				response.Body.Close()
			}
		}
		send(http.Header{})
		// A proxy passes on what its caller sent, which is not of the app
		send(http.Header{"Traceparent": {"00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01"}})
		return nil
	})
	testkit.Equal(t, len(own), 32)
	testkit.Equal(t, traceOf(bank.got[0]), own)
	testkit.Equal(t, traceOf(bank.got[1]), own)
}

func TestOtherServicesHearWhatTheAppDecidedForItsOwnTrace(t *testing.T) {
	bank := startBank(t)
	client := &http.Client{Transport: vittas.Transport(&http.Transport{})}
	never, always := sdktrace.NeverSample(), sdktrace.AlwaysSample()
	for _, each := range []struct {
		app            sdktrace.Sampler
		incoming, want string
	}{
		{never, "", "00"}, {never, "01", "00"}, {always, "", "01"}, {always, "00", "01"},
		// Without a span of the app, the caller decides
		{nil, "", "01"}, {nil, "01", "01"}, {nil, "00", "00"},
	} {
		t.Run(fmt.Sprintf("%v after %q", each.app, each.incoming), func(t *testing.T) {
			id, headers := testkit.NewTraceID(), map[string]string{}
			if each.incoming != "" {
				headers["traceparent"] = "00-" + id + "-00f067aa0ba902b7-" + each.incoming
			}
			_ = vittas.RunJob(context.Background(), vittas.Job{Name: "receipts", Headers: headers}, func(ctx context.Context) error {
				if each.app != nil {
					var span trace.Span
					ctx, span = sdktrace.NewTracerProvider(sdktrace.WithSampler(each.app)).Tracer("app").Start(ctx, "own")
					defer span.End()
				}
				request, _ := http.NewRequestWithContext(ctx, http.MethodGet, bank.URL, nil)
				if response, err := client.Do(request); err == nil {
					response.Body.Close()
				}
				ours, sent := vittas.Headers(ctx)["traceparent"], bank.got[len(bank.got)-1]
				testkit.Equal(t, traceOf(sent), traceOf(ours))
				testkit.Equal(t, sent[len(sent)-3:], "-"+each.want)
				testkit.Equal(t, ours[len(ours)-3:], "-"+each.want)
				return nil
			})
		})
	}
}

// Both services have the same setup, and the app does not measure the client between them
func TestAnAppThatRecordsNothingStaysThatWayInTheNextService(t *testing.T) {
	own := tracetest.NewSpanRecorder()
	provider := sdktrace.NewTracerProvider(sdktrace.WithSpanProcessor(own),
		sdktrace.WithSampler(sdktrace.ParentBased(sdktrace.TraceIDRatioBased(0))))
	measured := func(next http.HandlerFunc) *httptest.Server {
		inside := withVittas(next)
		server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			ctx := propagation.TraceContext{}.Extract(r.Context(), propagation.HeaderCarrier(r.Header))
			ctx, span := provider.Tracer("app").Start(ctx, "server", trace.WithSpanKind(trace.SpanKindServer))
			defer span.End()
			inside.ServeHTTP(w, r.WithContext(ctx))
		}))
		t.Cleanup(server.Close)
		return server
	}
	health := measured(func(http.ResponseWriter, *http.Request) {})
	client := &http.Client{Transport: vittas.Transport(&http.Transport{})}
	var traces []string
	dashboard := measured(func(_ http.ResponseWriter, r *http.Request) {
		traces = append(traces, traceOf(vittas.Headers(r.Context())["traceparent"]))
		request, _ := http.NewRequestWithContext(r.Context(), http.MethodGet, health.URL, nil)
		if response, err := client.Do(request); err == nil {
			response.Body.Close()
		}
	})
	for range 20 {
		response, err := (&http.Client{Transport: &http.Transport{}}).Get(dashboard.URL)
		if err != nil {
			t.Fatal(err)
		}
		response.Body.Close()
	}
	testkit.Equal(t, len(own.Ended()), 0)
	testkit.Equal(t, len(traces), 20)
	for _, id := range traces {
		requests := testkit.Wait(t, collector, func(spans []testkit.Span, _ []testkit.Log, _ []testkit.Metric) (found []testkit.Span) {
			for _, span := range spans {
				if span.TraceID == id && span.Layer() == "request" {
					found = append(found, span)
				}
			}
			if len(found) < 2 {
				return nil
			}
			return found
		})
		testkit.Equal(t, len(requests), 2)
	}
}

func TestTheMetricsAndTheLogOfTheAppStayApart(t *testing.T) {
	id := testkit.NewTraceID()
	job := vittas.Job{Name: "receipts", Headers: map[string]string{"traceparent": "00-" + id + "-00f067aa0ba902b7-01"}}
	logger := vittas.LogWriter(io.Discard)
	var step trace.SpanContext
	_ = vittas.RunJob(context.Background(), job, func(ctx context.Context) error {
		ctx, span := otel.Tracer("app").Start(ctx, "own")
		defer span.End()
		step = span.SpanContext()
		counter, _ := otel.Meter("app").Int64Counter("own.metric")
		counter.Add(ctx, 1, metric.WithAttributes())
		took.Record(ctx, 7)
		_, _ = logger.Write([]byte(`{"level":"info","msg":"sent ` + id + `"}` + "\n"))
		return nil
	})
	var values metricdata.ResourceMetrics
	if err := reader.Collect(context.Background(), &values); err != nil {
		t.Fatal(err)
	}
	for _, scope := range values.ScopeMetrics {
		testkit.Equal(t, scope.Scope.Name, "app")
	}
	line := collector.Logs(t, func(line testkit.Log) bool { return line.Message == "sent "+id })[0]
	testkit.Equal(t, line.TraceID, id)
	testkit.Equal(t, line.SpanID != step.SpanID().String(), true)
	vittas.Flush()
	for _, each := range collector.Metrics(t, "orders.duration") {
		for _, exemplar := range each.Exemplars {
			testkit.Equal(t, exemplar.TraceID != step.TraceID().String(), true)
		}
	}
}
