//go:build !gc || go1.28

package core

import "unsafe"

// Without this, work belongs to a request only when it was given its context
func labelsOfGoroutine() unsafe.Pointer { return nil }

func areEmpty(unsafe.Pointer) bool { return true }
