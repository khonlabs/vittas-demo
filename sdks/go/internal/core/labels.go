//go:build gc && !go1.28

package core

import "unsafe"

// Go promises to keep this function as it is, because other packages read labels this way too, see go.dev/issue/67401.
// A version of Go that has not been tested leaves it out, so it can never keep an app from being built.
//
//go:linkname labelsOfGoroutine runtime/pprof.runtime_getProfLabel
func labelsOfGoroutine() unsafe.Pointer

// `runtime/pprof` keeps them as a list and nothing else, which has two texts for each label
func areEmpty(labels unsafe.Pointer) bool {
	return labels == nil || len(*(*[][2]string)(labels)) == 0
}
