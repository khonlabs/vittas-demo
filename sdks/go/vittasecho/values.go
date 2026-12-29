package vittasecho

import (
	"context"
	"io"
	"log/slog"
	"sync/atomic"

	"github.com/labstack/echo/v5"

	"github.com/khonlabs/vittas-poc/sdks/go/internal/core"
)

// What reads a request and writes an answer is in fields of Echo that an app may replace
func traceValues(e *echo.Echo) {
	if e.Binder != nil {
		e.Binder = binder{e.Binder}
	}
	if e.Validator != nil {
		e.Validator = validator{e.Validator}
	}
	if e.JSONSerializer != nil {
		e.JSONSerializer = serializer{e.JSONSerializer}
	}
	if e.Renderer != nil {
		e.Renderer = renderer{e.Renderer}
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

type renderer struct{ echo.Renderer }

func (r renderer) Render(c *echo.Context, writer io.Writer, name string, data any) error {
	return core.Measure(c.Request().Context(), core.Writing("render "+name, "c.Render"), func() error {
		return r.Renderer.Render(c, writer, name, data)
	})
}
