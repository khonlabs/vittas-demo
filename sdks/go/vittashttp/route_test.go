package vittashttp_test

import (
	"context"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/khonlabs/vittas-poc/sdks/go/internal/core"
	"github.com/khonlabs/vittas-poc/sdks/go/internal/testkit"
	"github.com/khonlabs/vittas-poc/sdks/go/vittas"
	"github.com/khonlabs/vittas-poc/sdks/go/vittashttp"
)

func muxOf(pattern string, handler http.Handler) *http.ServeMux {
	mux := http.NewServeMux()
	mux.Handle(pattern, handler)
	return mux
}

// A type of the app around a mux
type api struct{ *http.ServeMux }

// It has a list, so Go cannot compare two of them
type listed struct {
	*http.ServeMux
	names []string
}

func TestTheRouteIsKnownWhateverAnswers(t *testing.T) {
	chain, handler := vittashttp.Chain, vittashttp.Handler
	stripAPI := func(next http.Handler) http.Handler { return http.StripPrefix("/api", next) }
	replaced := func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { next.ServeHTTP(w, r.WithContext(t.Context())) })
	}
	off := func(next http.Handler) http.Handler { return next }
	users := muxOf("/users/{id}", text("user"))
	for name, each := range map[string]struct {
		app         http.Handler
		path, route string
	}{
		"handler":                         {muxOf("GET /a/{id}", text("a")), "/a/1", "/a/{id}"},
		"pattern with a host":             {muxOf("GET 127.0.0.1/a/{id}", text("a")), "/a/1", "/a/{id}"},
		"wildcard":                        {muxOf("/a/{rest...}", text("a")), "/a/b/c", "/a/{rest...}"},
		"redirect of the mux":             {muxOf("/a/", text("a")), "/a", "/a/"},
		"unknown":                         {muxOf("/a", text("a")), "/b", ""},
		"other method":                    {muxOf("POST /a", text("a")), "/a", ""},
		"guard":                           {chain(muxOf("/a/{id}", text("a")), Logging, RequireUser), "/a/1", "/a/{id}"},
		"guard after a prefix went away":  {chain(muxOf("/a/{id}", text("a")), stripAPI, RequireUser), "/api/a/1", "/api/a/{id}"},
		"guard of a route":                {muxOf("/a/{id}", chain(text("a"), RequireUser)), "/a/1", "/a/{id}"},
		"mux in a mux":                    {muxOf("/users/", users), "/users/1", "/users/{id}"},
		"unknown in a mux in a mux":       {muxOf("/users/", users), "/users/1/2", "/users/"},
		"guard of a mux in a mux":         {muxOf("/users/", chain(users, RequireUser)), "/users/1", "/users/{id}"},
		"hidden mux in a mux":             {muxOf("/users/", Logging(users)), "/users/1", "/users/{id}"},
		"mux behind a prefix":             {muxOf("/v1/", http.StripPrefix("/v1", handler(users))), "/v1/users/1", "/v1/users/{id}"},
		"hidden mux":                      {Logging(users), "/users/1", "/users/{id}"},
		"hidden mux that is told":         {Tenant(handler(users)), "/users/1", "/users/{id}"},
		"mux after a context was lost":    {chain(users, replaced, Logging), "/users/1", "/users/{id}"},
		"mux in a type of the app":        {api{users}, "/users/1", "/users/{id}"},
		"mux in a type with a list":       {listed{users, nil}, "/users/1", "/users/{id}"},
		"middleware that is turned off":   {chain(users, off, RequireUser), "/users/1", "/users/{id}"},
		"no mux":                          {text("a"), "/a", ""},
		"handler that goes on with a mux": {muxOf("/users/{id}", http.HandlerFunc(users.ServeHTTP)), "/users/1", "/users/{id}"},
	} {
		t.Run(name, func(t *testing.T) {
			testkit.Equal(t, trace(t, handler(each.app), each.path).Entry().Attributes["http.route"], each.route)
		})
	}
}

