package vittasfiber_test

import (
	"io"
	"testing"

	"github.com/gofiber/fiber/v3"

	"github.com/khonlabs/vittas-poc/sdks/go/internal/testkit"
	"github.com/khonlabs/vittas-poc/sdks/go/vittasfiber"
)

type engine struct{ folder string }

func (e *engine) Load() error { _ = e.folder; return nil }

func (e *engine) Render(writer io.Writer, _ string, _ any, _ ...string) error {
	_, err := io.WriteString(writer, e.folder)
	return err
}

// Go cannot compare two of these
type pagesByName map[string]string

type catalog struct{ pages pagesByName }

func (c catalog) Load() error { return nil }

func (c catalog) Render(writer io.Writer, name string, _ any, _ ...string) error {
	_, err := io.WriteString(writer, c.pages[name])
	return err
}

func TestEveryEngineThatFiberTakesWorks(t *testing.T) {
	var none *engine
	vittasfiber.New(fiber.Config{Views: none})
	app := vittasfiber.New(fiber.Config{Views: catalog{pagesByName{"home": "Welcome"}}})
	app.Get("/", func(c fiber.Ctx) error { return c.Render("home", nil) })
	testkit.Equal(t, collector.Send(t, "GET", listen(app)+"/", "").Body, "Welcome")
}
