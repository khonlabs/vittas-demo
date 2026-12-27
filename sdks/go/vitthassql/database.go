package vitthassql

import (
	"database/sql/driver"
	"fmt"
	"net"
	"net/url"
	"regexp"
	"strconv"
	"strings"

	"github.com/khonlabs/vitthas-demo/sdks/go/internal/core"
)

// What the packages of drivers and the addresses of databases have in their name, and what OpenTelemetry calls the database
var systems = []struct{ word, system string }{
	{"postgres", "postgresql"}, {"pq.", "postgresql"}, {"stdlib.", "postgresql"},
	{"mysql", "mysql"}, {"sqlite", "sqlite"}, {"libsql", "sqlite"},
	{"mssql", "microsoft.sql_server"}, {"sqlserver", "microsoft.sql_server"},
	{"clickhouse", "clickhouse"}, {"godror", "oracle.db"}, {"go_ora", "oracle.db"},
}

func describe(used driver.Driver, dataSourceName string) core.Database {
	found := readAddress(dataSourceName)
	found.Native, found.System = "database/sql", "other_sql"
	kind := strings.ToLower(fmt.Sprintf("%T", used))
	if scheme, _, isURL := strings.Cut(dataSourceName, "://"); isURL {
		kind += " " + strings.ToLower(scheme)
	}
	for _, known := range systems {
		if strings.Contains(kind, known.word) {
			found.System = known.system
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
func readAddress(text string) (found core.Database) {
	if address, err := url.Parse(text); err == nil && address.Host != "" {
		found.Host, found.Port = splitHost(address.Host)
		found.Name = firstOf(address.Query().Get("database"), strings.Trim(address.Path, "/"))
		return found
	}
	if parts := mysqlAddress.FindStringSubmatch(text); parts != nil && !strings.HasPrefix(text, "file:") {
		found.Host, found.Port = splitHost(parts[1])
		found.Name = parts[2]
		return found
	}
	for _, pair := range keyValue.FindAllStringSubmatch(text, -1) {
		value := strings.Trim(pair[2], "'")
		switch pair[1] {
		case "host":
			found.Host = value
		case "port":
			found.Port, _ = strconv.Atoi(value)
		case "dbname":
			found.Name = value
		}
	}
	return found
}

func splitHost(address string) (host string, port int) {
	host, text, err := net.SplitHostPort(address)
	if err != nil {
		return address, 0
	}
	port, _ = strconv.Atoi(text)
	return host, port
}

func firstOf(values ...string) string {
	for _, value := range values {
		if value != "" {
			return value
		}
	}
	return ""
}
