package vittasecho_test

import (
	"bytes"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"strings"
	"testing"
	"testing/fstest"
	"time"

	"github.com/labstack/echo/v5"
	"github.com/labstack/echo/v5/middleware"
	"go.opentelemetry.io/otel"

	"github.com/khonlabs/vittas-poc/sdks/go/internal/testkit"
	"github.com/khonlabs/vittas-poc/sdks/go/vittasecho"
)

// Runs a test with Echo as it is, and with the SDK. Both have to give the same.
func withAndWithout(t *testing.T, run func(t *testing.T, e *echo.Echo) string) {
	t.Helper()
	testkit.Equal(t, run(t, vittasecho.New()), run(t, echo.New()))
}

// What the parts of Echo and of `net/http` do that reach deep into a request or its answer
func setupEverything(e *echo.Echo, upstream *url.URL) {
	e.Logger = slog.New(slog.NewJSONHandler(io.Discard, nil))
	e.Use(middleware.RecoverWithConfig(middleware.RecoverConfig{DisablePrintStack: true}), middleware.Secure(), middleware.BodyLimit(100))
	e.GET("/files/*", echo.StaticDirectoryHandler(fstest.MapFS{"a.txt": {Data: []byte("a file")}}, false))
	e.GET("/stream", func(c *echo.Context) error {
		for index := range 3 {
			_, _ = fmt.Fprintf(c.Response(), "data: %d\n\n", index)
			if err := http.NewResponseController(c.Response()).Flush(); err != nil {
				return err
			}
			c.Response().(http.Flusher).Flush()
		}
		return nil
	})
	e.GET("/late", func(c *echo.Context) error {
		<-c.Request().Context().Done()
		return c.Request().Context().Err()
	}, middleware.ContextTimeout(5*time.Millisecond))
	e.GET("/zipped", func(c *echo.Context) error { return c.String(http.StatusOK, strings.Repeat("text ", 500)) }, middleware.Gzip())
	e.GET("/zipped/error", func(*echo.Context) error { return errors.New("broken") }, middleware.Gzip())
	e.GET("/wrapped/:id", func(c *echo.Context) error {
		return c.JSON(http.StatusOK, []string{c.Request().PathValue("id"), c.Request().Pattern, c.Path(), c.RouteInfo().Name})
	}, echo.WrapMiddleware(func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			w.Header().Set("X-Wrapped", "yes")
			next.ServeHTTP(w, r)
		})
	}))
	e.POST("/body", func(c *echo.Context) error {
		text, err := io.ReadAll(c.Request().Body)
		if err != nil {
			return err
		}
		return c.String(http.StatusOK, string(text))
	})
	e.GET("/logged", func(*echo.Context) error { return echo.NewHTTPError(http.StatusTeapot, "") }, middleware.RequestLoggerWithConfig(middleware.RequestLoggerConfig{
		HandleError: true, LogStatus: true,
		LogValuesFunc: func(c *echo.Context, values middleware.RequestLoggerValues) error {
			c.Response().Header().Set("X-Too-Late", fmt.Sprint(values.Status))
			return nil
		},
	}))
	e.GET("/invalid", func(c *echo.Context) error { return c.Validate(c) })
	e.GET("/page", func(c *echo.Context) error { return c.Render(http.StatusOK, "page", nil) })
	e.GET("/jsonp", func(c *echo.Context) error { return c.JSONP(http.StatusOK, "call", map[string]int{"a": 1}) })
	e.GET("/unwritable", func(c *echo.Context) error { return c.JSON(http.StatusOK, func() {}) })
	e.GET("/nothing", func(*echo.Context) error { return nil })
	e.GET("/twice", func(c *echo.Context) error {
		c.Echo().HTTPErrorHandler(c, echo.ErrForbidden)
		return echo.NewHTTPError(http.StatusConflict, "")
	})
	group := e.Group("/group", func(next echo.HandlerFunc) echo.HandlerFunc {
		return func(c *echo.Context) error {
			c.Response().Header().Set("X-Group", c.Path())
			return next(c)
		}
	})
	group.GET("/inside", func(c *echo.Context) error { return c.NoContent(http.StatusNoContent) })
	e.RouteNotFound("/shop/*", func(c *echo.Context) error { return c.String(http.StatusOK, "the page of the shop") })
	e.Group("/upstream", middleware.Proxy(middleware.NewRoundRobinBalancer([]*middleware.ProxyTarget{{URL: upstream}}))).Any("/*", func(*echo.Context) error { return echo.ErrNotFound })
}

