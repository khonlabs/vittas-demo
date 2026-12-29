package vittasfiber

import (
	"context"
	"encoding/json"
	"encoding/xml"
	"io"
	"reflect"

	"github.com/gofiber/fiber/v3"

	"github.com/khonlabs/vittas-poc/sdks/go/internal/core"
)

// What reads a request and writes an answer is in the settings of the app. Most of these functions get no context,
// so their steps belong to the request on their goroutine.
func traceValues(config fiber.Config) fiber.Config {
	if config.JSONDecoder == nil {
		config.JSONDecoder = json.Unmarshal
	}
	if config.XMLDecoder == nil {
		config.XMLDecoder = xml.Unmarshal
	}
	if config.JSONEncoder == nil {
		config.JSONEncoder = json.Marshal
	}
	config.JSONDecoder = traceDecoder(config.JSONDecoder)
	config.XMLDecoder = traceDecoder(config.XMLDecoder)
	config.MsgPackDecoder = traceDecoder(config.MsgPackDecoder)
	config.CBORDecoder = traceDecoder(config.CBORDecoder)
	config.JSONEncoder = traceEncoder(config.JSONEncoder)
	if config.StructValidator != nil {
		config.StructValidator = validator{config.StructValidator}
	}
	// Fiber leaves an engine alone that is a nil pointer, and compares engines to load each of them only once at a time
	if engine := reflect.ValueOf(config.Views); engine.IsValid() && engine.Comparable() && (engine.Kind() != reflect.Pointer || !engine.IsNil()) {
		config.Views = views{config.Views}
	}
	if handle := config.ErrorHandler; handle != nil {
		options := core.AnsweringErrors(core.Describe(handle))
		config.ErrorHandler = func(c fiber.Ctx, err error) error {
			return core.Measure(c.Context(), options, func() error { return handle(c, err) })
		}
	}
	return config
}

func traceDecoder[Decoder ~func([]byte, any) error](decode Decoder) Decoder {
	if decode == nil {
		return nil
	}
	return func(body []byte, target any) error {
		return core.Measure(context.Background(), core.Binding(target, "body", "c.Bind()"), func() error { return decode(body, target) })
	}
}

func traceEncoder[Encoder ~func(any) ([]byte, error)](encode Encoder) Encoder {
	return func(value any) (text []byte, err error) {
		err = core.Measure(context.Background(), core.Writing("write response", "c.JSON"), func() error {
			text, err = encode(value)
			return err
		})
		return text, err
	}
}

type validator struct{ fiber.StructValidator }

func (v validator) Validate(value any) error {
	return core.Measure(context.Background(), core.Binding(value, "rules", "c.Bind()"), func() error {
		return v.StructValidator.Validate(value)
	})
}

type views struct{ fiber.Views }

func (v views) Render(writer io.Writer, name string, data any, layout ...string) error {
	return core.Measure(context.Background(), core.Writing("render "+name, "c.Render"), func() error {
		return v.Views.Render(writer, name, data, layout...)
	})
}
