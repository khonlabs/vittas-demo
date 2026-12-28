package vittasfiber_test

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"os"
	"os/exec"
	"slices"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/go-playground/validator/v10"
	"github.com/gofiber/fiber/v3"
	"github.com/gofiber/fiber/v3/client"
	fiberlog "github.com/gofiber/fiber/v3/log"
	"github.com/gofiber/fiber/v3/middleware/cors"
	"github.com/gofiber/fiber/v3/middleware/recover"
	"github.com/gofiber/fiber/v3/middleware/static"
	"github.com/gofiber/fiber/v3/middleware/timeout"

	"github.com/khonlabs/vittas-poc/sdks/go/internal/testkit"
	"github.com/khonlabs/vittas-poc/sdks/go/vittas"
	"github.com/khonlabs/vittas-poc/sdks/go/vittasfiber"
)

var (
	collector *testkit.Collector
	// Where the app listens, and the same app without the SDK
	address, plain string
)

func TestMain(m *testing.M) {
	fiberlog.SetOutput(io.Discard)
	if os.Getenv("CRASH") != "" {
		crash()
	}
	// Made while nothing is measured, so it is Fiber as it is
	plain = listen(newApp())
	collector = testkit.StartCollector()
	address = listen(newApp())
	os.Exit(m.Run())
}

func listen(app *fiber.App) string {
	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		panic(err)
	}
	go func() { _ = app.Listener(listener, fiber.ListenConfig{DisableStartupMessage: true}) }()
	return "http://" + listener.Addr().String()
}

type Order struct {
	Amount int    `json:"amount" query:"amount" validate:"min=1"`
	Email  string `json:"email" validate:"required,email"`
}

type Orders struct{}

func (o *Orders) Get(c fiber.Ctx) error {
	fiberlog.Warnf("loading order %s", c.Params("id"))
	order, err := find(c, c.Params("id"))
	if err != nil {
		return fiber.NewError(fiber.StatusNotFound, err.Error())
	}
	return c.JSON(order)
}

func find(ctx context.Context, id string) (order *Order, err error) {
	defer vittas.Trace(&ctx, &err)()
	time.Sleep(2 * time.Millisecond)
	if id == "404" {
		return nil, fmt.Errorf("order %s does not exist", id)
	}
	return &Order{Amount: 3, Email: "ada@example.com"}, nil
}

func (o *Orders) Create(c fiber.Ctx) error {
	var order Order
	if err := c.Bind().Body(&order); err != nil {
		return fiber.NewError(fiber.StatusBadRequest, "not an order")
	}
	return c.Status(fiber.StatusCreated).JSON(order)
}

type Rules struct{ validator *validator.Validate }

func (r Rules) Validate(value any) error { return r.validator.Struct(value) }

type Pages struct{}

func (Pages) Load() error { return nil }

func (Pages) Render(writer io.Writer, name string, _ any, _ ...string) error {
	time.Sleep(2 * time.Millisecond)
	_, err := io.WriteString(writer, "<h1>"+name+"</h1>")
	return err
}

func Tenant(c fiber.Ctx) error {
	c.Locals("tenant", "acme")
	err := c.Next()
	time.Sleep(2 * time.Millisecond)
	return err
}

func RequireUser(role string) fiber.Handler {
	return func(c fiber.Ctx) error {
		if c.Get("Authorization") != role {
			return fiber.ErrUnauthorized
		}
		return c.Next()
	}
}

func AnswerErrors(c fiber.Ctx, err error) error {
	c.Set("X-Failed", "yes")
	return fiber.DefaultErrorHandler(c, err)
}

type slowJSON struct{}

func (slowJSON) MarshalJSON() ([]byte, error) {
	time.Sleep(2 * time.Millisecond)
	return json.Marshal("slow")
}

