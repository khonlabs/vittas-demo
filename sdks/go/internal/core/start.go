package core

import (
	"context"
	"fmt"
	"net/http"
	"net/url"
	"os"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"go.opentelemetry.io/otel"
	"go.opentelemetry.io/otel/exporters/otlp/otlplog/otlploghttp"
	"go.opentelemetry.io/otel/exporters/otlp/otlpmetric/otlpmetrichttp"
	"go.opentelemetry.io/otel/exporters/otlp/otlptrace/otlptracehttp"
	sdklog "go.opentelemetry.io/otel/sdk/log"
	sdkmetric "go.opentelemetry.io/otel/sdk/metric"
	"go.opentelemetry.io/otel/sdk/metric/exemplar"
	"go.opentelemetry.io/otel/sdk/resource"
	sdktrace "go.opentelemetry.io/otel/sdk/trace"
	"go.opentelemetry.io/otel/trace"
)

const (
	// The first trace should show up as soon as the user tries a request
	batchInterval = time.Second
	// Often enough to see a short peak, and rare enough to cost nothing
	metricsInterval = 30 * time.Second
	// How much longer the app may take to exit in order to send the last data
	exitTimeout = 2 * time.Second
	// Longer text is a payload that slipped in, not a description of the problem
	maxValueLength = 16_384
)

type destination struct {
	connection *connection
	resource   *resource.Resource
	options    Options
	env        environment
	headers    map[string]string
}

// One kind of data, and how to send what is waiting of it
type outlet struct {
	outbox *outbox
	// What waits for a full batch. Metrics have none.
	queue *queue
	// Has the exporter write what is still waiting for a full batch
	pack func(context.Context) error
}

func (d *destination) outboxOf(signal signal) (string, *outbox, *http.Client, error) {
	endpoint, err := d.options.endpointOf(signal, d.env)
	// A copy, because the app can change the default one, and what it does to requests is not meant for these
	transport := &http.Transport{Proxy: http.ProxyFromEnvironment, MaxIdleConnsPerHost: 1, IdleConnTimeout: 90 * time.Second}
	outbox := newOutbox(signal, d.connection, transport)
	return endpoint, outbox, &http.Client{Transport: outbox}, err
}

func (d *destination) sendTraces() (sending outlet, provider *sdktrace.TracerProvider, batches sdktrace.SpanProcessor, err error) {
	endpoint, outbox, client, err := d.outboxOf(forTraces)
	if err != nil {
		return
	}
	exporter, err := otlptracehttp.New(context.Background(),
		otlptracehttp.WithEndpointURL(endpoint), otlptracehttp.WithHeaders(d.headers), otlptracehttp.WithHTTPClient(client),
		// The outbox does it, also when a variable of the app asks for it. Vittas can't read what was compressed twice.
		otlptracehttp.WithCompression(otlptracehttp.NoCompression))
	if err != nil {
		return
	}
	limits := sdktrace.NewSpanLimits()
	limits.AttributeValueLengthLimit = maxValueLength
	queue := &queue{signal: forTraces, connection: d.connection}
	batches = spanQueue{sdktrace.NewBatchSpanProcessor(spanExporter{exporter, queue, outbox},
		sdktrace.WithBatchTimeout(batchInterval), sdktrace.WithMaxQueueSize(maxQueueOfEntries),
		sdktrace.WithMaxExportBatchSize(maxBatch)), queue}
	provider = sdktrace.NewTracerProvider(
		// The receiver decides which traces to keep, so the stats count every request
		sdktrace.WithSampler(sdktrace.AlwaysSample()),
		sdktrace.WithResource(d.resource),
		sdktrace.WithRawSpanLimits(limits),
		sdktrace.WithSpanProcessor(cleaner{batches}),
	)
	return outlet{outbox, queue, provider.ForceFlush}, provider, batches, nil
}

func (d *destination) sendLogs() (outlet, error) {
	endpoint, outbox, client, err := d.outboxOf(forLogs)
	if err != nil {
		return outlet{}, err
	}
	exporter, err := otlploghttp.New(context.Background(),
		otlploghttp.WithEndpointURL(endpoint), otlploghttp.WithHeaders(d.headers), otlploghttp.WithHTTPClient(client),
		otlploghttp.WithCompression(otlploghttp.NoCompression))
	if err != nil {
		return outlet{}, err
	}
	queue := &queue{signal: forLogs, connection: d.connection}
	batches := logQueue{sdklog.NewBatchProcessor(logExporter{exporter, queue, outbox},
		sdklog.WithExportInterval(batchInterval), sdklog.WithMaxQueueSize(maxQueue),
		sdklog.WithExportMaxBatchSize(maxBatch)), queue}
	provider := sdklog.NewLoggerProvider(sdklog.WithResource(d.resource),
		// The cleaner makes them shorter, after it looked for secrets
		sdklog.WithAttributeValueLengthLimit(2*maxValueLength), sdklog.WithProcessor(logCleaner{batches}))
	otel.SetLoggerProvider(provider)
	return outlet{outbox, queue, provider.ForceFlush}, nil
}

func (d *destination) sendMetrics() (outlet, error) {
	endpoint, outbox, client, err := d.outboxOf(forMetrics)
	if err != nil {
		return outlet{}, err
	}
	exporter, err := otlpmetrichttp.New(context.Background(),
		otlpmetrichttp.WithEndpointURL(endpoint), otlpmetrichttp.WithHeaders(d.headers), otlpmetrichttp.WithHTTPClient(client),
		otlpmetrichttp.WithCompression(otlpmetrichttp.NoCompression))
	if err != nil {
		return outlet{}, err
	}
	reader := sdkmetric.NewPeriodicReader(metricExporter{exporter, outbox},
		sdkmetric.WithInterval(metricsInterval))
	provider := sdkmetric.NewMeterProvider(sdkmetric.WithResource(d.resource), sdkmetric.WithReader(reader),
		sdkmetric.WithExemplarFilter(exemplar.TraceBasedFilter))
	otel.SetMeterProvider(provider)
	return outlet{outbox, nil, provider.ForceFlush}, nil
}