func TestWhatEchoOffersWorksTheSameWithTheSDK(t *testing.T) {
	behind := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("X-Behind", r.URL.Path)
		w.WriteHeader(http.StatusAccepted)
	}))
	defer behind.Close()
	upstream, _ := url.Parse(behind.URL)
	measured, plain := vittasecho.New(), echo.New()
	setupEverything(measured, upstream)
	setupEverything(plain, upstream)
	with, without := httptest.NewServer(measured), httptest.NewServer(plain)
	defer with.Close()
	defer without.Close()
	for _, each := range []struct{ method, path, body string }{
		{"GET", "/files/a.txt", ""}, {"HEAD", "/files/a.txt", ""}, {"GET", "/files/b.txt", ""}, {"GET", "/files/%2e%2e%2fa", ""},
		{"GET", "/stream", ""}, {"GET", "/late", ""}, {"GET", "/zipped", ""}, {"GET", "/zipped/error", ""}, {"GET", "/wrapped/7", ""},
		{"POST", "/body", "short"}, {"POST", "/body", strings.Repeat("long", 100)}, {"GET", "/logged", ""}, {"GET", "/invalid", ""},
		{"GET", "/page", ""}, {"GET", "/jsonp", ""}, {"GET", "/unwritable", ""}, {"GET", "/nothing", ""}, {"HEAD", "/nothing", ""},
		{"GET", "/twice", ""}, {"GET", "/group/inside", ""}, {"GET", "/group/nowhere", ""}, {"POST", "/group/inside", ""},
		{"OPTIONS", "/group/inside", ""}, {"GET", "/shop/cart", ""}, {"GET", "/upstream/orders", ""}, {"BREW", "/nothing", ""},
	} {
		t.Run(each.method+" "+each.path, func(t *testing.T) {
			testkit.Equal(t, testkit.AnswerOf(with.URL, each.method, each.path, each.body),
				testkit.AnswerOf(without.URL, each.method, each.path, each.body))
		})
	}
}

func TestTheFilesOfAnUploadAreDeletedAfterTheRequest(t *testing.T) {
	folder := t.TempDir()
	t.Setenv("TMPDIR", folder)
	config := echo.Config{FormParseMaxMemory: 1}
	for _, e := range []*echo.Echo{echo.NewWithConfig(config), vittasecho.NewWithConfig(config)} {
		e.POST("/", func(c *echo.Context) error {
			form, err := c.MultipartForm()
			if err != nil {
				return err
			}
			files, _ := os.ReadDir(folder)
			return c.String(http.StatusOK, fmt.Sprint(len(form.File), len(files)))
		})
		var body bytes.Buffer
		form := multipart.NewWriter(&body)
		file, _ := form.CreateFormFile("file", "large")
		// `mime/multipart` keeps 10 MB in memory for other parts
		_, _ = file.Write(make([]byte, 11<<20))
		_ = form.Close()
		server := httptest.NewServer(e)
		response, err := http.DefaultTransport.RoundTrip(newRequest(server.URL, form.FormDataContentType(), &body))
		if err != nil {
			t.Fatal(err)
		}
		text, _ := io.ReadAll(response.Body)
		_ = response.Body.Close()
		testkit.Equal(t, string(text), "1 1")
		// It waits until the request has ended on the side of the server as well
		server.Close()
		left, _ := os.ReadDir(folder)
		testkit.Equal(t, len(left), 0)
	}
}

func newRequest(address, contentType string, body io.Reader) *http.Request {
	request, _ := http.NewRequest(http.MethodPost, address, body)
	request.Header.Set("Content-Type", contentType)
	return request
}

func TestMiddlewareAroundEchoSeesWhatEchoFoundOut(t *testing.T) {
	withAndWithout(t, func(_ *testing.T, e *echo.Echo) string {
		e.POST("/orders/:id", func(c *echo.Context) error { return c.String(http.StatusOK, c.FormValue("name")) })
		request := httptest.NewRequest(http.MethodPost, "/orders/7", strings.NewReader("name=ada"))
		request.Header.Set("Content-Type", echo.MIMEApplicationForm)
		e.ServeHTTP(httptest.NewRecorder(), request)
		return request.Pattern + " " + request.FormValue("name") + " " + request.PostFormValue("name")
	})
}

func TestMiddlewareThatCanOnlyBeMadeOnceWorks(t *testing.T) {
	withAndWithout(t, func(_ *testing.T, e *echo.Echo) string {
		isRegistered := false
		e.Use(func(next echo.HandlerFunc) echo.HandlerFunc {
			if isRegistered {
				panic("it is registered already")
			}
			isRegistered = true
			return func(c *echo.Context) error {
				c.Response().Header().Set("X-Registered", "yes")
				return next(c)
			}
		})
		e.GET("/", func(c *echo.Context) error { return c.String(http.StatusOK, "Hello") })
		recorder := httptest.NewRecorder()
		e.ServeHTTP(recorder, httptest.NewRequest(http.MethodGet, "/", nil))
		return recorder.Body.String() + recorder.Header().Get("X-Registered")
	})
}