func newApp() *fiber.App {
	orders := &Orders{}
	app := vittasfiber.New(fiber.Config{StructValidator: Rules{validator.New()}, Views: Pages{}, ErrorHandler: AnswerErrors, BodyLimit: 1000})
	app.Use(recover.New(), cors.New())
	app.Get("/", func(c fiber.Ctx) error { return c.SendString("Hello") })
	app.Get("/page", func(c fiber.Ctx) error { return c.Render("page", nil) })
	app.Get("/large", func(c fiber.Ctx) error { return c.JSON(slowJSON{}) })
	app.Get("/slow", timeout.New(func(c fiber.Ctx) error {
		time.Sleep(50 * time.Millisecond)
		return c.SendString("late")
	}, timeout.Config{Timeout: 10 * time.Millisecond}))
	app.Get("/stream", func(c fiber.Ctx) error {
		return c.SendStreamWriter(func(writer *bufio.Writer) { _, _ = writer.WriteString("part by part") })
	})
	app.Get("/std", func(w http.ResponseWriter, _ *http.Request) { _, _ = io.WriteString(w, "std") })
	group := app.Group("/orders", Tenant)
	group.Get("/:id", RequireUser("admin"), orders.Get)
	group.Post("/", orders.Create)
	own := app.Group("/own", func(c fiber.Ctx) error {
		if c.Query("slow") != "" {
			time.Sleep(2 * time.Millisecond)
		}
		return c.Next()
	})
	own.Get("/error", func(fiber.Ctx) error { return errors.New("the printer is out of paper") })
	own.All("/panic", func(fiber.Ctx) error { panic("the printer is on fire") })
	// Not measured by itself, but its routes become a part of the app
	admin := fiber.New()
	admin.Use(RequireUser("admin"))
	admin.Get("/users/:name", func(c fiber.Ctx) error { return c.SendString(c.Params("name")) })
	app.Use("/admin", admin)
	inside := vittasfiber.New(fiber.Config{})
	inside.Get("/users/:name", func(c fiber.Ctx) error { return c.SendString(c.Params("name")) })
	app.Use("/inside", inside)
	app.Use("/files", static.New("."))
	return app
}

func get(t *testing.T, path string, headers ...string) testkit.Answer {
	t.Helper()
	return collector.Send(t, http.MethodGet, address+path, "", headers...)
}

func TestEveryFunctionOfARouteIsAStep(t *testing.T) {
	answer := get(t, "/orders/7", "Authorization: admin")
	testkit.Equal(t, answer.Body, `{"amount":3,"email":"ada@example.com"}`)
	testkit.Equal(t, answer.Trace.Outline(), strings.TrimSpace(`
request GET /orders/:id
  middleware recover
  middleware cors
  middleware vittasfiber_test.Tenant
  guard RequireUser
  handler vittasfiber_test.Orders.Get
    provider vittasfiber_test.find
  middleware vittasfiber_test.Tenant after next()`))
	request := answer.Trace.Entry()
	for name, value := range map[string]string{
		"http.request.method": "GET", "http.route": "/orders/:id", "http.response.status_code": "200", "url.path": "/orders/:id",
		"http.request.body.size": "0", "http.response.body.size": "38", "fw.name": "fiber", "server.address": "127.0.0.1", "url.scheme": "http",
	} {
		testkit.Equal(t, request.Attributes[name], value)
	}
	handler := answer.Trace.Find(t, "vittasfiber_test.Orders.Get")
	testkit.Equal(t, handler.Attributes["fw.native"], "handler func")
	line := collector.Logs(t, func(line testkit.Log) bool { return line.TraceID == request.TraceID })[0]
	testkit.Equal(t, line.Message, "loading order 7")
	testkit.Equal(t, line.SpanID, handler.ID)
}

func TestTheAppAnswersTheSameWithoutTheSDK(t *testing.T) {
	for _, each := range []struct{ method, path, body string }{
		{"GET", "/", ""}, {"HEAD", "/", ""}, {"OPTIONS", "/", ""}, {"DELETE", "/", ""}, {"GET", "/nowhere", ""}, {"GET", "/page", ""},
		{"GET", "/orders/7", ""}, {"GET", "/orders/7/items", ""}, {"POST", "/orders", `{"amount":1,"email":"ada@example.com"}`},
		{"POST", "/orders", `{"amount":"1"}`}, {"POST", "/orders", `{`}, {"POST", "/orders", `{"amount":0}`}, {"GET", "/own/error", ""},
		{"POST", "/orders", strings.Repeat("too long ", 200)}, {"GET", "/own/panic", ""}, {"PUT", "/own/panic", ""}, {"GET", "/slow", ""},
		{"GET", "/stream", ""}, {"GET", "/std", ""}, {"GET", "/admin/users/ada", ""}, {"GET", "/inside/users/ada", ""}, {"GET", "/files/go.mod", ""},
	} {
		t.Run(each.method+" "+each.path, func(t *testing.T) {
			testkit.Equal(t, testkit.AnswerOf(address, each.method, each.path, each.body),
				testkit.AnswerOf(plain, each.method, each.path, each.body))
		})
	}
}

