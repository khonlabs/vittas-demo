// Package vitthas sends what happens inside an app to Vitthas. Apps with a web framework start it with the package for that framework,
// such as `vitthasgin.Use(engine)`. This package has what every app can use besides that.
package vitthas

import (
	"context"
	"io"
	"log/slog"
	"net/http"

	"go.opentelemetry.io/otel/metric"

	"github.com/khonlabs/vitthas-demo/sdks/go/internal/core"
)

// Options is what an app can set in code. The variables from the Connect page are enough for most apps.
type Options = core.Options

// Layer is what kind of step a middleware is.
type Layer = core.Layer

// The layers that a middleware can have.
const (
	Middleware = core.Middleware
	Guard      = core.Guard
	Pipe       = core.Pipe
)

// Job says what a background job is and who asked for it.
type Job = core.BackgroundJob

// Start is for an app without a web framework, such as a worker. Calling it again does nothing.
func Start(options ...Options) { core.Start("", options...) }

// Flush sends waiting data now, and waits two seconds at most. Call it before the app exits:
//
//	defer vitthas.Flush()
func Flush() { core.Flush() }

// Trace measures the function that it is in, as the service layer. It takes the place of `ctx`, so that queries
// and other functions show up inside. Without a named error, give it nil.
//
//	func (s *Orders) Find(ctx context.Context, id int) (order *Order, err error) {
//		defer vitthas.Trace(&ctx, &err)()
func Trace(ctx *context.Context, err *error) func() { return core.TraceCaller(ctx, err) }

// RecordError says why a request or job failed, for a handler that answers with an error page by itself.
//
//	vitthas.RecordError(r.Context(), err)
//	http.Error(w, "Could not load the order", http.StatusInternalServerError)
func RecordError(ctx context.Context, err error) { core.RecordError(ctx, err) }

// Go runs work that the request does not wait for. The work shows up in the trace of the request, and goes on when the request ends.
//
//	vitthas.Go(ctx, "send receipt", func(ctx context.Context) { ... })
func Go(ctx context.Context, name string, run func(context.Context)) { core.Go(ctx, name, run) }

// RunJob runs one background job, such as a message of a queue or a run of a schedule. Every run is its own trace,
// unless it has the headers of the request that asked for it.
//
//	err := vitthas.RunJob(ctx, vitthas.Job{Name: "receipts", Headers: message.Headers}, func(ctx context.Context) error { ... })
func RunJob(ctx context.Context, job Job, run func(context.Context) error) error {
	return core.RunJob(ctx, job, run)
}

// Headers gives what a message has to carry so that the job which handles it continues this trace.
func Headers(ctx context.Context) map[string]string { return core.Headers(ctx) }

// Transport measures the requests of an HTTP client. The default client of `net/http` needs no such call. `next` may be nil.
//
//	client := &http.Client{Transport: vitthas.Transport(nil)}
func Transport(next http.RoundTripper) http.RoundTripper { return core.Transport(next) }

// LogHandler sends what a handler of `log/slog` writes. The default logger needs no such call.
func LogHandler(next slog.Handler) slog.Handler { return core.LogHandler(next) }

// LogWriter sends the JSON lines that a logger such as zap, zerolog or logrus writes to `next`.
//
//	logger := zerolog.New(vitthas.LogWriter(os.Stdout))
func LogWriter(next io.Writer) io.Writer { return core.LogWriter(next) }

// Counter counts something that happens in the app.
//
//	var ordersCreated = vitthas.Counter("orders.created", metric.WithDescription("Orders that were paid"))
func Counter(name string, options ...metric.Float64CounterOption) metric.Float64Counter {
	return core.Counter(name, options...)
}

// Histogram measures something whose size matters, such as how long an email takes to send. Vitthas shows its percentiles.
func Histogram(name string, options ...metric.Float64HistogramOption) metric.Float64Histogram {
	return core.Histogram(name, options...)
}

// Gauge reads a value that goes up and down, such as the length of a queue, each time metrics are sent.
func Gauge(name string, read func() float64, options ...metric.Float64ObservableGaugeOption) {
	core.Gauge(name, read, options...)
}
