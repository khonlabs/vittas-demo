package vittasgin_test

import (
	"context"
	"errors"
	"fmt"
	"html/template"
	"io"
	"log"
	"net/http"
	"net/http/httptest"
	"os"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/gin-gonic/gin"

	"github.com/khonlabs/vittas-poc/sdks/go/internal/testkit"
	"github.com/khonlabs/vittas-poc/sdks/go/vittas"
	"github.com/khonlabs/vittas-poc/sdks/go/vittasgin"
)

var (
	collector *testkit.Collector
	app       *httptest.Server
)

func TestMain(m *testing.M) {
	collector = testkit.StartCollector()
	gin.DefaultWriter, gin.DefaultErrorWriter = io.Discard, io.Discard
	log.SetOutput(io.Discard)
	app = httptest.NewServer(newApp(func(engine *gin.Engine) { vittasgin.Use(engine) }))
	os.Exit(m.Run())
}

type Order struct {
	Amount int    `json:"amount" binding:"required,min=1"`
	Email  string `json:"email" binding:"required,email"`
}

var errNoStock = errors.New("no stock left")

type Orders struct{}

func (o *Orders) Get(c *gin.Context) {
	log.Print("loading order " + c.Param("id"))
	order, err := find(c, c.Param("id"))
	if err != nil {
		c.AbortWithStatusJSON(http.StatusNotFound, gin.H{"error": err.Error()})
		return
	}
	c.JSON(http.StatusOK, order)
}

func find(ctx context.Context, id string) (order *Order, err error) {
	defer vittas.Trace(&ctx, &err)()
	time.Sleep(2 * time.Millisecond)
	if id == "404" {
		return nil, fmt.Errorf("order %s does not exist", id)
	}
	return &Order{Amount: 3, Email: "ada@example.com"}, nil
}

func (o *Orders) Create(c *gin.Context) {
	var order Order
	if err := c.ShouldBindJSON(&order); err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": err.Error()})
		return
	}
	c.JSON(http.StatusCreated, order)
}

func Tenant(c *gin.Context) {
	c.Set("tenant", "acme")
	c.Next()
	time.Sleep(2 * time.Millisecond)
}

func RequireUser(role string) gin.HandlerFunc {
	return func(c *gin.Context) {
		if c.GetHeader("Authorization") != role {
			c.AbortWithStatusJSON(http.StatusUnauthorized, gin.H{"error": "who are you?"})
		}
	}
}

// Turns errors that handlers reported into an answer, as many apps do
func ErrorPage(c *gin.Context) {
	c.Next()
	if err := c.Errors.Last(); err != nil && !c.Writer.Written() {
		status := http.StatusInternalServerError
		if errors.Is(err, errNoStock) {
			status = http.StatusConflict
		}
		c.JSON(status, gin.H{"error": err.Error()})
	}
}

func newApp(measure func(*gin.Engine)) *gin.Engine {
	r := gin.Default()
	measure(r)
	r.HandleMethodNotAllowed = true
	r.SetHTMLTemplate(template.Must(template.New("page").Parse("<h1>{{.}}</h1>")))
	r.HTMLRender = vittasgin.Views(r.HTMLRender)
	orders := &Orders{}
	r.GET("/", func(c *gin.Context) { c.String(http.StatusOK, "Hello") })
	api := r.Group("/orders", Tenant, RequireUser("admin"))
	api.GET("/:id", orders.Get)
	api.POST("", orders.Create)
	failing := r.Group("/failing", ErrorPage)
	failing.GET("/stock", func(c *gin.Context) { _ = c.Error(errNoStock) })
	failing.GET("/several", func(c *gin.Context) {
		_ = c.Error(errors.New("first problem"))
		_ = c.Error(errors.New("second problem"))
	})
	failing.GET("/own", func(c *gin.Context) {
		vittas.RecordError(c, errors.New("answered by itself"))
		c.String(http.StatusInternalServerError, "sorry")
	})
	r.GET("/panic", func(c *gin.Context) { panic("the printer is on fire") })
	r.GET("/abort", func(c *gin.Context) { panic(http.ErrAbortHandler) })
	r.GET("/name", func(c *gin.Context) { c.String(http.StatusOK, "%s %t", c.HandlerName(), c.IsAborted()) }, func(*gin.Context) {})
	r.GET("/view", func(c *gin.Context) { c.HTML(http.StatusOK, "page", "Orders") })
	r.GET("/slow-view", func(c *gin.Context) { c.HTML(http.StatusOK, "page", slowText{}) })
	r.GET("/moved", func(c *gin.Context) {
		c.Request.URL.Path = "/"
		r.HandleContext(c)
	})
	r.GET("/socket", func(c *gin.Context) {
		connection, _, err := http.NewResponseController(c.Writer).Hijack()
		if err != nil {
			c.String(http.StatusInternalServerError, "cannot upgrade")
			return
		}
		defer connection.Close()
		_, _ = connection.Write([]byte("HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n"))
		time.Sleep(50 * time.Millisecond)
	})
	r.GET("/later", func(c *gin.Context) {
		copied := c.Copy()
		copied.Set("user", "42")
		vittas.Go(copied, "send email", func(ctx context.Context) {
			time.Sleep(20 * time.Millisecond)
			if ctx.Err() == nil {
				usersOfLaterWork <- ctx.Value("user")
			}
		})
		c.Status(http.StatusAccepted)
	})
	return r
}

