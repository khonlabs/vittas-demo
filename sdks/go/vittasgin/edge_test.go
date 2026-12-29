package vittasgin_test

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"html/template"
	"io"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"os"
	"runtime/debug"
	"strconv"
	"strings"
	"testing"

	"github.com/gin-gonic/gin"
	"github.com/gin-gonic/gin/render"
	"go.opentelemetry.io/otel"

	"github.com/khonlabs/vittas-poc/sdks/go/internal/testkit"
	"github.com/khonlabs/vittas-poc/sdks/go/vittas"
	"github.com/khonlabs/vittas-poc/sdks/go/vittasgin"
)

// An app for one test, with the functions that the test is about
func serve(t *testing.T, setUp func(*gin.Engine)) string {
	t.Helper()
	engine := gin.New()
	vittasgin.Use(engine)
	setUp(engine)
	server := httptest.NewServer(engine)
	t.Cleanup(server.Close)
	return server.URL
}

func TestUploadedFilesAreDeletedAfterTheRequest(t *testing.T) {
	folder := t.TempDir()
	t.Setenv("TMPDIR", folder)
	address := serve(t, func(r *gin.Engine) {
		r.MaxMultipartMemory = 1
		r.POST("/upload", func(c *gin.Context) {
			if _, err := c.FormFile("photo"); err != nil {
				_ = c.Error(err)
			}
			c.Status(http.StatusNoContent)
		})
	})
	var body bytes.Buffer
	form := multipart.NewWriter(&body)
	file, _ := form.CreateFormFile("photo", "ada.png")
	_, _ = file.Write(make([]byte, 11<<20))
	_ = form.Close()
	collector.Send(t, http.MethodPost, address+"/upload", body.String(), "Content-Type: "+form.FormDataContentType())
	left, _ := os.ReadDir(folder)
	testkit.Equal(t, len(left), 0)
}

func TestTheKeysOfARequestAreOnlyThoseOfTheApp(t *testing.T) {
	address := serve(t, func(r *gin.Engine) {
		r.GET("/keys", func(c *gin.Context) { c.String(http.StatusOK, "%v", c.Keys) })
	})
	testkit.Equal(t, collector.Send(t, http.MethodGet, address+"/keys", "").Body, "map[]")
}

func TestTheTemplatesOfTheAppKeepTheirType(t *testing.T) {
	address := serve(t, func(r *gin.Engine) {
		r.SetHTMLTemplate(template.Must(template.New("page").Parse("hello")))
		r.GET("/type", func(c *gin.Context) {
			_, isSame := r.HTMLRender.(render.HTMLProduction)
			c.String(http.StatusOK, "%t", isSame)
		})
	})
	testkit.Equal(t, collector.Send(t, http.MethodGet, address+"/type", "").Body, "true")
}

func TestAnErrorBelongsToTheFunctionThatReportedIt(t *testing.T) {
	address := serve(t, func(r *gin.Engine) {
		r.GET("/before", func(c *gin.Context) {
			_ = c.Error(errors.New("made by the middleware"))
			c.Next()
		}, func(c *gin.Context) { c.Status(http.StatusInternalServerError) })
		r.GET("/cleared", func(c *gin.Context) {
			c.Next()
			c.Errors = nil
			_ = c.Error(errors.New("made after the others"))
			c.Status(http.StatusInternalServerError)
		}, func(c *gin.Context) { _ = c.Error(errors.New("made first")) })
		r.GET("/again", func(c *gin.Context) {
			_ = c.Error(errors.New("made first"))
			c.Request.URL.Path = "/failing"
			r.HandleContext(c)
		})
		r.GET("/failing", func(c *gin.Context) {
			_ = c.Error(errors.New("made after moving"))
			c.Status(http.StatusInternalServerError)
		})
	})
	answer := collector.Send(t, http.MethodGet, address+"/before", "")
	testkit.Equal(t, strings.Join(answer.Trace.Exceptions(), "\n"), "middleware on /before: error: made by the middleware")
	answer = collector.Send(t, http.MethodGet, address+"/cleared", "")
	testkit.Equal(t, strings.Join(answer.Trace.Exceptions(), "\n"),
		"GET /cleared: error: made first\nmiddleware on /cleared after next(): error: made after the others")
	answer = collector.Send(t, http.MethodGet, address+"/again", "")
	testkit.Equal(t, strings.Contains(strings.Join(answer.Trace.Exceptions(), "\n"), "GET /failing: error: made after moving"), true)
}

