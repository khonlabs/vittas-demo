package vittassql

import (
	"context"
	"database/sql"
	"database/sql/driver"
	"errors"

	"github.com/khonlabs/vittas-poc/sdks/go/internal/core"
)

type tracedConnector struct {
	driver.Connector
	database core.Database
}

// Opening a connection is only worth showing when a query had to wait for it
func (c *tracedConnector) Connect(ctx context.Context) (driver.Conn, error) {
	ctx, step := core.StartStep(ctx, c.database.Lazy("connect"))
	connection, err := c.Connector.Connect(ctx)
	step.End(err)
	if err != nil {
		return nil, err
	}
	return &tracedConn{connection, c.database}, nil
}

// The whole database calls this when it is closed
func (c *tracedConnector) Close() error {
	if closer, ok := c.Connector.(interface{ Close() error }); ok {
		return closer.Close()
	}
	return nil
}

// `database/sql` asks a connection what it can do, and works around what it can't.
// This one says yes to everything, and answers for a driver that can't in the way that `database/sql` would have.
type tracedConn struct {
	driver.Conn
	database core.Database
}

var (
	_ driver.Pinger             = (*tracedConn)(nil)
	_ driver.ExecerContext      = (*tracedConn)(nil)
	_ driver.QueryerContext     = (*tracedConn)(nil)
	_ driver.ConnPrepareContext = (*tracedConn)(nil)
	_ driver.ConnBeginTx        = (*tracedConn)(nil)
	_ driver.SessionResetter    = (*tracedConn)(nil)
	_ driver.Validator          = (*tracedConn)(nil)
	_ driver.NamedValueChecker  = (*tracedConn)(nil)
	_ driver.StmtExecContext    = (*tracedStmt)(nil)
	_ driver.StmtQueryContext   = (*tracedStmt)(nil)
	_ driver.NamedValueChecker  = (*tracedStmt)(nil)
	_ driver.ColumnConverter    = (*tracedStmt)(nil) //nolint:staticcheck // Old drivers still have it
)

// Unwrap gives the connection of the driver, for code that needs it inside of `sql.Conn.Raw`.
func (c *tracedConn) Unwrap() driver.Conn { return c.Conn }

func (c *tracedConn) Ping(ctx context.Context) error {
	if conn, ok := c.Conn.(driver.Pinger); ok {
		return conn.Ping(ctx)
	}
	return nil
}

// These are no errors but answers to `database/sql`, which then tries another way or another connection
func end(step *core.Step, err error) {
	if errors.Is(err, driver.ErrSkip) || errors.Is(err, driver.ErrBadConn) {
		step.Discard()
	} else {
		step.End(err)
	}
}

func (c *tracedConn) ExecContext(ctx context.Context, query string, args []driver.NamedValue) (driver.Result, error) {
	conn, isModern := c.Conn.(driver.ExecerContext)
	old, isOld := c.Conn.(driver.Execer) //nolint:staticcheck // Old drivers have only this one
	if !isModern && !isOld {
		return nil, driver.ErrSkip
	}
	ctx, step := core.StartStep(ctx, c.database.Query(query))
	result, err := callOld(ctx, args, func(values []driver.Value) (driver.Result, error) {
		if isModern {
			return conn.ExecContext(ctx, query, args)
		}
		return old.Exec(query, values)
	}, isModern)
	end(step, err)
	return result, err
}

func (c *tracedConn) QueryContext(ctx context.Context, query string, args []driver.NamedValue) (driver.Rows, error) {
	conn, isModern := c.Conn.(driver.QueryerContext)
	old, isOld := c.Conn.(driver.Queryer) //nolint:staticcheck // Old drivers have only this one
	if !isModern && !isOld {
		return nil, driver.ErrSkip
	}
	ctx, step := core.StartStep(ctx, c.database.Query(query))
	rows, err := callOld(ctx, args, func(values []driver.Value) (driver.Rows, error) {
		if isModern {
			return conn.QueryContext(ctx, query, args)
		}
		return old.Query(query, values)
	}, isModern)
	if err != nil {
		end(step, err)
		return nil, err
	}
	return watchRows(rows, step), nil
}

// Drivers from before contexts take values without names, and don't look whether the caller still waits
func callOld[T any](ctx context.Context, args []driver.NamedValue, call func([]driver.Value) (T, error), isModern bool) (T, error) {
	if isModern {
		return call(nil)
	}
	var nothing T
	values := make([]driver.Value, len(args))
	for index, arg := range args {
		if arg.Name != "" {
			return nothing, errors.New("sql: driver does not support the use of Named Parameters")
		}
		values[index] = arg.Value
	}
	if err := ctx.Err(); err != nil {
		return nothing, err
	}
	return call(values)
}

func (c *tracedConn) PrepareContext(ctx context.Context, query string) (driver.Stmt, error) {
	ctx, step := core.StartStep(ctx, c.database.Prepare(query))
	statement, err := c.prepare(ctx, query)
	end(step, err)
	if err != nil {
		return nil, err
	}
	return &tracedStmt{statement, c, query}, nil
}

