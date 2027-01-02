package core

import (
	"context"
	"errors"
	"net"
	"net/http"
	"strconv"
	"strings"
	"sync"
	"time"

	"go.opentelemetry.io/otel"
	"go.opentelemetry.io/otel/attribute"
	"go.opentelemetry.io/otel/codes"
	"go.opentelemetry.io/otel/propagation"
	"go.opentelemetry.io/otel/trace"

	"github.com/khonlabs/vittas-poc/sdks/go/internal/clean"
)

// Incoming is what is known about an HTTP request before the app has seen it.
type Incoming struct {
	Method string
	Scheme string
	// Host is what the caller asked for, such as `localhost:3000`.
	Host string
	Path string
	// Size of the body, or less than 0 when it is not known.
	Size    int64
	Headers propagation.TextMapCarrier
}

// Answer is what the app made of a request.
type Answer struct {
	// Route is the pattern, such as `/orders/{id}`. Without it every id would become its own route.
	Route  string
	Status int
	// Size of the body, or less than 0 when it is not known.
	Size int64
	// IsBroken says that the app stopped in the middle of the answer, so the caller got a part of it.
	IsBroken bool
	// ContentType is the header. An answer that stays open is known by it.
	ContentType string
	// Writer is what the app wrote the answer to, for a server of `net/http`.
	Writer http.ResponseWriter
}

// HTTPRequest is one request that the app received.
type HTTPRequest struct {
	ctx    context.Context
	method string
	step   *Step
	// HasOwnWriter says that the app got one from the adapter to answer with, for a framework on top of `net/http`.
	HasOwnWriter bool
	// What its functions go under
	span      trace.Span
	goroutine goroutine
	sent      answerStart

	mutex sync.Mutex
	// The request goes on with another protocol, such as WebSocket
	isUpgraded bool
	// The one for that, until End
	connection net.Conn
	// The function that runs now
	current *Passage
	// See SwapLastError
	lastError error
	// See FoundRoute
	path          string
	app           any
	prefix, route string
}

// SwapLastError is for a framework that collects errors in a list, such as Gin. It remembers the last one of the list,
// and gives the one from before. What comes after that one in the list is new.
func (r *HTTPRequest) SwapLastError(last error) (before error) {
	if r == nil {
		return last
	}
	r.mutex.Lock()
	defer r.mutex.Unlock()
	before, r.lastError = r.lastError, last
	return before
}

// FoundRoute is for a framework whose apps can be a part of another app. The innermost one knows the most about the route.
// `path` is what this app was asked for, which is shorter when the app around it took its own part away.
func (r *HTTPRequest) FoundRoute(app any, path, route string) {
	if r == nil || route == "" {
		return
	}
	r.mutex.Lock()
	defer r.mutex.Unlock()
	if app != r.app {
		prefix, _ := strings.CutSuffix(r.path, path)
		if prefix == r.path {
			prefix = ""
		}
		r.app, r.prefix = app, clean.Path(prefix)
	}
	r.route = r.prefix + route
}

// IsRoutedBy says whether this app was the last one that told its route.
func (r *HTTPRequest) IsRoutedBy(app any) bool {
	r.mutex.Lock()
	defer r.mutex.Unlock()
	return app == r.app
}

// IsAbout says whether this method and path are what the caller asked for. The app may have taken a part of the path away,
// or answer HEAD like GET.
func (r *HTTPRequest) IsAbout(method, path string) bool {
	isMethod := method == r.method || method == http.MethodGet && r.method == http.MethodHead
	return isMethod && strings.HasSuffix(r.path, path)
}

// FoundAnyRoute says whether an app told its route with FoundRoute.
func (r *HTTPRequest) FoundAnyRoute() bool { return r.foundRoute() != "" }

func (r *HTTPRequest) foundRoute() string {
	r.mutex.Lock()
	defer r.mutex.Unlock()
	return r.route
}

func (r *HTTPRequest) now() *Step {
	r.mutex.Lock()
	defer r.mutex.Unlock()
	if r.current == nil {
		return r.step
	}
	return r.current.step
}

// Longer than every method of HTTP and WebDAV
const maxMethod = 32

