package vittaschi_test

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"net/http"
	"net/http/httptest"
	"os"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/go-chi/chi/v5/middleware"
	"github.com/go-chi/render"

	"github.com/khonlabs/vittas-poc/sdks/go/internal/testkit"
	"github.com/khonlabs/vittas-poc/sdks/go/vittas"
	"github.com/khonlabs/vittas-poc/sdks/go/vittaschi"
)

var (
	collector *testkit.Collector
	app       *httptest.Server
	// Made while nothing is measured, so it is chi as it is
	plain http.Handler
)

func TestMain(m *testing.M) {
	middleware.DefaultLogger = middleware.RequestLogger(&middleware.DefaultLogFormatter{Logger: log.New(io.Discard, "", 0)})
	log.SetOutput(io.Discard)
	plain = newApp()
	collector = testkit.StartCollector()
	app = httptest.NewServer(newApp())
	os.Exit(m.Run())
}

type Order struct {
	Amount int    `json:"amount"`
	Email  string `json:"email"`
}

func (o *Order) Bind(*http.Request) error {
	if o.Amount < 1 {
		return errors.New("the amount is too small")
	}
	return nil
}

func (o *Order) Render(http.ResponseWriter, *http.Request) error { return nil }

type Orders struct{}

func (o *Orders) Get(w http.ResponseWriter, r *http.Request) {
	log.Print("loading order " + chi.URLParam(r, "id"))
	order, err := find(r.Context(), chi.URLParam(r, "id"))
	if err != nil {
		http.Error(w, err.Error(), http.StatusNotFound)
		return
	}
	_ = render.Render(w, r, order)
}

func find(ctx context.Context, id string) (order *Order, err error) {
	defer vittas.Trace(&ctx, &err)()
	time.Sleep(2 * time.Millisecond)
	if id == "404" {
		return nil, fmt.Errorf("order %s does not exist", id)
	}
	return &Order{Amount: 3, Email: "ada@example.com"}, nil
}

func (o *Orders) Create(w http.ResponseWriter, r *http.Request) {
	order := &Order{}
	if err := render.Bind(r, order); err != nil {
		http.Error(w, "not an order", http.StatusBadRequest)
		return
	}
	render.Status(r, http.StatusCreated)
	_ = render.Render(w, r, order)
}

func Tenant(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		next.ServeHTTP(w, r.WithContext(context.WithValue(r.Context(), Order{}, "acme")))
		time.Sleep(2 * time.Millisecond)
	})
}

func RequireUser(role string) func(http.Handler) http.Handler {
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if r.Header.Get("Authorization") != role {
				http.Error(w, "who are you?", http.StatusUnauthorized)
				return
			}
			next.ServeHTTP(w, r)
		})
	}
}

func newApp() http.Handler {
	orders := &Orders{}
	r := vittaschi.NewRouter()
	r.Use(middleware.Logger, middleware.Recoverer)
	r.Get("/", func(w http.ResponseWriter, r *http.Request) { _, _ = io.WriteString(w, "Hello") })
	r.Route("/orders", func(r chi.Router) {
		r.Use(Tenant)
		r.With(RequireUser("admin")).Get("/{id}", orders.Get)
		r.Post("/", orders.Create)
	})
	r.Group(func(r chi.Router) {
		r.Use(func(next http.Handler) http.Handler {
			return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if r.URL.Query().Has("slow") {
					time.Sleep(2 * time.Millisecond)
				}
				next.ServeHTTP(w, r)
			})
		})
		r.Get("/own", func(w http.ResponseWriter, r *http.Request) {
			vittas.RecordError(r.Context(), errors.New("answered by itself"))
			w.WriteHeader(http.StatusInternalServerError)
		})
		r.HandleFunc("/panic", func(http.ResponseWriter, *http.Request) { panic("the printer is on fire") })
		r.HandleFunc("/abort", func(http.ResponseWriter, *http.Request) { panic(http.ErrAbortHandler) })
	})
	admin := vittaschi.NewRouter()
	admin.Use(RequireUser("admin"))
	admin.Get("/users/{name}", func(w http.ResponseWriter, r *http.Request) { _, _ = io.WriteString(w, chi.URLParam(r, "name")) })
	r.Mount("/admin", admin)
	old := chi.NewRouter()
	old.Get("/pages/{page}", func(w http.ResponseWriter, r *http.Request) { _, _ = io.WriteString(w, chi.URLParam(r, "page")) })
	r.Mount("/old", old)
	r.Mount("/files", http.StripPrefix("/files", http.FileServer(http.Dir("."))))
	r.NotFound(func(w http.ResponseWriter, r *http.Request) { http.Error(w, "nothing here", http.StatusNotFound) })
	r.Get("/socket", func(w http.ResponseWriter, r *http.Request) {
		connection, _, err := w.(http.Hijacker).Hijack()
		if err != nil {
			http.Error(w, "cannot upgrade", http.StatusInternalServerError)
			return
		}
		defer connection.Close()
		_, _ = connection.Write([]byte("HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n"))
		time.Sleep(50 * time.Millisecond)
	})
	return r
}

