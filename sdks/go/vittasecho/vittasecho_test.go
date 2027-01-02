package vittasecho_test

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"html/template"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"os"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/go-playground/validator/v10"
	"github.com/labstack/echo/v5"
	"github.com/labstack/echo/v5/middleware"

	"github.com/khonlabs/vittas-poc/sdks/go/internal/testkit"
	"github.com/khonlabs/vittas-poc/sdks/go/vittas"
	"github.com/khonlabs/vittas-poc/sdks/go/vittasecho"
)

var (
	collector *testkit.Collector
	app       *httptest.Server
	// Made while nothing is measured, so it is Echo as it is
	plain http.Handler
)

func TestMain(m *testing.M) {
	plain = newApp()
	collector = testkit.StartCollector()
	app = httptest.NewServer(newApp())
	os.Exit(m.Run())
}

type Order struct {
	Amount int    `json:"amount" validate:"min=1"`
	Email  string `json:"email" validate:"required,email"`
}

type Orders struct{}

func (o *Orders) Get(c *echo.Context) error {
	c.Logger().Info("loading order", "id", c.Param("id"))
	order, err := find(c.Request().Context(), c.Param("id"))
	if err != nil {
		return echo.ErrNotFound.Wrap(err)
	}
	return c.JSON(http.StatusOK, order)
}

func find(ctx context.Context, id string) (order *Order, err error) {
	defer vittas.Trace(&ctx, &err)()
	time.Sleep(2 * time.Millisecond)
	if id == "404" {
		return nil, fmt.Errorf("order %s does not exist", id)
	}
	return &Order{Amount: 3, Email: "ada@example.com"}, nil
}

func (o *Orders) Create(c *echo.Context) error {
	var order Order
	if err := c.Bind(&order); err != nil {
		return err
	}
	if err := c.Validate(&order); err != nil {
		return echo.ErrBadRequest.Wrap(err)
	}
	return c.JSON(http.StatusCreated, order)
}

type Rules struct{ validator *validator.Validate }

func (r Rules) Validate(value any) error { return r.validator.Struct(value) }

func Tenant(next echo.HandlerFunc) echo.HandlerFunc {
	return func(c *echo.Context) error {
		c.Set("tenant", "acme")
		err := next(c)
		time.Sleep(2 * time.Millisecond)
		return err
	}
}

func RequireUser(role string) echo.MiddlewareFunc {
	return func(next echo.HandlerFunc) echo.HandlerFunc {
		return func(c *echo.Context) error {
			if c.Request().Header.Get("Authorization") != role {
				return echo.ErrUnauthorized
			}
			return next(c)
		}
	}
}

func AnswerErrors(c *echo.Context, err error) {
	c.Response().Header().Set("X-Failed", "yes")
	echo.DefaultHTTPErrorHandler(false)(c, err)
}

type slowJSON struct{}

func (slowJSON) MarshalJSON() ([]byte, error) {
	time.Sleep(2 * time.Millisecond)
	return json.Marshal("slow")
}

func newApp() http.Handler {
	orders := &Orders{}
	e := vittasecho.New()
	e.Logger = slog.New(slog.NewJSONHandler(io.Discard, nil))
	e.Pre(middleware.RemoveTrailingSlash())
	e.Use(middleware.Recover(), middleware.CORS("*"))
	e.Validator = vittasecho.Rules(Rules{validator.New()})
	e.HTTPErrorHandler = AnswerErrors
	e.Renderer = vittasecho.Views(&echo.TemplateRenderer{Template: template.Must(template.New("page").Funcs(template.FuncMap{"wait": func() string {
		time.Sleep(2 * time.Millisecond)
		return "Hello"
	}}).Parse(`<h1>{{wait}}</h1>`))})
	e.GET("/", func(c *echo.Context) error { return c.String(http.StatusOK, "Hello") })
	e.GET("/page", func(c *echo.Context) error { return c.Render(http.StatusOK, "page", nil) })
	e.GET("/large", func(c *echo.Context) error { return c.JSON(http.StatusOK, slowJSON{}) })
	group := e.Group("/orders", Tenant)
	group.GET("/:id", orders.Get, RequireUser("admin"))
	group.POST("", orders.Create)
	own := e.Group("/own", func(next echo.HandlerFunc) echo.HandlerFunc {
		return func(c *echo.Context) error {
			if c.QueryParam("slow") != "" {
				time.Sleep(2 * time.Millisecond)
			}
			return next(c)
		}
	})
	own.GET("/error", func(*echo.Context) error { return errors.New("the printer is out of paper") })
	own.Any("/panic", func(*echo.Context) error { panic("the printer is on fire") })
	own.GET("/abort", func(*echo.Context) error { panic(http.ErrAbortHandler) })
	own.GET("/after", func(c *echo.Context) error {
		_ = c.String(http.StatusAccepted, "accepted")
		return errors.New("too late")
	})
	e.GET("/std", echo.WrapHandler(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { _, _ = io.WriteString(w, "std") })))
	e.GET("/socket", func(c *echo.Context) error {
		connection, _, err := c.Response().(http.Hijacker).Hijack()
		if err != nil {
			return err
		}
		defer connection.Close()
		_, _ = connection.Write([]byte("HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n"))
		time.Sleep(50 * time.Millisecond)
		return nil
	})
	return e
}

