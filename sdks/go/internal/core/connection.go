package core

import (
	"bytes"
	"compress/gzip"
	"context"
	"fmt"
	"io"
	"net/http"
	"sync"

	sdklog "go.opentelemetry.io/otel/sdk/log"
	sdkmetric "go.opentelemetry.io/otel/sdk/metric"
	"go.opentelemetry.io/otel/sdk/metric/metricdata"
	sdktrace "go.opentelemetry.io/otel/sdk/trace"
)

// `everything` means the other kinds of data cannot get through either, so there is no point in saying it three times
type problem struct {
	message    string
	everything bool
}

// Sending to one receiver. Reports when it starts to fail and when it works again, not on every batch,
// which would bury the app's own log.
type connection struct {
	target string

	mutex    sync.Mutex
	problems map[signal]problem
}

func newConnection(target string) *connection {
	return &connection{target: target, problems: map[signal]problem{}}
}

func (c *connection) explain(signal signal, status int) problem {
	switch {
	case status == 0:
		return problem{everything: true, message: fmt.Sprintf(
			"Cannot send data to %s. Check that Vittas is running and the address is right. Your app keeps working as usual.", c.target)}
	case status == http.StatusUnauthorized || status == http.StatusForbidden:
		return problem{everything: true,
			message: "The API key is wrong or has been revoked. Find the key on your project's Connect page."}
	default:
		return problem{everything: status >= 500,
			message: fmt.Sprintf("%s answered HTTP %d instead of accepting %s", c.target, status, signal)}
	}
}

func (c *connection) isFailing(signal signal) bool {
	c.mutex.Lock()
	defer c.mutex.Unlock()
	return c.isKnown(signal)
}

func (c *connection) isKnown(signal signal) bool {
	if _, known := c.problems[signal]; known {
		return true
	}
	for _, problem := range c.problems {
		if problem.everything {
			return true
		}
	}
	return false
}

func (c *connection) report(signal signal, err error, status int) {
	c.mutex.Lock()
	defer c.mutex.Unlock()
	wasFailing := c.isKnown(signal)
	if err != nil {
		problem := c.explain(signal, status)
		c.problems[signal] = problem
		if !wasFailing {
			Warn("%s", problem.message)
		}
		return
	}
	for failing, problem := range c.problems {
		if failing == signal || problem.everything {
			delete(c.problems, failing)
		}
	}
	if wasFailing && len(c.problems) == 0 {
		Warn("Sending data works again")
	}
}

// One kind of data on its way to the receiver. The exporters say only in words what went wrong, so the status is read here.
type route struct {
	signal     signal
	connection *connection
	// The app can replace the default one, which would then see what the SDK sends
	transport http.RoundTripper
	status    int
}

func (r *route) RoundTrip(request *http.Request) (*http.Response, error) {
	r.status = 0
	compressed, err := compress(request)
	if err != nil {
		return nil, err
	}
	response, err := r.transport.RoundTrip(compressed)
	if err == nil {
		r.status = response.StatusCode
		if r.status == http.StatusNotFound {
			// Some proxies, such as Traefik, answer this while the service behind them restarts. The exporters try again after a 503.
			response.StatusCode = http.StatusServiceUnavailable
		}
	}
	return response, err
}

var compressors = sync.Pool{New: func() any {
	writer, _ := gzip.NewWriterLevel(nil, gzip.BestSpeed)
	return writer
}}

// The exporters can compress too, but only so well that it is most of the work of sending
func compress(request *http.Request) (*http.Request, error) {
	defer request.Body.Close()
	var body bytes.Buffer
	writer := compressors.Get().(*gzip.Writer)
	defer compressors.Put(writer)
	writer.Reset(&body)
	if _, err := io.Copy(writer, request.Body); err != nil {
		return nil, err
	}
	if err := writer.Close(); err != nil {
		return nil, err
	}
	compressed := request.Clone(request.Context())
	compressed.Header.Set("Content-Encoding", "gzip")
	compressed.ContentLength = int64(body.Len())
	compressed.Body, compressed.GetBody = io.NopCloser(&body), nil
	return compressed, nil
}

// The error goes no further, because OpenTelemetry would print each one. Every kind of data is sent by one goroutine.
func (r *route) send(work func() error) error {
	r.connection.report(r.signal, work(), r.status)
	return nil
}

type spanExporter struct {
	sdktrace.SpanExporter
	route *route
}

func (e spanExporter) ExportSpans(ctx context.Context, spans []sdktrace.ReadOnlySpan) error {
	return e.route.send(func() error { return e.SpanExporter.ExportSpans(ctx, spans) })
}

type logExporter struct {
	sdklog.Exporter
	route *route
}

func (e logExporter) Export(ctx context.Context, lines []sdklog.Record) error {
	return e.route.send(func() error { return e.Exporter.Export(ctx, lines) })
}

type metricExporter struct {
	sdkmetric.Exporter
	route *route
}

func (e metricExporter) Export(ctx context.Context, values *metricdata.ResourceMetrics) error {
	return e.route.send(func() error { return e.Exporter.Export(ctx, values) })
}