func TestTheRouteIsKnownWhenAGuardRejects(t *testing.T) {
	for path, route := range map[string]string{"/orders/7": "/orders/:id", "/admin/users/ada": "/admin/users/:name"} {
		answer := get(t, path)
		testkit.Equal(t, answer.Status, http.StatusUnauthorized)
		request := answer.Trace.Entry()
		testkit.Equal(t, request.Name, "GET "+route)
		testkit.Equal(t, request.Attributes["http.response.status_code"], "401")
		testkit.Equal(t, request.Failed, false)
		testkit.Equal(t, answer.Trace.Find(t, "RequireUser").Layer(), "guard")
	}
}

func TestRoutesOfMountedAppsAreMeasured(t *testing.T) {
	testkit.Equal(t, get(t, "/inside/users/ada").Trace.Outline(), strings.TrimSpace(`
request GET /inside/users/:name
  middleware recover
  middleware cors
  handler GET /inside/users/:name`))
	testkit.Equal(t, get(t, "/std").Trace.Find(t, "GET /std").Attributes["fw.layer"], "request")
}

func TestARequestWithoutARouteHasNone(t *testing.T) {
	answer := get(t, "/own/nowhere")
	testkit.Equal(t, answer.Status, http.StatusNotFound)
	testkit.Equal(t, answer.Trace.Entry().Name, "GET")
	testkit.Equal(t, collector.Send(t, http.MethodDelete, address+"/page", "").Trace.Entry().Name, "DELETE")
}

func TestABodyThatBreaksTheRulesNamesItsFields(t *testing.T) {
	wrongType := collector.Send(t, http.MethodPost, address+"/orders", `{"amount":"secret"}`, "Content-Type: application/json")
	testkit.Equal(t, wrongType.Status, http.StatusBadRequest)
	step := wrongType.Trace.Find(t, "vittasfiber_test.Order (body)")
	testkit.Equal(t, step.Layer(), "pipe")
	testkit.Equal(t, step.Attributes["fw.invalid"], "amount: Expected number")
	testkit.Equal(t, step.Failed, false)
	broken := collector.Send(t, http.MethodPost, address+"/orders", `{"amount":0,"email":"secret"}`, "Content-Type: application/json")
	testkit.Equal(t, broken.Trace.Find(t, "vittasfiber_test.Order (rules)").Attributes["fw.invalid"], "Amount: min\nEmail: email")
}

func TestErrorsAndPanicsBelongToTheirHandler(t *testing.T) {
	failed := get(t, "/own/error")
	testkit.Equal(t, failed.Status, http.StatusInternalServerError)
	testkit.Equal(t, strings.Join(failed.Trace.Exceptions(), "\n"), "GET /own/error: error: the printer is out of paper")
	answer := get(t, "/own/panic")
	testkit.Equal(t, answer.Status, http.StatusInternalServerError)
	testkit.Equal(t, strings.Join(answer.Trace.Exceptions(), "\n"), "GET /own/panic: panic: the printer is on fire")
	handler := answer.Trace[slices.IndexFunc(answer.Trace, func(span testkit.Span) bool { return len(span.Exceptions) > 0 })]
	first := strings.Split(handler.Exceptions[0]["exception.stacktrace"], "\n")[1]
	testkit.Equal(t, strings.Contains(first, "vittasfiber_test.newApp.func"), true)
}

func TestARequestThatTakesTooLongHasItsStatusAndRoute(t *testing.T) {
	answer := get(t, "/slow")
	request := answer.Trace.Entry()
	testkit.Equal(t, request.Name, "GET /slow")
	testkit.Equal(t, request.Attributes["http.response.status_code"], strconv.Itoa(answer.Status))
	testkit.Equal(t, request.Failed, true)
}

