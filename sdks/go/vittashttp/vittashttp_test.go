package vittashttp_test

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

	"github.com/khonlabs/vittas-poc/sdks/go/internal/testkit"
	"github.com/khonlabs/vittas-poc/sdks/go/vittas"
	"github.com/khonlabs/vittas-poc/sdks/go/vittashttp"
)

var (
	collector *testkit.Collector
	app       *httptest.Server
	// Made while nothing is measured
	unmeasured http.Handler
)

func TestMain(m *testing.M) {
	log.SetOutput(io.Discard)
	unmeasured = vittashttp.Handler(newApp())
	collector = testkit.StartCollector()
	app = httptest.NewServer(vittashttp.Handler(newApp()))
	os.Exit(m.Run())
}

// For the first app that gets the SDK, which is the one inside
var options = vittas.Options{Layers: map[string]vittas.Layer{"vittashttp_test.Tenant": vittas.Pipe}}

type Order struct {
	Amount int `json:"amount"`
}

type Orders struct{}

func (o *Orders) Get(w http.ResponseWriter, r *http.Request) {
	log.Print("loading order " + r.PathValue("id"))
	order, err := find(r.Context(), r.PathValue("id"))
	if err != nil {
		http.Error(w, err.Error(), http.StatusNotFound)
		return
	}
	_ = json.NewEncoder(w).Encode(order)
}

func find(ctx context.Context, id string) (order *Order, err error) {
	defer vittas.Trace(&ctx, &err)()
	time.Sleep(2 * time.Millisecond)
	if id == "404" {
		return nil, fmt.Errorf("order %s does not exist", id)
	}
	return &Order{Amount: 3}, nil
}

// The way of making handlers that many apps without a framework have
func CreateOrder(*Orders) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		var order Order
		if err := json.NewDecoder(r.Body).Decode(&order); err != nil {
			vittas.RecordError(r.Context(), err)
			http.Error(w, "not an order", http.StatusBadRequest)
			return
		}
		w.WriteHeader(http.StatusCreated)
	}
}

func Logging(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { next.ServeHTTP(w, r) })
}

func Tenant(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		next.ServeHTTP(w, r.WithContext(context.WithValue(r.Context(), Order{}, "acme")))
		time.Sleep(2 * time.Millisecond)
	})
}

func RequireUser(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "admin" {
			http.Error(w, "who are you?", http.StatusUnauthorized)
			return
		}
		next.ServeHTTP(w, r)
	})
}

func text(answer string) http.HandlerFunc {
	return func(w http.ResponseWriter, _ *http.Request) { _, _ = io.WriteString(w, answer) }
}

func newApp() http.Handler {
	orders := &Orders{}
	mux := http.NewServeMux()
	mux.HandleFunc("GET /{$}", func(w http.ResponseWriter, _ *http.Request) { _, _ = io.WriteString(w, "Hello") })
	mux.Handle("GET /orders/{id}", vittashttp.Chain(http.HandlerFunc(orders.Get), RequireUser))
	mux.Handle("POST /orders", CreateOrder(orders))
	mux.Handle("GET /hidden/{id}", RequireUser(http.HandlerFunc(orders.Get)))
	mux.HandleFunc("/own", func(w http.ResponseWriter, r *http.Request) {
		vittas.RecordError(r.Context(), errors.New("answered by itself"))
		w.WriteHeader(http.StatusInternalServerError)
	})
	mux.HandleFunc("/panic", func(http.ResponseWriter, *http.Request) { panic("the printer is on fire") })
	mux.HandleFunc("/abort", func(http.ResponseWriter, *http.Request) { panic(http.ErrAbortHandler) })
	admin := http.NewServeMux()
	admin.HandleFunc("GET /users/{name}", func(w http.ResponseWriter, r *http.Request) { _, _ = io.WriteString(w, r.PathValue("name")) })
	mux.Handle("/admin/", http.StripPrefix("/admin", vittashttp.Handler(vittashttp.Chain(admin, RequireUser), options)))
	mux.Handle("/files/", http.StripPrefix("/files", http.FileServer(http.Dir("."))))
	mux.HandleFunc("/socket", func(w http.ResponseWriter, _ *http.Request) {
		connection, _, err := w.(http.Hijacker).Hijack()
		if err != nil {
			panic(err)
		}
		defer connection.Close()
		_, _ = connection.Write([]byte("HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n"))
		time.Sleep(50 * time.Millisecond)
	})
	return vittashttp.Chain(mux, Logging, Tenant)
}

