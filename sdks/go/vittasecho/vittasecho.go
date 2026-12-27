// Package vittasecho sends every step of an Echo app to Vittas: middleware, guards, binding, handlers, services, queries and outgoing requests.
package vittasecho

import (
	"github.com/labstack/echo/v5"

	"github.com/khonlabs/vitthas-demo/sdks/go/internal/core"
	"github.com/khonlabs/vitthas-demo/sdks/go/vittas"
)

// New takes the place of `echo.New`. It sends every step of the app to Vittas, with its logs and metrics.
//
//	e := vittasecho.New()
func New(options ...vittas.Options) *echo.Echo { return NewWithConfig(echo.Config{}, options...) }

// NewWithConfig takes the place of `echo.NewWithConfig`.
func NewWithConfig(config echo.Config, options ...vittas.Options) *echo.Echo {
	core.Start("echo", options...)
	// An app that sends no traces is left as it was
	if !core.Started() {
		return echo.NewWithConfig(config)
	}
	if config.Router == nil {
		config.Router = echo.New().Router()
	}
	config.Router = router{config.Router}
	e := echo.NewWithConfig(config)
	t := &tracer{echo: e}
	e.Pre(t.build)
	// Now for what the app writes while it starts, and again when it has set its own
	traceLogger(e)
	return e
}
