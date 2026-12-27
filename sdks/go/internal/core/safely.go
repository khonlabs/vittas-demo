package core

import (
	"fmt"
	"os"
	"runtime/debug"
	"sync"
)

// Warn tells the developer about something that they have to act on. It is about Vitthas, not about the app.
func Warn(format string, values ...any) {
	fmt.Fprintf(os.Stderr, "[vitthas] "+format+"\n", values...)
}

var warnOnce sync.Once

// Goes first in a function that only measures, after `defer`. The app has to go on as if the SDK were not there,
// so a mistake here costs one measurement and never reaches the app.
func safely() {
	if mistake := recover(); mistake != nil {
		warnOnce.Do(func() {
			Warn("Could not measure a step. Your app keeps working as usual. Please report this: %v\n%s", mistake, debug.Stack())
		})
	}
}
