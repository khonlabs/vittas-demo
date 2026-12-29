package core

import (
	"context"
	"net/url"
	"regexp"
	"slices"

	"go.opentelemetry.io/otel/attribute"
	sdktrace "go.opentelemetry.io/otel/sdk/trace"
	"go.opentelemetry.io/otel/trace"

	"github.com/khonlabs/vittas-poc/sdks/go/internal/clean"
)

// Attributes that instrumentation may send. Everything else is dropped, such as IP, user agent and query string.
var allowed = map[attribute.Key]bool{
	"db.namespace":              true,
	"db.operation.name":         true,
	"db.query.text":             true,
	"db.response.status_code":   true,
	"db.system.name":            true,
	"error.type":                true,
	"graphql.operation.name":    true,
	"graphql.operation.type":    true,
	"http.request.body.size":    true,
	"http.request.method":       true,
	"http.response.body.size":   true,
	"http.response.status_code": true,
	"http.route":                true,
	"server.address":            true,
	"server.port":               true,
	"url.full":                  true,
	"url.path":                  true,
	"url.scheme":                true,
}

// Libraries that measure other libraries, such as `go.opentelemetry.io/contrib/...` and `github.com/exaring/otelpgx`.
// Spans that the app makes itself are sent as they are.
var instrumentation = regexp.MustCompile(`otel|opentelemetry`)

func isInstrumented(span sdktrace.ReadOnlySpan) bool {
	scope := span.InstrumentationScope().Name
	return scope != Scope && instrumentation.MatchString(scope)
}

// Gives spans of other instrumentation the same shape as the steps of the SDK, without personal data
type cleaner struct{ sdktrace.SpanProcessor }

// The id of the request around a span, only until the span ends
const aroundKey = attribute.Key("vittas.around")

// Vittas counts each server span as a request. Middleware such as `otelgin` makes one for a request that the SDK measures
// already. When the caller sent a trace, it even goes under the caller and not under the request.
func (c cleaner) OnStart(ctx context.Context, span sdktrace.ReadWriteSpan) {
	if span.SpanKind() == trace.SpanKindServer && span.InstrumentationScope().Name != Scope {
		markInside(ctx, span)
	}
	c.SpanProcessor.OnStart(ctx, span)
}

func markInside(ctx context.Context, span sdktrace.ReadWriteSpan) {
	defer safely()
	request := RequestIn(ctx)
	if request == nil {
		return
	}
	if around := request.span.SpanContext(); around.TraceID() == span.SpanContext().TraceID() {
		span.SetAttributes(aroundKey.String(around.SpanID().String()))
	}
}

// A span that is a part of the request, and no request itself
type insideSpan struct {
	sdktrace.ReadOnlySpan
	parent     trace.SpanContext
	attributes []attribute.KeyValue
}

func (s insideSpan) SpanKind() trace.SpanKind         { return trace.SpanKindInternal }
func (s insideSpan) Parent() trace.SpanContext        { return s.parent }
func (s insideSpan) Attributes() []attribute.KeyValue { return s.attributes }

func putInside(span sdktrace.ReadOnlySpan) sdktrace.ReadOnlySpan {
	attributes := span.Attributes()
	index := slices.IndexFunc(attributes, func(value attribute.KeyValue) bool { return value.Key == aroundKey })
	if index < 0 {
		return span
	}
	around, err := trace.SpanIDFromHex(attributes[index].Value.AsString())
	if err != nil {
		return span
	}
	return insideSpan{span, span.SpanContext().WithSpanID(around), slices.Delete(slices.Clone(attributes), index, index+1)}
}

func (c cleaner) OnEnd(span sdktrace.ReadOnlySpan) {
	if span.SpanKind() == trace.SpanKindServer {
		span = putInside(span)
	}
	if isInstrumented(span) {
		span = cleanSpan(span)
	}
	if span != nil {
		c.SpanProcessor.OnEnd(span)
	}
}

type cleanedSpan struct {
	sdktrace.ReadOnlySpan
	name       string
	attributes []attribute.KeyValue
	status     sdktrace.Status
	events     []sdktrace.Event
}

func (s cleanedSpan) Name() string                     { return s.name }
func (s cleanedSpan) Attributes() []attribute.KeyValue { return s.attributes }
func (s cleanedSpan) Status() sdktrace.Status          { return s.status }
func (s cleanedSpan) Events() []sdktrace.Event         { return s.events }

// An address or a query that cannot be cleaned is not sent, instead of sending it as it is
func cleanSpan(span sdktrace.ReadOnlySpan) (cleaned sdktrace.ReadOnlySpan) {
	defer safely()
	kept := attribute.NewSet(span.Attributes()...)
	kept, _ = kept.Filter(func(value attribute.KeyValue) bool { return allowed[value.Key] })
	result := cleanedSpan{ReadOnlySpan: span, name: span.Name(), status: span.Status(), events: slices.Clone(span.Events())}
	result.status.Description = clean.Message(result.status.Description)
	for index, event := range result.events {
		result.events[index].Attributes = cleanException(event.Attributes)
	}
	for _, value := range kept.ToSlice() {
		switch value.Key {
		case "url.full":
			address, err := url.Parse(value.Value.AsString())
			if err != nil {
				continue
			}
			described := clean.URL(address)
			method, _ := kept.Value("http.request.method")
			result.name = method.AsString() + " " + described.Target
			value.Value = attribute.StringValue(described.URL)
		case "url.path":
			value.Value = attribute.StringValue(clean.Path(value.Value.AsString()))
		case "db.query.text":
			system, _ := kept.Value("db.system.name")
			query := clean.SQL(value.Value.AsString(), system.AsString())
			result.name = query.Summary
			value.Value = attribute.StringValue(query.Text)
		}
		result.attributes = append(result.attributes, value)
	}
	native := span.InstrumentationScope().Name
	if span.SpanKind() == trace.SpanKindServer {
		native = "HTTP request"
	}
	result.attributes = append(result.attributes, attribute.String("fw.native", native))
	return result
}

func cleanException(attributes []attribute.KeyValue) []attribute.KeyValue {
	cleaned, message := slices.Clone(attributes), ""
	for index, value := range cleaned {
		if value.Key == "exception.message" {
			message = value.Value.AsString()
			cleaned[index] = value.Key.String(clean.Message(message))
		}
	}
	for index, value := range cleaned {
		if value.Key == "exception.stacktrace" {
			cleaned[index] = value.Key.String(cleanStack(value.Value.AsString(), message))
		}
	}
	return cleaned
}
