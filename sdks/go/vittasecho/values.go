package vittasecho

import (
	"context"
	"io"
	"log/slog"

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
	// Every app has this one, and it only writes a short text
	options.Lazy = options.Lazy || options.Name == "DefaultHTTPErrorHandler"
	return func(c *echo.Context, err error) {
		_ = core.Measure(c.Request().Context(), options, func() error {
			handle(c, err)
			return nil
		})
	}
}

// Echo has a logger of its own, which does not write to the default one of the package `log/slog`.
// It reads that field at every request, so the field may only change while the app sets itself up.
func (t *tracer) traceLogger() {
	if t.echo.Logger != t.logger {
		t.logger = traced(t.echo.Logger)
		t.echo.Logger = t.logger
	}
}

func traced(logger *slog.Logger) *slog.Logger {
	if logger == nil {
		return nil
	}
	return slog.New(core.LogHandler(logger.Handler()))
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