// What work in the background read after its request was over
var usersOfLaterWork = make(chan any, 100)

type slowText struct{}

func (slowText) String() string {
	time.Sleep(2 * time.Millisecond)
	return "slow"
}

func get(t *testing.T, path string, headers ...string) testkit.Answer {
	t.Helper()
	return collector.Send(t, http.MethodGet, app.URL+path, "", headers...)
}

func TestEveryFunctionOfARouteIsAStep(t *testing.T) {
	answer := get(t, "/orders/7", "Authorization: admin")
	testkit.Equal(t, answer.Body, `{"amount":3,"email":"ada@example.com"}`)
	testkit.Equal(t, answer.Trace.Outline(), strings.TrimSpace(`
request GET /orders/:id
  middleware Logger
  middleware Recovery
  middleware vittasgin_test.Tenant
  guard RequireUser
  handler vittasgin_test.Orders.Get
    provider vittasgin_test.find
  middleware vittasgin_test.Tenant after next()`))
	request := answer.Trace.Entry()
	for name, value := range map[string]string{
		"http.request.method": "GET", "http.route": "/orders/:id", "http.response.status_code": "200", "url.path": "/orders/:id",
		"url.scheme": "http", "server.address": "127.0.0.1", "http.response.body.size": "38", "fw.name": "gin",
	} {
		testkit.Equal(t, request.Attributes[name], value)
	}
	handler := answer.Trace.Find(t, "vittasgin_test.Orders.Get")
	testkit.Equal(t, handler.Attributes["fw.native"], "handler func")
	testkit.Equal(t, handler.Attributes["fw.module"], "github.com/khonlabs/vittas-poc/sdks/go/vittasgin_test")
	line := collector.Logs(t, func(line testkit.Log) bool {
		return line.Message == "loading order 7" && line.TraceID == request.TraceID
	})[0]
	testkit.Equal(t, line.SpanID, handler.ID)
}

func TestTheAppAnswersTheSameWithoutTheSDK(t *testing.T) {
	plain := httptest.NewServer(newApp(func(*gin.Engine) {}))
	defer plain.Close()
	for _, each := range []struct{ method, path, body string }{
		{"GET", "/", ""}, {"HEAD", "/", ""}, {"DELETE", "/", ""}, {"GET", "/nowhere", ""}, {"GET", "/orders/7/", ""},
		{"GET", "/orders/7", ""}, {"GET", "/orders/404", ""}, {"POST", "/orders", `{"amount":1,"email":"ada@example.com"}`},
		{"POST", "/orders", `{"amount":"1"}`}, {"POST", "/orders", `{`}, {"POST", "/orders", ""},
		{"GET", "/failing/stock", ""}, {"GET", "/failing/several", ""}, {"GET", "/panic", ""}, {"GET", "/abort", ""},
		{"GET", "/name", ""}, {"GET", "/view", ""}, {"GET", "/moved", ""}, {"GET", "/later", ""},
	} {
		t.Run(each.method+" "+each.path, func(t *testing.T) {
			testkit.Equal(t, testkit.AnswerOf(app.URL, each.method, each.path, each.body),
				testkit.AnswerOf(plain.URL, each.method, each.path, each.body))
		})
	}
}

func TestAGuardThatRejectsIsShownWithoutFailing(t *testing.T) {
	answer := get(t, "/orders/7")
	testkit.Equal(t, answer.Status, http.StatusUnauthorized)
	testkit.Equal(t, answer.Trace.Outline(), strings.TrimSpace(`
request GET /orders/:id
  middleware Logger
  middleware Recovery
  middleware vittasgin_test.Tenant
  guard RequireUser
  middleware vittasgin_test.Tenant after next()`))
	for _, span := range answer.Trace {
		testkit.Equal(t, span.Failed, false)
	}
}

func TestSomethingThatDoesNotExistIsNoFailure(t *testing.T) {
	answer := get(t, "/orders/404", "Authorization: admin")
	step := answer.Trace.Find(t, "vittasgin_test.find")
	testkit.Equal(t, step.Attributes["error.type"], "error")
	testkit.Equal(t, step.Failed, false)
	testkit.Equal(t, len(answer.Trace.Exceptions()), 0)
}

