package vittaspgx_test

import (
	"cmp"
	"context"
	"errors"
	"os"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/khonlabs/vittas-poc/sdks/go/internal/testkit"
	"github.com/khonlabs/vittas-poc/sdks/go/vittas"
	"github.com/khonlabs/vittas-poc/sdks/go/vittaspgx"
)

// The database of `bun run infra`
var address = cmp.Or(os.Getenv("DATABASE_URL"), "postgres://vittas:vittas@127.0.0.1:5432/vittas")

var (
	collector *testkit.Collector
	pool      *pgxpool.Pool
)

func TestMain(m *testing.M) {
	collector = testkit.StartCollector()
	vittas.Start()
	config, err := pgxpool.ParseConfig(address)
	if err != nil {
		panic(err)
	}
	// Tables that only a connection can see, so there has to be one
	config.MaxConns = 1
	pool, err = vittaspgx.NewWithConfig(context.Background(), config)
	if err != nil {
		panic(err)
	}
	if _, err := pool.Exec(context.Background(), "create temp table orders (id int primary key, email text)"); err != nil {
		panic("These tests need the databases of `bun run infra`: " + err.Error())
	}
	os.Exit(m.Run())
}

// Does the work in a job, and gives its trace
func trace(t *testing.T, work func(ctx context.Context) error) testkit.Trace {
	t.Helper()
	id := testkit.NewTraceID()
	_ = vittas.RunJob(context.Background(), vittas.Job{Name: "job", Headers: map[string]string{"traceparent": "00-" + id + "-00000000000000aa-01"}}, work)
	return collector.Trace(t, id)
}

func TestEveryQueryIsAStepWithoutItsValues(t *testing.T) {
	work := func(ctx context.Context, id int) error {
		if _, err := pool.Exec(ctx, "insert into orders values ($1, 'ada@example.com')", id); err != nil {
			return err
		}
		var email string
		return pool.QueryRow(ctx, "select email from orders where email = 'ada@example.com'").Scan(&email)
	}
	// Preparing a query for the first time is a step of its own when it takes a millisecond, which it does in some runs
	if err := work(context.Background(), 6); err != nil {
		t.Fatal(err)
	}
	steps := trace(t, func(ctx context.Context) error { return work(ctx, 7) })
	testkit.Equal(t, steps.Outline(), strings.TrimSpace(`
job job
  db INSERT orders
  db SELECT orders`))
	query := steps.Find(t, "SELECT orders")
	for name, value := range map[string]string{
		"db.system.name": "postgresql", "db.query.text": "select email from orders where email = ?", "db.namespace": "vittas",
		"server.address": "127.0.0.1", "server.port": "5432", "fw.native": "pgx",
	} {
		testkit.Equal(t, query.Attributes[name], value)
	}
}

func TestAQueryThatFailsSaysWhy(t *testing.T) {
	steps := trace(t, func(ctx context.Context) error {
		_, err := pool.Exec(ctx, "select nothing from nowhere")
		return err
	})
	testkit.Equal(t, strings.Join(steps.Exceptions(), "\n"),
		`SELECT nowhere: 42P01: ERROR: relation "nowhere" does not exist (SQLSTATE 42P01)`)
}

func TestAValueThatPostgresRefusesStaysInTheApp(t *testing.T) {
	steps := trace(t, func(ctx context.Context) error {
		var number int
		return pool.QueryRow(ctx, "select cast($1::text as int)", "ada@example.com").Scan(&number)
	})
	testkit.Equal(t, strings.Join(steps.Exceptions(), "\n"),
		`SELECT: 22P02: ERROR: invalid input syntax for type integer: "?" (SQLSTATE 22P02)`)
}

func TestTransactionsBatchesAndCopiesShowTheirQueries(t *testing.T) {
	steps := trace(t, func(ctx context.Context) error {
		return pgx.BeginFunc(ctx, pool, func(tx pgx.Tx) error {
			batch := &pgx.Batch{}
			batch.Queue("insert into orders values (1)")
			batch.Queue("select * from orders")
			if err := tx.SendBatch(ctx, batch).Close(); err != nil {
				return err
			}
			_, err := tx.CopyFrom(ctx, pgx.Identifier{"orders"}, []string{"id"}, pgx.CopyFromRows([][]any{{2}, {3}}))
			return err
		})
	})
	// How pgx asks for the types of the columns, which is only a step when it takes a while
	steps = slices.DeleteFunc(steps, func(span testkit.Span) bool { return span.Name == "prepare SELECT orders" })
	testkit.Equal(t, steps.Outline(), strings.TrimSpace(`
job job
  db BEGIN
  db BATCH 2
    db INSERT orders
    db SELECT orders
  db COPY orders
  db COMMIT`))
}

func TestWaitingForAConnectionIsAStepAndAMetric(t *testing.T) {
	steps := trace(t, func(ctx context.Context) error {
		busy, err := pool.Acquire(ctx)
		if err != nil {
			return err
		}
		time.AfterFunc(20*time.Millisecond, busy.Release)
		_, err = pool.Exec(ctx, "select 1")
		return err
	})
	testkit.Equal(t, steps.Outline(), strings.TrimSpace(`
job job
  db wait for a connection
  db SELECT`))
	collector.Metrics(t, "db.client.connection.count")
}

type ownTracer struct{ seen *[]string }

func (o ownTracer) TraceQueryStart(ctx context.Context, _ *pgx.Conn, data pgx.TraceQueryStartData) context.Context {
	*o.seen = append(*o.seen, data.SQL)
	return ctx
}

func (ownTracer) TraceQueryEnd(context.Context, *pgx.Conn, pgx.TraceQueryEndData) {}

func TestATracerOfTheAppKeepsWorking(t *testing.T) {
	var seen []string
	config, err := pgxpool.ParseConfig(address)
	if err != nil {
		t.Fatal(err)
	}
	config.ConnConfig.Tracer = ownTracer{&seen}
	own, err := vittaspgx.NewWithConfig(context.Background(), config)
	if err != nil {
		t.Fatal(err)
	}
	defer own.Close()
	steps := trace(t, func(ctx context.Context) error {
		_, err := own.Exec(ctx, "select 2")
		return err
	})
	steps.Find(t, "SELECT")
	testkit.Equal(t, strings.Join(seen, "\n"), "select 2")
}

func TestAConnectionWithoutAPoolIsMeasuredWithTheTracer(t *testing.T) {
	config, err := pgx.ParseConfig(address)
	if err != nil {
		t.Fatal(err)
	}
	config.Tracer = vittaspgx.Tracer{}
	steps := trace(t, func(ctx context.Context) error {
		conn, err := pgx.ConnectConfig(ctx, config)
		if err != nil {
			return err
		}
		_, err = conn.Exec(ctx, "select 3")
		return errors.Join(err, conn.Close(ctx))
	})
	testkit.Equal(t, steps.Find(t, "SELECT").Attributes["db.namespace"], "vittas")
}