func TestTheAppCanChangeItsLoggerWhileItRuns(t *testing.T) {
	withAndWithout(t, func(_ *testing.T, e *echo.Echo) string {
		e.GET("/", func(c *echo.Context) error {
			c.Logger().Info("hello")
			return nil
		})
		var texts [2]bytes.Buffer
		for index := range texts {
			e.Logger = slog.New(slog.NewTextHandler(&texts[index], &slog.HandlerOptions{ReplaceAttr: withoutTime}))
			e.ServeHTTP(httptest.NewRecorder(), httptest.NewRequest(http.MethodGet, "/", nil))
		}
		return texts[0].String() + "then " + texts[1].String()
	})
}

func withoutTime(_ []string, value slog.Attr) slog.Attr {
	if value.Key == slog.TimeKey {
		return slog.Attr{}
	}
	return value
}

func TestRoutesCanBeAddedWhileTheAppRuns(t *testing.T) {
	e := vittasecho.NewWithConfig(echo.Config{Router: echo.NewConcurrentRouter(echo.NewRouter(echo.RouterConfig{}))})
	e.GET("/", func(c *echo.Context) error { return c.NoContent(http.StatusNoContent) })
	e.Logger = slog.New(slog.NewTextHandler(io.Discard, nil))
	server := httptest.NewServer(e)
	defer server.Close()
	done := make(chan struct{})
	go func() {
		defer close(done)
		for range 100 {
			e.ServeHTTP(httptest.NewRecorder(), httptest.NewRequest(http.MethodGet, "/", nil))
		}
	}()
	for index := range 100 {
		e.GET(fmt.Sprintf("/added/%d", index), (&Orders{}).Get)
	}
	<-done
	answer := collector.Send(t, http.MethodGet, server.URL+"/added/99", "")
	testkit.Equal(t, answer.Trace.Entry().Name, "GET /added/99")
}

func TestAfterTheNextFunctionWorkBelongsToTheMiddlewareAgain(t *testing.T) {
	e := vittasecho.New()
	e.Use(func(next echo.HandlerFunc) echo.HandlerFunc {
		return func(c *echo.Context) error {
			ctx, span := otel.Tracer("app").Start(c.Request().Context(), "span of the app")
			defer span.End()
			c.SetRequest(c.Request().WithContext(ctx))
			err := next(c)
			slog.InfoContext(c.Request().Context(), "after the handler")
			return err
		}
	})
	e.GET("/", (&Orders{}).Get)
	server := httptest.NewServer(e)
	defer server.Close()
	trace := collector.Send(t, http.MethodGet, server.URL, "").Trace
	line := collector.Logs(t, func(line testkit.Log) bool { return line.Message == "after the handler" })[0]
	testkit.Equal(t, line.SpanID, trace.Find(t, "span of the app").ID)
}

type ownValidator struct{ Rules }

func TestAHandlerFindsTheTypesOfTheAppInEcho(t *testing.T) {
	withAndWithout(t, func(_ *testing.T, e *echo.Echo) string {
		e.Validator = &ownValidator{}
		e.Renderer = &echo.TemplateRenderer{}
		e.GET("/", func(c *echo.Context) error {
			_, isValidator := c.Echo().Validator.(*ownValidator)
			_, isRenderer := c.Echo().Renderer.(*echo.TemplateRenderer)
			return c.JSON(http.StatusOK, []bool{isValidator, isRenderer})
		})
		recorder := httptest.NewRecorder()
		e.ServeHTTP(recorder, httptest.NewRequest(http.MethodGet, "/", nil))
		return recorder.Body.String()
	})
}

func TestServicesOfAHandlerStayInItNextToASpanOfTheApp(t *testing.T) {
	e := vittasecho.New()
	e.Use(func(next echo.HandlerFunc) echo.HandlerFunc {
		return func(c *echo.Context) error {
			ctx, span := otel.Tracer("app").Start(c.Request().Context(), "span of the app")
			defer span.End()
			c.SetRequest(c.Request().WithContext(ctx))
			return next(c)
		}
	}, Tenant)
	e.GET("/orders/:id", (&Orders{}).Get)
	server := httptest.NewServer(e)
	defer server.Close()
	trace := collector.Send(t, http.MethodGet, server.URL+"/orders/7", "").Trace
	testkit.Equal(t, trace.Find(t, "vittasecho_test.find").ParentID, trace.Find(t, "vittasecho_test.Orders.Get").ID)
}

func TestTheLogOfAPanicNamesTheCodeThatFailed(t *testing.T) {
	e := vittasecho.New()
	var stack string
	e.HTTPErrorHandler = func(_ *echo.Context, err error) { stack = err.Error() }
	e.Use(middleware.RecoverWithConfig(middleware.RecoverConfig{DisableStackAll: true}))
	for range 15 {
		e.Use(Tenant)
	}
	e.GET("/", failingHandler)
	e.ServeHTTP(httptest.NewRecorder(), httptest.NewRequest(http.MethodGet, "/", nil))
	testkit.Equal(t, strings.Contains(stack, "failingHandler"), true)
}

func failingHandler(*echo.Context) error { panic("the printer is on fire") }
