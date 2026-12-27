//go:build !go1.27

package vittassql

import "database/sql/driver"

func keepScanner(rows *tracedRows) driver.Rows { return rows }
