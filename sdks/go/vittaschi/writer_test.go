package vittaschi_test

import (
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/go-chi/chi/v5/middleware"
	"go.opentelemetry.io/otel"

	"github.com/khonlabs/vittas-poc/sdks/go/internal/testkit"
	"github.com/khonlabs/vittas-poc/sdks/go/vittaschi"
)

// What an app can ask a writer for, which decides how it answers
func abilities(w http.ResponseWriter, r *http.Request) {
	_, flushes := w.(http.Flusher)
	_, hijacks := w.(http.Hijacker)
	_, pushes := w.(http.Pusher)
	_, notifies := w.(interface{ CloseNotify() <-chan bool })
	_, duplex := w.(interface{ EnableFullDuplex() error })
	_, waits := w.(interface{ SetReadDeadline(time.Time) error })
	fmt.Fprint(w, r.Proto, " ", flushes, hijacks, pushes, notifies, duplex, waits)
}

// The way in for a request whose writer or context is not the one of a server
type around func(http.Handler) http.Handler

func bare(router http.Handler) http.Handler { return router }

func timeout(router http.Handler) http.Handler { return http.TimeoutHandler(router, time.Minute, "") }

// A writer that says so when a flush did not work
type brokenWriter struct{ http.ResponseWriter }

func (w brokenWriter) Flush()            {}
func (w brokenWriter) FlushError() error { return errors.New("the caller has left") }

func broken(router http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { router.ServeHTTP(brokenWriter{w}, r) })
}

func TestAnAppBehavesTheSameWithAndWithoutTheSDK(t *testing.T) {
	rejecting := RequireUser("nobody")
	for name, each := range map[string]struct {
		around around
		build  func(r chi.Router)
		path   string
	}{
		"abilities of the writer":           {bare, func(r chi.Router) { r.Get("/", abilities) }, "/"},
		"abilities of a writer that waits":  {timeout, func(r chi.Router) { r.Get("/", abilities) }, "/"},
		"abilities of a writer of another":  {broken, func(r chi.Router) { r.Get("/", abilities) }, "/"},
		"abilities while asking to upgrade": {timeout, func(r chi.Router) { r.Get("/", abilities) }, "/?upgrade"},
		"a flush that did not work": {broken, func(r chi.Router) {
			r.Get("/", func(w http.ResponseWriter, _ *http.Request) {
				fmt.Fprint(w, http.NewResponseController(w).Flush())
			})
		}, "/"},
		"a status that does not exist": {bare, func(r chi.Router) {
			r.Use(func(next http.Handler) http.Handler {
				return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
					defer func() {
						if recover() != nil {
							w.WriteHeader(http.StatusTeapot)
						}
					}()
					next.ServeHTTP(w, r)
				})
			})
			r.Get("/", func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(0) })
		}, "/"},
		"early hints and two answers": {bare, func(r chi.Router) {
			r.Get("/", func(w http.ResponseWriter, _ *http.Request) {
				w.Header().Set("Link", "</style.css>")
				w.WriteHeader(http.StatusEarlyHints)
				w.WriteHeader(http.StatusAccepted)
				w.WriteHeader(http.StatusConflict)
				_, _ = io.Copy(w, struct{ io.Reader }{strings.NewReader("copied")})
			})
		}, "/"},
		"a deadline": {bare, func(r chi.Router) {
			r.Get("/", func(w http.ResponseWriter, _ *http.Request) {
				fmt.Fprint(w, http.NewResponseController(w).SetWriteDeadline(time.Now().Add(time.Minute)))
			})
		}, "/"},
		"no page for unknown routes": {bare, func(r chi.Router) {
			r.NotFound(nil)
			r.MethodNotAllowed(nil)
			r.Post("/", text("created"))
		}, "/nowhere"},
		"no page for unknown methods": {bare, func(r chi.Router) {
			r.MethodNotAllowed(nil)
			r.Post("/", text("created"))
		}, "/"},
		"a page of its own for a router inside": {bare, func(r chi.Router) {
			r.Route("/a", func(r chi.Router) { r.Get("/", text("a")) })
			r.NotFound(text("nothing here"))
		}, "/a/b"},
		"a handler that is nothing": {bare, func(r chi.Router) {
			r.Use(middleware.Recoverer)
			r.Get("/", nil)
		}, "/"},
		"the pattern after the answer": {bare, func(r chi.Router) {
			r.Use(func(next http.Handler) http.Handler {
				return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
					next.ServeHTTP(w, r)
					fmt.Fprint(w, " ", chi.RouteContext(r.Context()).RoutePatterns, r.Pattern)
				})
			})
			r.Mount("/a", func() http.Handler {
				inside := chi.NewRouter()
				inside.Use(rejecting)
				inside.Get("/{id}", text("a"))
				return inside
			}())
		}, "/a/1"},
		"the same after a guard of a router inside": {bare, func(r chi.Router) {
			r.Use(func(next http.Handler) http.Handler {
				return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
					next.ServeHTTP(w, r)
					fmt.Fprint(w, " ", chi.RouteContext(r.Context()).RoutePatterns, r.Pattern)
				})
			})
			r.Route("/a", func(r chi.Router) {
				r.Use(rejecting)
				r.Get("/{id}", text("a"))
			})
		}, "/a/1"},
		"an address that a function behind changed": {bare, func(r chi.Router) {
			r.Use(func(next http.Handler) http.Handler {
				return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
					ctx, span := otel.Tracer("shop").Start(r.Context(), "work of the app")
					defer span.End()
					r = r.WithContext(ctx)
					next.ServeHTTP(w, r)
					fmt.Fprint(w, r.RemoteAddr)
				})
			})
			r.Get("/", func(_ http.ResponseWriter, r *http.Request) { r.RemoteAddr = "203.0.113.7" })
		}, "/"},
		"what a request holds after the answer": {bare, func(r chi.Router) {
			r.Use(func(next http.Handler) http.Handler {
				return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
					ctx, span := otel.Tracer("shop").Start(r.Context(), "work of the app")
					defer span.End()
					r = r.WithContext(ctx)
					next.ServeHTTP(w, r)
					fmt.Fprint(w, r.Form, r.Pattern)
				})
			})
			r.Get("/", func(_ http.ResponseWriter, r *http.Request) { _ = r.ParseForm() })
		}, "/?page=2"},
	} {
		t.Run(name, func(t *testing.T) {
			plain, measured := chi.NewRouter(), vittaschi.NewRouter()
			each.build(plain)
			each.build(measured)
			want := answerOf(t, each.around(plain), each.path)
			testkit.Equal(t, answerOf(t, each.around(measured), each.path), want)
		})
	}
}

