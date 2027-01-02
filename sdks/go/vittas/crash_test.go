package vittas_test

import (
	"context"
	"errors"
	"os"
	"os/exec"
	"strings"
	"testing"

	"github.com/khonlabs/vittas-poc/sdks/go/internal/testkit"
	"github.com/khonlabs/vittas-poc/sdks/go/vittas"
)

type cart struct{ items []string }

func (c *cart) first() string { return c.items[0] }

// What the processes of the tests below do
func crash() {
	vittas.Start()
	ctx := context.Background()
	fail := func(context.Context) error { return errors.New((*cart)(nil).first()) }
	switch os.Getenv("CRASH") {
	case "goroutine":
		go func() { _ = fail(ctx) }()
		select {}
	case "job":
		_ = vittas.RunJob(ctx, vittas.Job{Name: "receipts"}, fail)
	case "work beside a job":
		_ = vittas.RunJob(ctx, vittas.Job{Name: "receipts"}, func(ctx context.Context) error {
			vittas.Go(ctx, "email", func(ctx context.Context) { _ = fail(ctx) })
			select {}
		})
	case "work beside nothing":
		vittas.Go(ctx, "email", func(ctx context.Context) { _ = fail(ctx) })
		select {}
	case "last line":
		// As zap, zerolog and logrus do
		_, _ = vittas.LogWriter(os.Stderr).Write([]byte(`{"level":"fatal","msg":"no database"}` + "\n"))
		os.Exit(1)
	}
	vittas.Flush()
	os.Exit(0)
}

// Crashes, starts the next version, and gives everything that failed
func crashAndStartAgain(t *testing.T, how string) []testkit.Span {
	t.Helper()
	folder := t.TempDir()
	start := func(crash, version string) string {
		command := exec.Command(os.Args[0])
		command.Env = append(os.Environ(), "CRASH="+crash, "TMPDIR="+folder,
			"OTEL_RESOURCE_ATTRIBUTES=service.version="+version, "OTEL_SERVICE_NAME="+how)
		output, _ := command.CombinedOutput()
		return string(output)
	}
	if output := start(how, "1.0.0"); !strings.Contains(output, "nil pointer dereference") || strings.Contains(output, "[vittas]") {
		t.Fatalf("the app did not crash as usual\n%s", output)
	}
	start("no", "1.0.1")
	files, _ := os.ReadDir(folder)
	testkit.Equal(t, len(files), 1)
	return testkit.Wait(t, collector, func(spans []testkit.Span, _ []testkit.Log, _ []testkit.Metric) (found []testkit.Span) {
		for _, span := range spans {
			if span.Resource["service.name"] == how && len(span.Exceptions) > 0 {
				found = append(found, span)
			}
		}
		return found
	})
}

func TestTheNextProcessTellsWhyTheLastOneCrashed(t *testing.T) {
	span := crashAndStartAgain(t, "goroutine")[0]
	testkit.Equal(t, span.Name, "App process")
	testkit.Equal(t, span.Attributes["fw.uncaught"], "true")
	testkit.Equal(t, span.Resource["service.version"], "1.0.0")
	testkit.Equal(t, span.Exceptions[0]["exception.type"], "runtime.Error")
	testkit.Equal(t, span.Exceptions[0]["exception.message"], "runtime error: invalid memory address or nil pointer dereference")
	stack := strings.Split(span.Exceptions[0]["exception.stacktrace"], "\n")
	testkit.Equal(t, strings.Contains(stack[1], "(*cart).first("), true)
}

func TestACrashIsToldOnce(t *testing.T) {
	for how, name := range map[string]string{"job": "receipts", "work beside a job": "email", "work beside nothing": "App process"} {
		failed := crashAndStartAgain(t, how)
		testkit.Equal(t, len(failed), 1)
		testkit.Equal(t, failed[0].Name, name)
		// What runs a job, such as the library of a queue, often catches its panics
		testkit.Equal(t, failed[0].Attributes["fw.uncaught"] == "true", how != "job")
	}
}

func TestTheLineThatALoggerEndsTheProcessWithArrives(t *testing.T) {
	command := exec.Command(os.Args[0])
	command.Env = append(os.Environ(), "CRASH=last line", "TMPDIR="+t.TempDir())
	_ = command.Run()
	testkit.Equal(t, command.ProcessState.ExitCode(), 1)
	line := collector.Logs(t, func(line testkit.Log) bool { return line.Message == "no database" })[0]
	testkit.Equal(t, line.Level, "fatal")
}
