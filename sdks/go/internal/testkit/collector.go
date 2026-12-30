// Package testkit has what the tests of every module need. Apps never import it.
package testkit

import (
	"compress/gzip"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	collectorlogs "go.opentelemetry.io/proto/otlp/collector/logs/v1"
	collectormetrics "go.opentelemetry.io/proto/otlp/collector/metrics/v1"
	collectortrace "go.opentelemetry.io/proto/otlp/collector/trace/v1"
	common "go.opentelemetry.io/proto/otlp/common/v1"
	metrics "go.opentelemetry.io/proto/otlp/metrics/v1"
	tracepb "go.opentelemetry.io/proto/otlp/trace/v1"
	"google.golang.org/protobuf/proto"

	"github.com/khonlabs/vittas-poc/sdks/go/internal/core"
)

const apiKey = "test-key"

// Attributes has every value as text.
type Attributes map[string]string

// Span is a span as the receiver gets it.
type Span struct {
	TraceID, ID, ParentID string
	Name                  string
	Kind                  tracepb.Span_SpanKind
	Start, End            time.Time
	Failed                bool
	Message               string // what the span says about its failure
	Attributes            Attributes
	Exceptions            []Attributes
	Resource              Attributes
}

// Layer is the kind of step.
func (s Span) Layer() string { return s.Attributes["fw.layer"] }

func (s Span) isEntry() bool {
	// An app can send a request to itself, and that one ends before the one around it
	isInside := s.ParentID != "" && s.ParentID != callerID
	return s.Layer() == "request" && s.Attributes["fw.native"] == "HTTP request" && !isInside || s.Layer() == "job"
}

// Log is one line of a log.
type Log struct {
	TraceID, SpanID, Level, Message, Logger string
	Attributes                              Attributes
}

// Metric is one point of a metric. For a histogram, the value is how many values it has.
type Metric struct {
	Name, Unit string
	Value      float64
	Attributes Attributes
	// Exemplars are single values with the step that measured them.
	Exemplars []Exemplar
}

// Exemplar is one value that a metric was made of.
type Exemplar struct {
	TraceID, SpanID string
	Value           float64
}

// Collector is a receiver inside the test process. It answers 401 for a wrong key, like the real one.
type Collector struct {
	URL string

	mutex   sync.Mutex
	spans   []Span
	logs    []Log
	metrics []Metric
}

// StartCollector starts a receiver and sets the variables that the Connect page tells people to set.
func StartCollector() *Collector {
	collector := &Collector{}
	server := httptest.NewServer(collector)
	collector.URL = server.URL
	for name, value := range map[string]string{
		"OTEL_SERVICE_NAME":           "orders",
		"OTEL_EXPORTER_OTLP_ENDPOINT": server.URL,
		"OTEL_EXPORTER_OTLP_HEADERS":  core.APIKeyHeader + "=" + apiKey,
		"OTEL_RESOURCE_ATTRIBUTES":    "deployment.environment.name=test,service.version=1.2.0",
	} {
		os.Setenv(name, value)
	}
	return collector
}

func (c *Collector) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	if r.Header.Get(core.APIKeyHeader) != apiKey {
		w.WriteHeader(http.StatusUnauthorized)
		return
	}
	body, err := readBody(r)
	if err != nil {
		w.WriteHeader(http.StatusBadRequest)
		return
	}
	c.mutex.Lock()
	defer c.mutex.Unlock()
	switch r.URL.Path {
	case "/v1/traces":
		c.readSpans(body)
	case "/v1/logs":
		c.readLogs(body)
	case "/v1/metrics":
		c.readMetrics(body)
	}
}

func readBody(r *http.Request) ([]byte, error) {
	if r.Header.Get("Content-Encoding") != "gzip" {
		return io.ReadAll(r.Body)
	}
	reader, err := gzip.NewReader(r.Body)
	if err != nil {
		return nil, err
	}
	return io.ReadAll(reader)
}

func read(attributes []*common.KeyValue) Attributes {
	values := Attributes{}
	for _, attribute := range attributes {
		values[attribute.Key] = text(attribute.Value)
	}
	return values
}

func text(value *common.AnyValue) string {
	if text, ok := value.GetValue().(*common.AnyValue_StringValue); ok {
		return text.StringValue
	}
	_, after, _ := strings.Cut(value.String(), ":")
	return after
}

func hex(id []byte) string {
	const digits = "0123456789abcdef"
	var text strings.Builder
	for _, part := range id {
		text.WriteByte(digits[part>>4])
		text.WriteByte(digits[part&15])
	}
	return text.String()
}

func (c *Collector) readSpans(body []byte) {
	var request collectortrace.ExportTraceServiceRequest
	must(proto.Unmarshal(body, &request))
	for _, from := range request.ResourceSpans {
		resource := read(from.Resource.Attributes)
		for _, scope := range from.ScopeSpans {
			for _, span := range scope.Spans {
				received := Span{
					TraceID: hex(span.TraceId), ID: hex(span.SpanId), ParentID: hex(span.ParentSpanId),
					Name: span.Name, Kind: span.Kind,
					Start: time.Unix(0, int64(span.StartTimeUnixNano)), End: time.Unix(0, int64(span.EndTimeUnixNano)),
					Failed:     span.Status.GetCode() == tracepb.Status_STATUS_CODE_ERROR,
					Message:    span.Status.GetMessage(),
					Attributes: read(span.Attributes), Resource: resource,
				}
				for _, event := range span.Events {
					if event.Name == "exception" {
						received.Exceptions = append(received.Exceptions, read(event.Attributes))
					}
				}
				c.spans = append(c.spans, received)
			}
		}
	}
}

