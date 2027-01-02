package testkit

import (
	"bufio"
	"context"
	"crypto/sha1"
	"encoding/base64"
	"fmt"
	"io"
	"log"
	"log/slog"
	"math"
	"net"
	"net/http"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"

	"go.opentelemetry.io/otel"
)

const (
	// How long a sample app takes until the first part of an answer that stays open, and then until its end
	partAfter = 300 * time.Millisecond
	// When the callers leave the connections without an end
	leaveAfter = 200 * time.Millisecond
	// The app and its caller start their clocks at different moments, and the machine can be busy
	tolerance = partAfter / 2

	laterWork = "looked up the second part"
	accepted  = "HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Accept: "
)

// WriteParts writes an answer part by part. `flush` sends what was written so far, and comes before the first part too.
func WriteParts(body io.Writer, flush func()) {
	flush()
	time.Sleep(partAfter)
	_, _ = io.WriteString(body, "data: 1\n\n")
	flush()
	time.Sleep(partAfter)
	log.Println(laterWork)
	_, _ = io.WriteString(body, "data: 2\n\n")
	flush()
}

// OpenAnswers is what the sample app of every framework on top of `net/http` answers, by the last part of the address.
func OpenAnswers(w http.ResponseWriter, r *http.Request) {
	flush := func() { must(http.NewResponseController(w).Flush()) }
	stream := func(contentType string) {
		w.Header().Set("Content-Type", contentType)
		WriteParts(w, flush)
	}
	switch r.URL.Path[strings.LastIndex(r.URL.Path, "/")+1:] {
	case "events", "tools":
		stream("text/event-stream")
	case "words":
		stream("application/x-ndjson")
	case "export":
		stream("text/csv")
	case "silence":
		w.Header().Set("Content-Type", "text/event-stream")
		flush()
		<-r.Context().Done()
	case "copied":
		w.Header().Set("Content-Type", "text/event-stream")
		reader, writer := io.Pipe()
		go func() {
			WriteParts(writer, func() {})
			_ = writer.Close()
		}()
		_, _ = io.Copy(w, reader)
	case "copied-words":
		w.Header().Set("Content-Type", "text/event-stream")
		reader, writer := io.Pipe()
		go func() {
			for range 2 {
				time.Sleep(partAfter)
				_, _ = io.WriteString(writer, "data: "+strings.Repeat("word ", 200)+"\n\n")
			}
			_ = writer.Close()
		}()
		_, _ = io.Copy(w, reader)
	case "chat":
		connection, buffer, err := http.NewResponseController(w).Hijack()
		must(err)
		// The handler returns long before the connection is closed
		go Chat(connection, buffer.Reader, r.Header.Get("Sec-WebSocket-Key"))
	default:
		w.Header().Set("Content-Type", "application/json")
		_, _ = io.WriteString(w, `{"id": 1}`)
	}
}

// Chat is the smallest server for WebSockets. Whatever the caller sends, such as that it leaves, closes the connection.
func Chat(connection net.Conn, from io.Reader, key string) {
	_, _ = io.WriteString(connection, accepted+accept(key)+"\r\n\r\n")
	_, _ = from.Read(make([]byte, 1))
	_ = connection.Close()
}