func TestAFunctionForUnknownRoutesHasOneName(t *testing.T) {
	address := serve(t, func(r *gin.Engine) {
		r.NoRoute(func(c *gin.Context) { c.String(http.StatusNotFound, "nothing here") })
	})
	for _, method := range []string{http.MethodGet, http.MethodPost} {
		testkit.Equal(t, collector.Send(t, method, address+"/nowhere", "").Trace.Outline(), "request "+method+"\n  handler unknown route")
	}
}

func TestAnAppInsideAnotherOneShowsItsOwnRoutes(t *testing.T) {
	inner := gin.New()
	vittasgin.Use(inner)
	inner.GET("/orders/:id", func(c *gin.Context) { c.Status(http.StatusNoContent) })
	inner.GET("/api/users/:id", func(c *gin.Context) { c.Status(http.StatusNoContent) })
	address := serve(t, func(r *gin.Engine) {
		r.Any("/shop/*any", gin.WrapH(http.StripPrefix("/shop", inner)))
		r.Any("/api/*any", gin.WrapH(inner))
	})
	answer := collector.Send(t, http.MethodGet, address+"/shop/orders/7", "")
	testkit.Equal(t, answer.Trace.Entry().Name, "GET /shop/orders/:id")
	answer = collector.Send(t, http.MethodGet, address+"/api/users/7", "")
	testkit.Equal(t, answer.Trace.Entry().Attributes["http.route"], "/api/users/:id")
	answer = collector.Send(t, http.MethodGet, address+"/shop/nowhere", "")
	testkit.Equal(t, answer.Trace.Entry().Attributes["http.route"], "/shop/*any")
}

func TestWhatTheCallerSentIsNotInErrors(t *testing.T) {
	address := serve(t, func(r *gin.Engine) {
		r.POST("/bind", func(c *gin.Context) {
			var order struct {
				Amount int  `form:"amount" json:"amount"`
				At     int8 `json:"at"`
			}
			err := errors.Join(c.ShouldBindQuery(&order), c.ShouldBindJSON(&order))
			_, number := strconv.Atoi(c.Query("amount"))
			_ = c.Error(fmt.Errorf("cannot read the order: %w", errors.Join(err, number)))
			c.Status(http.StatusInternalServerError)
		})
	})
	answer := collector.Send(t, http.MethodPost, address+"/bind?amount=ada@example.com", `{"at":4111111111111111}`)
	text := fmt.Sprint(answer.Trace)
	testkit.Equal(t, strings.Contains(text, "ada@example.com") || strings.Contains(text, "4111111111111111"), false)
	testkit.Equal(t, strings.Contains(text, "strconv."), true)
}

func TestAWrongValueThatTheAppReplacesIsNoFailure(t *testing.T) {
	address := serve(t, func(r *gin.Engine) {
		r.GET("/list", func(c *gin.Context) {
			var page struct {
				Number int `form:"page"`
			}
			if c.ShouldBindQuery(&page) != nil {
				page.Number = 1
			}
			c.String(http.StatusOK, "page %d", page.Number)
		})
	})
	answer := collector.Send(t, http.MethodGet, address+"/list?page=x", "")
	testkit.Equal(t, answer.Body, "page 1")
	testkit.Equal(t, len(answer.Trace.Exceptions()), 0)
}

func TestAPanicOfAnOpenWebSocketIsRecorded(t *testing.T) {
	address := serve(t, func(r *gin.Engine) {
		r.Use(gin.CustomRecoveryWithWriter(io.Discard, func(c *gin.Context, _ any) {}))
		r.GET("/socket", func(c *gin.Context) {
			connection, _, err := c.Writer.Hijack()
			if err != nil {
				return
			}
			defer connection.Close()
			_, _ = connection.Write([]byte("HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n"))
			panic("the socket broke")
		})
	})
	answer := collector.Send(t, http.MethodGet, address+"/socket", "", "Connection: Upgrade", "Upgrade: websocket")
	id := answer.Trace.Entry().TraceID
	failed := testkit.Wait(t, collector, func(spans []testkit.Span, _ []testkit.Log, _ []testkit.Metric) (found []testkit.Span) {
		for _, span := range spans {
			if span.TraceID == id && len(span.Exceptions) > 0 {
				found = append(found, span)
			}
		}
		return found
	})
	testkit.Equal(t, failed[0].Exceptions[0]["exception.message"], "the socket broke")
}