func TestEachRequestThatAHandlerSendsThroughItsMuxIsARequest(t *testing.T) {
	prices := func(w http.ResponseWriter, r *http.Request) { time.Sleep(5 * time.Millisecond) }
	for name, build := range map[string]func(batch http.Handler) (to http.Handler, app http.Handler){
		"through the app": func(batch http.Handler) (http.Handler, http.Handler) {
			mux := muxOf("/prices/{id}", http.HandlerFunc(prices))
			mux.Handle("/batch", batch)
			app := vittashttp.Handler(vittashttp.Chain(mux, Logging))
			return app, app
		},
		// Nothing of the SDK is around the mux itself, only around its handler
		"through the mux": func(batch http.Handler) (http.Handler, http.Handler) {
			mux := muxOf("/prices/{id}", vittashttp.Chain(http.HandlerFunc(prices), Logging))
			mux.Handle("/batch", batch)
			return mux, vittashttp.Handler(mux)
		},
	} {
		t.Run(name, func(t *testing.T) {
			var to http.Handler
			batch := func(_ http.ResponseWriter, r *http.Request) {
				var all sync.WaitGroup
				for id := range 3 {
					all.Go(func() {
						one := r.Clone(r.Context())
						one.URL.Path = fmt.Sprintf("/prices/%d", id)
						to.ServeHTTP(httptest.NewRecorder(), one)
					})
				}
				all.Wait()
				_, _ = find(r.Context(), "1")
			}
			var app http.Handler
			to, app = build(http.HandlerFunc(batch))
			sent := trace(t, app, "/batch")
			testkit.Equal(t, sent.Entry().Name, "GET /batch")
			handler, parts := "", 0
			for _, span := range sent {
				if span.Layer() == "handler" && strings.HasSuffix(span.Name, "/batch") {
					handler = span.ID
				}
			}
			for _, span := range sent {
				if span.Name == "GET /prices/{id}" && span.Layer() == "request" {
					parts++
					testkit.Equal(t, span.ParentID, handler)
					testkit.Equal(t, span.End.Sub(span.Start) >= 5*time.Millisecond, true)
				}
			}
			testkit.Equal(t, parts, 3)
			testkit.Equal(t, sent.Find(t, "vittashttp_test.find").ParentID, handler)
		})
	}
}

func TestAMiddlewareThatCollectsTheAnswerMakesNoRequest(t *testing.T) {
	collect := func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			answer := httptest.NewRecorder()
			next.ServeHTTP(answer, r)
			_, _ = w.Write(answer.Body.Bytes())
		})
	}
	app := vittashttp.Handler(vittashttp.Chain(muxOf("/a/{id}", text("a")), collect))
	requests := 0
	for _, span := range trace(t, app, "/a/1") {
		if span.Layer() == "request" {
			requests++
		}
	}
	testkit.Equal(t, requests, 1)
}

func TestARequestThatIsMeasuredAlreadyIsCountedOnce(t *testing.T) {
	inside := vittashttp.Handler(vittashttp.Chain(muxOf("/a/{id}", text("a")), RequireUser))
	outside := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		ctx, request := core.StartRequest(r.Context(), core.FromHTTP(r))
		http.StripPrefix("/shop", inside).ServeHTTP(w, r.WithContext(ctx))
		request.End(core.Answer{Route: "/shop/*any", Status: http.StatusUnauthorized, Writer: w})
	})
	testkit.Equal(t, trace(t, outside, "/shop/a/1").Outline(), "request GET /shop/a/{id}\n  guard vittashttp_test.RequireUser")
}

func TestRoutesCanComeAfterTheSDK(t *testing.T) {
	mux := http.NewServeMux()
	app := vittashttp.Handler(mux)
	mux.HandleFunc("GET /late", text("late"))
	testkit.Equal(t, trace(t, app, "/late").Entry().Name, "GET /late")
}

func TestATimeoutAnswersForTheHandler(t *testing.T) {
	done := make(chan struct{}, 1)
	slow := func(w http.ResponseWriter, r *http.Request) {
		defer func() { done <- struct{}{} }()
		<-r.Context().Done()
		time.Sleep(20 * time.Millisecond)
		_, _ = io.WriteString(w, "done")
	}
	limit := func(next http.Handler) http.Handler { return http.TimeoutHandler(next, 5*time.Millisecond, "too slow") }
	for name, app := range map[string]http.Handler{
		"as middleware":     vittashttp.Handler(vittashttp.Chain(muxOf("/slow/{id}", http.HandlerFunc(slow)), limit)),
		"around everything": limit(vittashttp.Handler(muxOf("/slow/{id}", http.HandlerFunc(slow)))),
		"around a handler":  vittashttp.Handler(muxOf("/slow/{id}", limit(http.HandlerFunc(slow)))),
	} {
		t.Run(name, func(t *testing.T) {
			entry := trace(t, app, "/slow/1").Entry()
			<-done
			testkit.Equal(t, entry.Name, "GET /slow/{id}")
			testkit.Equal(t, entry.Attributes["http.response.status_code"], "503")
		})
	}
}

