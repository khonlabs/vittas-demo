package vittasgin

import (
	"bufio"
	"net"
	"net/http"

	"github.com/gin-gonic/gin"

	"github.com/khonlabs/vittas-poc/sdks/go/internal/core"
)

// Tells the request when its answer goes out
type watchedWriter struct {
	gin.ResponseWriter
	request *core.HTTPRequest
	// The caller wants to go on with another protocol, such as WebSocket
	upgrades bool
}

func watch(c *gin.Context, request *core.HTTPRequest) gin.ResponseWriter {
	return watchedWriter{c.Writer, request, core.Upgrades(c.Request)}
}

func (w watchedWriter) Write(body []byte) (int, error) {
	written, err := w.ResponseWriter.Write(body)
	w.request.Wrote(int64(written))
	return written, err
}

func (w watchedWriter) WriteString(body string) (int, error) {
	written, err := w.ResponseWriter.WriteString(body)
	w.request.Wrote(int64(written))
	return written, err
}

func (w watchedWriter) Flush() {
	w.request.Flushes()
	w.ResponseWriter.Flush()
}

func (w watchedWriter) Hijack() (net.Conn, *bufio.ReadWriter, error) {
	connection, buffer, err := w.ResponseWriter.Hijack()
	if err == nil && w.upgrades {
		w.request.Upgraded(connection)
	}
	return connection, buffer, err
}

// Unwrap is how `http.ResponseController` reaches the writer inside
func (w watchedWriter) Unwrap() http.ResponseWriter { return w.ResponseWriter }