func TestABodyThatBreaksTheRulesNamesItsFields(t *testing.T) {
	answer := collector.Send(t, http.MethodPost, app.URL+"/orders", `{"amount":-1,"email":"secret"}`, "Authorization: admin")
	testkit.Equal(t, answer.Status, http.StatusBadRequest)
	step := answer.Trace.Find(t, "vittasgin_test.Order (body)")
	testkit.Equal(t, step.Layer(), "pipe")
	testkit.Equal(t, step.Attributes["fw.native"], "ShouldBindJSON")
	testkit.Equal(t, step.Attributes["fw.invalid"], "Amount: min\nEmail: email")
	testkit.Equal(t, step.Failed, false)
	if text := fmt.Sprint(answer.Trace); strings.Contains(text, "secret") {
		t.Errorf("the value was sent\n%s", text)
	}
}

func TestErrorsThatAHandlerReportsBelongToIt(t *testing.T) {
	answer := get(t, "/failing/several")
	testkit.Equal(t, answer.Status, http.StatusInternalServerError)
	testkit.Equal(t, strings.Join(answer.Trace.Exceptions(), "\n"), "GET /failing/several: error: first problem\nsecond problem")
	testkit.Equal(t, answer.Trace.Entry().Failed, true)

	answer = get(t, "/failing/stock")
	testkit.Equal(t, answer.Status, http.StatusConflict)
	testkit.Equal(t, len(answer.Trace.Exceptions()), 0)

	answer = get(t, "/failing/own")
	testkit.Equal(t, strings.Join(answer.Trace.Exceptions(), "\n"), "GET /failing/own: error: answered by itself")
}

func TestAPanicIsRecordedWhereItHappened(t *testing.T) {
	answer := get(t, "/panic")
	testkit.Equal(t, answer.Status, http.StatusInternalServerError)
	testkit.Equal(t, strings.Join(answer.Trace.Exceptions(), "\n"), "GET /panic: panic: the printer is on fire")
	handler := answer.Trace[slices.IndexFunc(answer.Trace, func(span testkit.Span) bool { return len(span.Exceptions) > 0 })]
	first := strings.Split(handler.Exceptions[0]["exception.stacktrace"], "\n")[1]
	testkit.Equal(t, strings.Contains(first, "vittasgin_test.newApp.func"), true)
}

func TestARequestWithoutARouteHasNone(t *testing.T) {
	answer := get(t, "/nowhere")
	testkit.Equal(t, answer.Trace.Outline(), "request GET\n  middleware Logger\n  middleware Recovery")
	testkit.Equal(t, answer.Trace.Entry().Attributes["http.route"], "")
}

func TestARewrittenRequestStaysOne(t *testing.T) {
	answer := get(t, "/moved")
	testkit.Equal(t, answer.Body, "Hello")
	testkit.Equal(t, answer.Trace.Outline(), strings.TrimSpace(`
request GET /
  middleware Logger
  middleware Recovery
  handler GET /moved
  middleware Logger
  middleware Recovery
  handler GET /`))
}

func TestAWebSocketHasTheRouteAndTheStepsOfItsRequest(t *testing.T) {
	answer := get(t, "/socket", "Connection: Upgrade", "Upgrade: websocket")
	testkit.Equal(t, answer.Status, http.StatusSwitchingProtocols)
	request := answer.Trace.Entry()
	testkit.Equal(t, request.Attributes["http.response.status_code"], "101")
	testkit.Equal(t, answer.Trace.Outline(), "request GET /socket\n  middleware Logger\n  middleware Recovery\n  handler GET /socket")
}

func TestACallerWhoWaitedTooLongGot503(t *testing.T) {
	engine := gin.New()
	vittasgin.Use(engine)
	engine.GET("/slow", func(c *gin.Context) {
		<-c.Request.Context().Done()
		c.String(http.StatusOK, "done")
	})
	server := httptest.NewServer(http.TimeoutHandler(engine, 10*time.Millisecond, "too slow"))
	defer server.Close()
	answer := collector.Send(t, http.MethodGet, server.URL+"/slow", "")
	testkit.Equal(t, answer.Status, http.StatusServiceUnavailable)
	testkit.Equal(t, answer.Trace.Entry().Attributes["http.response.status_code"], "503")
}

func TestWorkInTheBackgroundGoesOnAfterTheAnswer(t *testing.T) {
	answer := get(t, "/later")
	request := answer.Trace.Entry()
	step := collector.Step(t, request.TraceID, "send email")
	testkit.Equal(t, step.End.After(request.End), true)
	testkit.Equal(t, <-usersOfLaterWork, any("42"))
}

func TestTheTimeOfAViewIsAStep(t *testing.T) {
	answer := get(t, "/slow-view")
	testkit.Equal(t, answer.Body, "<h1>slow</h1>")
	step := answer.Trace.Find(t, "render page")
	testkit.Equal(t, step.Attributes["fw.native"], "c.HTML")
	// Vittas would count a server span as one more request
	testkit.Equal(t, step.Kind.String(), "SPAN_KIND_INTERNAL")
}

func TestGoStillClosesAWebSocketThatTheAppForgets(t *testing.T) {
	engine := gin.New()
	vittasgin.Use(engine)
	engine.GET("/socket", func(c *gin.Context) { testkit.ForgetSocket(c.Writer) })
	testkit.ExpectForgottenSocketToClose(t, engine, "/socket")
}