func (c *tracedConn) prepare(ctx context.Context, query string) (driver.Stmt, error) {
	if conn, ok := c.Conn.(driver.ConnPrepareContext); ok {
		return conn.PrepareContext(ctx, query)
	}
	statement, err := c.Prepare(query)
	if err == nil && ctx.Err() != nil {
		_ = statement.Close()
		return nil, ctx.Err()
	}
	return statement, err
}

func (c *tracedConn) BeginTx(ctx context.Context, options driver.TxOptions) (driver.Tx, error) {
	inside, step := core.StartStep(ctx, c.database.Step("BEGIN"))
	tx, err := c.begin(inside, options)
	end(step, err)
	if err != nil {
		return nil, err
	}
	return &tracedTx{tx, ctx, c.database}, nil
}

func (c *tracedConn) begin(ctx context.Context, options driver.TxOptions) (driver.Tx, error) {
	if conn, ok := c.Conn.(driver.ConnBeginTx); ok {
		return conn.BeginTx(ctx, options)
	}
	if options.Isolation != driver.IsolationLevel(sql.LevelDefault) {
		return nil, errors.New("sql: driver does not support non-default isolation level")
	}
	if options.ReadOnly {
		return nil, errors.New("sql: driver does not support read-only transactions")
	}
	tx, err := c.Begin() //nolint:staticcheck // Old drivers have only this one
	if err == nil && ctx.Err() != nil {
		_ = tx.Rollback()
		return nil, ctx.Err()
	}
	return tx, err
}

func (c *tracedConn) ResetSession(ctx context.Context) error {
	if conn, ok := c.Conn.(driver.SessionResetter); ok {
		return conn.ResetSession(ctx)
	}
	return nil
}

func (c *tracedConn) IsValid() bool {
	conn, ok := c.Conn.(driver.Validator)
	return !ok || conn.IsValid()
}

func (c *tracedConn) CheckNamedValue(value *driver.NamedValue) error {
	if conn, ok := c.Conn.(driver.NamedValueChecker); ok {
		return conn.CheckNamedValue(value)
	}
	if !c.runsWithoutPreparing() {
		// The statement decides. It can take values that `database/sql` would refuse here, and would not have asked about.
		return nil
	}
	return driver.ErrSkip
}

func (c *tracedConn) runsWithoutPreparing() bool {
	switch c.Conn.(type) {
	case driver.ExecerContext, driver.QueryerContext, driver.Execer, driver.Queryer: //nolint:staticcheck // Old drivers have only these
		return true
	}
	return false
}

type tracedTx struct {
	driver.Tx
	ctx      context.Context
	database core.Database
}

func (t *tracedTx) Commit() error   { return t.end("COMMIT", t.Tx.Commit) }
func (t *tracedTx) Rollback() error { return t.end("ROLLBACK", t.Tx.Rollback) }

func (t *tracedTx) end(name string, finish func() error) error {
	_, step := core.StartStep(t.ctx, t.database.Step(name))
	err := finish()
	end(step, err)
	return err
}

type tracedStmt struct {
	driver.Stmt
	conn  *tracedConn
	query string
}

func (s *tracedStmt) ExecContext(ctx context.Context, args []driver.NamedValue) (driver.Result, error) {
	statement, isModern := s.Stmt.(driver.StmtExecContext)
	ctx, step := core.StartStep(ctx, s.conn.database.Query(s.query))
	result, err := callOld(ctx, args, func(values []driver.Value) (driver.Result, error) {
		if isModern {
			return statement.ExecContext(ctx, args)
		}
		return s.Exec(values) //nolint:staticcheck // Old drivers have only this one
	}, isModern)
	end(step, err)
	return result, err
}

func (s *tracedStmt) QueryContext(ctx context.Context, args []driver.NamedValue) (driver.Rows, error) {
	statement, isModern := s.Stmt.(driver.StmtQueryContext)
	ctx, step := core.StartStep(ctx, s.conn.database.Query(s.query))
	rows, err := callOld(ctx, args, func(values []driver.Value) (driver.Rows, error) {
		if isModern {
			return statement.QueryContext(ctx, args)
		}
		return s.Query(values) //nolint:staticcheck // Old drivers have only this one
	}, isModern)
	if err != nil {
		end(step, err)
		return nil, err
	}
	return watchRows(rows, step), nil
}

// A statement is asked before its connection, so it has to pass the question on
func (s *tracedStmt) CheckNamedValue(value *driver.NamedValue) error {
	if statement, ok := s.Stmt.(driver.NamedValueChecker); ok {
		return statement.CheckNamedValue(value)
	}
	if conn, ok := s.conn.Conn.(driver.NamedValueChecker); ok {
		return conn.CheckNamedValue(value)
	}
	return driver.ErrSkip
}

func (s *tracedStmt) ColumnConverter(index int) driver.ValueConverter {
	if statement, ok := s.Stmt.(driver.ColumnConverter); ok { //nolint:staticcheck // Old drivers have only this one
		return statement.ColumnConverter(index)
	}
	return driver.DefaultParameterConverter
}
