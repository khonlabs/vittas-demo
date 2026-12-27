package core

import (
	"fmt"
	"net/url"
	"os"
	"path"
	"regexp"
	"runtime"
	"runtime/debug"
	"strings"
	"time"

	"go.opentelemetry.io/otel/attribute"
	"go.opentelemetry.io/otel/sdk/resource"
)

var processStartedAt = time.Now()

var majorVersion = regexp.MustCompile(`/v\d+$`)

// The last part of the module, such as `shop` in `example.com/shop/v2`
func moduleName() string {
	info, ok := debug.ReadBuildInfo()
	if !ok || info.Main.Path == "" || info.Main.Path == "command-line-arguments" {
		return ""
	}
	return path.Base(majorVersion.ReplaceAllString(info.Main.Path, ""))
}

// The attributes of the app in the format of OpenTelemetry, as in `service.version=1.2.0,team=shop`
func declaredAttributes(env environment) map[string]string {
	attributes := map[string]string{}
	for pair := range strings.SplitSeq(env["OTEL_RESOURCE_ATTRIBUTES"], ",") {
		name, value, found := strings.Cut(pair, "=")
		if !found {
			continue
		}
		if text, err := url.PathUnescape(strings.TrimSpace(value)); err == nil {
			value = text
		}
		attributes[strings.TrimSpace(name)] = value
	}
	if service := env["OTEL_SERVICE_NAME"]; service != "" {
		attributes["service.name"] = service
	}
	return attributes
}

// Which app and which process the data comes from
func describeApp(framework string, options Options, env environment) *resource.Resource {
	host, _ := os.Hostname()
	values := map[string]string{
		"service.name":                moduleName(),
		"deployment.environment.name": firstOf(env["APP_ENV"], env["GO_ENV"], env["ENVIRONMENT"]),
		// Every process counts its metrics from zero, so the receiver has to tell them apart
		"service.instance.id":     fmt.Sprintf("%s:%d", host, os.Getpid()),
		"host.name":               host,
		"process.creation.time":   processStartedAt.UTC().Format("2006-01-02T15:04:05.000Z"),
		"process.runtime.name":    "go",
		"process.runtime.version": strings.TrimPrefix(runtime.Version(), "go"),
	}
	set := func(name, value string) {
		if value != "" {
			values[name] = value
		}
	}
	for name, value := range declaredAttributes(env) {
		set(name, value)
	}
	set("service.name", options.Service)
	set("service.version", options.Version)
	set("deployment.environment.name", options.Environment)
	set("fw.name", framework)
	// Last, because finding the version can mean reading the whole executable. Only done when nobody says what it is.
	if values["service.version"] == "" {
		set("service.version", deployedVersion(env, values["deployment.environment.name"]))
	}
	attributes := make([]attribute.KeyValue, 0, len(values))
	for name, value := range values {
		if value != "" {
			attributes = append(attributes, attribute.String(name, value))
		}
	}
	return resource.NewSchemaless(attributes...)
}