func answerOf(t *testing.T, app http.Handler, path string) string {
	t.Helper()
	var all strings.Builder
	for _, isNew := range []bool{false, true} {
		server := httptest.NewUnstartedServer(app)
		server.EnableHTTP2 = isNew
		if isNew {
			server.StartTLS()
		} else {
			server.Start()
		}
		request, _ := http.NewRequest(http.MethodGet, server.URL+path, nil)
		if strings.HasSuffix(path, "upgrade") && !isNew {
			request.Header.Set("Connection", "Upgrade")
			request.Header.Set("Upgrade", "websocket")
		}
		response, err := server.Client().Do(request)
		if err != nil {
			t.Fatal(err)
		}
		body, _ := io.ReadAll(response.Body)
		response.Body.Close()
		response.Header.Del("Date")
		fmt.Fprintln(&all, response.StatusCode, response.Header, string(body))
		server.Close()
	}
	return all.String()
}

func TestAWebSocketOpensThroughAnotherWriter(t *testing.T) {
	r := vittaschi.NewRouter()
	r.Use(func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			next.ServeHTTP(middleware.NewWrapResponseWriter(w, r.ProtoMajor), r)
		})
	})
	r.Get("/socket", func(w http.ResponseWriter, _ *http.Request) {
		connection, buffer, err := http.NewResponseController(w).Hijack()
		if err != nil {
			panic(err)
		}
		defer connection.Close()
		_, _ = buffer.WriteString("HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n")
		buffer.Flush()
	})
	testkit.Equal(t, trace(t, r, "/socket", "Connection: Upgrade", "Upgrade: websocket").Entry().Attributes["http.response.status_code"], "101")
}
