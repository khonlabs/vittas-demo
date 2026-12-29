package vittasfiber_test

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/gofiber/fiber/v3"
	"github.com/gofiber/fiber/v3/middleware/rewrite"
	"github.com/gofiber/fiber/v3/middleware/timeout"

	"github.com/khonlabs/vittas-poc/sdks/go/internal/testkit"
	"github.com/khonlabs/vittas-poc/sdks/go/vittas"
	"github.com/khonlabs/vittas-poc/sdks/go/vittasfiber"
)

func bare(config fiber.Config) *fiber.App     { return fiber.New(config) }
func measured(config fiber.Config) *fiber.App { return vittasfiber.New(config) }

// An app whose requests do not go straight from the first function to the last one
func newWindingApp(create func(fiber.Config) *fiber.App) *fiber.App {
	app := create(fiber.Config{ErrorHandler: func(c fiber.Ctx, err error) error {
		c.Append("X-Handled", "once")
		return c.Status(fiber.StatusTeapot).SendString(fmt.Sprintf("%v at %s", err, c.Route().Path))
	}})
	app.Use("/moved", func(c fiber.Ctx) error {
		c.Path(c.Query("to"))
		if err := c.RestartRouting(); err != nil {
			return fmt.Errorf("after moving: %w", err)
		}
		return nil
	})
	app.Use(rewrite.New(rewrite.Config{RuleList: []rewrite.Rule{{From: "/old", To: "/new"}}}))
	app.Get("/new", func(c fiber.Ctx) error { return c.SendString("new") })
	app.Get("/broken", func(fiber.Ctx) error { return errors.New("out of paper") })
	tenant := create(fiber.Config{})
	tenant.Get("/users/:name", func(c fiber.Ctx) error { return c.SendString(c.Params("name")) })
	tenant.Get("/broken", func(fiber.Ctx) error { return errors.New("the tenant is out of paper") })
	app.Use("/users", func(c fiber.Ctx) error {
		tenant.Handler()(c.RequestCtx())
		return nil
	})
	app.Get("/own-context", func(c fiber.Ctx) error {
		ctx, cancel := context.WithTimeout(context.Background(), time.Second)
		defer cancel()
		c.SetContext(ctx)
		return c.Next()
	}, func(c fiber.Ctx) error {
		_, err := find(c.Context(), "7")
		return err
	})
	app.Domain("shop.test").Get("/domain", func(c fiber.Ctx) error { return c.SendString("shop") })
	app.Get("/late", timeout.New(func(c fiber.Ctx) error {
		time.Sleep(20 * time.Millisecond)
		return c.Next()
	}, timeout.Config{Timeout: 5 * time.Millisecond}), func(c fiber.Ctx) error { return c.SendString("late") })
	return app
}

func TestARequestThatTakesADetourGetsTheSameAnswer(t *testing.T) {
	with, without := listen(newWindingApp(measured)), listen(newWindingApp(bare))
	for _, path := range []string{"/moved?to=/new", "/moved?to=/broken", "/moved?to=/nowhere", "/old", "/broken", "/nowhere", "/users/ada",
		"/users/ada/nowhere", "/own-context", "/domain", "/late"} {
		t.Run(path, func(t *testing.T) {
			testkit.Equal(t, testkit.AnswerOf(with, http.MethodGet, path, ""), testkit.AnswerOf(without, http.MethodGet, path, ""))
		})
	}
}

func TestARequestThatTakesADetourIsOneRequestWithItsLastRoute(t *testing.T) {
	app := listen(newWindingApp(measured))
	for path, route := range map[string]string{
		"/moved?to=/new": "GET /new", "/moved?to=/broken": "GET /broken", "/moved?to=/nowhere": "GET",
		"/old": "GET /new", "/users/ada": "GET /users/:name", "/users/ada/nowhere": "GET", "/late": "GET /late",
	} {
		t.Run(path, func(t *testing.T) {
			answer := collector.Send(t, http.MethodGet, app+path, "")
			requests := slices.DeleteFunc(slices.Clone(answer.Trace), func(span testkit.Span) bool { return span.Layer() != "request" })
			testkit.Equal(t, len(requests), 1)
			testkit.Equal(t, requests[0].Name, route)
			testkit.Equal(t, requests[0].Attributes["http.response.status_code"], fmt.Sprint(answer.Status))
		})
	}
}

func TestAnAppThatSetsAContextOfItsOwnIsStillMeasured(t *testing.T) {
	answer := collector.Send(t, http.MethodGet, listen(newWindingApp(measured))+"/own-context", "")
	testkit.Equal(t, answer.Trace.Outline(), strings.TrimSpace(`
request GET /own-context
  middleware rewrite
  handler GET /own-context
    provider vittasfiber_test.find`))
}

