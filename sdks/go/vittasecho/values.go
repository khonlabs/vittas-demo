package vittasecho

import (
	"context"
	"io"
	"log/slog"
	"sync/atomic"

	"github.com/labstack/echo/v5"

	"github.com/khonlabs/vittas-poc/sdks/go/internal/core"
)

// What reads a request and writes an answer is in fields of Echo that an app may replace. Its own types stay in there,
// because a handler can ask for them, as in `c.Echo().Validator.(*Rules)`, and that panics when it finds another one.
func traceValues(e *echo.Echo) {
	if own, isOfEcho := e.Binder.(*echo.DefaultBinder); isOfEcho {
		e.Binder = binder{own}
	}
	if own, isOfEcho := e.JSONSerializer.(*echo.DefaultJSONSerializer); isOfEcho {
		e.JSONSerializer = serializer{own}
	}
	if e.HTTPErrorHandler != nil {
		e.HTTPErrorHandler = traceErrorHandler(e.HTTPErrorHandler)
	}
}

func traceErrorHandler(handle echo.HTTPErrorHandler) echo.HTTPErrorHandler {
	options := core.AnsweringErrors(core.Describe(handle))
	// The ones of Echo itself only write a short text
	options.Lazy = options.Lazy || options.Name == "DefaultHTTPErrorHandler" || options.Name == "ProblemDetailsHTTPErrorHandler"
	return func(c *echo.Context, err error) {
		_ = core.Measure(c.Request().Context(), options, func() error {
			handle(c, err)
			return nil
		})
	}
}

// Echo has a logger of its own, which does not write to the default one of the package `log/slog`.
// An app can give it another one at any time, so this remembers which one it was made from.
type tracedLogger struct{ known atomic.Pointer[loggerPair] }

type loggerPair struct{ given, traced *slog.Logger }

// Gives a logger that writes the same and also sends its lines
func (l *tracedLogger) of(given *slog.Logger) *slog.Logger {
	if given == nil {
		return nil
	}
	known := l.known.Load()
	if known == nil || given != known.given && given != known.traced {
		known = &loggerPair{given, slog.New(core.LogHandler(given.Handler()))}
		l.known.Store(known)
	}
	return known.traced
}

type binder struct{ echo.Binder }

func (b binder) Bind(c *echo.Context, target any) error {
	return core.Measure(c.Request().Context(), core.Binding(target, "request", "c.Bind()"), func() error {
		return b.Binder.Bind(c, target)
	})
}

// Rules shows how long the validator of an app takes, and which fields it did not accept:
//
//	e.Validator = vittasecho.Rules(&Validator{})
func Rules(own echo.Validator) echo.Validator { return validator{own} }

type validator struct{ echo.Validator }

// It gets no context, so its step belongs to the request on its goroutine
func (v validator) Validate(value any) error {
	return core.Measure(context.Background(), core.Binding(value, "rules", "c.Validate()"), func() error {
		return v.Validator.Validate(value)
	})
}

// ValidateCtx is what `c.ValidateCtx` looks for since Echo 5.5
func (v validator) ValidateCtx(ctx context.Context, value any) error {
	inner, takesContext := v.Validator.(interface {
		ValidateCtx(ctx context.Context, value any) error
	})
	if !takesContext {
		return v.Validate(value)
	}
	return core.Measure(ctx, core.Binding(value, "rules", "c.ValidateCtx()"), func() error {
		return inner.ValidateCtx(ctx, value)
	})
}

type serializer struct{ echo.JSONSerializer }

func (s serializer) Serialize(c *echo.Context, value any, indent string) error {
	return core.Measure(c.Request().Context(), core.Writing("write response", "c.JSON"), func() error {
		return s.JSONSerializer.Serialize(c, value, indent)
	})
}

// Views shows how long the pages of an app take:
//
//	e.Renderer = vittasecho.Views(&echo.TemplateRenderer{Template: pages})
func Views(own echo.Renderer) echo.Renderer { return renderer{own} }

type renderer struct{ echo.Renderer }

func (r renderer) Render(c *echo.Context, writer io.Writer, name string, data any) error {
	return core.Measure(c.Request().Context(), core.Writing("render "+name, "c.Render"), func() error {
		return r.Renderer.Render(c, writer, name, data)
	})
}
