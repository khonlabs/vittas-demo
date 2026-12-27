package core

import (
	"fmt"

	"go.opentelemetry.io/otel/attribute"
	"go.opentelemetry.io/otel/trace"

	"github.com/khonlabs/vitthas-demo/sdks/go/internal/clean"
)

// Database is what is known about a database before any query.
type Database struct {
	// Native is the library that talks to it
	Native string
	// System is what OpenTelemetry calls the kind of database, such as `postgresql`
	System     string
	Name, Host string
	Port       int
}

// PoolName tells the pools of an app apart.
func (d Database) PoolName() string {
	if d.Host == "" {
		return firstOf(d.Name, d.System)
	}
	return fmt.Sprintf("%s/%s", d.Host, d.Name)
}

// Step describes one round trip that is not a query, such as opening a connection.
func (d Database) Step(name string) StepOptions {
	attributes := []attribute.KeyValue{attribute.String("db.system.name", d.System)}
	if d.Name != "" {
		attributes = append(attributes, attribute.String("db.namespace", d.Name))
	}
	if d.Host != "" {
		attributes = append(attributes, attribute.String("server.address", d.Host))
	}
	if d.Port != 0 {
		attributes = append(attributes, attribute.Int("server.port", d.Port))
	}
	return StepOptions{Name: name, Layer: DB, Native: d.Native, Attributes: attributes, Kind: trace.SpanKindClient}
}

// Lazy describes a round trip that is only worth showing when a query had to wait for it.
func (d Database) Lazy(name string) StepOptions {
	options := d.Step(name)
	options.Lazy = true
	return options
}

// Query describes a query, without the values in it.
func (d Database) Query(sql string) StepOptions {
	text := clean.SQL(sql, d.System)
	options := d.Step(clean.SQLSummary(text))
	options.Attributes = append(options.Attributes, attribute.String("db.query.text", text))
	return options
}

// Prepare describes what a database does with a query before it runs for the first time.
func (d Database) Prepare(sql string) StepOptions {
	options := d.Query(sql)
	options.Name = "prepare " + options.Name
	options.Lazy = true
	return options
}
