package vittaschi_test

import (
	"context"
	"fmt"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/go-chi/chi/v5/middleware"

	"github.com/khonlabs/vittas-poc/sdks/go/internal/core"
	"github.com/khonlabs/vittas-poc/sdks/go/internal/nethttp"
	"github.com/khonlabs/vittas-poc/sdks/go/internal/testkit"
	"github.com/khonlabs/vittas-poc/sdks/go/vittaschi"
)

func TestTheRouteIsKnownWhateverAnswers(t *testing.T) {
	guard := RequireUser("admin")
	old := func() http.Handler {
		r := chi.NewRouter()
		r.Use(guard)
		r.Get("/{id}", text("old"))
		r.Get("/files/*", text("file"))
		return r
	}
	for name, each := range map[string]struct {
		build               func(r chi.Router)
		method, path, route string
	}{
		"handler":               {func(r chi.Router) { r.Get("/a/{id}", text("a")) }, "GET", "/a/1", "/a/{id}"},
		"handler of a wildcard": {func(r chi.Router) { r.Get("/a/*", text("a")) }, "GET", "/a/1", "/a/*"},
		"guard before all":      {func(r chi.Router) { r.Use(guard); r.Get("/a/{id}", text("a")) }, "GET", "/a/1", "/a/{id}"},
		"guard of a route":      {func(r chi.Router) { r.With(guard).Get("/a/{id}", text("a")) }, "GET", "/a/1", "/a/{id}"},
		"guard inside":          {func(r chi.Router) { r.Route("/a", func(r chi.Router) { r.Use(guard); r.Get("/", text("a")) }) }, "GET", "/a/", "/a"},
		"handler inside":        {func(r chi.Router) { r.Route("/a", func(r chi.Router) { r.Get("/", text("a")) }) }, "GET", "/a/", "/a"},
		"guard of a chi router": {func(r chi.Router) { r.Mount("/a", old()) }, "GET", "/a/1", "/a/{id}"},
		"guard, deep chi router": {func(r chi.Router) {
			r.Mount("/a", func() http.Handler { r := chi.NewRouter(); r.Mount("/b", old()); r.Get("/{wrong}", text("")); return r }())
		}, "GET", "/a/b/1", "/a/b/{id}"},
		"guard, in a struct": {func(r chi.Router) { r.Mount("/a", struct{ chi.Router }{old().(chi.Router)}) }, "GET", "/a/1", "/a/{id}"},
		"guard before a router": {func(r chi.Router) {
			r.Group(func(r chi.Router) {
				r.Use(guard)
				r.Route("/a", func(r chi.Router) { r.Get("/{id}", text("a")) })
			})
		}, "GET", "/a/1", "/a/{id}"},
		"guard before a chi router": {func(r chi.Router) { r.With(guard).Mount("/a", old()) }, "GET", "/a/files/1", "/a/files/*"},
		"guard before an unknown one": {func(r chi.Router) {
			r.With(guard).Route("/a", func(r chi.Router) { r.Get("/{id}", text("a")) })
		}, "GET", "/a/1/2", ""},
		"wildcard of a chi router after a prefix was taken away": {func(r chi.Router) {
			r.Use(middleware.StripPrefix("/api"))
			inside := chi.NewRouter()
			inside.Get("/files/*", text("file"))
			r.Mount("/a", inside)
		}, "GET", "/api/a/files/1", "/a/files/*"},
		"routing that the app started over": {func(r chi.Router) {
			r.Use(func(next http.Handler) http.Handler {
				return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
					routing := chi.NewRouteContext()
					routing.Routes = chi.RouteContext(r.Context()).Routes
					routing.RoutePath = strings.TrimPrefix(r.URL.Path, "/v1")
					next.ServeHTTP(w, r.WithContext(context.WithValue(r.Context(), chi.RouteCtxKey, routing)))
				})
			})
			r.Route("/a", func(r chi.Router) { r.With(guard).Get("/{id}", text("a")) })
		}, "GET", "/v1/a/1", "/a/{id}"},
		"router behind another handler": {func(r chi.Router) {
			inside := chi.NewRouter()
			inside.Get("/{id}", text("a"))
			r.Mount("/a", middleware.NoCache(inside))
		}, "GET", "/a/1", "/a/{id}"},
		"nothing at the root of a chi router": {func(r chi.Router) { r.Mount("/a", old()) }, "GET", "/a", ""},
		"unknown":                             {func(r chi.Router) { r.Get("/a", text("a")) }, "GET", "/b", ""},
		"unknown inside":                      {func(r chi.Router) { r.Route("/a", func(r chi.Router) { r.Get("/b", text("a")) }) }, "GET", "/a/c", ""},
		"unknown in chi router":               {func(r chi.Router) { r.Mount("/a", chi.NewRouter()) }, "GET", "/a/1", ""},
		"other method":                        {func(r chi.Router) { r.Get("/a", text("a")) }, "POST", "/a", ""},
		"guard after a slash was taken away": {func(r chi.Router) {
			r.Use(middleware.StripSlashes)
			r.Route("/a", func(r chi.Router) { r.Use(guard); r.Get("/{id}", text("a")) })
		}, "GET", "/a/1/", "/a/{id}"},
		"guard after a prefix was taken away": {func(r chi.Router) {
			r.Use(middleware.StripPrefix("/api"), guard)
			r.Get("/a/{id}", text("a"))
		}, "GET", "/api/a/1", "/a/{id}"},
		"guard after HEAD became GET": {func(r chi.Router) {
			r.Use(middleware.GetHead)
			r.Route("/a", func(r chi.Router) { r.Use(guard); r.Get("/{id}", text("a")) })
		}, "HEAD", "/a/1", "/a/{id}"},
	} {
		t.Run(name, func(t *testing.T) {
			r := vittaschi.NewRouter()
			each.build(r)
			server := httptest.NewServer(r)
			defer server.Close()
			testkit.Equal(t, collector.Send(t, each.method, server.URL+each.path, "").Trace.Entry().Attributes["http.route"], each.route)
		})
	}
}

