package vittaschi_test

import (
	"context"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/go-chi/chi/v5/middleware"

	"github.com/khonlabs/vittas-poc/sdks/go/internal/core"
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
		"guard, in a struct":    {func(r chi.Router) { r.Mount("/a", struct{ chi.Router }{old().(chi.Router)}) }, "GET", "/a/1", "/a/{id}"},
		"unknown":               {func(r chi.Router) { r.Get("/a", text("a")) }, "GET", "/b", ""},
		"unknown inside":        {func(r chi.Router) { r.Route("/a", func(r chi.Router) { r.Get("/b", text("a")) }) }, "GET", "/a/c", ""},
		"unknown in chi router": {func(r chi.Router) { r.Mount("/a", chi.NewRouter()) }, "GET", "/a/1", ""},
		"other method":          {func(r chi.Router) { r.Get("/a", text("a")) }, "POST", "/a", ""},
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