func get(t *testing.T, path string, headers ...string) testkit.Answer {
	t.Helper()
	return collector.Send(t, http.MethodGet, app.URL+path, "", headers...)
}

func TestEveryFunctionOfARouteIsAStep(t *testing.T) {
	answer := get(t, "/orders/7", "Authorization: admin")
	testkit.Equal(t, answer.Body, `{"amount":3,"email":"ada@example.com"}`+"\n")
	testkit.Equal(t, answer.Trace.Outline(), strings.TrimSpace(`
request GET /orders/:id
  middleware RemoveTrailingSlash
  middleware Recover
  middleware CORS
  middleware vittasecho_test.Tenant
  guard RequireUser
  handler vittasecho_test.Orders.Get
    provider vittasecho_test.find
  middleware vittasecho_test.Tenant after next()`))
	request := answer.Trace.Entry()
	for name, value := range map[string]string{
		"http.request.method": "GET", "http.route": "/orders/:id", "http.response.status_code": "200", "url.path": "/orders/:id",
		"http.response.body.size": "39", "fw.name": "echo",
	} {
		testkit.Equal(t, request.Attributes[name], value)
	}
	handler := answer.Trace.Find(t, "vittasecho_test.Orders.Get")
	testkit.Equal(t, handler.Attributes["fw.native"], "echo.HandlerFunc")
	line := collector.Logs(t, func(line testkit.Log) bool { return line.TraceID == request.TraceID })[0]
	testkit.Equal(t, line.SpanID, handler.ID)
}

func TestTheAppAnswersTheSameWithoutTheSDK(t *testing.T) {
	unmeasured := httptest.NewServer(plain)
	defer unmeasured.Close()
	for _, each := range []struct{ method, path, body string }{
		{"GET", "/", ""}, {"HEAD", "/", ""}, {"OPTIONS", "/", ""}, {"DELETE", "/", ""}, {"GET", "/nowhere", ""}, {"GET", "/page/", ""},
		{"GET", "/orders/7", ""}, {"GET", "/orders/7/items", ""}, {"POST", "/orders", `{"amount":1,"email":"ada@example.com"}`},
		{"POST", "/orders", `{"amount":"1"}`}, {"POST", "/orders", `{`}, {"POST", "/orders", `{"amount":0}`}, {"GET", "/own/error", ""},
		{"GET", "/own/panic", ""}, {"PUT", "/own/panic", ""}, {"GET", "/own/abort", ""}, {"GET", "/own/after", ""}, {"GET", "/std", ""},
	} {
		t.Run(each.method+" "+each.path, func(t *testing.T) {
			testkit.Equal(t, testkit.AnswerOf(app.URL, each.method, each.path, each.body),
				testkit.AnswerOf(unmeasured.URL, each.method, each.path, each.body))
		})
	}
}

