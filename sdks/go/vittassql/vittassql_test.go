package vittassql_test

import (
	"context"
	"database/sql"
	"database/sql/driver"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/khonlabs/vittas-poc/sdks/go/internal/core"
	"github.com/khonlabs/vittas-poc/sdks/go/internal/testkit"
	"github.com/khonlabs/vittas-poc/sdks/go/vittas"
	"github.com/khonlabs/vittas-poc/sdks/go/vittassql"
)

var collector *testkit.Collector

func TestMain(m *testing.M) {
	collector = testkit.StartCollector()
	sql.Register("postgres", &pqDriver{})
	vittas.Start()
	os.Exit(m.Run())
}

func run(t *testing.T, work func(context.Context) error) testkit.Trace {
	t.Helper()
	id := testkit.NewTraceID()
	headers := map[string]string{"traceparent": "00-" + id + "-00f067aa0ba902b7-01"}
	_ = vittas.RunJob(context.Background(), vittas.Job{Name: "job", Headers: headers}, work)
	return collector.Trace(t, id)
}

// A driver that can only do what every driver has to, so everything else is up to the wrapper
type pqDriver struct{}

func (*pqDriver) Open(string) (driver.Conn, error) { return conn{}, nil }

type conn struct{}

func (conn) Prepare(query string) (driver.Stmt, error) {
	if strings.Contains(query, "missing") {
		return nil, state("42P01")
	}
	return stmt{query}, nil
}
func (conn) Close() error              { return nil }
func (conn) Begin() (driver.Tx, error) { return tx{}, nil }

type tx struct{}

func (tx) Commit() error   { return nil }
func (tx) Rollback() error { return nil }

type state string

func (s state) Error() string    { return "the database says " + string(s) }
func (s state) SQLState() string { return string(s) }

// What `github.com/go-sql-driver/mysql` gives
type mysqlError struct {
	SQLState [5]byte
	Message  string
}

func (e *mysqlError) Error() string { return "Error 1062 (23000): " + e.Message }

type stmt struct{ query string }

func (stmt) Close() error  { return nil }
func (stmt) NumInput() int { return -1 }
func (s stmt) Exec([]driver.Value) (driver.Result, error) {
	if strings.Contains(s.query, "taken") {
		return nil, state("23505")
	}
	if strings.Contains(s.query, "members") {
		return nil, &mysqlError{[5]byte([]byte("23000")), "Duplicate entry 'ada@example.com' for key 'members.email'"}
	}
	return driver.RowsAffected(1), nil
}
func (s stmt) Query([]driver.Value) (driver.Rows, error) { return &rows{left: 2}, nil }

type rows struct{ left int }

func (*rows) Columns() []string { return []string{"id"} }
func (*rows) Close() error      { return nil }
func (r *rows) Next(values []driver.Value) error {
	if r.left == 0 {
		return io.EOF
	}
	time.Sleep(2 * time.Millisecond)
	values[0] = int64(r.left)
	r.left--
	return nil
}

func open(t *testing.T) *sql.DB {
	t.Helper()
	db, err := vittassql.Open("postgres", "postgres://app:s3cret@db.internal:5432/shop?sslmode=disable")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = db.Close() })
	// The first query opens the connection, which is a step when the machine is busy
	if err := db.Ping(); err != nil {
		t.Fatal(err)
	}
	return db
}

func TestQueriesAreSentWithoutTheirValues(t *testing.T) {
	db := open(t)
	trace := run(t, func(ctx context.Context) error {
		found, err := db.QueryContext(ctx, "SELECT id FROM orders WHERE email = 'ada@example.com' AND total > $1", 5)
		if err != nil {
			return err
		}
		defer found.Close()
		ids := 0
		for found.Next() {
			ids++
		}
		testkit.Equal(t, ids, 2)
		return found.Err()
	})
	testkit.Equal(t, trace.Outline(), "job job\n  db SELECT orders")
	query := trace.Find(t, "SELECT orders")
	testkit.Equal(t, query.Attributes["db.query.text"], "SELECT id FROM orders WHERE email = ? AND total > $1")
	testkit.Equal(t, query.Attributes["db.system.name"], "postgresql")
	testkit.Equal(t, query.Attributes["db.namespace"], "shop")
	testkit.Equal(t, query.Attributes["server.address"], "db.internal")
	testkit.Equal(t, query.Attributes["server.port"], "5432")
	if took := query.End.Sub(query.Start); took < 4*time.Millisecond {
		t.Errorf("reading the rows does not count, the query took %s", took)
	}
}

func TestTransactionsShowTheirStartAndTheirEnd(t *testing.T) {
	db := open(t)
	trace := run(t, func(ctx context.Context) error {
		tx, err := db.BeginTx(ctx, nil)
		if err != nil {
			return err
		}
		if _, err := tx.ExecContext(ctx, "UPDATE orders SET paid = true WHERE id = $1", 7); err != nil {
			return err
		}
		return tx.Commit()
	})
	testkit.Equal(t, trace.Outline(), "job job\n  db BEGIN\n  db UPDATE orders\n  db COMMIT")
}

