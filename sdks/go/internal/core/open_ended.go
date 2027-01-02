package core

import (
	"net/http"
	"strings"
	"sync/atomic"
	"time"
)

// Answers that are read while they are written, so their end says nothing about how long the caller waited
var openEndedTypes = map[string]bool{
	"text/event-stream":         true,
	"application/x-ndjson":      true,
	"application/ndjson":        true,
	"application/jsonl":         true,
	"application/jsonlines":     true,
	"application/x-jsonlines":   true,
	"application/json-seq":      true,
	"application/stream+json":   true,
	"multipart/x-mixed-replace": true,
}

// IsOpenEnded says whether an answer with this content type goes on until someone ends it. One that is only sent in parts,
// such as a page or a file, does not.
func IsOpenEnded(contentType string) bool {
	mediaType, _, _ := strings.Cut(contentType, ";")
	return openEndedTypes[strings.ToLower(strings.TrimSpace(mediaType))]
}

// What is known about when an answer went out, in milliseconds since the request started. Nil for what never did.
type timing struct{ headers, firstPart *float64 }

// When an open-ended answer began, or nil for any other answer. The SDK of every language works it out like this, and proves it
// with the examples in `sdks/open-ended.json`.
//
// A GET is a subscription, and nothing may happen for hours after the app has accepted it. Every other method asks for something,
// such as a tool of an MCP server, and some apps send the headers before they start to work on it.
func answeredMs(method string, status int, contentType string, sent timing, end float64) *float64 {
	isAccepted := status == http.StatusSwitchingProtocols
	if !isAccepted && !IsOpenEnded(contentType) {
		return nil
	}
	began := sent.firstPart
	if isAccepted || method == http.MethodGet || method == http.MethodHead {
		began = sent.headers
	}
	if began == nil || *began > end {
		return &end
	}
	return began
}

// The server of Go holds back so much of an answer until someone flushes it. Most of it is for HTTP/2, and HTTP/1 has a little more.
const heldBack = 4 << 10

// Notes when an answer leaves the app. Several goroutines can write to the same one.
type answerStart struct {
	// Since the start of the request, and 0 for what has not left yet
	headers, firstPart atomic.Int64
	// How much of the body the app has written
	written atomic.Int64
}

func (a *answerStart) sendHeaders(startedAt time.Time) {
	if a.headers.Load() == 0 {
		a.headers.CompareAndSwap(0, max(1, int64(time.Since(startedAt))))
	}
}

func (a *answerStart) sendPart(startedAt time.Time) {
	if a.firstPart.Load() == 0 {
		a.sendHeaders(startedAt)
		a.firstPart.CompareAndSwap(0, max(1, int64(time.Since(startedAt))))
	}
}

func (a *answerStart) timing() timing {
	return timing{inMs(a.headers.Load()), inMs(a.firstPart.Load())}
}

func inMs(passed int64) *float64 {
	if passed == 0 {
		return nil
	}
	ms := float64(passed) / float64(time.Millisecond)
	return &ms
}

// SendsHeaders notes that the headers of the answer leave the app now.
func (r *HTTPRequest) SendsHeaders() {
	if r != nil {
		r.sent.sendHeaders(r.step.startedAt)
	}
}

// SendsPart notes that a part of the body leaves the app now, and the headers with it at the latest.
func (r *HTTPRequest) SendsPart() {
	if r != nil {
		r.sent.sendPart(r.step.startedAt)
	}
}

// Wrote is for a server of `net/http`, which sends what the app has written when someone flushes it or when it is enough.
func (r *HTTPRequest) Wrote(size int64) {
	if r != nil && r.sent.written.Add(size) > heldBack {
		r.SendsPart()
	}
}

// Flushes is for a server of `net/http`, which sends everything that it has held back.
func (r *HTTPRequest) Flushes() {
	switch {
	case r == nil:
	case r.sent.written.Load() > 0:
		r.SendsPart()
	default:
		r.SendsHeaders()
	}
}
