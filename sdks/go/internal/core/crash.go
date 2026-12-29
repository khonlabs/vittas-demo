package core

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"hash/fnv"
	"io"
	"os"
	"path/filepath"
	"regexp"
	"runtime/debug"
	"strings"
	"time"

	"go.opentelemetry.io/otel/attribute"
	"go.opentelemetry.io/otel/codes"
	"go.opentelemetry.io/otel/sdk/resource"
	sdktrace "go.opentelemetry.io/otel/sdk/trace"
	"go.opentelemetry.io/otel/trace"

	"github.com/khonlabs/vittas-poc/sdks/go/internal/clean"
)

// PanicAgain lets a panic go on after it was recorded. Nothing may catch it, and then the process ends, so it is sent first.
func PanicAgain(value any) {
	Flush()
	panic(value)
}

// Go has no hook for a panic that ends the process, but it can write its last words to a second place.
// So every process keeps a file for them, and the next one that starts sends what it finds.
func watchCrashes(app *resource.Resource, send sdktrace.SpanProcessor) {
	defer safely()
	own := crashFiles(app)
	sendCrashes(own, send)
	// Everyone on the machine can write to this folder, so a file or link that is there already is not ours
	file, err := os.OpenFile(fmt.Sprintf("%s-%d", own, os.Getpid()), os.O_CREATE|os.O_EXCL|os.O_RDWR, 0o600)
	if err != nil {
		// Such as a container without a folder that it can write to
		return
	}
	defer file.Close()
	attributes := map[string]string{}
	for _, value := range app.Attributes() {
		attributes[string(value.Key)] = value.Value.AsString()
	}
	if err := json.NewEncoder(file).Encode(attributes); err == nil {
		_ = debug.SetCrashOutput(file, debug.CrashOptions{})
	}
}

// Where the files of this app are. Another app on the same machine has other ones.
func crashFiles(app *resource.Resource) string {
	executable, _ := os.Executable()
	name, _ := app.Set().Value("service.name")
	hash := fnv.New64a()
	hash.Write([]byte(executable + "\x00" + name.AsString()))
	return filepath.Join(os.TempDir(), fmt.Sprintf("vittas-%x", hash.Sum64()))
}

func sendCrashes(own string, send sdktrace.SpanProcessor) {
	files, _ := filepath.Glob(own + "-*")
	for _, name := range files {
		var process int
		_, _ = fmt.Sscanf(strings.TrimPrefix(name, own+"-"), "%d", &process)
		// In a container, the process before this one often had the same number
		if process != os.Getpid() && isRunning(process) {
			continue
		}
		// Reading a pipe or a device that someone else put here could wait or go on without end
		info, err := os.Lstat(name)
		if err != nil || !info.Mode().IsRegular() || !isOurs(info) {
			continue
		}
		text := startOf(name)
		_ = os.Remove(name)
		app, words, _ := bytes.Cut(text, []byte("\n"))
		if len(bytes.TrimSpace(words)) > 0 {
			sendCrash(app, string(words), info.ModTime(), send)
		}
	}
}

// The goroutine that failed comes first. After it can be thousands of others, which nobody needs.
const maxLastWords = 1 << 20

func startOf(name string) []byte {
	file, err := os.Open(name)
	if err != nil {
		return nil
	}
	defer file.Close()
	text, _ := io.ReadAll(io.LimitReader(file, maxLastWords))
	return text
}

var (
	// `panic: boom`, `fatal error: all goroutines are asleep - deadlock!`, and the text of a panic inside of another one
	lastWords = regexp.MustCompile(`(?m)^(panic|fatal error): (.*)$`)
	// What Go adds to a value, such as `main.OrderMissing{ID:4}` or `[recovered, repanicked]`
	panicNote = regexp.MustCompile(` \[recovered.*\]$`)
	// The goroutine that failed comes first
	firstGoroutine = regexp.MustCompile(`(?s)\ngoroutine \d+ .*?:\n(.*?)(?:\n\n|\ngoroutine |$)`)
)

// The process that crashed was perhaps an older version, so its error goes under what it said about itself
func sendCrash(app []byte, words string, at time.Time, send sdktrace.SpanProcessor) {
	defer safely()
	runtime := running.Load()
	attributes := map[string]string{}
	if err := json.Unmarshal(app, &attributes); err != nil || runtime == nil {
		return
	}
	found := lastWords.FindStringSubmatch(words)
	if found == nil {
		return
	}
	kind, message := found[1], clean.Message(panicNote.ReplaceAllString(found[2], ""))
	if strings.HasPrefix(message, "runtime error: ") {
		kind = "runtime.Error"
	}
	var stack string
	if goroutine := firstGoroutine.FindStringSubmatch("\n" + words); goroutine != nil {
		// The request or job that failed was sent before the process ended
		if strings.Contains(goroutine[1], Scope+"/internal/core.PanicAgain(") {
			return
		}
		stack = afterPanic(goroutine[1])
	}
	values := make([]attribute.KeyValue, 0, len(attributes))
	for name, value := range attributes {
		values = append(values, attribute.String(name, value))
	}
	provider := sdktrace.NewTracerProvider(sdktrace.WithResource(resource.NewSchemaless(values...)), sdktrace.WithSpanProcessor(send))
	_, span := provider.Tracer(Scope, trace.WithInstrumentationVersion(Version)).Start(context.Background(), "App process",
		trace.WithTimestamp(at), trace.WithAttributes(
			attribute.String("fw.name", runtime.framework),
			attribute.String("fw.layer", string(Provider)),
			attribute.String("fw.native", "process"),
			attribute.Bool("fw.uncaught", true),
			attribute.String("error.type", kind),
		))
	span.SetStatus(codes.Error, message)
	span.AddEvent("exception", trace.WithTimestamp(at), trace.WithAttributes(
		attribute.String("exception.type", kind),
		attribute.String("exception.message", message),
		attribute.String("exception.stacktrace", kind+": "+message+"\n"+stack),
	))
	span.End(trace.WithTimestamp(at))
}

// Deferred functions run on top of the code that failed, and what failed is below the last panic
func afterPanic(stack string) string {
	if index := strings.LastIndex("\n"+stack, "\npanic("); index >= 0 {
		stack = skipFrame(stack[index:])
	}
	for strings.HasPrefix(stack, "runtime.") && !strings.HasPrefix(stack, "runtime.main(") {
		stack = skipFrame(stack)
	}
	return stack
}

// Every frame has a line for the function and one for the file
func skipFrame(stack string) string {
	for range 2 {
		_, stack, _ = strings.Cut(stack, "\n")
	}
	return stack
}