func TestTheRouteIsKnownWhenAGuardRejects(t *testing.T) {
	answer := get(t, "/orders/7")
	testkit.Equal(t, answer.Status, http.StatusUnauthorized)
	request := answer.Trace.Entry()
	testkit.Equal(t, request.Name, "GET /orders/:id")
	testkit.Equal(t, request.Attributes["http.response.status_code"], "401")
	testkit.Equal(t, request.Failed, false)
	testkit.Equal(t, answer.Trace.Find(t, "RequireUser").Layer(), "guard")
}

func TestARequestWithoutARouteHasNone(t *testing.T) {
	for _, path := range []string{"/nowhere", "/own/nowhere"} {
		answer := get(t, path)
		testkit.Equal(t, answer.Status, http.StatusNotFound)
		testkit.Equal(t, answer.Trace.Entry().Name, "GET")
	}
	testkit.Equal(t, collector.Send(t, http.MethodDelete, app.URL+"/page", "").Trace.Entry().Name, "DELETE")
}

func TestABodyThatBreaksTheRulesNamesItsFields(t *testing.T) {
	wrongType := collector.Send(t, http.MethodPost, app.URL+"/orders", `{"amount":"secret"}`, "Content-Type: application/json")
	testkit.Equal(t, wrongType.Status, http.StatusBadRequest)
	step := wrongType.Trace.Find(t, "vittasecho_test.Order (request)")
	testkit.Equal(t, step.Layer(), "pipe")
	testkit.Equal(t, step.Attributes["fw.invalid"], "amount: Expected number")
	testkit.Equal(t, step.Failed, false)
	broken := collector.Send(t, http.MethodPost, app.URL+"/orders", `{"amount":0,"email":"secret"}`, "Content-Type: application/json")
	testkit.Equal(t, broken.Trace.Find(t, "vittasecho_test.Order (rules)").Attributes["fw.invalid"], "Amount: min\nEmail: email")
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
	testkit.Equal(t, strings.Contains(first, "vittasecho_test.newApp.func"), true)
}

func TestAnErrorAfterTheAnswerDoesNotChangeTheStatus(t *testing.T) {
	request := get(t, "/own/after").Trace.Entry()
	testkit.Equal(t, request.Attributes["http.response.status_code"], "202")
	testkit.Equal(t, request.Failed, false)
}

func TestMiddlewareWithoutANameIsShownWhenItIsSlow(t *testing.T) {
	testkit.Equal(t, get(t, "/own/error?slow=1").Trace.Outline(), strings.TrimSpace(`
request GET /own/error
  middleware RemoveTrailingSlash
  middleware Recover
  middleware CORS
  middleware middleware on /own/error
  handler GET /own/error
  middleware vittasecho_test.AnswerErrors`))
}

func TestAWebSocketHasTheRouteAndTheStepsOfItsRequest(t *testing.T) {
	request := get(t, "/socket", "Connection: Upgrade", "Upgrade: websocket").Trace.Entry()
	testkit.Equal(t, request.Name, "GET /socket")
	testkit.Equal(t, request.Attributes["http.response.status_code"], "101")
}

func TestACallerWhoWaitedTooLongGot503(t *testing.T) {
	e := vittasecho.New()
	e.GET("/slow", func(c *echo.Context) error {
		<-c.Request().Context().Done()
		return c.String(http.StatusOK, "done")
	})
	server := httptest.NewServer(http.TimeoutHandler(e, 10*time.Millisecond, "too slow"))
	defer server.Close()
	answer := collector.Send(t, http.MethodGet, server.URL+"/slow", "")
	testkit.Equal(t, answer.Status, http.StatusServiceUnavailable)
	testkit.Equal(t, answer.Trace.Entry().Attributes["http.response.status_code"], "503")
}

func TestTheAnswerIsAStepWhenItIsLarge(t *testing.T) {
	testkit.Equal(t, get(t, "/large").Trace.Find(t, "write response").Attributes["fw.native"], "c.JSON")
	testkit.Equal(t, get(t, "/page").Trace.Find(t, "render page").Attributes["fw.native"], "c.Render")
}

func TestAnAppInsideAnotherOneBelongsToTheSameRequest(t *testing.T) {
	inside := vittasecho.New()
	inside.GET("/inside", func(c *echo.Context) error { return c.String(http.StatusOK, "inside") })
	outside := vittasecho.New()
	outside.GET("/*", echo.WrapHandler(inside))
	server := httptest.NewServer(outside)
	defer server.Close()
	testkit.Equal(t, collector.Send(t, http.MethodGet, server.URL+"/inside", "").Trace.Outline(), strings.TrimSpace(`
request GET /inside
  handler WrapHandler
  handler GET /inside`))
}

