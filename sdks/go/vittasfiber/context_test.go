package vittasfiber_test

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/gofiber/fiber/v3"

	"github.com/khonlabs/vittas-poc/sdks/go/internal/testkit"
	"github.com/khonlabs/vittas-poc/sdks/go/vittas"
	"github.com/khonlabs/vittas-poc/sdks/go/vittasfiber"
)

func TestWorkAfterTheRequestKeepsTheValuesOfItsOwnRequest(t *testing.T) {
	app := vittasfiber.New(fiber.Config{})
	var wrong atomic.Int64
	var work sync.WaitGroup
	later := func(ctx context.Context, number string) {
		work.Add(1)
		vittas.Go(ctx, "send receipt", func(ctx context.Context) {
			defer work.Done()
			// By then the `fiber.Ctx` serves another request
			time.Sleep(time.Millisecond)
			if ctx.Value(userKey{}) != number || ctx.Value("set") != number || ctx.Err() != nil {
				wrong.Add(1)
			}
		})
	}
	service := func(ctx context.Context, number string) (err error) {
		defer vittas.Trace(&ctx, &err)()
		later(ctx, number)
		return nil
	}
	app.Get("/orders/:number", func(c fiber.Ctx) error {
		number := strings.Clone(c.Params("number"))
		c.Locals(userKey{}, number)
		ctx, cancel := context.WithCancel(context.WithValue(c.Context(), "set", number)) //nolint:revive,staticcheck // As apps do
		defer cancel()
		c.SetContext(ctx)
		later(c, number)
		return service(c, number)
	})
	server := listen(app)
	var clients sync.WaitGroup
	for client := range 8 {
		clients.Go(func() {
			for request := range 40 {
				answer, err := http.Get(fmt.Sprintf("%s/orders/%d-%d", server, client, request))
				if err == nil {
					_ = answer.Body.Close()
				}
			}
		})
	}
	clients.Wait()
	work.Wait()
	testkit.Equal(t, wrong.Load(), int64(0))
	request := collector.Send(t, http.MethodGet, server+"/orders/1", "").Trace.Find(t, "GET /orders/:number")
	collector.Step(t, request.TraceID, "send receipt")
}

type shop struct{}

func (*shop) Create(fiber.Ctx) error { return errors.New("out of stock") }

func TestAnErrorOfAMethodSaysWhereTheMethodIs(t *testing.T) {
	app := vittasfiber.New(fiber.Config{})
	app.Post("/orders", (&shop{}).Create)
	for _, span := range collector.Send(t, http.MethodPost, listen(app)+"/orders", "").Trace {
		for _, exception := range span.Exceptions {
			testkit.Equal(t, strings.Contains(exception["exception.stacktrace"], "vittasfiber/context_test.go:"), true)
			return
		}
	}
	t.Error("no error was recorded")
}
