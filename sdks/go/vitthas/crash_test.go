package vitthas_test

import (
	"os"
	"os/exec"
	"strings"
	"testing"

	"github.com/khonlabs/vitthas-demo/sdks/go/internal/testkit"
	"github.com/khonlabs/vitthas-demo/sdks/go/vitthas"
)

type cart struct{ items []string }

func (c *cart) first() string { return c.items[0] }

// What the process of the test below does
func crash() {
	vitthas.Start()
	if os.Getenv("CRASH") == "yes" {
		done := make(chan struct{})
		go func() {
			defer close(done)
			_ = (*cart)(nil).first()
		}()
		<-done
	}
	vitthas.Flush()
	os.Exit(0)
}

func TestTheNextProcessTellsWhyTheLastOneCrashed(t *testing.T) {
	folder := t.TempDir()
	start := func(crash, version string) string {
		command := exec.Command(os.Args[0])
		command.Env = append(os.Environ(), "CRASH="+crash, "TMPDIR="+folder,
			"OTEL_RESOURCE_ATTRIBUTES=service.version="+version, "OTEL_SERVICE_NAME=crashing")
		output, _ := command.CombinedOutput()
		return string(output)
	}
	if output := start("yes", "1.0.0"); !strings.Contains(output, "nil pointer dereference") {
		t.Fatalf("the app did not crash as usual\n%s", output)
	}
	start("no", "1.0.1")
	span := testkit.Wait(t, collector, func(spans []testkit.Span, _ []testkit.Log, _ []testkit.Metric) (found []testkit.Span) {
		for _, span := range spans {
			if span.Name == "App process" {
				found = append(found, span)
			}
		}
		return found
	})[0]
	testkit.Equal(t, span.Attributes["fw.uncaught"], "true")
	testkit.Equal(t, span.Resource["service.version"], "1.0.0")
	testkit.Equal(t, span.Exceptions[0]["exception.type"], "runtime.Error")
	testkit.Equal(t, span.Exceptions[0]["exception.message"], "runtime error: invalid memory address or nil pointer dereference")
	stack := strings.Split(span.Exceptions[0]["exception.stacktrace"], "\n")
	testkit.Equal(t, strings.Contains(stack[1], "(*cart).first("), true)
	files, _ := os.ReadDir(folder)
	testkit.Equal(t, len(files), 1)
}
