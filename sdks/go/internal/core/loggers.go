package core

import (
	"context"
	"fmt"
	"io"
	stdlog "log"
	"log/slog"
	"regexp"
	"runtime"
	"slices"
	"strings"
	"sync/atomic"
	"time"

	"go.opentelemetry.io/otel/attribute"

	"github.com/khonlabs/vitthas-demo/sdks/go/internal/clean"
)

// Lets the logger of the app write a line as usual, then sends it
type logHandler struct {
	slog.Handler
	attributes []attribute.KeyValue
	// The groups that the next values belong to, such as `request.`
	group string
}

// LogHandler sends what a handler of `log/slog` writes. The default logger needs no such call.
func LogHandler(next slog.Handler) slog.Handler {
	if _, isKnown := next.(*logHandler); isKnown {
		return next
	}
	return &logHandler{Handler: next}
}

func (h *logHandler) Handle(ctx context.Context, record slog.Record) error {
	err := h.Handler.Handle(ctx, record)
	h.read(record).send(ctx)
	return err
}

func (h *logHandler) WithAttrs(attributes []slog.Attr) slog.Handler {
	line := logLine{attributes: slices.Clone(h.attributes)}
	for _, attribute := range attributes {
		line.add(h.group, attribute)
	}
	return &logHandler{Handler: h.Handler.WithAttrs(attributes), attributes: line.attributes, group: h.group}
}

func (h *logHandler) WithGroup(name string) slog.Handler {
	if name == "" {
		return h
	}
	return &logHandler{Handler: h.Handler.WithGroup(name), attributes: h.attributes, group: h.group + name + "."}
}

func (h *logHandler) read(record slog.Record) logLine {
	line := logLine{at: record.Time, level: levelOfSlog(record.Level), message: record.Message, logger: "slog",
		attributes: slices.Clone(h.attributes)}
	record.Attrs(func(attribute slog.Attr) bool {
		line.add(h.group, attribute)
		return true
	})
	return line
}

func (l *logLine) add(group string, value slog.Attr) {
	defer safely()
	resolved := value.Value.Resolve()
	name := group + value.Key
	switch resolved.Kind() {
	case slog.KindGroup:
		inner := name + "."
		if value.Key == "" {
			inner = group
		}
		for _, item := range resolved.Group() {
			l.add(inner, item)
		}
	case slog.KindAny:
		if err, isError := resolved.Any().(error); isError && l.err == nil {
			l.err = err
			return
		}
		l.attributes = append(l.attributes, attribute.KeyValue{Key: attribute.Key(name), Value: attributeOf(resolved.Any())})
	case slog.KindInt64:
		l.attributes = append(l.attributes, attribute.Int64(name, resolved.Int64()))
	case slog.KindFloat64:
		l.attributes = append(l.attributes, attribute.Float64(name, resolved.Float64()))
	case slog.KindBool:
		l.attributes = append(l.attributes, attribute.Bool(name, resolved.Bool()))
	default:
		if name != "" {
			l.attributes = append(l.attributes, attribute.String(name, resolved.String()))
		}
	}
}

func levelOfSlog(given slog.Level) level {
	switch {
	case given < slog.LevelDebug:
		return levelTrace
	case given < slog.LevelInfo:
		return levelDebug
	case given < slog.LevelWarn:
		return levelInfo
	case given < slog.LevelError:
		return levelWarn
	case given < slog.LevelError+4:
		return levelError
	default:
		return levelFatal
	}
}

// Without a logger of its own, an app writes `slog.Info` through the package `log`.
// While the default logger is replaced, `log` writes to that logger, and both would wait for each other.
type defaultHandler struct {
	slog.Handler
	isReplaced *atomic.Bool
	meanwhile  slog.Handler
}

func (h defaultHandler) Handle(ctx context.Context, record slog.Record) error {
	if h.isReplaced.Load() {
		return h.Handler.Handle(ctx, record)
	}
	return h.meanwhile.Handle(ctx, record)
}

func (h defaultHandler) WithAttrs(attributes []slog.Attr) slog.Handler {
	return defaultHandler{h.Handler.WithAttrs(attributes), h.isReplaced, h.meanwhile.WithAttrs(attributes)}
}

func (h defaultHandler) WithGroup(name string) slog.Handler {
	return defaultHandler{h.Handler.WithGroup(name), h.isReplaced, h.meanwhile.WithGroup(name)}
}

