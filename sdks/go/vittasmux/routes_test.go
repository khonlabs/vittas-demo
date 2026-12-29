package vittasmux_test

import (
	"context"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/gorilla/mux"

	"github.com/khonlabs/vittas-poc/sdks/go/internal/core"
	"github.com/khonlabs/vittas-poc/sdks/go/internal/testkit"
	"github.com/khonlabs/vittas-poc/sdks/go/vittasmux"
)

func TestTheRouteIsTheTemplateOfTheApp(t *testing.T) {
	guard := RequireUser("admin")
	for name, each := range map[string]struct {
		build                       func(r *mux.Router)
		method, path, route, status string
	}{
		"handler":     {func(r *mux.Router) { r.HandleFunc("/a/{id}", text("a")) }, "GET", "/a/1", "/a/{id}", "200"},
		"prefix":      {func(r *mux.Router) { r.PathPrefix("/a/").Handler(text("a")) }, "GET", "/a/1", "/a/", "200"},
		"guard":       {func(r *mux.Router) { r.Use(guard); r.HandleFunc("/a/{id}", text("a")) }, "GET", "/a/1", "/a/{id}", "401"},
		"only a host": {func(r *mux.Router) { r.Host("{any:.*}").Handler(text("a")) }, "GET", "/a", "", "200"},
		"no path of its own": {func(r *mux.Router) {
			r.PathPrefix("/a").Subrouter().Methods("GET").Handler(text("a"))
		}, "GET", "/a", "/a", "200"},
		"unknown":                {func(r *mux.Router) { r.HandleFunc("/a", text("a")) }, "GET", "/b", "", "404"},
		"unknown inside":         {func(r *mux.Router) { r.PathPrefix("/a").Subrouter().HandleFunc("/b", text("a")) }, "GET", "/a/c", "", "404"},
		"page for unknown":       {func(r *mux.Router) { r.NotFoundHandler = text("nothing here") }, "GET", "/a", "", "200"},
		"other method":           {func(r *mux.Router) { r.HandleFunc("/a", text("a")).Methods("GET") }, "POST", "/a", "", "405"},
		"redirect to clean path": {func(r *mux.Router) { r.HandleFunc("/a", text("a")) }, "POST", "//a", "", "301"},
		"redirect for a slash":   {func(r *mux.Router) { r.StrictSlash(true); r.HandleFunc("/a/", text("a")) }, "POST", "/a", "/a/", "301"},
		"method found later": {func(r *mux.Router) {
			r.HandleFunc("/a/{post}", text("a")).Methods("POST")
			r.HandleFunc("/a/{get}", text("a")).Methods("GET")
		}, "GET", "/a/1", "/a/{get}", "200"},
		"router as a handler": {func(r *mux.Router) {
			inside := mux.NewRouter()
			inside.HandleFunc("/a/{id}", text("a"))
			r.PathPrefix("/a").Handler(inside)
		}, "GET", "/a/1", "/a/{id}", "200"},
		"router behind a prefix": {func(r *mux.Router) {
			inside := mux.NewRouter()
			inside.HandleFunc("/b/{id}", text("a"))
			r.PathPrefix("/a").Handler(http.StripPrefix("/a", vittasmux.Handler(inside)))
		}, "GET", "/a/b/1", "/a/b/{id}", "200"},
		"three routers": {func(r *mux.Router) {
			middle, inside := mux.NewRouter(), mux.NewRouter()
			inside.HandleFunc("/c/{id}", text("a"))
			middle.PathPrefix("/b").Handler(http.StripPrefix("/b", vittasmux.Handler(inside)))
			r.PathPrefix("/a").Handler(http.StripPrefix("/a", vittasmux.Handler(middle)))
		}, "GET", "/a/b/c/1", "/a/b/c/{id}", "200"},
		"sent on inside the app": {func(r *mux.Router) {
			r.HandleFunc("/new/{id}", text("new"))
			r.HandleFunc("/old/{id}", func(w http.ResponseWriter, request *http.Request) {
				request.URL.Path = "/new/1"
				r.ServeHTTP(w, request)
			})
		}, "GET", "/old/1", "/new/{id}", "200"},
		"the same router behind a prefix": {func(r *mux.Router) {
			r.HandleFunc("/a/{id}", text("a"))
			r.PathPrefix("/v1").Handler(http.StripPrefix("/v1", r))
		}, "GET", "/v1/a/1", "/v1/a/{id}", "200"},
		"the same with a writer of the app": {func(r *mux.Router) {
			r.HandleFunc("/a/{id}", text("a"))
			r.PathPrefix("/v1").HandlerFunc(func(w http.ResponseWriter, request *http.Request) {
				http.StripPrefix("/v1", r).ServeHTTP(&countingWriter{inner: w}, request)
			})
		}, "GET", "/v1/a/1", "/v1/a/{id}", "200"},
		"a prefix that middleware takes away": {func(r *mux.Router) {
			r.Use(func(next http.Handler) http.Handler { return http.StripPrefix("/api", next) })
			inside := mux.NewRouter()
			inside.HandleFunc("/a/{id}", text("a"))
			r.PathPrefix("/api").Handler(inside)
		}, "GET", "/api/a/1", "/api/a/{id}", "200"},
	} {
		t.Run(name, func(t *testing.T) {
			r := mux.NewRouter()
			each.build(r)
			server := httptest.NewServer(vittasmux.Handler(r))
			defer server.Close()
			sent := send(t, each.method, server.URL+each.path)
			testkit.Equal(t, sent.Attributes["http.route"], each.route)
			testkit.Equal(t, sent.Attributes["http.response.status_code"], each.status)
		})
	}
}