// Most useful with the race detector
func TestRequestsAtTheSameTimeKeepTheirStepsApart(t *testing.T) {
	app := vittasfiber.New(fiber.Config{})
	app.Use(Tenant)
	app.Get("/steps/:id", func(c fiber.Ctx) error {
		ctx := c.Context()
		defer vittas.Trace(&ctx, nil)()
		return c.SendString(c.Params("id"))
	})
	app.Get("/slow", timeout.New(func(c fiber.Ctx) error {
		time.Sleep(3 * time.Millisecond)
		return c.SendString("done")
	}, timeout.Config{Timeout: 3 * time.Millisecond}))
	server := listen(app)
	var clients sync.WaitGroup
	for client := range 20 {
		clients.Go(func() {
			for round := range 10 {
				testkit.AnswerOf(server, http.MethodGet, "/slow", "")
				id := fmt.Sprintf("%d-%d", client, round)
				answer := testkit.AnswerOf(server, http.MethodGet, "/steps/"+id, "")
				if !strings.HasSuffix(strings.TrimSpace(answer), id) {
					t.Errorf("%s got %s", id, answer)
				}
			}
		})
	}
	clients.Wait()
	trace := collector.Send(t, http.MethodGet, server+"/steps/last", "").Trace
	testkit.Equal(t, trace.Outline(), strings.TrimSpace(`
request GET /steps/:id
  middleware vittasfiber_test.Tenant
  handler GET /steps/:id
  middleware vittasfiber_test.Tenant after next()`))
}

type userKey struct{}

// Go panics when it compares two of these
type bag struct {
	context.Context
	values map[string]string
}

func TestTheContextOfTheAppStaysAsTheAppLeftIt(t *testing.T) {
	app := vittasfiber.New(fiber.Config{})
	app.Get("/bag", func(c fiber.Ctx) error {
		c.SetContext(bag{c.Context(), map[string]string{"user": "ada"}})
		return c.Next()
	}, func(c fiber.Ctx) error { return c.SendString(c.Context().(bag).values["user"]) })
	app.Get("/own", func(c fiber.Ctx) error {
		own := context.WithValue(context.Background(), userKey{}, "ada")
		c.SetContext(own)
		if err := c.Next(); err != nil {
			return err
		}
		return c.SendString(fmt.Sprint(c.Context() == own))
	}, func(fiber.Ctx) error { return nil })
	server := listen(app)
	testkit.Equal(t, collector.Send(t, http.MethodGet, server+"/bag", "").Body, "ada")
	testkit.Equal(t, collector.Send(t, http.MethodGet, server+"/own", "").Body, "true")
}

func TestAnAppGivesTheRequestBackToTheAppAroundItAsItWas(t *testing.T) {
	inner := vittasfiber.New(fiber.Config{})
	inner.Get("/found", func(c fiber.Ctx) error { return c.SendStatus(fiber.StatusAccepted) })
	outer := fiber.New()
	outer.Use(func(c fiber.Ctx) error {
		c.SetContext(context.WithValue(context.Background(), userKey{}, "ada"))
		inner.Handler()(c.RequestCtx())
		return c.SendString(fmt.Sprint(c.Context().Value(userKey{})))
	})
	testkit.Equal(t, collector.Send(t, http.MethodGet, listen(outer)+"/found", "").Body, "ada")
}

func TestARequestThatTwoAppsTryIsMeasuredInBoth(t *testing.T) {
	first, second := vittasfiber.New(fiber.Config{}), vittasfiber.New(fiber.Config{})
	second.Get("/found", func(c fiber.Ctx) error { return c.SendString("found") })
	outer := fiber.New()
	outer.Use(func(c fiber.Ctx) error {
		first.Handler()(c.RequestCtx())
		if c.Response().StatusCode() == fiber.StatusNotFound {
			c.Response().Reset()
			second.Handler()(c.RequestCtx())
		}
		return nil
	})
	id := testkit.NewTraceID()
	request, _ := http.NewRequest(http.MethodGet, listen(outer)+"/found", nil)
	request.Header.Set("Traceparent", "00-"+id+"-00f067aa0ba902b7-01")
	if _, err := http.DefaultTransport.RoundTrip(request); err != nil {
		t.Fatal(err)
	}
	statuses := testkit.Wait(t, collector, func(spans []testkit.Span, _ []testkit.Log, _ []testkit.Metric) (statuses []string) {
		for _, span := range spans {
			if span.TraceID == id && span.Layer() == "request" {
				statuses = append(statuses, span.Name+" "+span.Attributes["http.response.status_code"])
			}
		}
		if len(statuses) < 2 {
			return nil
		}
		return statuses
	})
	testkit.Equal(t, strings.Join(statuses, "\n"), "GET 404\nGET /found 200")
}

func TestTheErrorHandlerSeesNoRouteWhenNothingMatched(t *testing.T) {
	create := func(create func(fiber.Config) *fiber.App) string {
		app := create(fiber.Config{ErrorHandler: func(c fiber.Ctx, err error) error {
			return c.Status(fiber.StatusNotFound).SendString(fmt.Sprint(err, c.Route().Path, c.FullPath(), c.IsMiddleware(), c.Matched()))
		}})
		app.Get("/orders", func(c fiber.Ctx) error { return c.SendString("orders") })
		return listen(app)
	}
	with, without := create(measured), create(bare)
	for _, method := range []string{http.MethodGet, http.MethodPost} {
		for _, path := range []string{"/nowhere", "/orders"} {
			testkit.Equal(t, testkit.AnswerOf(with, method, path, ""), testkit.AnswerOf(without, method, path, ""))
		}
	}
}
