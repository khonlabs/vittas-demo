// Package vitthassql measures the queries that an app sends with `database/sql`, which most libraries for databases use inside.
//
//	db, err := vitthassql.Open("pgx", os.Getenv("DATABASE_URL"))
package vitthassql

import (
	"context"
	"database/sql"
	"database/sql/driver"
	"time"

	"github.com/khonlabs/vitthas-demo/sdks/go/internal/core"
)

// Open does what `sql.Open` does, and measures every query of the result.
// Outside of a request or job, such as when the app starts, nothing is measured.
func Open(driverName, dataSourceName string) (*sql.DB, error) {
	db, err := sql.Open(driverName, dataSourceName)
	if err != nil {
		return nil, err
	}
	// It has opened no connection yet, and is only needed to find the driver
	used := db.Driver()
	if err := db.Close(); err != nil {
		return nil, err
	}
	connector, err := connectorOf(used, dataSourceName)
	if err != nil {
		return nil, err
	}
	return open(connector, describe(used, dataSourceName)), nil
}

// OpenDB does what `sql.OpenDB` does, for a driver that is set up in code.
func OpenDB(connector driver.Connector) *sql.DB {
	return open(connector, describe(connector.Driver(), ""))
}

func open(connector driver.Connector, database database) *sql.DB {
	traced := &tracedConnector{Connector: connector, database: database}
	db := sql.OpenDB(traced)
	watch(db, traced)
	return db
}

func connectorOf(used driver.Driver, dataSourceName string) (driver.Connector, error) {
	if modern, ok := used.(driver.DriverContext); ok {
		return modern.OpenConnector(dataSourceName)
	}
	return simpleConnector{used, dataSourceName}, nil
}

// For drivers that only know how to open one connection
type simpleConnector struct {
	driver         driver.Driver
	dataSourceName string
}

func (c simpleConnector) Connect(context.Context) (driver.Conn, error) {
	return c.driver.Open(c.dataSourceName)
}
func (c simpleConnector) Driver() driver.Driver { return c.driver }

// `database/sql` counts how long queries have waited for a connection, but not how many wait right now.
// The time that they waited in a second, all together, is how many of them were waiting on average.
func watch(db *sql.DB, connector *tracedConnector) {
	last, at := db.Stats(), time.Now()
	core.WatchPool(connector.database.poolName(), func() (core.PoolUse, bool) {
		stats, now := db.Stats(), time.Now()
		waited := (stats.WaitDuration - last.WaitDuration).Seconds() / now.Sub(at).Seconds()
		last, at = stats, now
		return core.PoolUse{Used: float64(stats.InUse), Waiting: waited}, !connector.isClosed.Load()
	})
}