func TestAnAnswerThatStoppedInTheMiddleIsAFailureWithTheStatusThatWasSent(t *testing.T) {
	for problem, exceptions := range map[any]int{http.ErrAbortHandler: 0, "fire": 1} {
		for name, status := range map[string]string{"/half": "200", "/none": "500"} {
			t.Run(fmt.Sprint(problem, name), func(t *testing.T) {
				sent := trace(t, vittashttp.Handler(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
					if r.URL.Path == "/half" {
						fmt.Fprint(w, "half")
						_ = http.NewResponseController(w).Flush()
					}
					panic(problem)
				})), name)
				testkit.Equal(t, sent.Entry().Attributes["http.response.status_code"], status)
				testkit.Equal(t, sent.Entry().Failed, true)
				testkit.Equal(t, len(sent.Exceptions()), exceptions)
			})
		}
	}
}

func TestAnAnswerAfterAFailedCopyHasTheStatusOfTheApp(t *testing.T) {
	entry := trace(t, vittashttp.Handler(http.HandlerFunc(failedCopy)), "/").Entry()
	testkit.Equal(t, entry.Attributes["http.response.status_code"], "502")
	testkit.Equal(t, entry.Failed, true)
}

func TestACallerWhoLeavesInTheMiddleOfTheAnswerIsNoFailure(t *testing.T) {
	leave, id := make(chan struct{}), testkit.NewTraceID()
	server := httptest.NewServer(vittashttp.Handler(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		fmt.Fprint(w, "half")
		_ = http.NewResponseController(w).Flush()
		close(leave)
		<-r.Context().Done()
		panic(http.ErrAbortHandler)
	})))
	defer server.Close()
	ctx, cancel := context.WithCancel(context.Background())
	go func() { <-leave; cancel() }()
	request, _ := http.NewRequestWithContext(ctx, "GET", server.URL, nil)
	request.Header.Set("traceparent", "00-"+id+"-00f067aa0ba902b7-01")
	if response, err := server.Client().Do(request); err == nil {
		response.Body.Close()
	}
	testkit.Equal(t, collector.Trace(t, id).Entry().Failed, false)
}

func TestAHandlerCanSayWhatWentWrongAfterItsTimeout(t *testing.T) {
	said := make(chan struct{})
	mux := muxOf("/slow", http.TimeoutHandler(http.HandlerFunc(func(_ http.ResponseWriter, r *http.Request) {
		defer close(said)
		<-r.Context().Done()
		time.Sleep(20 * time.Millisecond)
		vittas.RecordError(r.Context(), errors.New("the bank did not answer"))
	}), 5*time.Millisecond, "too slow"))
	sent := trace(t, vittashttp.Handler(mux), "/slow")
	<-said
	late := collector.Step(t, sent.Entry().TraceID, "anonymous function")
	testkit.Equal(t, late.Exceptions[0]["exception.message"], "the bank did not answer")
}

// As a stream of events does, which ends when the caller has seen enough
func TestAStreamThatItsCallerLeavesIsNoFailure(t *testing.T) {
	id := testkit.NewTraceID()
	server := httptest.NewServer(vittashttp.Handler(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_ = http.NewResponseController(w).Flush()
		vittas.RecordError(r.Context(), wait(r.Context()))
	})))
	defer server.Close()
	request, _ := http.NewRequest("GET", server.URL, nil)
	request.Header.Set("traceparent", "00-"+id+"-00f067aa0ba902b7-01")
	response, err := server.Client().Do(request)
	if err != nil {
		t.Fatal(err)
	}
	response.Body.Close()
	sent := collector.Trace(t, id)
	testkit.Equal(t, sent.Entry().Attributes["http.response.status_code"], "200")
	testkit.Equal(t, len(sent.Exceptions()), 0)
	for _, span := range sent {
		testkit.Equal(t, span.Failed, false)
	}
}

func wait(ctx context.Context) (err error) {
	defer vittas.Trace(&ctx, &err)()
	<-ctx.Done()
	return ctx.Err()
}
