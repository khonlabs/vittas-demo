package vittasfiber_test

import (
	"bufio"
	"net"
	"testing"

	"github.com/gofiber/fiber/v3"

	"github.com/khonlabs/vittas-poc/sdks/go/internal/testkit"
	"github.com/khonlabs/vittas-poc/sdks/go/vittasfiber"
)

func answersApp() *fiber.App {
	app := vittasfiber.New(fiber.Config{})
	stream := func(contentType string) fiber.Handler {
		return func(c fiber.Ctx) error {
			c.Set("Content-Type", contentType)
			return c.SendStreamWriter(func(body *bufio.Writer) { testkit.WriteParts(body, func() { _ = body.Flush() }) })
		}
	}
	app.Get("/events", stream("text/event-stream"))
	app.Get("/early", func(c fiber.Ctx) error {
		c.Response().ImmediateHeaderFlush = true
		return stream("text/event-stream")(c)
	})
	app.Post("/tools", stream("text/event-stream"))
	app.Post("/words", stream("application/x-ndjson"))
	app.Get("/export", stream("text/csv"))
	app.Get("/order", func(c fiber.Ctx) error { return c.JSON(fiber.Map{"id": 1}) })
	app.Get("/chat", func(c fiber.Ctx) error {
		key := c.Get("Sec-WebSocket-Key")
		c.RequestCtx().HijackSetNoResponse(true)
		c.Status(fiber.StatusSwitchingProtocols)
		c.RequestCtx().Hijack(func(connection net.Conn) { testkit.Chat(connection, connection, key) })
		return nil
	})
	return app
}

func TestAnswersThatStayOpenSayWhenTheyBegan(t *testing.T) {
	address := listen(answersApp())
	// The server holds the headers back until the first part, unless the app says otherwise
	collector.CheckOpenAnswers(t, address, true)
	t.Run("headers that the app sends at once are the beginning of a subscription", func(t *testing.T) {
		collector.CheckHeadersAtOnce(t, address+"/early")
	})
}

func TestWorkThatRequestsLeaveBehindIsNoDataRace(t *testing.T) {
	app := vittasfiber.New(fiber.Config{})
	app.Get("/mail/:name", func(c fiber.Ctx) error {
		testkit.LeaveWork(c.Context())
		return c.SendString(c.Path())
	})
	collector.CheckAtTheSameTime(t, listen(app))
}
