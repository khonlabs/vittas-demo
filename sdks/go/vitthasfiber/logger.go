package vitthasfiber

import (
	"io"
	"log"
	"regexp"
	"strings"

	fiberlog "github.com/gofiber/fiber/v3/log"

	"github.com/khonlabs/vitthas-demo/sdks/go/internal/core"
)

// Fiber has a logger of its own, which writes through one of the package `log` that is not the default one.
// An app that replaced it with another logger is left as it is.
func traceLogger() {
	own := fiberlog.DefaultLogger[*log.Logger]()
	if own == nil || own.Logger() == nil {
		return
	}
	if _, isKnown := own.Logger().Writer().(*logOutput); !isKnown {
		own.Logger().SetOutput(&logOutput{own.Logger().Writer()})
	}
}

type logOutput struct{ io.Writer }

// Such as `2026/12/27 09:30:00.000000 orders.go:12: [Warn] the price is old`
var logLine = regexp.MustCompile(`(?s)^.*?\[(Trace|Debug|Info|Warn|Error|Fatal|Panic)\] (.*)$`)

func (o *logOutput) Write(text []byte) (int, error) {
	written, err := o.Writer.Write(text)
	if found := logLine.FindStringSubmatch(string(text)); found != nil {
		core.Log(found[1], "fiber", strings.TrimSuffix(found[2], "\n"))
	}
	return written, err
}
