package vitthassql

import (
	"database/sql/driver"
	"io"
	"reflect"

	"github.com/khonlabs/vitthas-demo/sdks/go/internal/core"
)

// Many drivers read rows while the app asks for them, so a query is done when there are no more
type tracedRows struct {
	driver.Rows
	step *core.Step
}

func watchRows(rows driver.Rows, step *core.Step) driver.Rows {
	if step == nil {
		return rows
	}
	// An app that forgets to close its rows would lose the step
	step.EndWithEntry()
	return keepScanner(&tracedRows{rows, step})
}

func (r *tracedRows) read(err error) error {
	if err == io.EOF {
		// There can be another result, but the time until then belongs to the app
		r.step.End(nil)
	} else if err != nil {
		end(r.step, err)
	}
	return err
}

func (r *tracedRows) Next(values []driver.Value) error { return r.read(r.Rows.Next(values)) }

func (r *tracedRows) Close() error {
	err := r.Rows.Close()
	r.step.End(nil)
	return err
}

func (r *tracedRows) HasNextResultSet() bool {
	rows, ok := r.Rows.(driver.RowsNextResultSet)
	return ok && rows.HasNextResultSet()
}

func (r *tracedRows) NextResultSet() error {
	if rows, ok := r.Rows.(driver.RowsNextResultSet); ok {
		return rows.NextResultSet()
	}
	return io.EOF
}

func (r *tracedRows) ColumnTypeScanType(index int) reflect.Type {
	if rows, ok := r.Rows.(driver.RowsColumnTypeScanType); ok {
		return rows.ColumnTypeScanType(index)
	}
	return reflect.TypeFor[any]()
}

func (r *tracedRows) ColumnTypeDatabaseTypeName(index int) string {
	if rows, ok := r.Rows.(driver.RowsColumnTypeDatabaseTypeName); ok {
		return rows.ColumnTypeDatabaseTypeName(index)
	}
	return ""
}

func (r *tracedRows) ColumnTypeLength(index int) (length int64, ok bool) {
	if rows, isKnown := r.Rows.(driver.RowsColumnTypeLength); isKnown {
		return rows.ColumnTypeLength(index)
	}
	return 0, false
}

func (r *tracedRows) ColumnTypeNullable(index int) (nullable, ok bool) {
	if rows, isKnown := r.Rows.(driver.RowsColumnTypeNullable); isKnown {
		return rows.ColumnTypeNullable(index)
	}
	return false, false
}

func (r *tracedRows) ColumnTypePrecisionScale(index int) (precision, scale int64, ok bool) {
	if rows, isKnown := r.Rows.(driver.RowsColumnTypePrecisionScale); isKnown {
		return rows.ColumnTypePrecisionScale(index)
	}
	return 0, 0, false
}