func text(answer string) http.HandlerFunc {
	return func(w http.ResponseWriter, _ *http.Request) { _, _ = io.WriteString(w, answer) }
}

func get(t *testing.T, path string, headers ...string) testkit.Answer {
	t.Helper()
	return collector.Send(t, http.MethodGet, app.URL+path, "", headers...)
}

func trace(t *testing.T, app http.Handler, path string, headers ...string) testkit.Trace {
	t.Helper()
	server := httptest.NewServer(app)
	defer server.Close()
	return collector.Send(t, http.MethodGet, server.URL+path, "", headers...).Trace
}

func TestEveryFunctionOfARouteIsAStep(t *testing.T) {
	answer := get(t, "/orders/7", "Authorization: admin")
	testkit.Equal(t, answer.Body, `{"amount":3,"email":"ada@example.com"}`+"\n")
	testkit.Equal(t, answer.Trace.Outline(), strings.TrimSpace(`
request GET /orders/{id}
  middleware middleware.Logger
  middleware middleware.Recoverer
  middleware vittaschi_test.Tenant
  guard RequireUser
  handler vittaschi_test.Orders.Get
    provider vittaschi_test.find
  middleware vittaschi_test.Tenant after next()`))
	request := answer.Trace.Entry()
	for name, value := range map[string]string{
		"http.request.method": "GET", "http.route": "/orders/{id}", "http.response.status_code": "200", "url.path": "/orders/:id",
		"http.response.body.size": "39", "fw.name": "chi",
	} {
		testkit.Equal(t, request.Attributes[name], value)
	}
	handler := answer.Trace.Find(t, "vittaschi_test.Orders.Get")
	testkit.Equal(t, handler.Attributes["fw.native"], "http.HandlerFunc")
	line := collector.Logs(t, func(line testkit.Log) bool { return line.TraceID == request.TraceID })[0]
	testkit.Equal(t, line.SpanID, handler.ID)
}

func TestTheAppAnswersTheSameWithoutTheSDK(t *testing.T) {
	unmeasured := httptest.NewServer(plain)
	defer unmeasured.Close()
	for _, each := range []struct{ method, path, body string }{
		{"GET", "/", ""}, {"HEAD", "/", ""}, {"DELETE", "/", ""}, {"GET", "/nowhere", ""}, {"GET", "/orders/7", ""},
		{"GET", "/orders/7/items", ""}, {"GET", "/orders/404", ""}, {"POST", "/orders", `{"amount":1,"email":"ada@example.com"}`},
		{"POST", "/orders", `{"amount":"1"}`}, {"POST", "/orders", `{`}, {"GET", "/own", ""}, {"GET", "/panic", ""}, {"GET", "/abort", ""},
		{"GET", "/admin/users/ada", ""}, {"GET", "/admin/nowhere", ""}, {"GET", "/old/pages/7", ""}, {"GET", "/files/go.mod", ""},
	} {
		t.Run(each.method+" "+each.path, func(t *testing.T) {
			testkit.Equal(t, testkit.AnswerOf(app.URL, each.method, each.path, each.body),
				testkit.AnswerOf(unmeasured.URL, each.method, each.path, each.body))
		})
	}
}

func TestTheRouteIsKnownWhenAGuardRejects(t *testing.T) {
	answer := get(t, "/admin/users/ada")
	testkit.Equal(t, answer.Status, http.StatusUnauthorized)
	testkit.Equal(t, answer.Trace.Outline(), strings.TrimSpace(`
request GET /admin/users/{name}
  middleware middleware.Logger
  middleware middleware.Recoverer
  guard RequireUser`))
	testkit.Equal(t, answer.Trace.Entry().Failed, false)
}

func TestRoutesOfARouterOfChiItselfAreKnown(t *testing.T) {
	testkit.Equal(t, get(t, "/old/pages/7").Trace.Entry().Name, "GET /old/pages/{page}")
	testkit.Equal(t, get(t, "/files/go.mod").Trace.Outline(), strings.TrimSpace(`
request GET /files/*
  middleware middleware.Logger
  middleware middleware.Recoverer
  handler StripPrefix`))
}

func TestARequestWithoutARouteHasNone(t *testing.T) {
	answer := get(t, "/orders/7/nowhere")
	testkit.Equal(t, answer.Body, "nothing here\n")
	testkit.Equal(t, answer.Trace.Entry().Attributes["http.route"], "")
	testkit.Equal(t, answer.Trace.Entry().Name, "GET")
}

