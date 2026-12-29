package core

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	stdlog "log"
	"log/slog"
	"reflect"
	"regexp"
	"runtime"
	"slices"
	"strings"
	"time"

	"go.opentelemetry.io/otel/attribute"

	"github.com/khonlabs/vittas-poc/sdks/go/internal/clean"
)

// Changes a value before it is written, and leaves it out by giving back an empty one
type replaceAttr = func(groups []string, value slog.Attr) slog.Attr

// Lets the logger of the app write a line as usual, then sends it
type logHandler struct {
	slog.Handler
	// What the app hides in its own log has to stay hidden here as well
	replace replaceAttr
	// It writes values the way `fmt` does
	isText     bool
	attributes []attribute.KeyValue
	// The groups that the next values belong to
	groups []string
	// The error that the app gave to the logger itself, as in `logger.With("error", err)`
	err error
}

// LogHandler sends what a handler of `log/slog` writes. The default logger needs no such call.
func LogHandler(next slog.Handler) slog.Handler {
	if _, isKnown := next.(*logHandler); isKnown {
		return next
	}
	return &logHandler{Handler: next, replace: replacementOf(next), isText: writesText(next)}
}

func writesText(handler slog.Handler) bool {
	switch handler.(type) {
	case *slog.TextHandler, defaultHandler:
		return true
	}
	return false
}

// `log/slog` gives nobody the options of its handlers
func replacementOf(handler slog.Handler) (replace replaceAttr) {
	defer safely()
	switch handler.(type) {
	case *slog.JSONHandler, *slog.TextHandler:
		options := reflect.ValueOf(handler).Elem().FieldByName("commonHandler").Elem().FieldByName("opts")
		return (*slog.HandlerOptions)(options.Addr().UnsafePointer()).ReplaceAttr
	}
	return nil
}

func (h *logHandler) Handle(ctx context.Context, record slog.Record) error {
	err := h.Handler.Handle(ctx, record)
	h.send(ctx, record)
	return err
}

func (h *logHandler) send(ctx context.Context, record slog.Record) {
	// Reading a line calls code of the app
	defer safely()
	h.read(record).send(ctx)
}

func (h *logHandler) WithAttrs(attributes []slog.Attr) slog.Handler {
	line := logLine{attributes: slices.Clone(h.attributes), err: h.err}
	for _, attribute := range attributes {
		h.add(&line, h.groups, attribute)
	}
	return &logHandler{h.Handler.WithAttrs(attributes), h.replace, h.isText, line.attributes, h.groups, line.err}
}

func (h *logHandler) WithGroup(name string) slog.Handler {
	if name == "" {
		return h
	}
	return &logHandler{h.Handler.WithGroup(name), h.replace, h.isText, h.attributes, append(slices.Clip(h.groups), name), h.err}
}

func (h *logHandler) read(record slog.Record) logLine {
	line := logLine{at: record.Time, level: levelOfSlog(record.Level), logger: "slog", attributes: slices.Clone(h.attributes), err: h.err}
	if message := h.replaced(nil, slog.String(slog.MessageKey, record.Message)); message.Key != "" {
		line.message = message.Value.String()
	}
	record.Attrs(func(attribute slog.Attr) bool {
		h.add(&line, h.groups, attribute)
		return true
	})
	return line
}

func (h *logHandler) replaced(groups []string, value slog.Attr) slog.Attr {
	value.Value = value.Value.Resolve()
	if h.replace != nil && value.Value.Kind() != slog.KindGroup {
		value = h.replace(groups, value)
		value.Value = value.Value.Resolve()
	}
	return value
}