func (c *Collector) readLogs(body []byte) {
	var request collectorlogs.ExportLogsServiceRequest
	must(proto.Unmarshal(body, &request))
	for _, from := range request.ResourceLogs {
		for _, scope := range from.ScopeLogs {
			for _, line := range scope.LogRecords {
				c.logs = append(c.logs, Log{TraceID: hex(line.TraceId), SpanID: hex(line.SpanId), Level: line.SeverityText,
					Message: line.Body.GetStringValue(), Logger: scope.Scope.GetName(), Attributes: read(line.Attributes)})
			}
		}
	}
}

func (c *Collector) readMetrics(body []byte) {
	var request collectormetrics.ExportMetricsServiceRequest
	must(proto.Unmarshal(body, &request))
	for _, from := range request.ResourceMetrics {
		for _, scope := range from.ScopeMetrics {
			for _, metric := range scope.Metrics {
				c.readMetric(metric)
			}
		}
	}
}

func (c *Collector) readMetric(metric *metrics.Metric) {
	points := slices.Concat(metric.GetGauge().GetDataPoints(), metric.GetSum().GetDataPoints())
	for _, point := range points {
		c.metrics = append(c.metrics, Metric{metric.Name, metric.Unit, point.GetAsDouble() + float64(point.GetAsInt()),
			read(point.Attributes), readExemplars(point.Exemplars)})
	}
	for _, point := range metric.GetHistogram().GetDataPoints() {
		c.metrics = append(c.metrics, Metric{metric.Name, metric.Unit, float64(point.Count),
			read(point.Attributes), readExemplars(point.Exemplars)})
	}
}

func readExemplars(sent []*metrics.Exemplar) (exemplars []Exemplar) {
	for _, one := range sent {
		exemplars = append(exemplars, Exemplar{hex(one.TraceId), hex(one.SpanId), one.GetAsDouble() + float64(one.GetAsInt())})
	}
	return exemplars
}

func must(err error) {
	if err != nil {
		panic(err)
	}
}

// Wait gives what `find` picks, once there is something. Everything that waits is sent first.
func Wait[T any](t *testing.T, c *Collector, find func(spans []Span, logs []Log, metrics []Metric) []T) []T {
	t.Helper()
	for deadline := time.Now().Add(10 * time.Second); time.Now().Before(deadline); time.Sleep(5 * time.Millisecond) {
		core.Flush()
		c.mutex.Lock()
		found := find(c.spans, c.logs, c.metrics)
		c.mutex.Unlock()
		if len(found) > 0 {
			return found
		}
	}
	t.Fatal("The expected data never arrived")
	return nil
}

// Trace gives all spans of a trace, once the request or job itself has ended.
func (c *Collector) Trace(t *testing.T, id string) Trace {
	t.Helper()
	return Wait(t, c, func(spans []Span, _ []Log, _ []Metric) (trace []Span) {
		isDone := false
		for _, span := range spans {
			if span.TraceID == id {
				trace = append(trace, span)
				isDone = isDone || span.isEntry()
			}
		}
		if !isDone {
			return nil
		}
		return trace
	})
}

// Step gives a step that can end after its request.
func (c *Collector) Step(t *testing.T, traceID, name string) Span {
	t.Helper()
	return Wait(t, c, func(spans []Span, _ []Log, _ []Metric) (found []Span) {
		for _, span := range spans {
			if span.TraceID == traceID && span.Name == name {
				found = append(found, span)
			}
		}
		return found
	})[0]
}

// Logs gives the lines that `matches` picks.
func (c *Collector) Logs(t *testing.T, matches func(Log) bool) []Log {
	t.Helper()
	return Wait(t, c, func(_ []Span, logs []Log, _ []Metric) (found []Log) {
		for _, line := range logs {
			if matches(line) {
				found = append(found, line)
			}
		}
		return found
	})
}

// Metrics gives the points of a metric.
func (c *Collector) Metrics(t *testing.T, name string) []Metric {
	t.Helper()
	return Wait(t, c, func(_ []Span, _ []Log, metrics []Metric) (found []Metric) {
		for _, metric := range metrics {
			if metric.Name == name {
				found = append(found, metric)
			}
		}
		return found
	})
}

// Trace is all spans of one request or job.
type Trace []Span

// Outline shows order and nesting at a glance, with `layer name` on each line.
func (trace Trace) Outline() string {
	known := map[string]bool{}
	for _, span := range trace {
		known[span.ID] = true
	}
	children := map[string][]Span{}
	for _, span := range trace {
		parent := span.ParentID
		if !known[parent] {
			parent = ""
		}
		children[parent] = append(children[parent], span)
	}
	var lines []string
	var write func(parent, indent string)
	write = func(parent, indent string) {
		spans := children[parent]
		slices.SortStableFunc(spans, func(a, b Span) int { return a.Start.Compare(b.Start) })
		for _, span := range spans {
			lines = append(lines, indent+strings.TrimSpace(span.Layer()+" "+span.Name))
			write(span.ID, indent+"  ")
		}
	}
	write("", "")
	return strings.Join(lines, "\n")
}

// Find gives the first span with this name.
func (trace Trace) Find(t *testing.T, name string) Span {
	t.Helper()
	for _, span := range trace {
		if span.Name == name {
			return span
		}
	}
	t.Fatalf("no span is called %q in\n%s", name, trace.Outline())
	return Span{}
}

// Entry gives the request or job itself.
func (trace Trace) Entry() Span {
	return trace[slices.IndexFunc(trace, Span.isEntry)]
}

// Exceptions gives every error of the trace, as `span: type: message`.
func (trace Trace) Exceptions() (all []string) {
	for _, span := range trace {
		for _, exception := range span.Exceptions {
			all = append(all, span.Name+": "+exception["exception.type"]+": "+exception["exception.message"])
		}
	}
	return all
}