func get(t *testing.T, path string, headers ...string) testkit.Answer {
	t.Helper()
	return collector.Send(t, http.MethodGet, app.URL+path, "", headers...)
}

func trace(t *testing.T, app http.Handler, path string) testkit.Trace {
	t.Helper()
	server := httptest.NewServer(app)
	defer server.Close()
	return collector.Send(t, http.MethodGet, server.URL+path, "").Trace
}

func TestEveryFunctionOfARequestIsAStep(t *testing.T) {
	answer := get(t, "/orders/7", "Authorization: admin")
	testkit.Equal(t, answer.Body, `{"amount":3}`+"\n")
	testkit.Equal(t, answer.Trace.Outline(), strings.TrimSpace(`
request GET /orders/{id}
  middleware vittashttp_test.Logging
  pipe vittashttp_test.Tenant
  guard vittashttp_test.RequireUser
  handler vittashttp_test.Orders.Get
    provider vittashttp_test.find
  pipe vittashttp_test.Tenant after next()`))
	request := answer.Trace.Entry()
	for name, value := range map[string]string{
		"http.request.method": "GET", "http.route": "/orders/{id}", "http.response.status_code": "200", "url.path": "/orders/:id",
		"http.response.body.size": "13", "fw.name": "http",
	} {
		testkit.Equal(t, request.Attributes[name], value)
	}
	handler := answer.Trace.Find(t, "vittashttp_test.Orders.Get")
	line := collector.Logs(t, func(line testkit.Log) bool { return line.TraceID == request.TraceID })[0]
	testkit.Equal(t, line.SpanID, handler.ID)
}

func TestTheAppAnswersTheSameWithoutTheSDK(t *testing.T) {
	plain := httptest.NewServer(unmeasured)
	defer plain.Close()
	for _, each := range []struct{ method, path, body string }{
		{"GET", "/", ""}, {"HEAD", "/", ""}, {"DELETE", "/", ""}, {"GET", "/nowhere", ""}, {"GET", "/orders/7", ""}, {"GET", "//orders/7", ""},
		{"DELETE", "/orders/7", ""}, {"GET", "/orders/404", ""}, {"GET", "/hidden/7", ""}, {"POST", "/orders", `{"amount":1}`}, {"POST", "/orders", `{`},
		{"GET", "/own", ""}, {"GET", "/panic", ""}, {"GET", "/abort", ""}, {"GET", "/admin", ""}, {"GET", "/admin/users/ada", ""},
		{"GET", "/admin/nowhere", ""}, {"GET", "/files/go.mod", ""}, {"GET", "/files/nowhere", ""}, {"OPTIONS", "/orders/7", ""},
	} {
		t.Run(each.method+" "+each.path, func(t *testing.T) {
			testkit.Equal(t, testkit.AnswerOf(app.URL, each.method, each.path, each.body),
				testkit.AnswerOf(plain.URL, each.method, each.path, each.body))
		})
	}
}

func TestAGuardThatRejectsIsTheLastStep(t *testing.T) {
	sent := get(t, "/admin/users/ada").Trace
	testkit.Equal(t, sent.Entry().Name, "GET /admin/users/{name}")
	testkit.Equal(t, sent.Entry().Failed, false)
	testkit.Equal(t, sent[slices.IndexFunc(sent, func(span testkit.Span) bool { return span.Layer() == "guard" })].Name, "vittashttp_test.RequireUser")
}

