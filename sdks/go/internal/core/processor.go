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

func (c cleaner) OnStart(parent context.Context, span sdktrace.ReadWriteSpan) {
	if span.InstrumentationScope().Name != Scope {
		keepEnclosing(parent)
	}
	c.SpanProcessor.OnStart(parent, span)
}

// A span from outside the SDK starts, so the step around it has to be sent too
func keepEnclosing(ctx context.Context) {
	defer safely()
	enclosing(ctx).Keep()
}

func (c cleaner) OnEnd(span sdktrace.ReadOnlySpan) {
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
	cleaned := slices.Clone(attributes)
	for index, value := range cleaned {
		if value.Key == "exception.message" {
			cleaned[index] = value.Key.String(clean.Message(value.Value.AsString()))
		}
	}
	return cleaned
}