// StartRequest starts the span that all steps of a request go under.
func StartRequest(ctx context.Context, incoming Incoming) (inside context.Context, request *HTTPRequest) {
	inside = ctx
	defer safely()
	// It becomes a name, and a caller can write anything there
	incoming.Method = incoming.Method[:min(len(incoming.Method), maxMethod)]
	runtime := running.Load()
	if runtime == nil {
		return ctx, nil
	}
	runtime.firstEntry()
	_, around := surroundings(ctx)
	options := StepOptions{Name: incoming.Method, Layer: Request, Native: "HTTP request", Kind: trace.SpanKindServer,
		Attributes: incoming.describe()}
	started := &HTTPRequest{ctx: ctx, method: incoming.Method, path: incoming.Path}
	callers := propagation.TraceContext{}.Extract(onlyOurs(ctx), incoming.Headers)
	step := &Step{runtime: runtime, options: options, entry: newEntry(callers), kept: true}
	// An app can send a request to itself, from a step that is too short to be sent on its own
	around.Keep()
	step.begin(callers)
	started.step, started.span = step, stepSpan{step: step}
	inside, started.goroutine = occupy(&requestContext{ctx, started})
	return inside, started
}

// HandBack gives the request of the server what the app found out about the one that it got, which is a copy with another context.
// The server deletes the uploaded files of the request that it knows, and leaves those of a copy on the disk for ever.
func HandBack(server, app *http.Request) {
	server.Form, server.PostForm, server.MultipartForm, server.Pattern = app.Form, app.PostForm, app.MultipartForm, app.Pattern
}

// FromHTTP reads a request of `net/http`.
func FromHTTP(request *http.Request) Incoming {
	scheme := "http"
	if request.TLS != nil {
		scheme = "https"
	}
	path := ""
	// A test of the app can leave it out
	if request.URL != nil {
		path = request.URL.Path
	}
	return Incoming{Method: request.Method, Scheme: scheme, Host: request.Host, Path: path,
		Size: request.ContentLength, Headers: propagation.HeaderCarrier(request.Header)}
}

func (i Incoming) describe() []attribute.KeyValue {
	attributes := []attribute.KeyValue{
		attribute.String("http.request.method", i.Method),
		attribute.String("url.path", clean.Path(i.Path)),
		attribute.String("url.scheme", i.Scheme),
	}
	if i.Host != "" {
		host, port, err := net.SplitHostPort(i.Host)
		if err != nil {
			host = i.Host
		}
		attributes = append(attributes, attribute.String("server.address", host))
		if number, err := strconv.Atoi(port); err == nil {
			attributes = append(attributes, attribute.Int("server.port", number))
		}
	}
	if i.Size >= 0 {
		attributes = append(attributes, attribute.Int64("http.request.body.size", i.Size))
	}
	return attributes
}

// End ends the request, and decides about every error inside it. When its connection goes on with another protocol, the
// request goes on until someone closes that.
func (r *HTTPRequest) End(answer Answer) {
	if r == nil {
		return
	}
	defer safely()
	if connection := r.letGoOfConnection(); connection != nil {
		// It holds the connection too
		answer.Writer = nil
		whenClosed(connection, func() { r.end(answer) })
		return
	}
	r.end(answer)
}

func (r *HTTPRequest) end(answer Answer) {
	defer safely()
	r.goroutine.leave()
	if r.hasUpgraded() {
		// What the app says after that reaches nobody
		answer.Status, answer.Size = http.StatusSwitchingProtocols, -1
	}
	if errors.Is(r.ctx.Err(), context.DeadlineExceeded) && isTimeoutWriter(answer.Writer) {
		answer.Status, answer.Size = http.StatusServiceUnavailable, -1
	}
	result := outcomeOf(answer.Status)
	if answer.IsBroken {
		result = failed
	}
	// Nobody got the error page that the app made for a caller who was gone
	isForNobody := false
	if errors.Is(r.ctx.Err(), context.Canceled) && result != rejected {
		isForNobody = result == failed && !answer.IsBroken
		result = abandoned
	}
	hidden := r.step.entry.failure()
	if hidden != nil && result == succeeded {
		result = failed
	}
	r.step.entry.decide(result)
	// After the steps, because the deepest one that failed says the most
	if reported := r.step.reportedFailure(); reported != nil {
		reported.record(r.step, result)
	}
	if hidden != nil {
		hidden.record(r.step, result)
	}
	span := r.step.span
	if route := r.foundRoute(); route != "" {
		answer.Route = route
	}
	if answer.Route != "" {
		span.SetName(r.method + " " + answer.Route)
		span.SetAttributes(attribute.String("http.route", answer.Route))
	}
	if !isForNobody {
		span.SetAttributes(attribute.Int("http.response.status_code", answer.Status))
		if size := answer.sent(r.method); size >= 0 {
			span.SetAttributes(attribute.Int64("http.response.body.size", size))
		}
	}
	if result == failed {
		span.SetStatus(codes.Error, "")
	}
	end := float64(r.step.now().Sub(r.step.startedAt)) / float64(time.Millisecond)
	if answered := answeredMs(r.method, answer.Status, answer.ContentType, r.sent.timing(), end); answered != nil {
		span.SetAttributes(attribute.Float64("fw.answered_ms", *answered))
	}
	r.step.finish(false)
}