func TestATimeoutInsideTheAppLeavesTheRestAlone(t *testing.T) {
	r := vittaschi.NewRouter()
	r.Use(func(next http.Handler) http.Handler { return http.TimeoutHandler(next, 5*time.Millisecond, "too slow") })
	done := make(chan struct{})
	r.Get("/slow/{id}", func(w http.ResponseWriter, r *http.Request) {
		defer close(done)
		<-r.Context().Done()
		time.Sleep(20 * time.Millisecond)
	})
	entry := trace(t, r, "/slow/1").Entry()
	<-done
	testkit.Equal(t, entry.Name, "GET /slow/{id}")
	testkit.Equal(t, entry.Attributes["http.response.status_code"], "503")
}

func TestChiCanStillLookForTheRouteAfterATimeout(t *testing.T) {
	r := vittaschi.NewRouter()
	r.Use(func(next http.Handler) http.Handler { return http.TimeoutHandler(next, 5*time.Millisecond, "too slow") })
	done := make(chan struct{})
	r.Route("/slow", func(r chi.Router) {
		r.Use(func(next http.Handler) http.Handler {
			return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				time.Sleep(15 * time.Millisecond)
				next.ServeHTTP(w, r)
			})
		})
		r.Get("/{id}", func(http.ResponseWriter, *http.Request) { close(done) })
	})
	entry := trace(t, r, "/slow/1").Entry()
	<-done
	testkit.Equal(t, entry.Name, "GET /slow/{id}")
}

func TestARouterInsideAnAppThatIsNotMeasuredIsMeasured(t *testing.T) {
	inside := vittaschi.NewRouter()
	inside.Use(RequireUser("admin"))
	inside.Get("/{id}", text("a"))
	outside := chi.NewRouter()
	outside.Mount("/a", inside)
	testkit.Equal(t, trace(t, outside, "/a/1").Outline(), "request GET /a/{id}\n  guard RequireUser")
	testkit.Equal(t, trace(t, http.StripPrefix("/api", outside), "/api/a/1").Outline(), "request GET /a/{id}\n  guard RequireUser")
}

func TestARouterInsideAnAppOfAnotherFrameworkSaysItsRoute(t *testing.T) {
	inside := vittaschi.NewRouter()
	inside.With(RequireUser("admin")).Get("/a/{id}", text("a"))
	outside := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		ctx, request := core.StartRequest(r.Context(), core.FromHTTP(r))
		http.StripPrefix("/shop", inside).ServeHTTP(w, r.WithContext(ctx))
		request.End(core.Answer{Route: "/shop/*any", Status: http.StatusUnauthorized, Writer: w})
	})
	testkit.Equal(t, trace(t, outside, "/shop/a/1").Outline(), "request GET /shop/a/{id}\n  guard RequireUser")
}

func TestTheRouteInsideAnotherFrameworkIsKnownBeforeTheHandlerReturns(t *testing.T) {
	inside := vittaschi.NewRouter()
	inside.Get("/panic/{id}", func(http.ResponseWriter, *http.Request) { panic("broken") })
	inside.Get("/chat/{room}", func(w http.ResponseWriter, _ *http.Request) {
		connection, _, err := http.NewResponseController(w).Hijack()
		if err == nil {
			_, _ = connection.Write([]byte("HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n"))
			_ = connection.Close()
		}
	})
	outside := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		defer func() { _ = recover() }()
		ctx, request := core.StartRequest(r.Context(), core.FromHTTP(r))
		nethttp.Serve(ctx, request, http.StripPrefix("/shop", inside), w, r, func() string { return "/shop/" })
	})
	testkit.Equal(t, trace(t, outside, "/shop/panic/1").Entry().Name, "GET /shop/panic/{id}")
	testkit.Equal(t, trace(t, outside, "/shop/chat/1", "Connection: Upgrade", "Upgrade: websocket").Entry().Name, "GET /shop/chat/{room}")
}

