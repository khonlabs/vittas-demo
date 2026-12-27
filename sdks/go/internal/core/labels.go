//go:build gc && !go1.28

package core

import "unsafe"

// Go promises to keep this function as it is, because other packages read labels this way too, see go.dev/issue/67401.
// A version of Go that has not been tested leaves it out, so it can never keep an app from being built.
//
//go:linkname labelsOfGoroutine runtime/pprof.runtime_getProfLabel
func labelsOfGoroutine() unsafe.Pointer