// Many writers of middleware have no `Unwrap`
type countingWriter struct {
	inner http.ResponseWriter
	size  int
}

func (w *countingWriter) Header() http.Header    { return w.inner.Header() }
func (w *countingWriter) WriteHeader(status int) { w.inner.WriteHeader(status) }
func (w *countingWriter) Write(body []byte) (int, error) {
	w.size += len(body)
	return w.inner.Write(body)
}

func TestARequestThatAHandlerSendsThroughTheRouterIsOneOfItsOwn(t *testing.T) {
	for name, make := range map[string]func(r *http.Request) *http.Request{
		"a copy of its request": func(r *http.Request) *http.Request {
			one := r.Clone(r.Context())
			one.Method, one.URL.Path = "PUT", "/a/1"
			return one
		},
		"a new one": func(r *http.Request) *http.Request {
			one, _ := http.NewRequestWithContext(r.Context(), "PUT", "/a/1", nil)
			return one
		},
		"one without a context": func(*http.Request) *http.Request { return httptest.NewRequest("PUT", "/a/1", nil) },
	} {
		t.Run(name, func(t *testing.T) {
			r := mux.NewRouter()
			r.HandleFunc("/a/{id}", func(w http.ResponseWriter, _ *http.Request) { http.Error(w, "broken", 500) }).Methods("PUT")
			r.HandleFunc("/batch", func(w http.ResponseWriter, request *http.Request) {
				answer := httptest.NewRecorder()
				r.ServeHTTP(answer, make(request))
				fmt.Fprint(w, answer.Code)
			})
			sent := trace(t, vittasmux.Handler(r), "/batch")
			testkit.Equal(t, sent.Outline(), strings.TrimSpace(`
request GET /batch
  handler GET /batch
    request PUT /a/{id}
      handler PUT /a/{id}`))
			testkit.Equal(t, sent.Entry().Failed, false)
		})
	}
}

func TestAMiddlewareThatCollectsTheAnswerLeavesOneRequest(t *testing.T) {
	r := mux.NewRouter()
	r.Use(func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, request *http.Request) {
			answer := httptest.NewRecorder()
			next.ServeHTTP(answer, request)
			_, _ = w.Write(answer.Body.Bytes())
		})
	}, Tenant)
	r.PathPrefix("/v1").Handler(http.StripPrefix("/v1", r))
	r.Handle("/a/{id}", Report{})
	sent := trace(t, vittasmux.Handler(r), "/v1/a/1")
	testkit.Equal(t, strings.Count(sent.Outline(), "request "), 1)
	testkit.Equal(t, sent.Entry().Name, "GET /v1/a/{id}")
}

