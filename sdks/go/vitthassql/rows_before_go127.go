//go:build !go1.27

package vitthassql

import "database/sql/driver"

func keepScanner(rows *tracedRows) driver.Rows { return rows }
