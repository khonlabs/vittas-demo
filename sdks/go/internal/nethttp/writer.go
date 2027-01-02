package nethttp

import (
	"bufio"
	"io"
	"net"
	"net/http"
	"time"

	"github.com/khonlabs/vittas-poc/sdks/go/internal/core"
)

// Remembers what the app answered, and tells the request when it goes out. It changes nothing on the way, because the writer
// below decides what a wrong call leads to.
type writer struct {
	http.ResponseWriter
	request *core.HTTPRequest
	// The caller wants to go on with another protocol, such as WebSocket
	upgrades bool
	// 0 until the app has answered
	status int
	size   int64
}

// Watch gives a writer for a framework that remembers by itself what the app answered. It tells the request when the answer goes out.
func Watch(request *core.HTTPRequest, w http.ResponseWriter, r *http.Request) http.ResponseWriter {
	return newWriter(request, w, r).likeTheOneBelow()
}

func newWriter(request *core.HTTPRequest, w http.ResponseWriter, r *http.Request) *writer {
	return &writer{ResponseWriter: w, request: request, upgrades: core.Upgrades(r)}
}

func (w *writer) isOfTheSDK() {}

func (w *writer) describe(route string, isBroken bool) core.Answer {
	return core.Answer{Route: route, Status: w.status, Size: w.size, ContentType: w.Header().Get("Content-Type"), IsBroken: isBroken, Writer: w}
}

func (w *writer) WriteHeader(status int) {
	w.ResponseWriter.WriteHeader(status)
	// Others with 1xx come before the answer, such as early hints
	if status >= http.StatusOK || status == http.StatusSwitchingProtocols {
		w.answered(status)
	}
}

// Only the first status counts
func (w *writer) answered(status int) {
	if w.status == 0 {
		w.status = status
	}
}

func (w *writer) wrote(size int64) {
	w.answered(http.StatusOK)
	w.size += size
	w.request.Wrote(size)
}

func (w *writer) Write(body []byte) (int, error) {
	written, err := w.ResponseWriter.Write(body)
	w.wrote(int64(written))
	return written, err
}

// WriteString saves a copy of the text when the writer below can do without one.
func (w *writer) WriteString(body string) (int, error) {
	written, err := io.WriteString(w.ResponseWriter, body)
	w.wrote(int64(written))
	return written, err
}

// ReadFrom lets the system send a file by itself when the writer below can do that.
func (w *writer) ReadFrom(body io.Reader) (int64, error) {
	if core.IsOpenEnded(w.Header().Get("Content-Type")) {
		// Its parts come one after the other, and waiting for the last one would say nothing about the first
		_, copies := w.ResponseWriter.(io.ReaderFrom)
		return io.Copy(w.ResponseWriter, &watchedReader{Reader: body, to: w, isSentEarly: copies})
	}
	written, err := io.Copy(w.ResponseWriter, body)
	// Without a first byte the app can still answer with an error
	if written > 0 {
		w.wrote(written)
	}
	return written, err
}

// Unwrap is how `http.ResponseController` reaches the writer below.
func (w *writer) Unwrap() http.ResponseWriter { return w.ResponseWriter }

// A server that copies by itself waits for so much of a body, to guess its type, and then sends all that it has.
// Go has it as `sniffLen`.
const sentEarly = 512

// Tells the writer about each part on its way
type watchedReader struct {
	io.Reader
	to *writer
	// The writer below copies by itself
	isSentEarly bool
	size        int64
}

func (r *watchedReader) Read(part []byte) (int, error) {
	size, err := r.Reader.Read(part)
	if size > 0 {
		r.to.wrote(int64(size))
		r.size += int64(size)
		if r.isSentEarly && r.size >= sentEarly {
			r.to.request.Flushes()
		}
	}
	return size, err
}

type flusher struct{ to *writer }

func (f flusher) Flush() { _ = f.FlushError() }

func (f flusher) FlushError() error {
	f.to.answered(http.StatusOK)
	f.to.request.Flushes()
	return http.NewResponseController(f.to.ResponseWriter).Flush()
}

type hijacker struct{ to *writer }

func (h hijacker) Hijack() (net.Conn, *bufio.ReadWriter, error) {
	connection, buffer, err := http.NewResponseController(h.to.ResponseWriter).Hijack()
	if err == nil && h.to.upgrades {
		h.to.request.Upgraded(connection)
	}
	return connection, buffer, err
}

// It has the name `http.CloseNotifier` in Go, which is deprecated. Old apps count on it without asking first.
type closeNotifier interface{ CloseNotify() <-chan bool }

// What the writers of the server can do for `http.ResponseController`. Some apps look for it on the writer itself.
type controls interface {
	SetReadDeadline(time.Time) error
	SetWriteDeadline(time.Time) error
	EnableFullDuplex() error
}

// Apps ask a writer what it can do and go by the answer, so this one can do the same as the one below, no less and no more.
func (w *writer) likeTheOneBelow() http.ResponseWriter {
	_, flushes := w.ResponseWriter.(http.Flusher)
	_, hijacks := w.ResponseWriter.(http.Hijacker)
	pusher, pushes := w.ResponseWriter.(http.Pusher)
	notifier, notifies := w.ResponseWriter.(closeNotifier)
	controller, controlled := w.ResponseWriter.(controls)
	// A library for WebSockets looks below by itself, and would pass this writer without telling it
	hijacks = hijacks || w.upgrades && hijacksBelow(w.ResponseWriter)
	switch {
	case flushes && hijacks && notifies && controlled: // HTTP/1
		return struct {
			*writer
			flusher
			hijacker
			closeNotifier
			controls
		}{w, flusher{w}, hijacker{w}, notifier, controller}
	case flushes && pushes && notifies && controlled: // HTTP/2
		return struct {
			*writer
			flusher
			http.Pusher
			closeNotifier
			controls
		}{w, flusher{w}, pusher, notifier, controller}
	case flushes && hijacks && notifies:
		return struct {
			*writer
			flusher
			hijacker
			closeNotifier
		}{w, flusher{w}, hijacker{w}, notifier}
	case flushes && pushes && notifies:
		return struct {
			*writer
			flusher
			http.Pusher
			closeNotifier
		}{w, flusher{w}, pusher, notifier}
	case flushes && hijacks:
		return struct {
			*writer
			flusher
			hijacker
		}{w, flusher{w}, hijacker{w}}
	case flushes && pushes:
		return struct {
			*writer
			flusher
			http.Pusher
		}{w, flusher{w}, pusher}
	case flushes:
		return struct {
			*writer
			flusher
		}{w, flusher{w}}
	case hijacks:
		return struct {
			*writer
			hijacker
		}{w, hijacker{w}}
	case pushes: // `http.TimeoutHandler`
		return struct {
			*writer
			http.Pusher
		}{w, pusher}
	default:
		return w
	}
}

func hijacksBelow(w http.ResponseWriter) bool {
	for {
		wrapper, isWrapper := w.(interface{ Unwrap() http.ResponseWriter })
		if !isWrapper {
			return false
		}
		w = wrapper.Unwrap()
		if _, hijacks := w.(http.Hijacker); hijacks {
			return true
		}
	}
}