// Says whether `http.TimeoutHandler` is around the app. It answers by itself when the time is up, and drops what the app writes.
func isTimeoutWriter(writer http.ResponseWriter) bool {
	for !isOf(writer, "*http.timeoutWriter") {
		wrapper, isWrapper := writer.(interface{ Unwrap() http.ResponseWriter })
		if !isWrapper {
			return false
		}
		writer = wrapper.Unwrap()
	}
	return true
}

// An answer to HEAD tells how long the body would be, and leaves it out
func (a Answer) sent(method string) int64 {
	if method == "HEAD" {
		return 0
	}
	return a.Size
}

// Crash ends a request that got no answer, because no function of the app caught the panic.
func (r *HTTPRequest) Crash(route string) {
	if r != nil && r.hasUpgraded() {
		// Nobody works on the connection any more, and some apps never close it then
		r.end(Answer{Route: route, IsBroken: true})
		return
	}
	r.End(Answer{Route: route, Status: http.StatusInternalServerError, Size: -1})
}

// IsRunning says whether a function of the app still works on the request, as it does after a timeout.
func (r *HTTPRequest) IsRunning() bool {
	if r == nil {
		return false
	}
	r.mutex.Lock()
	defer r.mutex.Unlock()
	return r.current != nil
}

// Upgrades says whether the caller wants to go on with another protocol, such as WebSocket.
func Upgrades(request *http.Request) bool { return request.Header.Get("Upgrade") != "" }

// Upgraded says that the app has accepted another protocol on this connection. The request lasts as long as the connection.
func (r *HTTPRequest) Upgraded(connection net.Conn) {
	if r == nil {
		return
	}
	defer safely()
	r.SendsHeaders()
	r.mutex.Lock()
	r.isUpgraded, r.connection = true, connection
	r.mutex.Unlock()
	r.step.entry.accept()
}

func (r *HTTPRequest) hasUpgraded() bool {
	r.mutex.Lock()
	defer r.mutex.Unlock()
	return r.isUpgraded
}

func (r *HTTPRequest) letGoOfConnection() (connection net.Conn) {
	r.mutex.Lock()
	defer r.mutex.Unlock()
	connection, r.connection = r.connection, nil
	return connection
}

// SendContext gives the headers that let whoever receives them continue the trace of the context.
func SendContext(ctx context.Context, headers propagation.TextMapCarrier) {
	defer safely()
	if ctx = WithTrace(ctx); currentSpan(ctx) != nil && !isSentByApp(ctx, headers) {
		all := propagation.MapCarrier{}
		if isLeading() {
			// The app may have set one that sends more, such as baggage
			otel.GetTextMapPropagator().Inject(ctx, all)
			propagator{}.Inject(ctx, all)
		} else {
			injectBeside(ctx, all)
		}
		for name, value := range all {
			headers.Set(name, value)
		}
	}
}

// The next service can have the same setup as this app, and record what its caller records. So what the app decided for its own
// trace goes with ours, or it would pay for spans there that it chose not to have. Vittas gets every step either way.
func injectBeside(ctx context.Context, headers propagation.TextMapCarrier) {
	ours, app := onlyOurs(ctx), trace.SpanContextFromContext(ctx)
	if !app.IsValid() {
		propagator{}.Inject(ours, headers)
		return
	}
	own := trace.SpanContextFromContext(ours).WithTraceFlags(app.TraceFlags())
	propagation.TraceContext{}.Inject(trace.ContextWithSpanContext(ours, own), headers)
}

// There is room for one trace in the headers, and an app with its own OpenTelemetry decided to have it there.
// Headers that a proxy passes on from its caller don't count.
func isSentByApp(ctx context.Context, headers propagation.TextMapCarrier) bool {
	if isLeading() {
		return false
	}
	own := trace.SpanContextFromContext(ctx)
	sent := trace.SpanContextFromContext(propagation.TraceContext{}.Extract(context.Background(), headers))
	return own.IsValid() && own.TraceID() == sent.TraceID()
}