func TestAHandlerHasTheBestNameThatIsKnown(t *testing.T) {
	testkit.Equal(t, strings.Contains(get(t, "/").Trace.Outline(), "handler GET /{$}"), true)
	testkit.Equal(t, collector.Send(t, "POST", app.URL+"/orders", `{"amount":1}`).Trace.Find(t, "CreateOrder").Layer(), "handler")
	// The guard is not the handler, and the one inside of it cannot be seen
	sent := get(t, "/hidden/7", "Authorization: admin").Trace
	testkit.Equal(t, strings.Contains(sent.Outline(), "handler GET /hidden/{id}"), true)
}

// Many apps turn all of their functions into handlers with a single one
func adapt(work func(http.ResponseWriter, *http.Request) error) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) { _ = work(w, r) }
}

func TestAFunctionThatMakesManyHandlersNamesNoneOfThem(t *testing.T) {
	work := func(http.ResponseWriter, *http.Request) error { return nil }
	mux := http.NewServeMux()
	mux.HandleFunc("GET /adapted", adapt(work))
	mux.HandleFunc("GET /adapted/{id}", adapt(work))
	nameOf := func(path string) string { return trace(t, vittashttp.Handler(mux), path).Outline() }
	testkit.Equal(t, nameOf("/adapted"), "request GET /adapted\n  handler adapt")
	testkit.Equal(t, nameOf("/adapted/1"), "request GET /adapted/{id}\n  handler GET /adapted/{id}")
	testkit.Equal(t, nameOf("/adapted"), "request GET /adapted\n  handler GET /adapted")
}

func TestABodyThatIsWrongNamesItsFields(t *testing.T) {
	step := collector.Send(t, "POST", app.URL+"/orders", `{"amount":"secret"}`).Trace.Find(t, "CreateOrder")
	testkit.Equal(t, step.Attributes["fw.invalid"], "amount: Expected number")
	testkit.Equal(t, step.Failed, false)
}

func TestErrorsAndPanicsBelongToTheirHandler(t *testing.T) {
	testkit.Equal(t, strings.Join(get(t, "/own").Trace.Exceptions(), "\n"), "GET /own: error: answered by itself")
	sent := get(t, "/panic").Trace
	testkit.Equal(t, sent.Entry().Attributes["http.response.status_code"], "500")
	testkit.Equal(t, sent.Entry().Attributes["http.route"], "/panic")
	testkit.Equal(t, strings.Join(sent.Exceptions(), "\n"), "GET /panic: panic: the printer is on fire")
	handler := sent[slices.IndexFunc(sent, func(span testkit.Span) bool { return len(span.Exceptions) > 0 })]
	first := strings.Split(handler.Exceptions[0]["exception.stacktrace"], "\n")[1]
	testkit.Equal(t, strings.Contains(first, "vittashttp_test.newApp.func"), true)
}

func TestAWebSocketHasTheRouteAndTheStepsOfItsRequest(t *testing.T) {
	request := get(t, "/socket", "Connection: Upgrade", "Upgrade: websocket").Trace.Entry()
	testkit.Equal(t, request.Name, "GET /socket")
	testkit.Equal(t, request.Attributes["http.response.status_code"], "101")
}

func TestNothingMeansTheDefaultMux(t *testing.T) {
	http.HandleFunc("GET /default/{id}", text("default"))
	testkit.Equal(t, trace(t, vittashttp.Handler(nil), "/default/1").Entry().Name, "GET /default/{id}")
}

func TestGoStillClosesAWebSocketThatTheAppForgets(t *testing.T) {
	mux := http.NewServeMux()
	mux.HandleFunc("/socket", func(w http.ResponseWriter, _ *http.Request) { testkit.ForgetSocket(w) })
	testkit.ExpectForgottenSocketToClose(t, vittashttp.Handler(mux), "/socket")
}
