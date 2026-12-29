package core

import (
	"context"
	"io"
	"net/http"
	"net/url"
	"strconv"

	"go.opentelemetry.io/otel/attribute"
	"go.opentelemetry.io/otel/codes"
	"go.opentelemetry.io/otel/propagation"

	"github.com/khonlabs/vittas-poc/sdks/go/internal/clean"
)

type transport struct {
	// Nothing for the one of `http.DefaultTransport`
	next http.RoundTripper
	// What the default was when this one was made
	original http.RoundTripper
}

// Marks a request that went through this transport already
type passedKey struct{ by *transport }

// Transport measures the requests that an HTTP client sends. `next` is what sends them, and may be nil.
func Transport(next http.RoundTripper) http.RoundTripper {
	if _, isKnown := next.(*transport); isKnown {
		return next
	}
	if known, isKnown := http.DefaultTransport.(*transport); next == nil && isKnown {
		return known
	}
	return &transport{next, http.DefaultTransport}
}

// `http.Get` and the others like it use this client. An app that gave it a transport wants that one.
func traceDefaultClient() {
	if http.DefaultClient.Transport == nil {
		http.DefaultClient.Transport = Transport(nil)
	}
}

// What sends the request, and the context for it. The default is read each time, because an app can replace it at any moment.
// It can also have put this one there, by itself or inside another one, and then the default leads back here.
func (t *transport) sender(ctx context.Context) (http.RoundTripper, context.Context) {
	if t.next != nil {
		return t.next, ctx
	}
	switch current := http.DefaultTransport.(type) {
	case *http.Transport:
		return current, ctx
	case *transport:
		if current == t {
			return t.original, ctx
		}
	}
	return http.DefaultTransport, context.WithValue(ctx, passedKey{t}, true)
}

// CloseIdleConnections is what `http.Client` looks for when the app calls its method with this name.
func (t *transport) CloseIdleConnections() {
	sender := t.next
	if sender == nil {
		// Another one can lead back here
		sender = t.original
		if current, isPlain := http.DefaultTransport.(*http.Transport); isPlain {
			sender = current
		}
	}
	if next, keepsConnections := sender.(interface{ CloseIdleConnections() }); keepsConnections {
		next.CloseIdleConnections()
	}
}

func (t *transport) RoundTrip(request *http.Request) (*http.Response, error) {
	if request.Context().Value(passedKey{t}) != nil {
		return t.original.RoundTrip(request)
	}
	if other, isOurs := http.DefaultTransport.(*transport); t.next == nil && isOurs && other != t {
		// That one measures the request
		return other.RoundTrip(request)
	}
	ctx, step := StartStep(request.Context(), describeOutgoing(request.Method, request.URL, "net/http client"))
	next, passed := t.sender(ctx)
	if step == nil {
		if passed != ctx {
			request = request.WithContext(passed)
		}
		return next.RoundTrip(request)
	}
	// A transport must not change the request that it was given. Only the headers are copied, because the app
	// may write the values of its trailers while the body is sent.
	sent := request.WithContext(passed)
	if request.Header != nil {
		sent.Header = request.Header.Clone()
		SendContext(ctx, propagation.HeaderCarrier(sent.Header))
	}
	response, err := next.RoundTrip(sent)
	if response != nil && response.Request == sent {
		response.Request = request
	}
	if err != nil {
		step.End(err)
		return response, err
	}
	step.answered(response.StatusCode)
	// Apps compare a body with `http.NoBody`
	if response.Body == nil || response.Body == http.NoBody || response.StatusCode == http.StatusSwitchingProtocols {
		step.End(nil)
		return response, nil
	}
	// An app that forgets to close a body would lose the step
	step.EndWithEntry()
	response.Body = &watchedBody{response.Body, step}
	return response, nil
}

// MeasureOutgoing is for a client that does not use `net/http`. `send` gives the status of the answer.
func MeasureOutgoing(outgoing Outgoing, send func() (status int, err error)) error {
	ctx, step := StartStep(outgoing.Context, describeOutgoing(outgoing.Method, outgoing.URL, outgoing.Native))
	defer step.End(nil)
	if step != nil {
		SendContext(ctx, outgoing.Headers)
	}
	status, err := send()
	if err == nil && step != nil {
		step.answered(status)
	}
	step.End(err)
	return err
}

// Outgoing is a request that the app is about to send.
type Outgoing struct {
	Context context.Context
	Method  string
	URL     *url.URL
	Headers propagation.TextMapCarrier
	Native  string
}

func describeOutgoing(method string, address *url.URL, native string) StepOptions {
	if method == "" {
		method = http.MethodGet
	}
	described := clean.URL(address)
	attributes := []attribute.KeyValue{
		attribute.String("http.request.method", method),
		attribute.String("url.full", described.URL),
		attribute.String("server.address", address.Hostname()),
	}
	if port, err := strconv.Atoi(address.Port()); err == nil {
		attributes = append(attributes, attribute.Int("server.port", port))
	}
	return StepOptions{Name: method + " " + described.Target, Layer: External, Native: native, Attributes: attributes}
}

func (s *Step) answered(status int) {
	s.Describe(attribute.Int("http.response.status_code", status))
	if status >= 400 {
		s.Describe(attribute.String("error.type", strconv.Itoa(status)))
		s.Span().SetStatus(codes.Error, "")
	}
}

// The answer has arrived when its body was read, not when it started
type watchedBody struct {
	io.ReadCloser
	step *Step
}

func (b *watchedBody) Read(into []byte) (int, error) {
	count, err := b.ReadCloser.Read(into)
	if err == io.EOF {
		b.step.End(nil)
	} else if err != nil {
		b.step.End(err)
	}
	return count, err
}

func (b *watchedBody) Close() error {
	b.step.End(nil)
	return b.ReadCloser.Close()
}
