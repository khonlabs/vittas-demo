package vitthaspgx

import (
	"context"
	"fmt"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/khonlabs/vitthas-demo/sdks/go/internal/core"
)

// Tracer is for a connection without a pool. The pools of `New` and `NewWithConfig` have it already.
//
//	config, err := pgx.ParseConfig(os.Getenv("DATABASE_URL"))
//	config.Tracer = vitthaspgx.Tracer{}
//	conn, err := pgx.ConnectConfig(ctx, config)
type Tracer struct{}

var (
	_ pgx.QueryTracer       = Tracer{}
	_ pgx.BatchTracer       = Tracer{}
	_ pgx.CopyFromTracer    = Tracer{}
	_ pgx.PrepareTracer     = Tracer{}
	_ pgx.ConnectTracer     = Tracer{}
	_ pgxpool.AcquireTracer = Tracer{}
)

type stepKey struct{}

// A call to pgx that has started. Pgx gives the context of the start back at the end.
type call struct {
	*core.Step
	// When the last answer of a batch was there
	at time.Time
}

func start(ctx context.Context, options core.StepOptions) context.Context {
	ctx, step := core.StartStep(ctx, options)
	return context.WithValue(ctx, stepKey{}, &call{step, time.Now()})
}

func startedIn(ctx context.Context) *call {
	if started, ok := ctx.Value(stepKey{}).(*call); ok {
		return started
	}
	return &call{}
}

const databaseKey = "vitthas.database"

// Pgx copies all settings of a connection for whoever asks, so each connection keeps the few that a query needs
func databaseOf(conn *pgx.Conn) core.Database {
	database, _ := conn.PgConn().CustomData()[databaseKey].(core.Database)
	return database
}

// TraceConnectStart is for pgx.
func (Tracer) TraceConnectStart(ctx context.Context, data pgx.TraceConnectStartData) context.Context {
	return start(ctx, describe(data.ConnConfig).Lazy("connect"))
}

// TraceConnectEnd is for pgx.
func (Tracer) TraceConnectEnd(ctx context.Context, data pgx.TraceConnectEndData) {
	if data.Conn != nil {
		data.Conn.PgConn().CustomData()[databaseKey] = describe(data.Conn.Config())
	}
	startedIn(ctx).End(data.Err)
}

// TraceAcquireStart is for pgx. A query that waits for a free connection looks slow, although the database never saw it.
func (Tracer) TraceAcquireStart(ctx context.Context, _ *pgxpool.Pool, _ pgxpool.TraceAcquireStartData) context.Context {
	return start(ctx, core.Database{Native: "pgxpool", System: "postgresql"}.Lazy("wait for a connection"))
}

// TraceAcquireEnd is for pgx.
func (Tracer) TraceAcquireEnd(ctx context.Context, _ *pgxpool.Pool, data pgxpool.TraceAcquireEndData) {
	startedIn(ctx).End(data.Err)
}

// TraceQueryStart is for pgx.
func (Tracer) TraceQueryStart(ctx context.Context, conn *pgx.Conn, data pgx.TraceQueryStartData) context.Context {
	return start(ctx, databaseOf(conn).Query(data.SQL))
}

// TraceQueryEnd is for pgx.
func (Tracer) TraceQueryEnd(ctx context.Context, _ *pgx.Conn, data pgx.TraceQueryEndData) {
	startedIn(ctx).End(data.Err)
}

// TracePrepareStart is for pgx.
func (Tracer) TracePrepareStart(ctx context.Context, conn *pgx.Conn, data pgx.TracePrepareStartData) context.Context {
	return start(ctx, databaseOf(conn).Prepare(data.SQL))
}

// TracePrepareEnd is for pgx.
func (Tracer) TracePrepareEnd(ctx context.Context, _ *pgx.Conn, data pgx.TracePrepareEndData) {
	startedIn(ctx).End(data.Err)
}

// TraceBatchStart is for pgx.
func (Tracer) TraceBatchStart(ctx context.Context, conn *pgx.Conn, data pgx.TraceBatchStartData) context.Context {
	return start(ctx, databaseOf(conn).Step(fmt.Sprintf("BATCH %d", data.Batch.Len())))
}

// TraceBatchQuery is for pgx, which calls it when the answer to a query of the batch was read.
func (Tracer) TraceBatchQuery(ctx context.Context, conn *pgx.Conn, data pgx.TraceBatchQueryData) {
	batch := startedIn(ctx)
	options := databaseOf(conn).Query(data.SQL)
	options.StartedAt = batch.at
	_, step := core.StartStep(ctx, options)
	step.End(data.Err)
	batch.at = time.Now()
}

// TraceBatchEnd is for pgx.
func (Tracer) TraceBatchEnd(ctx context.Context, _ *pgx.Conn, data pgx.TraceBatchEndData) {
	startedIn(ctx).End(data.Err)
}

// TraceCopyFromStart is for pgx.
func (Tracer) TraceCopyFromStart(ctx context.Context, conn *pgx.Conn, data pgx.TraceCopyFromStartData) context.Context {
	return start(ctx, databaseOf(conn).Step("COPY "+strings.Join(data.TableName, ".")))
}

// TraceCopyFromEnd is for pgx.
func (Tracer) TraceCopyFromEnd(ctx context.Context, _ *pgx.Conn, data pgx.TraceCopyFromEndData) {
	startedIn(ctx).End(data.Err)
}
