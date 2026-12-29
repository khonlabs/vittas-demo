package core

import (
	"fmt"
	"strings"

	"go.opentelemetry.io/otel"
	"go.opentelemetry.io/otel/log"
	"go.opentelemetry.io/otel/metric"
	"go.opentelemetry.io/otel/trace"
)

// OpenTelemetry has one place in a process for each of these, where libraries find out how to send. The SDK never needs
// them for its own steps. It offers itself, so that an app without a setup of its own also gets what its libraries measure.
type offer struct {
	traces  trace.TracerProvider
	logs    log.LoggerProvider
	metrics metric.MeterProvider
}

// Takes the places when the first request or job comes, because by then an app has set itself up. A tracer that a library
// made before belongs for ever to whoever comes first, so an app that is second would lose its spans.
func (o offer) make() {
	defer safely()
	if !isFree(otel.GetTracerProvider()) {
		// The app sends by itself, and gets nothing from this SDK that it did not ask for
		return
	}
	otel.SetTracerProvider(o.traces)
	if o.logs != nil && isFree(otel.GetLoggerProvider()) {
		otel.SetLoggerProvider(o.logs)
	}
	if o.metrics != nil && isFree(otel.GetMeterProvider()) {
		otel.SetMeterProvider(o.metrics)
	}
	if isFree(otel.GetTextMapPropagator()) {
		otel.SetTextMapPropagator(propagator{})
	}
}

// An app can still set its own later, and then the steps of the SDK go out of its way
func (o offer) isLeading() bool { return otel.GetTracerProvider() == o.traces }

// OpenTelemetry has types of its own in the places that nobody has taken
func isFree(place any) bool { return strings.HasPrefix(fmt.Sprintf("%T", place), "*global.") }