func TestEachPartOfABatchIsARequestOfItsOwn(t *testing.T) {
	e := vittasecho.New()
	e.GET("/orders/:id", func(c *echo.Context) error {
		if c.Param("id") == "2" {
			return errors.New("the order is broken")
		}
		return c.String(http.StatusOK, "order")
	})
	e.POST("/batch", func(c *echo.Context) error {
		var all sync.WaitGroup
		for _, path := range []string{"/orders/1", "/orders/2", "/nothing"} {
			part, err := http.NewRequestWithContext(c.Request().Context(), http.MethodGet, path, nil)
			if err != nil {
				return err
			}
			all.Go(func() { e.ServeHTTP(httptest.NewRecorder(), part) })
		}
		all.Wait()
		return c.String(http.StatusOK, "done")
	})
	server := httptest.NewServer(e)
	defer server.Close()
	trace := collector.Send(t, http.MethodPost, server.URL+"/batch", "").Trace
	parents, requests := map[string]string{}, []string{}
	for _, span := range trace {
		parents[span.ID] = span.Name
	}
	for _, span := range trace {
		if span.Layer() == "request" {
			requests = append(requests, fmt.Sprintf("%s %s in %q", span.Name, span.Attributes["http.response.status_code"], parents[span.ParentID]))
		}
		for range span.Exceptions {
			requests = append(requests, span.Name+" failed")
		}
	}
	slices.Sort(requests)
	testkit.Equal(t, strings.Join(requests, "\n"), strings.TrimSpace(`
GET /orders/:id 200 in "POST /batch"
GET /orders/:id 500 in "POST /batch"
GET /orders/:id failed
GET 404 in "POST /batch"
POST /batch 200 in ""`))
}

func TestARequestThatAHandlerMovesToAnotherRouteCountsOnce(t *testing.T) {
	e := vittasecho.New()
	e.GET("/new", func(c *echo.Context) error { return c.String(http.StatusOK, "new") })
	e.GET("/old", func(c *echo.Context) error {
		moved := c.Request().Clone(c.Request().Context())
		moved.URL.Path = "/new"
		e.ServeHTTP(c.Response(), moved)
		return nil
	})
	server := httptest.NewServer(e)
	defer server.Close()
	testkit.Equal(t, collector.Send(t, http.MethodGet, server.URL+"/old", "").Trace.Outline(), strings.TrimSpace(`
request GET /new
  handler GET /old
  handler GET /new`))
}

func TestWhatEchoWritesWhileItStartsIsSent(t *testing.T) {
	e := vittasecho.NewWithConfig(echo.Config{Logger: slog.New(slog.NewJSONHandler(io.Discard, nil))})
	e.Logger.Error("the port is taken")
	collector.Logs(t, func(line testkit.Log) bool { return line.Message == "the port is taken" })
}

func TestTheFirstRequestsMayComeAtOnce(t *testing.T) {
	e := vittasecho.New()
	e.GET("/orders", func(c *echo.Context) error {
		c.Logger().Info("first orders")
		return c.JSON(http.StatusOK, "none")
	})
	e.Logger = slog.New(slog.NewJSONHandler(io.Discard, nil))
	const callers = 100
	var all sync.WaitGroup
	for range callers {
		all.Go(func() { e.ServeHTTP(httptest.NewRecorder(), httptest.NewRequest(http.MethodGet, "/orders", nil)) })
	}
	all.Wait()
	vittas.Flush()
	lines := collector.Logs(t, func(line testkit.Log) bool { return line.Message == "first orders" })
	testkit.Equal(t, len(lines), callers)
}

func TestGoStillClosesAWebSocketThatTheAppForgets(t *testing.T) {
	e := vittasecho.New()
	e.GET("/socket", func(c *echo.Context) error { testkit.ForgetSocket(c.Response()); return nil })
	testkit.ExpectForgottenSocketToClose(t, e, "/socket")
}
