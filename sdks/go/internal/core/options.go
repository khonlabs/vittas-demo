package core

import (
	"bufio"
	"net/url"
	"os"
	"regexp"
	"strings"
)

// Options is what an app can set in code. Every value can come from a standard OpenTelemetry variable instead,
// so an app with the variables of the Connect page needs none of these.
type Options struct {
	// Service is the name of the app, such as `orders`. Defaults to OTEL_SERVICE_NAME or the name of the module.
	Service string
	// Endpoint is the address of the receiver, such as `http://localhost:4318`. Defaults to OTEL_EXPORTER_OTLP_ENDPOINT.
	Endpoint string
	// APIKey is the key of the project. Defaults to `x-vitthas-key` in OTEL_EXPORTER_OTLP_HEADERS.
	APIKey string
	// Version is what runs, used to compare before and after a deploy. Defaults to OTEL_RESOURCE_ATTRIBUTES,
	// then the commit that the host deployed or that the app was built from, then an ID made from the executable.
	Version string
	// Environment is such as `production`. Defaults to OTEL_RESOURCE_ATTRIBUTES, APP_ENV or GO_ENV.
	Environment string
	// Layers sets the layer of a middleware by its name when the SDK guesses wrong, such as `{"Tenant": vitthas.Guard}`.
	Layers map[string]Layer
	// WithoutLogs sends no logs. The same as OTEL_LOGS_EXPORTER=none.
	WithoutLogs bool
	// WithoutMetrics sends no metrics. The same as OTEL_METRICS_EXPORTER=none.
	WithoutMetrics bool
}

// APIKeyHeader is the header that carries the key of the project.
const APIKeyHeader = "x-vitthas-key"

const defaultEndpoint = "http://localhost:4318"

// The kinds of data that OpenTelemetry sends, each to its own path
type signal string

const (
	forTraces  signal = "traces"
	forLogs    signal = "logs"
	forMetrics signal = "metrics"
)

// The end of an address that someone copied with the path of one kind of data
var signalPath = regexp.MustCompile(`/(v1/(traces|logs|metrics)/?)?$`)

func firstOf(values ...string) string {
	for _, value := range values {
		if value != "" {
			return value
		}
	}
	return ""
}

// The full address for sending one kind of data. Accepts the base address or one that already ends with `/v1/traces`.
func (o Options) endpointOf(signal signal, env environment) (string, error) {
	own := env["OTEL_EXPORTER_OTLP_"+strings.ToUpper(string(signal))+"_ENDPOINT"]
	if o.Endpoint == "" && own != "" {
		return own, nil
	}
	address, err := url.Parse(firstOf(
		o.Endpoint, env["OTEL_EXPORTER_OTLP_ENDPOINT"], env["OTEL_EXPORTER_OTLP_TRACES_ENDPOINT"], defaultEndpoint))
	if err != nil {
		return "", err
	}
	address.Path = signalPath.ReplaceAllString(address.Path, "") + "/v1/" + string(signal)
	return address.String(), nil
}

// The key of the project, whether it is set in code or in the headers of OpenTelemetry, as in `a=b,x-vitthas-key=vt_1`
func (o Options) apiKey(env environment) string {
	if o.APIKey != "" {
		return o.APIKey
	}
	headers := firstOf(env["OTEL_EXPORTER_OTLP_HEADERS"], env["OTEL_EXPORTER_OTLP_TRACES_HEADERS"])
	for pair := range strings.SplitSeq(headers, ",") {
		name, value, _ := strings.Cut(pair, "=")
		if strings.EqualFold(strings.TrimSpace(name), APIKeyHeader) {
			key, err := url.PathUnescape(strings.TrimSpace(value))
			if err != nil {
				return strings.TrimSpace(value)
			}
			return key
		}
	}
	return ""
}

type environment map[string]string

// Go does not read `.env`, and many apps load it with a library only after they started.
// So what is missing is read from there, and only the variables of OpenTelemetry.
func readEnvironment() environment {
	env := environment{}
	if file, err := os.Open(".env"); err == nil {
		defer file.Close()
		for lines := bufio.NewScanner(file); lines.Scan(); {
			name, value, found := strings.Cut(strings.TrimPrefix(strings.TrimSpace(lines.Text()), "export "), "=")
			if found && strings.HasPrefix(name, "OTEL_") {
				env[strings.TrimSpace(name)] = strings.Trim(strings.TrimSpace(value), `"'`)
			}
		}
	}
	for _, pair := range os.Environ() {
		name, value, _ := strings.Cut(pair, "=")
		env[name] = value
	}
	return env
}