func TestABodyThatTheServerRefusesHasItsStatus(t *testing.T) {
	answer := collector.Send(t, http.MethodPost, address+"/orders", strings.Repeat("too long ", 200))
	testkit.Equal(t, answer.Status, http.StatusRequestEntityTooLarge)
	testkit.Equal(t, answer.Trace.Entry().Attributes["http.response.status_code"], "413")
}

func TestMiddlewareWithoutANameIsShownWhenItIsSlow(t *testing.T) {
	testkit.Equal(t, get(t, "/own/error?slow=1").Trace.Outline(), strings.TrimSpace(`
request GET /own/error
  middleware recover
  middleware cors
  middleware middleware on /own
  handler GET /own/error
  middleware vittasfiber_test.AnswerErrors`))
}

func TestTheAnswerIsAStepWhenItIsLarge(t *testing.T) {
	testkit.Equal(t, get(t, "/large").Trace.Find(t, "write response").Attributes["fw.native"], "c.JSON")
	testkit.Equal(t, get(t, "/page").Trace.Find(t, "render page").Attributes["fw.native"], "c.Render")
}

func TestRequestsOfTheClientOfFiberContinueTheTrace(t *testing.T) {
	app := vittasfiber.New(fiber.Config{})
	app.Get("/caller", func(c fiber.Ctx) error {
		response, err := client.Get(address + "/orders/123456?token=secret")
		if err != nil {
			return err
		}
		defer response.Close()
		return c.SendStatus(response.StatusCode())
	})
	answer := collector.Send(t, http.MethodGet, listen(app)+"/caller", "")
	sent := answer.Trace[slices.IndexFunc(answer.Trace, func(span testkit.Span) bool { return span.Layer() == "external" })]
	testkit.Equal(t, sent.Attributes["fw.native"], "fasthttp client")
	testkit.Equal(t, sent.Attributes["http.response.status_code"], "401")
	testkit.Equal(t, strings.Contains(sent.Attributes["url.full"], "secret"), false)
	received := answer.Trace[slices.IndexFunc(answer.Trace, func(span testkit.Span) bool { return span.Name == "GET /orders/:id" })]
	testkit.Equal(t, received.ParentID, sent.ID)
}

// What the processes of the test below do
func crash() {
	app := vittasfiber.New(fiber.Config{})
	if os.Getenv("CRASH") == "yes" {
		app.Get("/crash", func(fiber.Ctx) error { panic("nobody catches this") })
		_, _ = http.Get(listen(app) + "/crash")
		time.Sleep(time.Minute)
	}
	vittas.Flush()
	os.Exit(0)
}

func TestARequestWhosePanicEndsTheProcessIsSentOnce(t *testing.T) {
	folder := t.TempDir()
	start := func(crash string) string {
		command := exec.Command(os.Args[0])
		command.Env = append(os.Environ(), "CRASH="+crash, "TMPDIR="+folder, "OTEL_SERVICE_NAME=crashing")
		output, _ := command.CombinedOutput()
		return string(output)
	}
	if output := start("yes"); !strings.Contains(output, "panic: nobody catches this") {
		t.Fatalf("the app did not crash as usual\n%s", output)
	}
	// It would find what Go wrote about the crash
	start("no")
	failed := testkit.Wait(t, collector, func(spans []testkit.Span, _ []testkit.Log, _ []testkit.Metric) (found []testkit.Span) {
		for _, span := range spans {
			if span.Resource["service.name"] == "crashing" && span.Failed {
				found = append(found, span)
			}
		}
		return found
	})
	names := []string{}
	for _, span := range failed {
		names = append(names, span.Layer()+" "+span.Name)
	}
	slices.Sort(names)
	testkit.Equal(t, strings.Join(names, "\n"), "handler crash\nrequest GET /crash")
	request := failed[slices.IndexFunc(failed, func(span testkit.Span) bool { return span.Layer() == "request" })]
	testkit.Equal(t, request.Attributes["http.response.status_code"], "500")
}