// What RFC 6455 adds to the key of the caller
func accept(key string) string {
	sum := sha1.Sum([]byte(key + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11"))
	return base64.StdEncoding.EncodeToString(sum[:])
}

// When each thing arrived at the caller
type arrival struct{ headers, firstPart, end time.Duration }

func (c *Collector) call(t *testing.T, method, address string, leave time.Duration) (arrival, Span, string) {
	t.Helper()
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	if leave > 0 {
		time.AfterFunc(leave, cancel)
	}
	request, err := http.NewRequestWithContext(ctx, method, address, nil)
	must(err)
	id := NewTraceID()
	request.Header.Set("Traceparent", "00-"+id+"-"+callerID+"-01")
	var at arrival
	startedAt := time.Now()
	// Not the default client, which the SDK measures
	response, err := (&http.Transport{DisableKeepAlives: true}).RoundTrip(request)
	if err != nil {
		t.Fatal(err)
	}
	defer response.Body.Close()
	at.headers = time.Since(startedAt)
	body := bufio.NewReader(response.Body)
	if _, err := body.ReadByte(); err == nil {
		at.firstPart = time.Since(startedAt)
		_, _ = io.Copy(io.Discard, body)
	}
	at.end = time.Since(startedAt)
	return at, c.Trace(t, id).Entry(), id
}

func answeredMs(t *testing.T, request Span) float64 {
	t.Helper()
	ms, err := strconv.ParseFloat(request.Attributes["fw.answered_ms"], 64)
	if err != nil {
		t.Fatalf("the request does not say when its answer began: %v", request.Attributes)
	}
	if lasted := request.durationMs(); ms < 0 || ms > lasted {
		t.Errorf("the answer began after %v ms, but the request took %v ms", ms, lasted)
	}
	return ms
}

func (s Span) durationMs() float64 { return float64(s.End.Sub(s.Start)) / float64(time.Millisecond) }

func near(t *testing.T, what string, ms float64, expected time.Duration) {
	t.Helper()
	if want := float64(expected) / float64(time.Millisecond); math.Abs(ms-want) > float64(tolerance/time.Millisecond) {
		t.Errorf("%s: got %.1f ms, want about %.1f ms", what, ms, want)
	}
}

// CheckOpenAnswers is what every adapter has to say in the same way, whatever the framework. The app at `address` answers like
// OpenAnswers. `holdsHeaders` is for a server that sends the headers together with the first part.
func (c *Collector) CheckOpenAnswers(t *testing.T, address string, holdsHeaders bool) {
	t.Helper()
	t.Run("a subscription began when its headers went out, and lasts until its end", func(t *testing.T) {
		t.Parallel()
		at, request, _ := c.call(t, "GET", address+"/events", 0)
		near(t, "began", answeredMs(t, request), at.headers)
		near(t, "lasted", request.durationMs(), at.end)
	})
	if !holdsHeaders {
		t.Run("the headers of a subscription go out long before its first part", func(t *testing.T) {
			t.Parallel()
			c.CheckHeadersAtOnce(t, address+"/events")
		})
	}
	for _, path := range []string{"/tools", "/words"} {
		t.Run("POST "+path+" began with its first part, although its headers can go out before", func(t *testing.T) {
			t.Parallel()
			at, request, _ := c.call(t, "POST", address+path, 0)
			near(t, "began", answeredMs(t, request), at.firstPart)
			near(t, "lasted", request.durationMs(), at.end)
		})
	}
	t.Run("what the app does for a later part belongs to the request", func(t *testing.T) {
		t.Parallel()
		_, _, id := c.call(t, "POST", address+"/tools", 0)
		c.Logs(t, func(line Log) bool { return line.TraceID == id && line.Message == laterWork })
	})
	t.Run("an ordinary answer does not say when it began, also when it is sent in parts", func(t *testing.T) {
		t.Parallel()
		for _, path := range []string{"/order", "/export"} {
			_, request, _ := c.call(t, "GET", address+path, 0)
			Equal(t, request.Attributes["fw.answered_ms"], "")
			Equal(t, request.Attributes["http.response.status_code"], "200")
		}
	})
	t.Run("a WebSocket began when it was accepted, and lasts until it is closed", func(t *testing.T) {
		t.Parallel()
		host := strings.TrimPrefix(address, "http://")
		host, prefix, _ := strings.Cut(host, "/")
		connection, err := net.Dial("tcp", host)
		must(err)
		id := NewTraceID()
		_, _ = io.WriteString(connection, "GET "+strings.TrimSuffix("/"+prefix, "/")+"/chat HTTP/1.1\r\nHost: "+host+"\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n"+
			"Sec-WebSocket-Version: 13\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nTraceparent: 00-"+id+"-"+callerID+"-01\r\n\r\n")
		status, _ := bufio.NewReader(connection).ReadString('\n')
		Equal(t, strings.TrimSpace(status), "HTTP/1.1 101 Switching Protocols")
		time.Sleep(leaveAfter)
		_ = connection.Close()
		request := c.Trace(t, id).Entry()
		Equal(t, request.Attributes["http.response.status_code"], "101")
		Equal(t, request.Failed, false)
		near(t, "began", answeredMs(t, request), 0)
		if request.durationMs() < float64(leaveAfter/time.Millisecond) {
			t.Errorf("the connection was open for %v, but the request took %v ms", leaveAfter, request.durationMs())
		}
	})
}

// CheckLeavingCallers is for servers that hear when a caller leaves. The one of Fiber only notices when it writes.
func (c *Collector) CheckLeavingCallers(t *testing.T, address string) {
	t.Helper()
	t.Run("a caller that leaves a subscription ends it, and that is no failure", func(t *testing.T) {
		t.Parallel()
		at, request, _ := c.call(t, "GET", address+"/silence", leaveAfter)
		Equal(t, request.Failed, false)
		near(t, "began", answeredMs(t, request), at.headers)
		near(t, "lasted", request.durationMs(), at.end)
	})
	t.Run("parts that the app copies go out when the server has enough of them, or at the end", func(t *testing.T) {
		t.Parallel()
		for _, path := range []string{"/copied", "/copied-words"} {
			at, request, _ := c.call(t, "POST", address+path, 0)
			near(t, path+" began", answeredMs(t, request), at.firstPart)
		}
	})
}

// CheckHeadersAtOnce is for a subscription whose headers go out long before its first part.
func (c *Collector) CheckHeadersAtOnce(t *testing.T, address string) {
	t.Helper()
	_, request, _ := c.call(t, "GET", address, 0)
	near(t, "began", answeredMs(t, request), 0)
}

// GoOn answers, and goes on with the context of the request while that ends, as an app does that sends an email.
func GoOn(w http.ResponseWriter, r *http.Request) {
	LeaveWork(r.Context())
	w.Header().Set("Content-Type", "text/plain")
	_, _ = io.WriteString(w, r.URL.Path)
}

// LeaveWork starts work that is still going on when the request has ended.
func LeaveWork(ctx context.Context) {
	for range 2 {
		go func() {
			for range 5 {
				_, span := otel.Tracer("mail").Start(ctx, "send")
				slog.InfoContext(ctx, "sending")
				log.Print("sending")
				time.Sleep(time.Millisecond)
				span.End()
			}
		}()
	}
	time.Sleep(3 * time.Millisecond)
}

// CheckAtTheSameTime sends many requests to an app that has `GoOn` under `/mail/`. Every second caller leaves. Most useful with the race detector.
func (c *Collector) CheckAtTheSameTime(t *testing.T, address string) {
	t.Helper()
	var callers sync.WaitGroup
	for caller := range 20 {
		callers.Go(func() {
			for round := range 10 {
				ctx, leave := context.WithTimeout(context.Background(), 2*time.Millisecond)
				request, _ := http.NewRequestWithContext(ctx, http.MethodGet, address+"/mail/left", nil)
				if response, err := http.DefaultClient.Do(request); err == nil {
					_ = response.Body.Close()
				}
				leave()
				path := fmt.Sprintf("/mail/%d-%d", caller, round)
				if answer := AnswerOf(address, http.MethodGet, path, ""); !strings.HasSuffix(strings.TrimSpace(answer), path) {
					t.Errorf("%s got %s", path, answer)
				}
			}
		})
	}
	callers.Wait()
}
