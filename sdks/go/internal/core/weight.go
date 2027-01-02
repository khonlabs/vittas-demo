package core

import (
	"go.opentelemetry.io/otel/attribute"
	sdklog "go.opentelemetry.io/otel/sdk/log"
	sdktrace "go.opentelemetry.io/otel/sdk/trace"
)

const (
	// What a span, an event or a line has besides its texts
	weightOfFrame = 200
	// A number, or what is around a text
	weightOfValue = 8
)

// About how many bytes a span keeps in memory while it waits to be sent
func weightOfSpan(span sdktrace.ReadOnlySpan) int64 {
	weight := weightOfFrame + weightOfAll(span.Attributes())
	for _, event := range span.Events() {
		weight += weightOfFrame + weightOfAll(event.Attributes)
	}
	return weight
}

func weightOfLine(line *sdklog.Record) int64 {
	weight := weightOfFrame + weightOf(line.Body())
	line.WalkAttributes(func(value attribute.KeyValue) bool {
		weight += weightOf(value.Value)
		return true
	})
	return weight
}

func weightOfAll(values []attribute.KeyValue) (weight int64) {
	for _, value := range values {
		weight += weightOf(value.Value)
	}
	return weight
}

func weightOf(value attribute.Value) int64 {
	weight := int64(weightOfValue)
	switch value.Type() {
	case attribute.STRING:
		weight += int64(len(value.AsString()))
	case attribute.STRINGSLICE:
		for _, text := range value.AsStringSlice() {
			weight += weightOfValue + int64(len(text))
		}
	case attribute.MAP:
		weight += weightOfAll(value.AsMap())
	case attribute.SLICE:
		for _, item := range value.AsSlice() {
			weight += weightOf(item)
		}
	}
	return weight
}
