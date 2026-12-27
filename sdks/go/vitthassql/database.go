package vitthassql

import (
	"database/sql/driver"
	"fmt"
	"net"
	"net/url"
	"regexp"
	"strconv"
	"strings"

	"go.opentelemetry.io/otel/attribute"
	"go.opentelemetry.io/otel/trace"

	"github.com/khonlabs/vitthas-demo/sdks/go/internal/clean"
	"github.com/khonlabs/vitthas-demo/sdks/go/internal/core"
)

// What is known about a database before any query
type database struct {
	system, name, host string
	port               int
}

// What the packages of drivers and the addresses of databases have in their name, and what OpenTelemetry calls the database
var systems = []struct{ word, system string }{
	{"postgres", "postgresql"}, {"pq.", "postgresql"}, {"stdlib.", "postgresql"},
	{"mysql", "mysql"}, {"sqlite", "sqlite"}, {"libsql", "sqlite"},
	{"mssql", "microsoft.sql_server"}, {"sqlserver", "microsoft.sql_server"},
	{"clickhouse", "clickhouse"}, {"godror", "oracle.db"}, {"go_ora", "oracle.db"},
}

func describe(used driver.Driver, dataSourceName string) database {
	found := readAddress(dataSourceName)
	found.system = "other_sql"
	kind := strings.ToLower(fmt.Sprintf("%T", used))
	if scheme, _, isURL := strings.Cut(dataSourceName, "://"); isURL {
		kind += " " + strings.ToLower(scheme)
	}
	for _, known := range systems {
		if strings.Contains(kind, known.word) {
			found.system = known.system
			break
		}
	}
	return found
}

var (
	// `user:password@tcp(localhost:3306)/shop`, as the driver of MySQL wants it
	mysqlAddress = regexp.MustCompile(`(?:^|@)\w*(?:\(([^)]*)\))?/([^?]*)`)
	// `host=localhost port=5432 dbname=shop`
	keyValue = regexp.MustCompile(`(\w+)\s*=\s*('[^']*'|\S*)`)
)

// Every driver has its own format. What cannot be read is left out.
func readAddress(text string) (found database) {
	if address, err := url.Parse(text); err == nil && address.Host != "" {
		found.setHost(address.Host)
		found.name = firstOf(address.Query().Get("database"), strings.Trim(address.Path, "/"))
		return found
	}
	if parts := mysqlAddress.FindStringSubmatch(text); parts != nil && !strings.HasPrefix(text, "file:") {
		found.setHost(parts[1])
		found.name = parts[2]
		return found
	}
	for _, pair := range keyValue.FindAllStringSubmatch(text, -1) {
		value := strings.Trim(pair[2], "'")
		switch pair[1] {
		case "host":
			found.host = value
		case "port":
			found.port, _ = strconv.Atoi(value)
		case "dbname":
			found.name = value
		}
	}
	return found
}

func (d *database) setHost(address string) {
	host, port, err := net.SplitHostPort(address)
	if err != nil {
		d.host = address
		return
	}
	d.host = host
	d.port, _ = strconv.Atoi(port)
}

func firstOf(values ...string) string {
	for _, value := range values {
		if value != "" {
			return value
		}
	}
	return ""
}

func (d database) poolName() string {
	if d.host == "" {
		return firstOf(d.name, d.system)
	}
	return fmt.Sprintf("%s/%s", d.host, d.name)
}

func (d database) attributes() []attribute.KeyValue {
	attributes := []attribute.KeyValue{attribute.String("db.system.name", d.system)}
	if d.name != "" {
		attributes = append(attributes, attribute.String("db.namespace", d.name))
	}
	if d.host != "" {
		attributes = append(attributes, attribute.String("server.address", d.host))
	}
	if d.port != 0 {
		attributes = append(attributes, attribute.Int("server.port", d.port))
	}
	return attributes
}

// One round trip that is not a query, such as opening a connection
func (d database) step(name string, lazy bool) core.StepOptions {
	return core.StepOptions{Name: name, Layer: core.DB, Native: "database/sql", Attributes: d.attributes(),
		Kind: trace.SpanKindClient, Lazy: lazy}
}

func (d database) query(sql string) core.StepOptions {
	text := clean.SQL(sql, d.system)
	options := d.step(clean.SQLSummary(text), false)
	options.Attributes = append(options.Attributes, attribute.String("db.query.text", text))
	return options
}