func TestRequestsThatAHandlerSendsAtTheSameTimeStayApart(t *testing.T) {
	r := mux.NewRouter()
	r.Use(Tenant)
	r.HandleFunc("/a/{wait}", func(_ http.ResponseWriter, request *http.Request) {
		wait, _ := time.ParseDuration(mux.Vars(request)["wait"])
		time.Sleep(wait)
	})
	r.HandleFunc("/batch", func(_ http.ResponseWriter, request *http.Request) {
		var all sync.WaitGroup
		for _, path := range []string{"/a/10ms", "/a/30ms"} {
			time.Sleep(3 * time.Millisecond)
			all.Go(func() {
				one := request.Clone(request.Context())
				one.URL.Path = path
				r.ServeHTTP(httptest.NewRecorder(), one)
			})
		}
		all.Wait()
	})
	inside := "\n    request GET /a/{wait}\n      middleware vittasmux_test.Tenant\n      handler GET /a/{wait}\n      middleware vittasmux_test.Tenant after next()"
	testkit.Equal(t, trace(t, vittasmux.Handler(r), "/batch").Outline(),
		"request GET /batch\n  middleware vittasmux_test.Tenant\n  handler GET /batch"+inside+inside+"\n  middleware vittasmux_test.Tenant after next()")
}

func TestARouterAsAHandlerIsNoStep(t *testing.T) {
	inside := mux.NewRouter()
	inside.Handle("/a", Report{})
	for name, handler := range map[string]http.Handler{"as it is": inside, "measured": vittasmux.Handler(inside)} {
		t.Run(name, func(t *testing.T) {
			r := mux.NewRouter()
			// It has nothing to do, and gives back the next one
			r.Use(func(next http.Handler) http.Handler { return next })
			r.PathPrefix("/").Handler(handler)
			testkit.Equal(t, trace(t, vittasmux.Handler(r), "/a").Outline(), "request GET /a\n  handler vittasmux_test.Report")
		})
	}
}

func TestARouterThatIsNothingDoesNotStopTheApp(t *testing.T) {
	r := mux.NewRouter()
	r.Handle("/a", Report{})
	r.PathPrefix("/admin").Handler((*mux.Router)(nil))
	testkit.Equal(t, trace(t, vittasmux.Handler(r), "/a").Entry().Name, "GET /a")
}

// Sends one request and follows no redirect
func send(t *testing.T, method, address string) testkit.Span {
	t.Helper()
	id := testkit.NewTraceID()
	request, _ := http.NewRequest(method, address, nil)
	request.Header.Set("Traceparent", "00-"+id+"-00f067aa0ba902b7-01")
	response, err := http.DefaultTransport.RoundTrip(request)
	if err != nil {
		t.Fatal(err)
	}
	response.Body.Close()
	return collector.Trace(t, id).Entry()
}

func TestWhatIsAddedBeforeTheFirstRequestIsMeasured(t *testing.T) {
	r := mux.NewRouter()
	r.Use(Tenant)
	measured := vittasmux.Handler(r)
	r.Use(RequireUser("admin"))
	inside := r.PathPrefix("/a").Subrouter()
	inside.Use(Recover)
	inside.Handle("/{id}", Report{})
	// Wrapping it again changes nothing
	for _, handler := range []http.Handler{measured, measured, vittasmux.Handler(r)} {
		testkit.Equal(t, trace(t, handler, "/a/1", "Authorization: admin").Outline(), strings.TrimSpace(`
request GET /a/{id}
  middleware vittasmux_test.Tenant
  guard RequireUser
  middleware vittasmux_test.Recover
  handler vittasmux_test.Report
  middleware vittasmux_test.Tenant after next()`))
	}
}

