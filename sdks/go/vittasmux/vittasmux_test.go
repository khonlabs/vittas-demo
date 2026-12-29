package vittasmux_test

import (
	"context"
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

	"github.com/gorilla/mux"

	"github.com/khonlabs/vittas-poc/sdks/go/internal/testkit"
	"github.com/khonlabs/vittas-poc/sdks/go/vittas"
	"github.com/khonlabs/vittas-poc/sdks/go/vittasmux"
)

var (
	collector *testkit.Collector
	app       *httptest.Server
)

func TestMain(m *testing.M) {
	log.SetOutput(io.Discard)
	collector = testkit.StartCollector()
	app = httptest.NewServer(vittasmux.Handler(newApp()))
	os.Exit(m.Run())
}

type Orders struct{}

func (o *Orders) Get(w http.ResponseWriter, r *http.Request) {
	log.Print("loading order " + mux.Vars(r)["id"])
	order, err := find(r.Context(), mux.Vars(r)["id"])
	if err != nil {
		http.Error(w, err.Error(), http.StatusNotFound)
		return
	}
	_, _ = io.WriteString(w, order)
}

func find(ctx context.Context, id string) (order string, err error) {
	defer vittas.Trace(&ctx, &err)()
	time.Sleep(2 * time.Millisecond)
	if id == "404" {
		return "", fmt.Errorf("order %s does not exist", id)
	}
	return "order " + id, nil
}

// A handler that is not a function
type Report struct{}

func (Report) ServeHTTP(w http.ResponseWriter, _ *http.Request) { _, _ = io.WriteString(w, "report") }

func Tenant(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		next.ServeHTTP(w, r.WithContext(context.WithValue(r.Context(), Orders{}, "acme")))
		time.Sleep(2 * time.Millisecond)
	})
}

func RequireUser(role string) mux.MiddlewareFunc {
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

// Goes back to the next function when it has nothing to do for a route
func OnlyForReports(next http.Handler) http.Handler { return next }

func Recover(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		defer func() {
			if problem := recover(); problem == http.ErrAbortHandler {
				panic(problem)
			} else if problem != nil {
				w.WriteHeader(http.StatusInternalServerError)
			}
		}()
		next.ServeHTTP(w, r)
	})
}

func newApp() *mux.Router {
	r := mux.NewRouter()
	r.Use(Recover, OnlyForReports)
	r.HandleFunc("/", text("Hello"))
	orders := r.PathPrefix("/orders").Subrouter()
	orders.Use(Tenant)
	one := orders.Path("/{id:[0-9]+}").Subrouter()
	one.Use(RequireUser("admin"))
	one.Methods("GET").HandlerFunc((&Orders{}).Get)
	orders.HandleFunc("", func(w http.ResponseWriter, r *http.Request) { w.WriteHeader(http.StatusCreated) }).Methods("POST")
	r.Handle("/report", Report{})
	r.HandleFunc("/own", func(w http.ResponseWriter, r *http.Request) {
		vittas.RecordError(r.Context(), errors.New("answered by itself"))
		w.WriteHeader(http.StatusInternalServerError)
	})
	r.HandleFunc("/panic", func(http.ResponseWriter, *http.Request) { panic("the printer is on fire") })
	r.HandleFunc("/abort", func(http.ResponseWriter, *http.Request) { panic(http.ErrAbortHandler) })
	r.PathPrefix("/files/").Handler(http.StripPrefix("/files/", http.FileServer(http.Dir("."))))
	r.HandleFunc("/socket", func(w http.ResponseWriter, _ *http.Request) {
		connection, _, err := w.(http.Hijacker).Hijack()
		if err != nil {
			panic(err)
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
	testkit.Equal(t, answer.Body, "order 7")
	testkit.Equal(t, answer.Trace.Outline(), strings.TrimSpace(`
request GET /orders/{id:[0-9]+}
  middleware vittasmux_test.Recover
  middleware vittasmux_test.Tenant
  guard RequireUser
  handler vittasmux_test.Orders.Get
    provider vittasmux_test.find
  middleware vittasmux_test.Tenant after next()`))
	request := answer.Trace.Entry()
	for name, value := range map[string]string{
		"http.request.method": "GET", "http.route": "/orders/{id:[0-9]+}", "http.response.status_code": "200", "url.path": "/orders/:id",
		"http.response.body.size": "7", "fw.name": "mux",
	} {
		testkit.Equal(t, request.Attributes[name], value)
	}
	handler := answer.Trace.Find(t, "vittasmux_test.Orders.Get")
	testkit.Equal(t, handler.Attributes["fw.native"], "http.HandlerFunc")
	line := collector.Logs(t, func(line testkit.Log) bool { return line.TraceID == request.TraceID })[0]
	testkit.Equal(t, line.SpanID, handler.ID)
}

func TestTheRouteIsKnownWhenAGuardRejects(t *testing.T) {
	answer := get(t, "/orders/7")
	testkit.Equal(t, answer.Status, http.StatusUnauthorized)
	testkit.Equal(t, answer.Trace.Entry().Name, "GET /orders/{id:[0-9]+}")
	testkit.Equal(t, answer.Trace.Find(t, "RequireUser").Layer(), "guard")
	testkit.Equal(t, answer.Trace.Entry().Failed, false)
}

func TestAHandlerThatIsNotAFunctionHasTheNameOfItsType(t *testing.T) {
	testkit.Equal(t, get(t, "/report").Trace.Find(t, "vittasmux_test.Report").Layer(), "handler")
}

func TestErrorsAndPanicsBelongToTheirHandler(t *testing.T) {
	testkit.Equal(t, strings.Join(get(t, "/own").Trace.Exceptions(), "\n"), "GET /own: error: answered by itself")
	answer := get(t, "/panic")
	testkit.Equal(t, answer.Status, http.StatusInternalServerError)
	testkit.Equal(t, strings.Join(answer.Trace.Exceptions(), "\n"), "GET /panic: panic: the printer is on fire")
	handler := answer.Trace[slices.IndexFunc(answer.Trace, func(span testkit.Span) bool { return len(span.Exceptions) > 0 })]
	first := strings.Split(handler.Exceptions[0]["exception.stacktrace"], "\n")[1]
	testkit.Equal(t, strings.Contains(first, "vittasmux_test.newApp.func"), true)
}

func TestAPanicThatNothingCatchesIsAFailedRequest(t *testing.T) {
	r := mux.NewRouter()
	r.HandleFunc("/panic", func(http.ResponseWriter, *http.Request) { panic("the printer is on fire") })
	entry := trace(t, vittasmux.Handler(r), "/panic").Entry()
	testkit.Equal(t, entry.Name, "GET /panic")
	testkit.Equal(t, entry.Failed, true)
}

func TestAWebSocketIsMeasuredUntilItIsOpen(t *testing.T) {
	request := get(t, "/socket", "Connection: Upgrade", "Upgrade: websocket").Trace.Entry()
	testkit.Equal(t, request.Name, "GET /socket")
	testkit.Equal(t, request.Attributes["http.response.status_code"], "101")
	testkit.Equal(t, request.End.Sub(request.Start) < 50*time.Millisecond, true)
}
