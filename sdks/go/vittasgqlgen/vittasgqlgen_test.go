package vittasgqlgen_test

import (
	"context"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/99designs/gqlgen/graphql"
	"github.com/99designs/gqlgen/graphql/handler"
	"github.com/99designs/gqlgen/graphql/handler/transport"
	"github.com/gorilla/websocket"

	"github.com/khonlabs/vittas-poc/sdks/go/internal/core"
	"github.com/khonlabs/vittas-poc/sdks/go/internal/nethttp"
	"github.com/khonlabs/vittas-poc/sdks/go/internal/testkit"
	"github.com/khonlabs/vittas-poc/sdks/go/vittas"
	"github.com/khonlabs/vittas-poc/sdks/go/vittasgqlgen"
	"github.com/khonlabs/vittas-poc/sdks/go/vittasgqlgen/testdata/shop"
)

var (
	collector *testkit.Collector
	app       *httptest.Server
	plain     *httptest.Server
)

func TestMain(m *testing.M) {
	collector = testkit.StartCollector()
	vittas.Start()
	app = httptest.NewServer(measured(server(vittasgqlgen.Tracer{})))
	plain = httptest.NewServer(server())
	os.Exit(m.Run())
}

func server(extensions ...graphql.HandlerExtension) http.Handler {
	server := handler.New(shop.NewExecutableSchema(shop.Config{Resolvers: shop.Shop{}}))
	server.AddTransport(transport.Websocket{})
	server.AddTransport(transport.POST{})
	server.SetRecoverFunc(func(context.Context, any) error { return fmt.Errorf("internal system error") })
	for _, extension := range extensions {
		server.Use(extension)
	}
	return server
}

// What an adapter for a web framework does
func measured(next http.Handler) http.Handler {
	handler := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		nethttp.Run(core.RequestIn(r.Context()), core.StepOptions{Name: "graphql", Layer: core.Handler, Native: "handler"}, next, w, r, nil)
	})
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		ctx, request := core.StartRequest(r.Context(), core.FromHTTP(r))
		nethttp.Serve(ctx, request, handler, w, r, func() string { return "/graphql" })
	})
}

func ask(t *testing.T, query string) testkit.Answer {
	t.Helper()
	return collector.Send(t, "POST", app.URL+"/graphql", fmt.Sprintf(`{"query": %q}`, query))
}

func TestARequestIsKnownByItsOperationAndHasAStepForEachResolver(t *testing.T) {
	trace := ask(t, `query Feed { orders { id customer { name } } }`).Trace
	testkit.Equal(t, trace.Outline(), strings.TrimSpace(`
request POST /graphql
  handler graphql
    handler Query.orders
    handler Order.customer
      provider warm the cache`))
	testkit.Equal(t, trace.Entry().Attributes["graphql.operation.type"], "query")
	testkit.Equal(t, trace.Entry().Attributes["graphql.operation.name"], "Feed")
	testkit.Equal(t, trace.Find(t, "Query.orders").Attributes["fw.native"], "GraphQL resolver")
}

func TestAnOperationWithoutANameIsKnownByWhatItAsksFor(t *testing.T) {
	trace := ask(t, `{ health }`).Trace
	testkit.Equal(t, trace.Entry().Attributes["graphql.operation.name"], "health")
}

func TestAnErrorOfAResolverFailsTheRequestAlthoughTheStatusIs200(t *testing.T) {
	answer := ask(t, `query Order { order(id: "broken") { id } }`)
	testkit.Equal(t, answer.Status, 200)
	testkit.Equal(t, answer.Trace.Entry().Failed, true)
	testkit.Equal(t, strings.Join(answer.Trace.Exceptions(), "\n"), "Query.order: error: load order: the warehouse does not answer")
}

func TestAnErrorThatWasMadeForTheCallerIsNoFailure(t *testing.T) {
	answer := ask(t, `query Order { order(id: "missing") { id } }`)
	testkit.Equal(t, answer.Trace.Entry().Failed, false)
	testkit.Equal(t, len(answer.Trace.Exceptions()), 0)
	testkit.Equal(t, answer.Trace.Find(t, "Query.order").Attributes["error.type"], "gqlerror.Error")
}