func TestMiddlewareThatIsAddedLaterStillRuns(t *testing.T) {
	r := mux.NewRouter()
	r.Handle("/a", Report{})
	measured := vittasmux.Handler(r)
	trace(t, measured, "/a")
	r.Use(RequireUser("admin"))
	testkit.Equal(t, trace(t, measured, "/a").Entry().Attributes["http.response.status_code"], "401")
}

func TestARouterInsideItselfIsMeasured(t *testing.T) {
	r := mux.NewRouter()
	r.Handle("/a", Report{})
	r.PathPrefix("/").Handler(r)
	testkit.Equal(t, trace(t, vittasmux.Handler(r), "/a").Entry().Name, "GET /a")
}

func TestARouterInsideAnAppOfAnotherFrameworkSaysItsRoute(t *testing.T) {
	inside := mux.NewRouter()
	inside.Use(RequireUser("admin"))
	inside.HandleFunc("/a/{id}", text("a"))
	router := vittasmux.Handler(inside)
	outside := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		ctx, request := core.StartRequest(r.Context(), core.FromHTTP(r))
		http.StripPrefix("/shop", router).ServeHTTP(w, r.WithContext(ctx))
		request.End(core.Answer{Route: "/shop/*any", Status: http.StatusUnauthorized, Writer: w})
	})
	testkit.Equal(t, trace(t, outside, "/shop/a/1").Outline(), "request GET /shop/a/{id}\n  guard RequireUser")
}

func TestATimeoutInsideTheAppLeavesTheRestAlone(t *testing.T) {
	r := mux.NewRouter()
	r.Use(func(next http.Handler) http.Handler { return http.TimeoutHandler(next, 5*time.Millisecond, "too slow") })
	done := make(chan struct{})
	r.HandleFunc("/slow/{id}", func(_ http.ResponseWriter, r *http.Request) {
		defer close(done)
		<-r.Context().Done()
		time.Sleep(20 * time.Millisecond)
	})
	entry := trace(t, vittasmux.Handler(r), "/slow/1").Entry()
	<-done
	testkit.Equal(t, entry.Name, "GET /slow/{id}")
	testkit.Equal(t, entry.Attributes["http.response.status_code"], "503")
}

func TestACallerWhoWaitedTooLongGot503(t *testing.T) {
	r := mux.NewRouter()
	r.HandleFunc("/slow", func(_ http.ResponseWriter, r *http.Request) { <-r.Context().Done() })
	sent := trace(t, http.TimeoutHandler(vittasmux.Handler(r), 10*time.Millisecond, "too slow"), "/slow")
	testkit.Equal(t, sent.Entry().Attributes["http.response.status_code"], "503")
}

// Go cannot compare two of these, and panics when it is asked to
type listContext struct {
	context.Context
	values []string
}

func TestAContextThatCannotBeComparedIsLeftAlone(t *testing.T) {
	r := mux.NewRouter()
	r.Use(func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			next.ServeHTTP(w, r.WithContext(listContext{r.Context(), []string{"acme"}}))
		})
	}, Tenant)
	r.HandleFunc("/", text("fine"))
	testkit.Equal(t, trace(t, vittasmux.Handler(r), "/").Entry().Attributes["http.response.status_code"], "200")
}

// Run with -race. Two servers often share a router, one for HTTP and one for HTTPS.
func TestTwoServersCanShareARouter(t *testing.T) {
	r := newApp()
	servers := []*httptest.Server{httptest.NewServer(vittasmux.Handler(r)), httptest.NewServer(vittasmux.Handler(r))}
	var all sync.WaitGroup
	for index := range 40 {
		all.Go(func() {
			path := fmt.Sprint("/orders/", index)
			if got := testkit.AnswerOf(servers[index%2].URL, "GET", path, ""); !strings.Contains(got, fmt.Sprint("order ", index)) {
				t.Error(got)
			}
		})
	}
	all.Wait()
	for _, server := range servers {
		server.Close()
	}
}