func TestABodyThatBreaksTheRulesNamesItsFields(t *testing.T) {
	answer := collector.Send(t, http.MethodPost, app.URL+"/orders", `{"amount":"secret"}`)
	step := answer.Trace.Find(t, "vittaschi_test.Order (body)")
	testkit.Equal(t, step.Layer(), "pipe")
	testkit.Equal(t, step.Attributes["fw.invalid"], "amount: Expected number")
	testkit.Equal(t, step.Failed, false)
}

func TestErrorsAndPanicsBelongToTheirHandler(t *testing.T) {
	testkit.Equal(t, strings.Join(get(t, "/own").Trace.Exceptions(), "\n"), "GET /own: error: answered by itself")
	answer := get(t, "/panic")
	testkit.Equal(t, answer.Status, http.StatusInternalServerError)
	testkit.Equal(t, strings.Join(answer.Trace.Exceptions(), "\n"), "GET /panic: panic: the printer is on fire")
	handler := answer.Trace[slices.IndexFunc(answer.Trace, func(span testkit.Span) bool { return len(span.Exceptions) > 0 })]
	first := strings.Split(handler.Exceptions[0]["exception.stacktrace"], "\n")[1]
	testkit.Equal(t, strings.Contains(first, "vittaschi_test.newApp.func"), true)
}

func TestMiddlewareWithoutANameIsShownWhenItIsSlow(t *testing.T) {
	testkit.Equal(t, get(t, "/own?slow").Trace.Outline(), strings.TrimSpace(`
request GET /own
  middleware middleware.Logger
  middleware middleware.Recoverer
  middleware middleware on /own
  handler GET /own`))
}

func TestAWebSocketIsMeasuredUntilItIsOpen(t *testing.T) {
	answer := get(t, "/socket", "Connection: Upgrade", "Upgrade: websocket")
	request := answer.Trace.Entry()
	testkit.Equal(t, request.Name, "GET /socket")
	testkit.Equal(t, request.Attributes["http.response.status_code"], "101")
	testkit.Equal(t, request.End.Sub(request.Start) < 50*time.Millisecond, true)
}

func TestACallerWhoWaitedTooLongGot503(t *testing.T) {
	r := vittaschi.NewRouter()
	r.Get("/slow", func(w http.ResponseWriter, r *http.Request) {
		<-r.Context().Done()
		_, _ = io.WriteString(w, "done")
	})
	server := httptest.NewServer(http.TimeoutHandler(r, 10*time.Millisecond, "too slow"))
	defer server.Close()
	answer := collector.Send(t, http.MethodGet, server.URL+"/slow", "")
	testkit.Equal(t, answer.Status, http.StatusServiceUnavailable)
	testkit.Equal(t, answer.Trace.Entry().Attributes["http.response.status_code"], "503")
}

func TestTheAnswerIsAStepWhenItIsLarge(t *testing.T) {
	r := vittaschi.NewRouter()
	r.Get("/large", func(w http.ResponseWriter, r *http.Request) { render.Respond(w, r, slowJSON{}) })
	server := httptest.NewServer(r)
	defer server.Close()
	answer := collector.Send(t, http.MethodGet, server.URL+"/large", "")
	step := answer.Trace.Find(t, "write response")
	testkit.Equal(t, step.Attributes["fw.native"], "render.Respond")
	// Vittas would count a server span as one more request
	testkit.Equal(t, step.Kind.String(), "SPAN_KIND_INTERNAL")
}

type slowJSON struct{}

func (slowJSON) MarshalJSON() ([]byte, error) {
	time.Sleep(2 * time.Millisecond)
	return json.Marshal("slow")
}

func TestARouterOfChiItselfIsOneStep(t *testing.T) {
	old := chi.NewRouter()
	old.Get("/{id}", func(w http.ResponseWriter, r *http.Request) {
		vittas.RecordError(r.Context(), errors.New("it is old"))
		w.WriteHeader(http.StatusInternalServerError)
	})
	r := vittaschi.NewRouter()
	r.Use(Tenant)
	r.Mount("/old", old)
	sent := trace(t, r, "/old/1")
	testkit.Equal(t, sent.Outline(), strings.TrimSpace(`
request GET /old/{id}
  middleware vittaschi_test.Tenant
  handler router on /old
  middleware vittaschi_test.Tenant after next()`))
	testkit.Equal(t, strings.Join(sent.Exceptions(), "\n"), "router on /old: error: it is old")
}

func TestTheFunctionForUnknownRoutesHasAName(t *testing.T) {
	r := vittaschi.NewRouter()
	r.NotFound(func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(http.StatusNotFound) })
	r.MethodNotAllowed(func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(http.StatusMethodNotAllowed) })
	r.Post("/orders", text("created"))
	testkit.Equal(t, trace(t, r, "/nowhere").Outline(), "request GET\n  handler not found")
	testkit.Equal(t, trace(t, r, "/orders").Outline(), "request GET\n  handler method not allowed")
}
