// Package vitthasfiber sends every step of a Fiber app to Vitthas: middleware, guards, binding, handlers, services, queries and outgoing requests.
package vitthasfiber

import (
	"github.com/gofiber/fiber/v3"

	"github.com/khonlabs/vitthas-demo/sdks/go/internal/core"
	"github.com/khonlabs/vitthas-demo/sdks/go/vitthas"
)

// New takes the place of `fiber.New`. It sends every step of the app to Vitthas, with its logs and metrics.
// Routes of apps that you mount on this one are measured too.
//
//	app := vitthasfiber.New(fiber.Config{})
func New(config fiber.Config, options ...vitthas.Options) *fiber.App {
	return start(func(config fiber.Config) *fiber.App { return fiber.New(config) }, config, options)
}

// NewWithCustomCtx takes the place of `fiber.NewWithCustomCtx`.
func NewWithCustomCtx(newContext func(*fiber.App) fiber.CustomCtx, config fiber.Config, options ...vitthas.Options) *fiber.App {
	return start(func(config fiber.Config) *fiber.App { return fiber.NewWithCustomCtx(newContext, config) }, config, options)
}

func start(create func(fiber.Config) *fiber.App, config fiber.Config, options []vitthas.Options) *fiber.App {
	core.Start("fiber", options...)
	// An app that sends no traces is left as it was
	if !core.Started() {
		return create(config)
	}
	app := create(traceValues(config))
	t := &tracer{app: app}
	app.Use(t.serve)
	app.Hooks().OnPostShutdown(func(error) error {
		core.Flush()
		return nil
	})
	traceLogger()
	traceDefaultClient()
	return app
}