// Sends everything that is waiting, unless the receiver is not answering anyway
func flushAll(outlets []outlet) {
	ctx, cancel := context.WithTimeout(context.Background(), exitTimeout)
	defer cancel()
	var sending sync.WaitGroup
	arrived := make([]atomic.Bool, len(outlets))
	for index, outlet := range outlets {
		if !outlet.outbox.connection.isAway(outlet.outbox.signal) {
			sending.Go(func() {
				arrived[index].Store(outlet.pack(ctx) == nil && outlet.outbox.flush(ctx))
			})
		}
	}
	sent := make(chan struct{})
	go func() { sending.Wait(); close(sent) }()
	select {
	case <-sent:
	case <-ctx.Done():
	}
	left := map[signal]int{}
	for index, outlet := range outlets {
		if !arrived[index].Load() {
			left[outlet.outbox.signal] = outlet.left()
		}
	}
	if list := listOf(left); list != "" {
		Warn("%s have not reached %s yet, and are lost if your app ends now", list, outlets[0].outbox.connection.target)
	}
}

func (o outlet) left() int {
	waiting := o.outbox.left()
	if o.queue != nil {
		waiting += int(o.queue.length.Load())
	}
	return waiting
}

// The provider that OpenTelemetry has until an app sets another one
func isUnset(provider trace.TracerProvider) bool {
	return strings.HasSuffix(fmt.Sprintf("%T", provider), "global.tracerProvider")
}

func (d *destination) start(framework string) error {
	if !isUnset(otel.GetTracerProvider()) {
		Warn("This app already sets up OpenTelemetry, so only framework steps are added and sent the way you configured")
		provider := otel.GetTracerProvider()
		running.Store(&Runtime{framework: framework, tracer: tracerOf(provider), layers: d.options.Layers, firstEntry: func() {},
			flush: func() {
				if own, ok := provider.(interface{ ForceFlush(context.Context) error }); ok {
					ctx, cancel := context.WithTimeout(context.Background(), exitTimeout)
					defer cancel()
					_ = own.ForceFlush(ctx)
				}
			}})
		return nil
	}
	sending, provider, batches, err := d.sendTraces()
	if err != nil {
		return err
	}
	outlets := []outlet{sending}
	sendsLogs := !d.options.WithoutLogs && d.env["OTEL_LOGS_EXPORTER"] != "none"
	if sendsLogs {
		sending, err := d.sendLogs()
		if err != nil {
			return err
		}
		outlets = append(outlets, sending)
	}
	if !d.options.WithoutMetrics && d.env["OTEL_METRICS_EXPORTER"] != "none" {
		sending, err := d.sendMetrics()
		if err != nil {
			return err
		}
		outlets = append(outlets, sending)
		measureRuntime()
	}
	otel.SetTracerProvider(provider)
	otel.SetTextMapPropagator(propagator{})
	runtime := &Runtime{framework: framework, ownsProvider: true, tracer: tracerOf(provider), layers: d.options.Layers,
		firstEntry: func() {}, flush: func() {
			flushAll(outlets)
			// Perhaps the app has no other chance to say it
			d.connection.losses.say()
		}}
	if sendsLogs {
		captureLoggers()
		// An app often sets its logger after it has started the SDK
		runtime.firstEntry = sync.OnceFunc(captureLoggers)
	}
	running.Store(runtime)
	traceDefaultClient()
	watchCrashes(d.resource, batches)
	return nil
}

func tracerOf(provider trace.TracerProvider) trace.Tracer {
	return provider.Tracer(Scope, trace.WithInstrumentationVersion(Version))
}

var starting sync.Mutex
var warnWithoutKey sync.Once

// Start starts sending traces, logs and metrics. Calling it again does nothing.
// Measuring must never stop an app from starting, so wrong settings only cause a warning and the app runs unmeasured.
func Start(framework string, given ...Options) {
	starting.Lock()
	defer starting.Unlock()
	if Started() {
		return
	}
	env := readEnvironment()
	if strings.EqualFold(env["OTEL_SDK_DISABLED"], "true") {
		return
	}
	var options Options
	if len(given) > 0 {
		options = given[0]
	}
	key := options.apiKey(env)
	if key == "" {
		if !strings.HasSuffix(os.Args[0], ".test") {
			warnWithoutKey.Do(func() {
				Warn("No API key is set, so nothing is sent. Set the variables from the Connect page, or put them into .env")
			})
		}
		return
	}
	if err := connect(framework, key, options, env); err != nil {
		Warn("Could not start. Your app keeps running without sending anything: %v", err)
	}
}

func connect(framework, key string, options Options, env environment) (err error) {
	defer func() {
		if mistake := recover(); mistake != nil {
			err = fmt.Errorf("%v", mistake)
		}
	}()
	endpoint, err := options.endpointOf(forTraces, env)
	if err != nil {
		return err
	}
	address, err := url.Parse(endpoint)
	if err != nil {
		return err
	}
	if address.Host == "" {
		return fmt.Errorf("%q is not an address, such as %s", endpoint, defaultEndpoint)
	}
	to := &destination{
		connection: newConnection(address.Scheme + "://" + address.Host),
		resource:   describeApp(framework, options, env),
		options:    options,
		env:        env,
		headers:    map[string]string{APIKeyHeader: key},
	}
	return to.start(framework)
}