// Sends what the app writes with `log/slog` and `log`.
func captureLoggers() {
	defer safely()
	handler := slog.Default().Handler()
	if _, isKnown := handler.(*logHandler); isKnown {
		return
	}
	output, flags := stdlog.Writer(), stdlog.Flags()
	// The logger of the app gets the lines of `log` as well, and goes on to do so
	if isOf(output, "*slog.handlerWriter") {
		slog.SetDefault(slog.New(LogHandler(handler)))
		return
	}
	var isReplaced atomic.Bool
	if isOf(handler, "*slog.defaultHandler") {
		handler = defaultHandler{handler, &isReplaced, slog.NewTextHandler(output, nil)}
	}
	slog.SetDefault(slog.New(LogHandler(handler)))
	if _, isKnown := output.(*logOutput); !isKnown {
		output = &logOutput{output}
	}
	stdlog.SetOutput(output)
	stdlog.SetFlags(flags)
	isReplaced.Store(true)
}

// For types that a package does not export
func isOf(value any, name string) bool { return fmt.Sprintf("%T", value) == name }

// What the package `log` writes to
type logOutput struct{ io.Writer }

// What `log` puts in front of a message, unless the app turned it off
var logTime = regexp.MustCompile(`^(?:\d{4}/\d{2}/\d{2} )?(?:\d{2}:\d{2}:\d{2}(?:\.\d+)? )?`)

func (o *logOutput) Write(text []byte) (int, error) {
	written, err := o.Writer.Write(text)
	line := logLine{at: time.Now(), level: levelInfo, logger: "log",
		message: strings.TrimPrefix(logTime.ReplaceAllString(string(text), ""), stdlog.Prefix())}
	writer := whoLogs()
	switch {
	// Its handler sends the line, and knows more about it
	case strings.HasPrefix(writer, "log/slog."):
		return written, err
	case strings.Contains(writer, "Fatal"):
		line.level = levelFatal
	case strings.Contains(writer, "Panic"):
		line.level = levelError
	}
	line.send(context.Background())
	if line.level == levelFatal {
		// `log.Fatal` ends the process as soon as the line is written
		Flush()
	}
	return written, err
}

// The function of `log` or `log/slog` that the app called
func whoLogs() string {
	stack := make([]uintptr, 24)
	frames := runtime.CallersFrames(stack[:runtime.Callers(3, stack)])
	var last string
	for {
		frame, more := frames.Next()
		if !strings.HasPrefix(frame.Function, "log.") && !strings.HasPrefix(frame.Function, "log/slog.") {
			return last
		}
		last = frame.Function
		if !more {
			return last
		}
	}
}

type logWriter struct{ io.Writer }

// LogWriter sends the JSON lines that a logger such as zap, zerolog or logrus writes to `next`.
func LogWriter(next io.Writer) io.Writer { return logWriter{next} }

func (w logWriter) Write(text []byte) (int, error) {
	written, err := w.Writer.Write(text)
	for line := range strings.Lines(string(text)) {
		readLine(line).send(context.Background())
	}
	return written, err
}

// The names that zap, zerolog and logrus have for the same things
var (
	messageFields = []string{"message", "msg"}
	levelFields   = []string{"level", "severity", "L"}
	errorFields   = []string{"error", "err"}
	ownFields     = []string{"time", "ts", "timestamp", "logger", "caller", "stacktrace", "stack", "errorVerbose"}
)

func readLine(text string) (line logLine) {
	defer safely()
	line = logLine{at: time.Now(), level: levelInfo, logger: "log", message: text}
	fields, isObject := readJSON([]byte(text)).(map[string]any)
	if !isObject {
		return line
	}
	take := func(names ...string) (text string) {
		for _, name := range names {
			if value, isText := fields[name].(string); isText && text == "" {
				text = value
				delete(fields, name)
			}
		}
		return text
	}
	line.message = take(messageFields...)
	line.level = levelNamed(take(levelFields...))
	line.logger = firstOf(take("logger"), line.logger)
	if message := take(errorFields...); message != "" {
		line.attributes = append(line.attributes,
			attribute.String("exception.type", "error"),
			attribute.String("exception.message", clean.Message(message)),
			attribute.String("exception.stacktrace", take("stacktrace", "errorVerbose")))
	}
	for name, value := range fields {
		if !slices.Contains(ownFields, name) {
			line.attributes = append(line.attributes, attribute.KeyValue{Key: attribute.Key(name), Value: attributeOf(value)})
		}
	}
	return line
}

// Log sends a line of a logger that only the adapter of its framework knows.
func Log(level, logger, message string) {
	line := logLine{at: time.Now(), level: levelNamed(level), logger: logger, message: message}
	line.send(context.Background())
	if line.level == levelFatal {
		// The process often ends as soon as the line is written
		Flush()
	}
}

func levelNamed(name string) level {
	name = strings.ToLower(name)
	switch {
	case strings.HasPrefix(name, "warn"):
		return levelWarn
	case strings.HasPrefix(name, "err"):
		return levelError
	case name == "fatal", name == "panic", name == "dpanic":
		return levelFatal
	}
	for index, known := range levelNames {
		if name == known {
			return level(index)
		}
	}
	return levelInfo
}
