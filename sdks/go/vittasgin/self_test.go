package vittasgin_test

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/gin-gonic/gin"

	"github.com/khonlabs/vittas-poc/sdks/go/internal/testkit"
)

func TestARequestThatTheAppSendsToItselfIsARequestOfItsOwn(t *testing.T) {
	address := serve(t, func(r *gin.Engine) {
		r.Use(Tenant)
		r.GET("/items/:id", func(c *gin.Context) {
			time.Sleep(2 * time.Millisecond)
			if c.Param("id") == "2" {
				_ = c.Error(errors.New("item is broken"))
				c.Status(http.StatusInternalServerError)
			}
		})
		r.POST("/batch", func(c *gin.Context) {
			var group sync.WaitGroup
			for _, id := range []string{"1", "2", "3"} {
				group.Go(func() {
					inner, _ := http.NewRequestWithContext(c.Request.Context(), http.MethodGet, "/items/"+id, nil)
					r.ServeHTTP(httptest.NewRecorder(), inner)
				})
			}
			group.Wait()
			c.Status(http.StatusNoContent)
		})
	})
	trace := collector.Send(t, http.MethodPost, address+"/batch", "").Trace
	lines := strings.Split(trace.Outline(), "\n")
	testkit.Equal(t, lines[0], "request POST /batch")
	inner := slices.DeleteFunc(lines, func(line string) bool { return !strings.Contains(line, "request GET /items/:id") })
	testkit.Equal(t, len(inner), 3)
	testkit.Equal(t, strings.Join(trace.Exceptions(), "\n"), "GET /items/:id: error: item is broken")
}

func TestARequestThatTheAppRoutesAgainIsCountedOnce(t *testing.T) {
	address := serve(t, func(r *gin.Engine) {
		r.GET("/items/:id", func(c *gin.Context) { c.Status(http.StatusNoContent) })
		r.GET("/old/:id", func(c *gin.Context) {
			moved := c.Request.Clone(c.Request.Context())
			moved.URL.Path = "/items/" + c.Param("id")
			r.ServeHTTP(c.Writer, moved)
		})
	})
	outline := collector.Send(t, http.MethodGet, address+"/old/1", "").Trace.Outline()
	testkit.Equal(t, strings.Count(outline, "request "), 1)
	testkit.Equal(t, strings.HasPrefix(outline, "request GET /items/:id\n"), true)
}

// What middleware such as `gin-contrib/timeout` does. The race detector sees when the SDK gets in its way.
func TestAnAnswerAfterATimeoutIsNotDisturbed(t *testing.T) {
	address := serve(t, func(r *gin.Engine) {
		r.GET("/slow", func(c *gin.Context) {
			ctx, cancel := context.WithTimeout(c.Request.Context(), 10*time.Millisecond)
			defer cancel()
			c.Request = c.Request.WithContext(ctx)
			finished := make(chan struct{})
			go func() {
				defer close(finished)
				c.Next()
			}()
			<-ctx.Done()
			c.Writer.WriteHeader(http.StatusGatewayTimeout)
			c.Writer.WriteHeaderNow()
			<-finished
			c.Abort()
		}, func(c *gin.Context) {
			<-c.Request.Context().Done()
			_ = c.Error(errors.New("gave up"))
		})
	})
	answer := collector.Send(t, http.MethodGet, address+"/slow", "")
	testkit.Equal(t, answer.Status, http.StatusGatewayTimeout)
	testkit.Equal(t, strings.Join(answer.Trace.Exceptions(), "\n"), "middleware on /slow after next(): error: gave up")
}
