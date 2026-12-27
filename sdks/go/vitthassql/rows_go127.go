//go:build go1.27

package vitthassql

import "database/sql/driver"

// Since Go 1.27 a driver can put values straight into the variables of the app, and is then asked for rows in another way
type scannerRows struct {
	*tracedRows
	scanner driver.RowsColumnScanner
}

func (r scannerRows) NextRow() error { return r.read(r.scanner.NextRow()) }

func (r scannerRows) ScanColumn(ctx driver.ScanContext, index int, into any) error {
	return r.scanner.ScanColumn(ctx, index, into)
}

func keepScanner(rows *tracedRows) driver.Rows {
	if scanner, ok := rows.Rows.(driver.RowsColumnScanner); ok {
		return scannerRows{rows, scanner}
	}
	return rows
}
