package vittas_test

import (
	"context"
	"encoding/json"
	"fmt"
	"log"
	"log/slog"
	"net/http"
	"os"
	"os/exec"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/khonlabs/vittas-poc/sdks/go/internal/core"
	"github.com/khonlabs/vittas-poc/sdks/go/internal/testkit"
	"github.com/khonlabs/vittas-poc/sdks/go/vittas"
)

// What an app may do. Each one once made it hang or crash, so each runs in a process of its own.
var survives = map[string]func(){
	"gives the default logger a value": func() {
		vittas.Start()
		slog.SetDefault(slog.With("team", "shop"))
		log.SetPrefix("shop: ")
		slog.Info("first")
		log.Println("second")
	},
	"writes with log right after that": func() {
		vittas.Start()
		slog.SetDefault(slog.With("team", "shop"))
		log.Println("first")
		slog.Info("second")
	},
	"makes the transport the default one": func() {
		http.DefaultTransport = vittas.Transport(nil)
		vittas.Start()
		get()
	},
	"puts the transport inside of the default one": func() {
		http.DefaultTransport = answeringFor{vittas.Transport(nil)}
		vittas.Start()
		get()
		http.DefaultClient.CloseIdleConnections()
	},
	"has an error inside of itself": func() {
		vittas.Start()
		loop := &wrapping{}
		loop.inside = loop
		_ = vittas.RunJob(context.Background(), vittas.Job{Name: "receipts"}, func(ctx context.Context) error {
			vittas.RecordError(ctx, loop)
			return loop
		})
		slog.Error("failed", "error", loop)
	},
	"logs a value while it holds its lock": func() {
		vittas.Start()
		stock := &stock{Name: "shoes"}
		stock.mutex.Lock()
		slog.Info("counted", "stock", stock)
	},
	"logs a value with a map that changes": func() {
		vittas.Start()
		items := map[string]int{}
		for index := range 1_000 {
			items[fmt.Sprint(index)] = index
		}
		go func() {
			for index := 0; ; index++ {
				items["shoes"] = index
			}
		}()
		for range 2_000 {
			slog.Info("counted", "order", struct{ Items *map[string]int }{&items})
		}
	},
	"has nobody who reads its terminal": func() {
		vittas.Start()
		for start := time.Now(); time.Since(start) < 5*time.Second; time.Sleep(100 * time.Millisecond) {
			vittas.Flush()
		}
	},
}

func get() {
	response, err := http.Get(os.Getenv("OTEL_EXPORTER_OTLP_ENDPOINT"))
	if err != nil {
		panic(err)
	}
	_ = response.Body.Close()
}

type answeringFor struct{ next http.RoundTripper }

func (a answeringFor) RoundTrip(request *http.Request) (*http.Response, error) {
	return a.next.RoundTrip(request)
}

type wrapping struct{ inside error }

func (w *wrapping) Error() string { return "it wraps something" }
func (w *wrapping) Unwrap() error { return w.inside }

type stock struct {
	mutex sync.Mutex
	Name  string
}

func (s *stock) MarshalJSON() ([]byte, error) {
	s.mutex.Lock()
	defer s.mutex.Unlock()
	return json.Marshal(s.Name)
}

func surviving(t *testing.T, how string, change func(*exec.Cmd)) string {
	t.Helper()
	ctx, cancel := context.WithTimeout(t.Context(), 20*time.Second)
	defer cancel()
	var output strings.Builder
	command := exec.CommandContext(ctx, os.Args[0])
	command.Stdout, command.Stderr = &output, &output
	command.Env = append(os.Environ(), "SURVIVE="+how, "TMPDIR="+t.TempDir())
	change(command)
	if err := command.Run(); err != nil {
		text := output.String()
		t.Fatalf("%v\n%s", err, text[:min(len(text), 2_000)])
	}
	return output.String()
}

func TestTheSDKNeverHoldsUpAnAppThat(t *testing.T) {
	for how := range survives {
		if how == "has nobody who reads its terminal" {
			continue
		}
		t.Run(how, func(t *testing.T) {
			t.Parallel()
			surviving(t, how, func(*exec.Cmd) {})
		})
	}
}

func TestTheDefaultLoggerStillPrintsTheSame(t *testing.T) {
	output := surviving(t, "gives the default logger a value", func(*exec.Cmd) {})
	if !strings.Contains(output, " INFO first team=shop\n") || !strings.Contains(output, " second\n") || strings.Contains(output, "msg=") {
		t.Error(output)
	}
}

func TestDataIsReadableWhenTheAppAsksForCompressionToo(t *testing.T) {
	surviving(t, "has an error inside of itself", func(command *exec.Cmd) {
		command.Env = append(command.Env, "OTEL_EXPORTER_OTLP_COMPRESSION=gzip", "OTEL_SERVICE_NAME=compressed")
	})
	testkit.Wait(t, collector, func(spans []testkit.Span, _ []testkit.Log, _ []testkit.Metric) (found []testkit.Span) {
		for _, span := range spans {
			if span.Resource["service.name"] == "compressed" {
				found = append(found, span)
			}
		}
		return found
	})
}

func TestARequestThroughADefaultTransportOfOursIsOneStep(t *testing.T) {
	before := http.DefaultTransport
	defer func() { http.DefaultTransport = before }()
	http.DefaultTransport = vittas.Transport(before)
	trace := run(t, func(ctx context.Context) error {
		request, _ := http.NewRequestWithContext(ctx, "GET", collector.URL+"/once", nil)
		response, err := http.DefaultClient.Do(request)
		if err != nil {
			return err
		}
		testkit.Equal(t, response.Body == http.NoBody, true)
		return response.Body.Close()
	})
	testkit.Equal(t, strings.Count(trace.Outline(), "external"), 1)
}

func TestALineAboutAnErrorThatIsNilArrives(t *testing.T) {
	slog.Error("nobody checked", "error", (*wrapping)(nil))
	collector.Logs(t, func(line testkit.Log) bool { return line.Message == "nobody checked" })
}

func TestALineWithALargeValueArrivesWithoutTheRest(t *testing.T) {
	items := make([]map[string]any, 100_000)
	for index := range items {
		items[index] = map[string]any{"id": index, "password": "my secret", "name": "shoes"}
	}
	for name, handler := range map[string]slog.Handler{
		"text": slog.NewTextHandler(&strings.Builder{}, nil), "json": slog.NewJSONHandler(&strings.Builder{}, nil),
		"line": slog.NewJSONHandler(core.LogWriter(&strings.Builder{}), nil),
	} {
		logger := slog.New(handler)
		if name != "line" {
			logger = slog.New(vittas.LogHandler(handler))
		}
		logger.Info("large "+name, "items", items)
		line := collector.Logs(t, func(line testkit.Log) bool { return line.Message == "large "+name })[0]
		value := line.Attributes["items"]
		if len(value) > 100_000 || !strings.Contains(value, "shoes") || strings.Contains(value, "secret") {
			t.Errorf("%s has %d letters, %q", name, len(value), value[:min(len(value), 200)])
		}
	}
}
