package testkit

import (
	"crypto/rand"
	"fmt"
	"io"
	"net/http"
	"strings"
	"testing"
)

// Answer is what the app answered, and the trace that it made.
type Answer struct {
	Status int
	Body   string
	Header http.Header
	Trace  Trace
}

// NewTraceID gives an id that no other test uses.
func NewTraceID() string {
	id := make([]byte, 16)
	_, _ = rand.Read(id)
	return hex(id)
}

// The step of the caller that a request belongs to
const callerID = "00f067aa0ba902b7"

// Send sends a request to the app at `address`, as a part of a trace that only this test knows.
// A header is written as `Name: value`.
func (c *Collector) Send(t *testing.T, method, address, body string, headers ...string) Answer {
	t.Helper()
	request, err := http.NewRequest(method, address, strings.NewReader(body))
	if err != nil {
		t.Fatal(err)
	}
	id := NewTraceID()
	request.Header.Set("Traceparent", "00-"+id+"-"+callerID+"-01")
	if body != "" {
		request.Header.Set("Content-Type", "application/json")
	}
	for _, header := range headers {
		name, value, _ := strings.Cut(header, ": ")
		request.Header.Set(name, value)
	}
	// Not the default client, which the SDK measures
	client := &http.Client{Transport: &http.Transport{DisableKeepAlives: true}}
	response, err := client.Do(request)
	answer := Answer{}
	if err == nil {
		defer response.Body.Close()
		text, _ := io.ReadAll(response.Body)
		answer = Answer{Status: response.StatusCode, Body: string(text), Header: response.Header}
	}
	answer.Trace = c.Trace(t, id)
	return answer
}

// AnswerOf gives all of an answer as text, to compare an app with the same one without the SDK.
func AnswerOf(address, method, path, body string) string {
	request, err := http.NewRequest(method, address+path, strings.NewReader(body))
	must(err)
	request.Header.Set("Content-Type", "application/json")
	request.Header.Set("Authorization", "admin")
	response, err := http.DefaultTransport.RoundTrip(request)
	if err != nil {
		return "no answer"
	}
	defer response.Body.Close()
	text, _ := io.ReadAll(response.Body)
	response.Header.Del("Date")
	return fmt.Sprintln(response.StatusCode, response.Header, string(text))
}

// Equal compares, and shows both when they differ.
func Equal[T comparable](t *testing.T, got, want T) {
	t.Helper()
	if got != want {
		t.Errorf("got\n%v\n\nwant\n%v", got, want)
	}
}