func TestStepsStayWhenTheAppGivesARequestANewContext(t *testing.T) {
	address := serve(t, func(r *gin.Engine) {
		r.Use(func(c *gin.Context) { c.Request = c.Request.WithContext(context.Background()) })
		// Gives the request the context that leads back to it
		r.Use(func(c *gin.Context) { c.Request = c.Request.WithContext(c) })
		r.GET("/new", func(c *gin.Context) {
			end := func() (err error) {
				ctx := context.Context(c)
				defer vittas.Trace(&ctx, &err)()
				return errors.New("x")
			}
			_ = end()
			c.Status(http.StatusNoContent)
		})
	})
	answer := collector.Send(t, http.MethodGet, address+"/new", "")
	testkit.Equal(t, answer.Trace.Outline(), "request GET /new\n  handler GET /new\n    provider anonymous function")
}

// Its methods are code of the app
type brokenError struct{}

func (brokenError) Error() string { panic("no text") }
func (brokenError) Unwrap() error { panic("no cause") }

func TestARequestEndsWhateverItsErrorDoes(t *testing.T) {
	address := serve(t, func(r *gin.Engine) {
		r.GET("/broken", func(c *gin.Context) {
			vittas.RecordError(c, brokenError{})
			c.Status(http.StatusInternalServerError)
		})
	})
	answer := collector.Send(t, http.MethodGet, address+"/broken", "")
	testkit.Equal(t, answer.Trace.Entry().Attributes["http.response.status_code"], "500")
}

func TestASpanOfTheAppHasTheFunctionsBehindItInside(t *testing.T) {
	address := serve(t, func(r *gin.Engine) {
		r.Use(func(c *gin.Context) {
			ctx, span := otel.Tracer("shop").Start(c.Request.Context(), "own span")
			defer span.End()
			c.Request = c.Request.WithContext(ctx)
			c.Next()
		}, Tenant)
		r.GET("/span", func(c *gin.Context) { _, _ = find(c, "7") })
	})
	answer := collector.Send(t, http.MethodGet, address+"/span", "")
	testkit.Equal(t, answer.Trace.Outline(), strings.TrimSpace(`
request GET /span
  middleware middleware on /span
    own span
      middleware vittasgin_test.Tenant
      handler GET /span
        provider vittasgin_test.find
      middleware vittasgin_test.Tenant after next()`))
}

func TestAPanicIsThrownAgainOnlyOnce(t *testing.T) {
	var stack string
	address := serve(t, func(r *gin.Engine) {
		r.Use(func(c *gin.Context) {
			defer func() {
				_ = recover()
				stack = string(debug.Stack())
				c.Status(http.StatusInternalServerError)
			}()
			c.Next()
		}, Tenant, Tenant, Tenant)
		r.GET("/panic", func(*gin.Context) { panic("boom") })
	})
	answer := collector.Send(t, http.MethodGet, address+"/panic", "")
	testkit.Equal(t, strings.Join(answer.Trace.Exceptions(), "\n"), "GET /panic: panic: boom")
	testkit.Equal(t, strings.Count(stack, "panic("), 2)
}

// Comparing two of these panics
type contextWithMap struct {
	context.Context
	values map[string]string
}

type tree []tree

func TestTypesOfTheAppCanBeUnusual(t *testing.T) {
	address := serve(t, func(r *gin.Engine) {
		r.Use(func(c *gin.Context) {
			c.Request = c.Request.WithContext(contextWithMap{c.Request.Context(), map[string]string{"user": "ada"}})
		})
		r.GET("/user", func(c *gin.Context) { c.String(http.StatusOK, c.Request.Context().(contextWithMap).values["user"]) })
		r.POST("/tree", func(c *gin.Context) {
			var given tree
			_ = c.ShouldBindJSON(&given)
			c.JSON(http.StatusOK, given)
		})
	})
	answer := collector.Send(t, http.MethodPost, address+"/tree", "[[],[]]")
	testkit.Equal(t, answer.Body, "[[],[]]")
	testkit.Equal(t, answer.Trace.Outline(), "request POST /tree\n  handler POST /tree")
	testkit.Equal(t, collector.Send(t, http.MethodGet, address+"/user", "").Body, "ada")
}
