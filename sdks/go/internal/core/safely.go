package core

import (
	"fmt"
	"os"
	"runtime/debug"
	"sync"
)

// Messages to the developer, only for things they have to act on. They are about Vitthas, not about the app.
func warn(format string, values ...any) {
	fmt.Fprintf(os.Stderr, "[vitthas] "+format+"\n", values...)
}

var warnOnce sync.Once

// Goes first in a function that only measures, after `defer`. The app has to go on as if the SDK were not there,
// so a mistake here costs one measurement and never reaches the app.
func safely() {
	if mistake := recover(); mistake != nil {
		warnOnce.Do(func() {
			warn("Could not measure a step. Your app keeps working as usual. Please report this: %v\n%s", mistake, debug.Stack())
		})
	}
}
