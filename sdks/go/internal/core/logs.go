package core

import (
	"context"
	"encoding/json"
	"strings"
	"time"

	"go.opentelemetry.io/otel"
	"go.opentelemetry.io/otel/attribute"
	"go.opentelemetry.io/otel/log"
	sdklog "go.opentelemetry.io/otel/sdk/log"
	"go.opentelemetry.io/otel/trace"

	"github.com/khonlabs/vittas-poc/sdks/go/internal/clean"
)

// How deep to look for secrets in what was logged
const maxNesting = 6

// How serious a line is, in the order of the numbers of OpenTelemetry, which has four of them for each
type level int

const (
	levelTrace level = iota
	levelDebug
	levelInfo
	levelWarn
	levelError
	levelFatal
)

var levelNames = [...]string{"trace", "debug", "info", "warn", "error", "fatal"}

// One line that the app wrote to its log
type logLine struct {
	at      time.Time
	level   level
	message string
	// Who wrote it: the name of the logger, or else what kind of logger it is
	logger string
	// Values that the app logged next to the message
	attributes []attribute.KeyValue
	// The error that the line is about
	err error
}

// Sends a line that the app already wrote
func (l logLine) send(ctx context.Context) {
	defer safely()
	message := strings.TrimSpace(l.message)
	if runtime := running.Load(); runtime == nil || !runtime.ownsProvider || message == "" && l.err == nil {
		return
	}
	var record log.Record
	record.SetTimestamp(l.at)
	record.SetSeverity(log.Severity(int(l.level)*4 + 1))
	record.SetSeverityText(levelNames[l.level])
	record.SetBody(attribute.StringValue(message))
	record.AddAttributes(l.attributes...)
	if l.err != nil {
		record.AddAttributes((&failure{err: l.err, stack: callers()}).describe(typeOf(l.err), messageOf(l.err))...)
	}
	otel.GetLoggerProvider().Logger(l.logger).Emit(ctx, record)
}

// Every line passes here, also those of loggers that send to OpenTelemetry themselves
type logCleaner struct{ sdklog.Processor }

func (c logCleaner) OnEmit(ctx context.Context, record *sdklog.Record) error {
	place(ctx, record)
	cleanRecord(record)
	return c.Processor.OnEmit(ctx, record)
}

// Most lines are written without a context
func place(ctx context.Context, record *sdklog.Record) {
	defer safely()
	ctx = WithTrace(ctx)
	if span := trace.SpanContextFromContext(ctx); span.IsValid() {
		record.SetTraceID(span.TraceID())
		record.SetSpanID(span.SpanID())
		record.SetTraceFlags(span.TraceFlags())
	}
}

func cleanRecord(record *sdklog.Record) {
	defer safely()
	if body := record.Body(); body.Type() == attribute.STRING {
		record.SetBody(attribute.StringValue(clean.Secrets(body.AsString(), clean.MaxMessage)))
	}
	var attributes []attribute.KeyValue
	record.WalkAttributes(func(value attribute.KeyValue) bool {
		attributes = append(attributes, withoutSecrets(value, 0))
		return true
	})
	record.SetAttributes(attributes...)
}

// Numbers and booleans are never secrets
func withoutSecrets(value attribute.KeyValue, depth int) attribute.KeyValue {
	switch value.Value.Type() {
	case attribute.BOOL, attribute.INT64, attribute.FLOAT64:
		return value
	}
	if clean.IsSecret(string(value.Key)) {
		return value.Key.String(clean.Hidden)
	}
	switch value.Value.Type() {
	case attribute.STRING:
		return value.Key.String(clean.Secrets(value.Value.AsString(), maxValueLength))
	case attribute.STRINGSLICE:
		texts := value.Value.AsStringSlice()
		for index, text := range texts {
			texts[index] = clean.Secrets(text, maxValueLength)
		}
		return value.Key.StringSlice(texts)
	case attribute.MAP:
		if depth == maxNesting {
			return value.Key.String("")
		}
		var inside []attribute.KeyValue
		for _, item := range value.Value.AsMap() {
			inside = append(inside, withoutSecrets(item, depth+1))
		}
		return attribute.KeyValue{Key: value.Key, Value: attribute.MapValue(inside...)}
	case attribute.SLICE:
		if depth == maxNesting {
			return value.Key.String("")
		}
		var inside []attribute.Value
		for _, item := range value.Value.AsSlice() {
			inside = append(inside, withoutSecrets(attribute.KeyValue{Value: item}, depth+1).Value)
		}
		return attribute.KeyValue{Key: value.Key, Value: attribute.SliceValue(inside...)}
	}
	return value
}

// What an app logged can be any value. JSON is how most loggers print it, so fields that the app hides from JSON stay hidden.
func attributeOf(value any) attribute.Value {
	switch value := value.(type) {
	case nil:
		return attribute.StringValue("null")
	case string:
		return attribute.StringValue(value)
	case bool:
		return attribute.BoolValue(value)
	case float64:
		return attribute.Float64Value(value)
	case json.Number:
		if number, err := value.Int64(); err == nil {
			return attribute.Int64Value(number)
		}
		number, _ := value.Float64()
		return attribute.Float64Value(number)
	case []any:
		items := make([]attribute.Value, len(value))
		for index, item := range value {
			items[index] = attributeOf(item)
		}
		return attribute.SliceValue(items...)
	case map[string]any:
		items := make([]attribute.KeyValue, 0, len(value))
		for key, item := range value {
			items = append(items, attribute.KeyValue{Key: attribute.Key(key), Value: attributeOf(item)})
		}
		return attribute.MapValue(items...)
	case json.Marshaler:
	case error:
		// JSON shows most errors as `{}`, so `log/slog` writes their text
		return attribute.StringValue(clean.Message(value.Error()))
	}
	text, err := json.Marshal(value)
	if err != nil {
		return attribute.StringValue("")
	}
	return attributeOfJSON(text)
}

// Reading a large object takes much longer than writing it, and one of some megabytes would never arrive.
// So only its start is kept, as text.
func attributeOfJSON(text []byte) attribute.Value {
	if len(text) > maxValueLength {
		// The cleaner makes it shorter, after it looked for secrets
		return attribute.StringValue(string(text[:min(len(text), 2*maxValueLength)]))
	}
	return attributeOf(readJSON(text))
}

func readJSON(text []byte) any {
	decoder := json.NewDecoder(strings.NewReader(string(text)))
	// An id can be too large for a float
	decoder.UseNumber()
	var value any
	if err := decoder.Decode(&value); err != nil {
		return string(text)
	}
	return value
}