func TestARequestThatAHandlerSendsThroughTheRouterIsOneOfItsOwn(t *testing.T) {
	for name, contextOf := range map[string]func(*http.Request) context.Context{
		"with a context": func(r *http.Request) context.Context {
			return context.WithValue(r.Context(), chi.RouteCtxKey, (*chi.Context)(nil))
		},
		"without one": func(*http.Request) context.Context { return context.Background() },
	} {
		t.Run(name, func(t *testing.T) {
			r := vittaschi.NewRouter()
			r.Route("/a", func(r chi.Router) { r.With(RequireUser("admin")).Get("/{id}", text("a")) })
			r.Post("/batch", func(w http.ResponseWriter, request *http.Request) {
				answer := httptest.NewRecorder()
				r.ServeHTTP(answer, httptest.NewRequest(http.MethodGet, "/a/1", nil).WithContext(contextOf(request)))
				fmt.Fprint(w, answer.Code)
			})
			server := httptest.NewServer(r)
			defer server.Close()
			testkit.Equal(t, collector.Send(t, http.MethodPost, server.URL+"/batch", "").Trace.Outline(), strings.TrimSpace(`
request POST /batch
  handler POST /batch
    request GET /a/{id}
      guard RequireUser`))
		})
	}
}

func TestMiddlewareThatKeepsTheAnswerIsNotAnotherRequest(t *testing.T) {
	keep := func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			kept := httptest.NewRecorder()
			next.ServeHTTP(kept, r)
			w.WriteHeader(kept.Code)
			_, _ = w.Write(kept.Body.Bytes())
		})
	}
	r := vittaschi.NewRouter()
	r.Use(keep)
	r.Route("/a", func(r chi.Router) { r.Get("/{id}", text("a")) })
	testkit.Equal(t, trace(t, r, "/a/1").Outline(), "request GET /a/{id}\n  handler text")

	inAnotherFramework := http.HandlerFunc(func(w http.ResponseWriter, request *http.Request) {
		ctx, measured := core.StartRequest(request.Context(), core.FromHTTP(request))
		nethttp.Serve(ctx, measured, http.StripPrefix("/shop", keep(r)), w, request, func() string { return "/shop/" })
	})
	testkit.Equal(t, trace(t, inAnotherFramework, "/shop/a/1").Outline(), "request GET /shop/a/{id}\n  handler text")
}

func TestARouterWithoutRoutesIsMeasured(t *testing.T) {
	r := vittaschi.NewRouter()
	r.NotFound(text("the page of another app"))
	testkit.Equal(t, trace(t, r, "/any").Outline(), "request GET\n  handler text")
}

func TestTheMiddlewareOfARouterWorksWithoutIt(t *testing.T) {
	r := vittaschi.NewRouter()
	r.Use(RequireUser("admin"))
	testkit.Equal(t, trace(t, r.Middlewares().HandlerFunc(text("healthy")), "/health").Outline(), "request GET\n  guard RequireUser")
}

func TestAGroupTakesNoMiddlewareAfterItsFirstRouter(t *testing.T) {
	for name, r := range map[string]chi.Router{"chi": chi.NewRouter(), "SDK": vittaschi.NewRouter()} {
		t.Run(name, func(t *testing.T) {
			defer func() {
				testkit.Equal(t, fmt.Sprint(recover()), "chi: all middlewares must be defined before routes on a mux")
			}()
			r.Group(func(r chi.Router) {
				r.Mount("/debug", middleware.Profiler())
				r.Use(RequireUser("admin"))
			})
		})
	}
}

// Go cannot compare two of these, and panics when it is asked to
type listContext struct {
	context.Context
	values []string
}

func TestAContextThatCannotBeComparedIsLeftAlone(t *testing.T) {
	r := vittaschi.NewRouter()
	r.Use(func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			next.ServeHTTP(w, r.WithContext(listContext{r.Context(), []string{"acme"}}))
		})
	}, Tenant)
	r.Get("/", text("fine"))
	testkit.Equal(t, trace(t, r, "/").Entry().Attributes["http.response.status_code"], "200")
}

func TestWalkingThroughARouterFindsTheSameRoutes(t *testing.T) {
	routesOf := func(r chi.Router) (all []string) {
		old := chi.NewRouter()
		old.Get("/{page}", text("page"))
		r.Mount("/old", old)
		r.Mount("/files", http.NotFoundHandler())
		r.Route("/orders", func(r chi.Router) { r.With(Tenant).Post("/", text("created")) })
		_ = chi.Walk(r, func(method, route string, _ http.Handler, _ ...func(http.Handler) http.Handler) error {
			all = append(all, method+" "+route)
			return nil
		})
		slices.Sort(all)
		return all
	}
	testkit.Equal(t, strings.Join(routesOf(vittaschi.NewRouter()), "\n"), strings.Join(routesOf(chi.NewRouter()), "\n"))
}

func TestAnAnswerThatStoppedInTheMiddleIsAFailureWithTheStatusThatWasSent(t *testing.T) {
	r := vittaschi.NewRouter()
	r.Get("/half", func(w http.ResponseWriter, _ *http.Request) {
		_, _ = w.Write([]byte("half"))
		_ = http.NewResponseController(w).Flush()
		panic(http.ErrAbortHandler)
	})
	entry := trace(t, r, "/half").Entry()
	testkit.Equal(t, entry.Attributes["http.response.status_code"], "200")
	testkit.Equal(t, entry.Failed, true)
}
