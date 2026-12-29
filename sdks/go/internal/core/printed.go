package core

import (
	"encoding"
	"fmt"
	"reflect"
	"strings"

	"go.opentelemetry.io/otel/attribute"
)

// Reads a value that the app prints with `fmt`, as the handler for text of `log/slog` does, and looks at nothing that `fmt`
// would not look at. Turning it into JSON would call other methods, which can wait for a lock that the app holds, and follow
// its pointers to what another goroutine may be writing. When that is a map, Go ends the process.
func printedValue(value any) attribute.Value {
	if text, ok := value.(encoding.TextMarshaler); ok {
		if written, err := text.MarshalText(); err == nil {
			return attribute.StringValue(string(written))
		}
	}
	reader := printedReader{room: maxValueLength}
	found := reflect.ValueOf(value)
	if found.Kind() == reflect.Pointer && !found.IsNil() && !hasText(found) {
		// `fmt` follows only the first one
		found = found.Elem()
	}
	return reader.read(found, 0)
}

type printedReader struct {
	// How much more is kept, because a list can be very long
	room int
}

func hasText(value reflect.Value) bool {
	if !value.IsValid() || !value.CanInterface() {
		return false
	}
	switch value.Interface().(type) {
	case error, fmt.Stringer, fmt.Formatter:
		return true
	}
	return false
}

func (r *printedReader) read(value reflect.Value, depth int) attribute.Value {
	r.room -= 8
	if hasText(value) {
		return r.text(fmt.Sprintf("%+v", value.Interface()))
	}
	switch value.Kind() {
	case reflect.Invalid:
		return attribute.StringValue("null")
	case reflect.String:
		return r.text(value.String())
	case reflect.Bool:
		return attribute.BoolValue(value.Bool())
	case reflect.Int, reflect.Int8, reflect.Int16, reflect.Int32, reflect.Int64:
		return attribute.Int64Value(value.Int())
	case reflect.Uint, reflect.Uint8, reflect.Uint16, reflect.Uint32, reflect.Uint64:
		return r.text(fmt.Sprint(value.Uint()))
	case reflect.Float32, reflect.Float64:
		return attribute.Float64Value(value.Float())
	case reflect.Interface:
		return r.read(value.Elem(), depth)
	case reflect.Struct, reflect.Map, reflect.Slice, reflect.Array:
		if depth < maxNesting {
			return r.readInside(value, depth+1)
		}
	}
	// What a pointer leads to is not in the log of the app either
	return r.text(value.Type().String())
}

func (r *printedReader) readInside(value reflect.Value, depth int) attribute.Value {
	var fields []attribute.KeyValue
	add := func(name string, field reflect.Value) {
		r.room -= len(name)
		fields = append(fields, attribute.KeyValue{Key: attribute.Key(name), Value: r.read(field, depth)})
	}
	switch value.Kind() {
	case reflect.Struct:
		for index := 0; index < value.NumField() && r.room > 0; index++ {
			field := value.Type().Field(index)
			// Fields that the app hides from JSON stay hidden
			tag := field.Tag.Get("json")
			name, _, _ := strings.Cut(tag, ",")
			if field.IsExported() && tag != "-" {
				add(firstOf(name, field.Name), value.Field(index))
			}
		}
	case reflect.Map:
		for items := value.MapRange(); r.room > 0 && items.Next(); {
			add(r.read(items.Key(), depth).String(), items.Value())
		}
	default:
		if value.Type().Elem().Kind() == reflect.Uint8 {
			return attribute.StringValue(fmt.Sprintf("%d bytes", value.Len()))
		}
		var items []attribute.Value
		for index := 0; index < value.Len() && r.room > 0; index++ {
			items = append(items, r.read(value.Index(index), depth))
		}
		return attribute.SliceValue(items...)
	}
	return attribute.MapValue(fields...)
}

func (r *printedReader) text(text string) attribute.Value {
	// The cleaner makes it shorter, after it looked for secrets
	r.room -= min(len(text), maxValueLength)
	return attribute.StringValue(text[:min(len(text), 2*maxValueLength)])
}