func TestAFailingQueryIsRecordedWithItsCode(t *testing.T) {
	db := open(t)
	trace := run(t, func(ctx context.Context) error {
		_, err := db.ExecContext(ctx, "INSERT INTO taken (email) VALUES ($1)", "ada@example.com")
		return err
	})
	testkit.Equal(t, strings.Join(trace.Exceptions(), "\n"), "INSERT taken: 23505: the database says 23505")
	stack := trace.Find(t, "INSERT taken").Exceptions[0]["exception.stacktrace"]
	testkit.Equal(t, strings.Contains(stack, "vittassql_test.TestAFailingQueryIsRecordedWithItsCode"), true)
}

func TestAnEmailThatIsTakenIsAFailureOnlyWhenTheCallerIsNotTold(t *testing.T) {
	db := open(t)
	signUp := func(status int) testkit.Trace {
		request := httptest.NewRequest(http.MethodPost, "/members", nil)
		id := testkit.NewTraceID()
		request.Header.Set("Traceparent", "00-"+id+"-00f067aa0ba902b7-01")
		ctx, measured := core.StartRequest(request.Context(), core.FromHTTP(request))
		_, _ = db.ExecContext(ctx, "INSERT INTO members (email) VALUES (?)", "ada@example.com")
		measured.End(core.Answer{Route: "/members", Status: status})
		return collector.Trace(t, id)
	}
	testkit.Equal(t, len(signUp(http.StatusConflict).Exceptions()), 0)
	testkit.Equal(t, strings.Join(signUp(http.StatusInternalServerError).Exceptions(), "\n"),
		"INSERT members: 23000: Error 1062 (23000): Duplicate entry '?' for key 'members.email'")
}

func TestAQueryThatCannotBePreparedFails(t *testing.T) {
	db := open(t)
	trace := run(t, func(ctx context.Context) error {
		_, err := db.QueryContext(ctx, "SELECT * FROM missing")
		return err
	})
	testkit.Equal(t, strings.Join(trace.Exceptions(), "\n"), "prepare SELECT missing: 42P01: the database says 42P01")
}

func TestTheDriverKeepsItsOwnRules(t *testing.T) {
	db := open(t)
	_, err := db.BeginTx(context.Background(), &sql.TxOptions{Isolation: sql.LevelSerializable})
	testkit.Equal(t, err.Error(), "sql: driver does not support non-default isolation level")
	_, err = db.Exec("UPDATE orders SET paid = @paid", sql.Named("paid", true))
	testkit.Equal(t, err.Error(), "sql: driver does not support the use of Named Parameters")
	cancelled, cancel := context.WithCancel(context.Background())
	cancel()
	_, err = db.ExecContext(cancelled, "UPDATE orders SET paid = true")
	testkit.Equal(t, errors.Is(err, context.Canceled), true)
	connection, _ := db.Conn(context.Background())
	defer connection.Close()
	_ = connection.Raw(func(own any) error {
		_, isOwn := own.(interface{ Unwrap() driver.Conn }).Unwrap().(conn)
		testkit.Equal(t, isOwn, true)
		return nil
	})
}

func TestThePoolIsMeasuredUntilItIsClosed(t *testing.T) {
	db := open(t)
	db.SetMaxOpenConns(1)
	connection, _ := db.Conn(context.Background())
	for _, metric := range collector.Metrics(t, "db.client.connection.count") {
		if metric.Attributes["db.client.connection.pool.name"] == "db.internal/shop" && metric.Value > 0 {
			_ = connection.Close()
			return
		}
	}
	t.Error("the pool has no connection that is used")
}

func TestEveryFormatOfAnAddressIsUnderstood(t *testing.T) {
	for address, want := range map[string]string{
		"host=db.internal port=5433 dbname='shop' password=s3cret": "db.internal:5433/shop",
		"app:s3cret@tcp(db.internal:3306)/shop?parseTime=true":     "db.internal:3306/shop",
		"sqlserver://app:s3cret@db.internal:1433?database=shop":    "db.internal:1433/shop",
		"postgresql://app:s3cret@db.internal/shop?sslmode=require": "db.internal:/shop",
		"file:shop.db?cache=shared":                                ":/",
	} {
		db, _ := vittassql.Open("postgres", address)
		trace := run(t, func(ctx context.Context) error {
			_, err := db.ExecContext(ctx, "SELECT 1")
			return err
		})
		_ = db.Close()
		found := trace.Find(t, "SELECT").Attributes
		testkit.Equal(t, found["server.address"]+":"+found["server.port"]+"/"+found["db.namespace"], want)
	}
}

// A driver that only prepares, and whose statements take what `database/sql` does not know
type listDriver struct{}

func (listDriver) Open(string) (driver.Conn, error) { return listConn{}, nil }

type listConn struct{ conn }

func (listConn) Prepare(query string) (driver.Stmt, error) { return listStmt{stmt{query}}, nil }

type listStmt struct{ stmt }

func (listStmt) NumInput() int                            { return 1 }
func (listStmt) CheckNamedValue(*driver.NamedValue) error { return nil }
func (listStmt) Exec(values []driver.Value) (driver.Result, error) {
	return driver.RowsAffected(len(values[0].([]int))), nil
}

func TestAStatementTakesTheValuesThatItKnows(t *testing.T) {
	sql.Register("lists", listDriver{})
	db, err := vittassql.Open("lists", "")
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	result, err := db.Exec("DELETE FROM orders WHERE id = ANY($1)", []int{1, 2, 3})
	if err != nil {
		t.Fatal(err)
	}
	count, _ := result.RowsAffected()
	testkit.Equal(t, count, 3)
}