func (h *logHandler) add(line *logLine, groups []string, value slog.Attr) {
	defer safely()
	value = h.replaced(groups, value)
	if value.Key == "" && value.Value.Kind() != slog.KindGroup {
		return
	}
	name := strings.Join(append(slices.Clip(groups), value.Key), ".")
	switch value.Value.Kind() {
	case slog.KindGroup:
		if value.Key != "" {
			groups = append(slices.Clip(groups), value.Key)
		}
		for _, item := range value.Value.Group() {
			h.add(line, groups, item)
		}
	case slog.KindAny:
		if err, isError := value.Value.Any().(error); isError && line.err == nil {
			line.err = err
			return
		}
		read := attributeOf
		if h.isText {
			read = printedValue
		}
		line.attributes = append(line.attributes, attribute.KeyValue{Key: attribute.Key(name), Value: read(value.Value.Any())})
	case slog.KindInt64:
		line.attributes = append(line.attributes, attribute.Int64(name, value.Value.Int64()))
	case slog.KindFloat64:
		line.attributes = append(line.attributes, attribute.Float64(name, value.Value.Float64()))
	case slog.KindBool:
		line.attributes = append(line.attributes, attribute.Bool(name, value.Value.Bool()))
	default:
		line.attributes = append(line.attributes, attribute.String(name, value.Value.String()))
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

// Without a logger of its own, an app writes `slog.Info` through the package `log`. `slog.SetDefault` makes `log` write to
// the new logger, also when that is ours with a value of the app, as in `slog.SetDefault(slog.With("team", "shop"))`.
// Then both lead to each other, and `log` waits for its own lock without end.
type defaultHandler struct {
	slog.Handler
	// What `log` wrote to and how before that
	output io.Writer
	flags  int
	direct *stdlog.Logger
}

func (h defaultHandler) Handle(ctx context.Context, record slog.Record) error {
	// Asking `log` for its writer needs the lock, so this goes first
	if comesFromLog() {
		return h.direct.Output(0, record.Message)
	}
	if isOf(stdlog.Writer(), "*slog.handlerWriter") {
		stdlog.SetOutput(h.output)
		stdlog.SetFlags(h.flags)
	}
	return h.Handler.Handle(ctx, record)
}

func (h defaultHandler) WithAttrs(attributes []slog.Attr) slog.Handler {
	h.Handler = h.Handler.WithAttrs(attributes)
	return h
}

func (h defaultHandler) WithGroup(name string) slog.Handler {
	h.Handler = h.Handler.WithGroup(name)
	return h
}

func comesFromLog() bool {
	return slices.ContainsFunc(callers(), func(address uintptr) bool {
		// An address is where a call returns to, which can be the start of something else
		return runtime.FuncForPC(address-1).Name() == "log/slog.(*handlerWriter).Write"
	})
}

// Sends what the app writes with `log/slog` and `log`. Each of them can have been set anew since the last call.
func captureLoggers() {
	defer safely()
	handler, output, flags := slog.Default().Handler(), stdlog.Writer(), stdlog.Flags()
	original, isKnown := output.(*logOutput)
	if !isKnown {
		original = &logOutput{output}
	}
	if _, isKnown := handler.(*logHandler); !isKnown {
		if isOf(handler, "*slog.defaultHandler") {
			handler = defaultHandler{handler, original, flags, stdlog.New(original.Writer, "", flags)}
		}
		slog.SetDefault(slog.New(LogHandler(handler)))
	}
	// The logger of the app gets the lines of `log` as well, and goes on to do so
	if !isOf(output, "*slog.handlerWriter") {
		stdlog.SetOutput(original)
	}
	stdlog.SetFlags(flags)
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
	// The app gave the output of `log` to a writer of ours, which sends the line
	case isOwn(writer):
		return written, err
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

// The function of `log` or `log/slog` that the app called, or the one of the SDK that wrote here directly
func whoLogs() string {
	stack := make([]uintptr, 24)
	frames := runtime.CallersFrames(stack[:runtime.Callers(3, stack)])
	var last string
	for {
		frame, more := frames.Next()
		if last == "" && isOwn(frame.Function) {
			return frame.Function
		}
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
	var fields map[string]json.RawMessage
	if err := json.Unmarshal([]byte(text), &fields); err != nil || fields == nil {
		return line
	}
	take := func(names ...string) (text string) {
		for _, name := range names {
			var value *string
			if text == "" && json.Unmarshal(fields[name], &value) == nil && value != nil {
				text = *value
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
			attribute.String("exception.stacktrace", clean.Message(take("stacktrace", "errorVerbose"))))
	}
	for name, value := range fields {
		if !slices.Contains(ownFields, name) {
			line.attributes = append(line.attributes, attribute.KeyValue{Key: attribute.Key(name), Value: attributeOfJSON(value)})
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