func TestAPanicOfAResolverIsRecordedWhereItHappened(t *testing.T) {
	answer := ask(t, `query Stock { stock }`)
	testkit.Equal(t, answer.Trace.Entry().Failed, true)
	exception := answer.Trace.Find(t, "Query.stock").Exceptions[0]
	testkit.Equal(t, exception["exception.message"], "runtime error: index out of range [0] with length 0")
}

func TestALogBelongsToItsResolver(t *testing.T) {
	id := testkit.NewTraceID()
	trace := ask(t, `mutation Pay { pay(id: "`+id+`") { id } }`).Trace
	line := collector.Logs(t, func(line testkit.Log) bool { return line.Message == "paid "+id })[0]
	testkit.Equal(t, line.SpanID, trace.Find(t, "Mutation.pay").ID)
}

func TestAnswersAreTheSameWithAndWithoutTheSDK(t *testing.T) {
	for _, query := range []string{
		`{ orders { id customer { name } } health }`, `{ order(id: "broken") { id } }`, `{ order(id: "missing") { id } health }`,
		`{ stock }`, `{ nothing }`, `{`, `{ __typename }`, `mutation { pay(id: "1") { id } }`,
	} {
		body := fmt.Sprintf(`{"query": %q}`, query)
		testkit.Equal(t, testkit.AnswerOf(app.URL, "POST", "/graphql", body), testkit.AnswerOf(plain.URL, "POST", "/graphql", body))
	}
}

func TestEveryOperationOfAWebSocketHasItsOwnTrace(t *testing.T) {
	id := testkit.NewTraceID()
	dialer := websocket.Dialer{Subprotocols: []string{"graphql-transport-ws"}}
	socket, _, err := dialer.Dial(strings.Replace(app.URL, "http", "ws", 1),
		http.Header{"Traceparent": {"00-" + id + "-00f067aa0ba902b7-01"}})
	if err != nil {
		t.Fatal(err)
	}
	defer socket.Close()
	for _, message := range []string{
		`{"type": "connection_init"}`,
		`{"type": "subscribe", "id": "1", "payload": {"query": "query Socket { orders { customer { name } } }"}}`,
		`{"type": "subscribe", "id": "2", "payload": {"query": "subscription OnPaid { paid { customer { name } } }"}}`,
	} {
		if err := socket.WriteMessage(websocket.TextMessage, []byte(message)); err != nil {
			t.Fatal(err)
		}
	}
	testkit.Equal(t, outlineOf(t, "query Socket"), strings.TrimSpace(`
job query Socket
  handler Query.orders
  handler Order.customer
    provider warm the cache`))
	testkit.Equal(t, outlineOf(t, "subscription OnPaid", "Subscription.paid"), strings.TrimSpace(`
job subscription OnPaid
  handler Subscription.paid`))
	testkit.Equal(t, outlineOf(t, "subscription OnPaid", "Order.customer"), strings.TrimSpace(`
job subscription OnPaid
  handler Order.customer
    provider warm the cache`))
	_ = socket.Close()
	testkit.Equal(t, collector.Trace(t, id).Outline(), "request GET /graphql\n  handler graphql")
}

// The outline of the trace of a job that has all of these steps
func outlineOf(t *testing.T, job string, steps ...string) string {
	t.Helper()
	jobs := testkit.Wait(t, collector, func(spans []testkit.Span, _ []testkit.Log, _ []testkit.Metric) (found []testkit.Span) {
		for _, span := range spans {
			has := func(name string) bool {
				return slices.ContainsFunc(spans, func(other testkit.Span) bool { return other.TraceID == span.TraceID && other.Name == name })
			}
			if span.Name == job && !slices.ContainsFunc(steps, func(name string) bool { return !has(name) }) {
				found = append(found, span)
			}
		}
		return found
	})
	time.Sleep(10 * time.Millisecond)
	return collector.Trace(t, jobs[0].TraceID).Outline()
}
