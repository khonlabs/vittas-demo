package testkit

import (
	"bufio"
	"errors"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"runtime"
	"testing"
	"time"
)

// ForgetSocket accepts a WebSocket and never closes it, like an app whose handler returns without doing so.
func ForgetSocket(w http.ResponseWriter) {
	connection, _, err := http.NewResponseController(w).Hijack()
	if err != nil {
		panic(err)
	}
	_, _ = io.WriteString(connection, "HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n")
}

// ExpectForgottenSocketToClose opens the WebSocket at this path, and waits until Go closes the side of the app.
func ExpectForgottenSocketToClose(t *testing.T, app http.Handler, path string) {
	t.Helper()
	server := httptest.NewServer(app)
	defer server.Close()
	connection, err := net.Dial("tcp", server.Listener.Addr().String())
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = connection.Close() }()
	_, _ = io.WriteString(connection, "GET "+path+" HTTP/1.1\r\nHost: shop\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n")
	answer := bufio.NewReader(connection)
	accepted, err := http.ReadResponse(answer, nil)
	if err != nil {
		t.Fatal(err)
	}
	_ = accepted.Body.Close()
	for range 50 {
		runtime.GC()
		_ = connection.SetReadDeadline(time.Now().Add(100 * time.Millisecond))
		if _, err = answer.ReadByte(); errors.Is(err, io.EOF) {
			return
		}
	}
	t.Fatal("Something still holds the connection")
}
